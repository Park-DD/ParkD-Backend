const express = require('express');
const { rateLimit } = require('express-rate-limit');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { pipeline } = require('node:stream/promises');
const { detect, fields, validate, checkHeaders } = require('../sign-profiles');
const nyc = require('../sign-profiles/nyc.json');
const inferCity = require('../detect-city');
const preview = require('../import-worker');
const { publish } = require('../import-parking-signs');

const limit = 512 * 1024 * 1024;
const busy = job => ['staging', 'publishing'].includes(job.state);

function previewError(error) {
  // Parser messages may contain raw uploaded data. Only return safe diagnostics.
  if (['PREVIEW_LIMIT','CSV_MAX_RECORD_SIZE','ERR_WORKER_OUT_OF_MEMORY'].includes(error?.code))
    return 'Preview exceeded a processing limit. Split the file or shorten large records.';
  const line = Number.isInteger(error?.lines) ? ' near line ' + error.lines : '';
  if (error?.code === 'INVALID_CRS') return 'Unsupported coordinate system. Check the EPSG code or PROJ definition.';
  if (error?.code === 'ENOSPC') return 'The server ran out of temporary storage while preparing the preview.';
  if (error?.code?.includes('QUOTE')) return 'CSV quoting error' + line + '. Check for unescaped or unmatched quotation marks.';
  if (error?.code?.startsWith('CSV_RECORD_INCONSISTENT'))
    return 'CSV column count differs from the header' + line + '. Check for missing values or extra separators.';
  if (error?.message === 'No sign records found') return 'This CSV contains a header but no sign records.';
  return 'Preview failed' + line + '. Check the file format and source mapping.';
}

module.exports = function adminImports({ getUser, models, provider, budgetCents = 0,
  track = require('../sign-history').publishTracked, invalidate = () => require('./parkingSignTiles').clearTiles(),
  stagingRoot = path.join(os.tmpdir(),'parkd-staging-v2'), limits = {},
  mappingDir = path.join(__dirname, '../uploads/import-mappings') }) {
  const router = express.Router();
  // Only mappings survive a restart. A job owns its upload, staged files and preview in this process.
  const jobs = new Map();
  require('../import-storage').prepare(stagingRoot);
  const timeout = Number(process.env.PARKD_IMPORT_TIMEOUT_MS || 300000);
  if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 1800000) throw Error('Invalid import timeout');

  async function saveMapping(job, transaction) {
    if (models.SignMapping) {
      await models.SignMapping.upsert({ key: job.key, profile: job.mapping }, { transaction });
    } else {
      fs.mkdirSync(mappingDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(job.mappingFile, JSON.stringify(job.mapping), { mode: 0o600 });
    }
  }

  function discard(job) {
    jobs.delete(job.id);
    fs.rm(job.dir, { recursive: true, force: true }, () => {});
  }

  router.use(require('../admin-access')(getUser));

  // Jobs and this shared upload/preview budget are local to the API process.
  const importRate = rateLimit({
    windowMs: 60000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: req => req.clerkUserId,
    message: {error: 'Too many upload or preview attempts. Wait before retrying.'}
  });
  router.post('/', importRate, async (req, res) => {
    if (!req.is('text/csv')) return res.status(415).json({ error: 'Choose a CSV file.' });
    if (Number(req.headers['content-length']) > limit) return res.sendStatus(413);
    const owned = [...jobs.values()].filter(j => j.owner === req.clerkUserId);
    if (jobs.size >= 8 || owned.length >= 4) return res.status(429).json({ error: 'Too many open imports. Close a preview first.' });
    const dir = fs.mkdtempSync(path.join(stagingRoot, 'job-'));
    const job = { id: randomUUID(), owner: req.clerkUserId, dir, state: 'uploading' };
    jobs.set(job.id, job);
    try {
      job.input = path.join(dir, 'input.csv');
      let size = 0;
      await pipeline(req, async function* (chunks) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > limit) throw Error('File too large');
          yield chunk;
        }
      }, fs.createWriteStream(job.input,{flags:'wx',mode:0o600}),{signal:AbortSignal.timeout(timeout)});
      const detected = detect(job.input);
      job.recognized = !!detected.city;
      if (!job.recognized) inferCity(job.input, detected);
      job.inferred = !job.recognized && !!detected.city;
      // Two cities can export identical columns. Include the inferred dataset when available,
      // while sorting headers so a reordered export can reuse its mapping.
      const key = createHash('sha256').update(JSON.stringify([
        job.owner, detected.dataset, detected.delimiter, [...detected.headers].sort(),
      ])).digest('hex');
      job.mappingFile = path.join(mappingDir, key + '.json');
      job.key = key;
      let stored;
      if (!job.recognized) {
        if (models.SignMapping) stored = (await models.SignMapping.findByPk(key))?.profile;
        else if (fs.existsSync(job.mappingFile)) stored = JSON.parse(fs.readFileSync(job.mappingFile, 'utf8'));
      }
      const saved = !!stored;
      job.profile = stored || detected;
      job.state = 'mapping';
      const timer = setInterval(() => {
        if (!busy(job)) {
          clearInterval(timer);
          if (jobs.has(job.id)) discard(job);
        }
      }, 60 * 60 * 1000);
      timer.unref();
      job.timer = timer;
      res.json({ id: job.id, profile: job.profile, fields, saved, recognized: job.recognized, inferred: job.inferred });
    } catch {
      discard(job);
      res.status(400).json({ error: 'Check the 512 MiB limit and UTF-8 CSV header for missing or duplicate names.' });
    }
  });

  router.use('/:id', (req, res, next) => {
    const job = jobs.get(req.params.id);
    if (!job || job.owner !== req.clerkUserId)
      return res.status(404).json({ error: 'Import unavailable or expired. Upload again.' });
    req.job = job;
    next();
  });

  router.get('/:id', ({ job }, res) => {
    const { state, error, report, rows, live } = job;
    res.json({ state, error, report, rows, live, review: job.review });
  });

  router.delete('/:id', ({ job }, res) => {
    if (busy(job)) return res.sendStatus(409);
    clearInterval(job.timer);
    discard(job);
    res.sendStatus(204);
  });

  router.post('/:id/preview', importRate, ({ job, body }, res) => {
    if (busy(job) || job.state === 'published') return res.sendStatus(409);
    const running = [...jobs.values()].filter(j => j.state === 'staging');
    if (running.length >= 2 || running.some(j => j.owner === job.owner))
      return res.status(429).json({error:'Wait for a running preview to finish.'});
    const profile = body?.profile;
    try {
      validate(profile);
      checkHeaders(job.profile.headers, profile);
      if (!isDeepStrictEqual(profile.headers, job.profile.headers) ||
          profile.delimiter !== job.profile.delimiter) throw Error('Source headers or delimiter changed.');
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    // Only an unchanged server-recognized NYC profile may generate legacy IDs.
    const legacy = isDeepStrictEqual(job.profile, nyc);
    job.live = legacy ? isDeepStrictEqual(profile, nyc) :
      profile.country === 'US' && /^[A-Z]{2}$/.test(profile.region) && profile.city.length <= 150;
    const mapping = legacy && job.live ? nyc : { ...profile, reviewOnly: true };
    job.state = 'staging';
    job.error = job.report = job.rows = null;
    const output = path.join(job.dir, randomUUID());
    if (job.output) fs.rm(job.output, { recursive: true, force: true }, () => {});
    job.output = output;
    job.file = path.join(output, 'signs.csv');
    job.review = [];
    job.budget ??= { remaining: budgetCents };
    // A shared ID can represent several panels on a pole. Staging discovers those collisions
    // across the entire file before the publisher splits the accepted rows into batches.
    job.repeatedIds = job.live && !legacy ? new Set() : null;
    preview({ input:job.input, output, profile:mapping, legacy:mapping === nyc,
      repeated:job.repeatedIds, limits },timeout).then(async ({report,rows,review,repeated}) => {
      job.repeatedIds = repeated;
      if (job.live) await require('../rule-review').suggest(review, mapping.timezone, provider, job.budget);
      job.review = review;
      job.rows = rows;
      job.report = report;
      job.mapping = mapping;
      job.state = 'ready';
    }).catch(error => {
      job.state = 'failed';
      job.error = previewError(error);
    });
    res.sendStatus(202);
  });

  router.post('/:id/save', async ({ job }, res) => {
    if (job.state !== 'ready' || !job.report.staged || job.recognized) return res.sendStatus(409);
    await saveMapping(job);
    res.sendStatus(204);
  });

  // Publish exactly the file produced by the last successful preview. Claim the job before
  // starting the transaction so a second click cannot publish the same preview twice.
  router.post('/:id/approve', ({ job, body }, res) => {
    if (job.state !== 'ready' || !job.live || !job.report.staged)
      return res.status(409).json({ error: 'Review a nonempty US parking sign preview before publishing.' });
    const tokens = body?.accepted ?? [];
    if (!Array.isArray(tokens) || tokens.length > job.review.length) return res.sendStatus(400);
    const approved = new Map();
    for (const token of tokens) {
      const row = job.review.find(item => item.proposal && item.token === token);
      if (!row || approved.has(row.fingerprint)) return res.sendStatus(409);
      approved.set(row.fingerprint, row.proposal);
    }
    job.state = 'publishing';
    track(models, job.owner, async (transaction, snapshot) => {
      const count = await publish(job.file, models, transaction, snapshot, job.repeatedIds, approved);
      if (!job.recognized) await saveMapping(job, transaction);
      return count;
    }, Array.from(approved, ([fingerprint, rule]) => ({ fingerprint, rule }))).then(() => {
      invalidate();
      job.state = 'published';
    }).catch(() => {
      job.state = 'failed';
      void models.incident?.('import.failed', job.id);
      job.error = 'Publication failed. Check database availability and preview again.';
    });
    res.sendStatus(202);
  });

  return router;
};
