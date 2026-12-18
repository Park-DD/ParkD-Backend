const { createHash } = require('node:crypto');
const { createReadStream } = require("node:fs");
const fs = require('node:fs');
const { parseArgs, isDeepStrictEqual } = require('node:util');
const { detect } = require('./sign-profiles');
const stage = require('./stage-signs');
const nyc = require('./sign-profiles/nyc.json');
const { parse } = require('csv-parse');
const batchSize = 2000;
const updateColumns = [
  "updatedAt", "borough", "street",
  "fromStreet",
  "toStreet",
  "sideOfStreet",
  "signCode",
  "description", "rule", "provenance",
  "signX",
  "signY",
  "latitude",
  "longitude",
];

async function publish(file, models, transaction, snapshot, repeatedIds, approved = new Map()) {
  const {ParkingSign} = models;
  if (!transaction) {
    await require('./database-access').runtimeReady(models);
    return require('./sign-history').publishTracked(models, 'cli', (tx, capture) => publish(file, models, tx, capture, repeatedIds));
  }
  const parser = createReadStream(file).pipe(parse({columns:true}));
  let batch = [];
  let written = 0;

  const flush = async () => {
    if (!batch.length) return;
    // Capture the old rows before the upsert, using the same transaction for both writes.
    await snapshot(batch);
    await ParkingSign.bulkCreate(batch, { updateOnDuplicate: updateColumns, transaction });
    written += batch.length;
    batch = [];
  };

  for await (const r of parser) {
    const legacy = !!r.legacy_source_id;
    // Shared pole IDs cannot identify individual panels.
    const identity = r.source_id && !repeatedIds?.has(r.source_id) ? ['asset', r.source_id] : ['panel', r.panel_fingerprint];
    const sourceId = r.legacy_source_id || 'csv:us:' + createHash('sha256').update(JSON.stringify([
      r.country, r.region, r.city, r.dataset, identity,
    ])).digest('hex');
    const reviewed = approved.get(r.panel_fingerprint);
    const rule = reviewed || JSON.parse(r.rule || 'null');
    batch.push({
      rule,
      provenance: {
        country: r.country, region: r.region, city: r.city, dataset: r.dataset,
        timezone: r.timezone, row: r.source_row, asset: r.source_id, fingerprint: r.panel_fingerprint,
        category: r.category,
        sourceSchedule: JSON.parse(r.source_schedule || 'null'),
        original: r.raw_description, arrow: r.arrow, facing: r.facing, method: reviewed ? 'admin-reviewed' : rule ? 'parser-v1' : 'unknown',
      },
      sourceId, borough: legacy ? r.borough || null : r.city + ', ' + r.region, street:r.street, fromStreet:r.from_street || null,
      toStreet:r.to_street || null, sideOfStreet:r.side || null, signCode:r.sign_code || null,
      description:r.description || null, signX:Number(legacy ? r.source_x : r.longitude), signY:Number(legacy ? r.source_y : r.latitude),
      latitude:Number(r.latitude), longitude:Number(r.longitude)
    });
    if (batch.length >= batchSize) await flush();
  }
  await flush();
  return written;
}

async function main() {
  const {positionals,values} = parseArgs({allowPositionals:true,options:{
    profile:{type:'string'},out:{type:'string'},preview:{type:'boolean'}
  }});
  if (positionals.length !== 1) throw Error('Usage: npm run import:parking-signs -- file.csv [--profile mapping.json] [--out directory] [--preview]');
  const input = positionals[0];
  const dir = values.out || input+'.parkd-'+Date.now();
  const mapping = values.profile ? JSON.parse(fs.readFileSync(values.profile,'utf8')) : detect(input,dir);
  const isNYC = isDeepStrictEqual(mapping,nyc);
  const report = await stage(input,dir,isNYC ? nyc : mapping);
  console.log('Standardized sign preview:',dir,report);
  if (values.preview || !isNYC || !report.staged) {
    console.log('No database changes. Only the built-in NYC profile supports live publication.');
    return;
  }
  const models = require('./models');
  try {
    await publish(path.join(dir,'signs.csv'),models);
    console.log('NYC import complete.');
  } finally {
    await models.db.close();
  }
}

if (require.main === module) main().catch(error => {
  console.error('Sign import failed:',error.message);
  process.exitCode = 1;
});
module.exports = {publish};
