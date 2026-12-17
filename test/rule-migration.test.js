const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

test('sync upgrades legacy signs and preserves pre-upgrade rollback', {
  skip: !process.env.PARKD_TEST_MIGRATION,
}, async t => {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
  const admin = new Client({ connectionString: url.href });
  await admin.connect();
  const name = 'migration_' + require('crypto').randomBytes(8).toString('hex');
  await admin.query('CREATE DATABASE ' + name);
  url.pathname = '/' + name;
  process.env.DATABASE_URL = url.href;
  const models = require('../models');
  const { db, syncDatabase, ParkingSign, Import } = models;
  t.after(async () => {
    await db.close();
    await admin.query('DROP DATABASE ' + name);
    await admin.end();
  });
  await syncDatabase();
  const sign = await ParkingSign.create({ sourceId: 'legacy', street: 'Sample', latitude: 40,
    longitude: -74, signX: 1, signY: 2, description: 'NO PARKING ANYTIME' });
  await db.query('ALTER TABLE "ParkingSigns" DROP COLUMN rule, DROP COLUMN provenance');
  const run = await Import.create({ actor: 'test', count: 1 });
  await db.query(`INSERT INTO "SignSnapshots" ("importId","sourceId",digest)
    SELECT $1,"sourceId",md5(to_jsonb(s)::text) FROM "ParkingSigns" s`, { bind: [run.id] });
  await syncDatabase();
  await sign.reload();
  assert.equal(sign.rule, null);
  assert.equal(sign.description, 'NO PARKING ANYTIME');
  await require('../sign-history').rollback(models, run.id, 'test', 'migration check');
  assert.equal(await ParkingSign.count(), 0);
});
