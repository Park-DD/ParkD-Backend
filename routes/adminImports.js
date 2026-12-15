const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { pipeline } = require('node:stream/promises');
const { detect, fields, validate, checkHeaders } = require('../sign-profiles');
const nyc = require('../sign-profiles/nyc.json');
const stage = require('../stage-signs');
const { publish } = require('../import-parking-signs');

const limit = 512 * 1024 * 1024;
const busy = job => ['staging', 'publishing'].includes(job.state);

module.exports = function adminImports({ getUser, models,
  track = require('../sign-history').publishTracked, invalidate = () => require('./parkingSignTiles').clearTiles(),
  mappingDir = path.join(__dirname, '../uploads/import-mappings') }) {
  const router = express.Router();
  const jobs = new Map();

  function discard(job) {
    jobs.delete(job.id);
    fs.rm(job.dir, { recursive: true, force: true }, () => {});
  }

  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.clerkUserId) return res.sendStatus(401);
    const user = await getUser(req.clerkUserId);
    if (user.banned || user.publicMetadata?.role !== 'admin') return res.status(403).json({ error: 'Admin access required.' });
    next();
  });

  router.post('/', async (req, res) => {
    if (!req.is('text/csv')) return res.status(415).json({ error: 'Choose a CSV file.' });
    if (Number(req.headers['content-length']) > limit) return res.sendStatus(413);
    if (jobs.size >= 8) return res.status(429).json({ error: 'Too many open imports. Close a preview first.' });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parkd-import-'));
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
      }, fs.createWriteStream(job.input));
      const detected = detect(job.input);
      const key = createHash('sha256').update(JSON.stringify([
        job.owner, detected.delimiter, [...detected.headers].sort(),
      ])).digest('hex');
      job.mappingFile = path.join(mappingDir, key + '.json');
      job.recognized = !!detected.city;
      const saved = !detected.city && fs.existsSync(job.mappingFile);
      job.profile = saved ? JSON.parse(fs.readFileSync(job.mappingFile, 'utf8')) : detected;
      job.state = 'mapping';
      const timer = setInterval(() => {
        if (!busy(job)) {
          clearInterval(timer);
          if (jobs.has(job.id)) discard(job);
        }
      }, 60 * 60 * 1000);
      timer.unref();
      job.timer = timer;
      res.json({ id: job.id, profile: job.profile, fields, saved, recognized: !!detected.city });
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
    res.json({ state, error, report, rows, live });
  });

  router.delete('/:id', ({ job }, res) => {
    if (busy(job)) return res.sendStatus(409);
    clearInterval(job.timer);
    discard(job);
    res.sendStatus(204);
  });

  router.post('/:id/preview', ({ job, body }, res) => {
    if (busy(job) || job.state === 'published') return res.sendStatus(409);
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
    job.live = isDeepStrictEqual(job.profile, nyc) && isDeepStrictEqual(profile, nyc);
    const mapping = job.live ? nyc : { ...profile, reviewOnly: true };
    job.state = 'staging';
    job.error = job.report = job.rows = null;
    const output = path.join(job.dir, randomUUID());
    if (job.output) fs.rm(job.output, { recursive: true, force: true }, () => {});
    job.output = output;
    job.file = path.join(output, 'signs.csv');
    const rows = [];
    stage(job.input, output, mapping, rows).then(report => {
      job.rows = rows;
      job.report = report;
      job.mapping = mapping;
      job.state = 'ready';
    }).catch(() => {
      job.state = 'failed';
      job.error = 'Preview failed. Check the coordinate system, CSV quoting and row lengths.';
    });
    res.sendStatus(202);
  });

  router.post('/:id/save', ({ job }, res) => {
    if (job.state !== 'ready' || !job.report.staged || job.recognized) return res.sendStatus(409);
    fs.mkdirSync(mappingDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(job.mappingFile, JSON.stringify(job.mapping), { mode: 0o600 });
    res.sendStatus(204);
  });

  router.post('/:id/approve', ({ job }, res) => {
    if (job.state !== 'ready' || !job.live || !job.report.staged)
      return res.status(409).json({ error: 'Only a reviewed, nonempty NYC preview can be imported.' });
    job.state = 'publishing';
    track(models, job.owner, (transaction, snapshot) => publish(job.file, models, transaction, snapshot)).then(() => {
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
