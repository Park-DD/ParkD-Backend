const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { policy, prune } = require('../retention');

test('invalid retention windows fail closed', () => {
  for (const value of ['0','-1','90.2','abc','3651'])
    assert.throws(() => policy({PARKD_VISIT_DAYS:value}));
  assert.equal(policy({PARKD_VISIT_DAYS:'45'}).visits,45);
});

test('retention previews, restricts deletion by status and age, and is idempotent', {
  skip: !process.env.PARKD_TEST_MIGRATION,
},async t => {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
  const owner = new Client({connectionString:url.href});
  await owner.connect();
  const name = 'retention_' + require('crypto').randomBytes(8).toString('hex');
  await owner.query('CREATE DATABASE '+name);
  await owner.query('CREATE ROLE '+name);
  url.pathname = '/'+name;
  process.env.DATABASE_URL = url.href;
  const {db,syncDatabase} = require('../models');
  const client = new Client({connectionString:url.href});
  await client.connect();
  t.after(async () => {
    await client.end();
    await db.close();
    await owner.query('DROP DATABASE '+name);
    await owner.query('DROP ROLE '+name);
    await owner.end();
  });
  await syncDatabase();
  await require('../database-access').grantRuntime(db,name,true);
  await client.query(`INSERT INTO "AppVisits" (actor,day) VALUES ('qa',current_date-100),('qa',current_date);
    INSERT INTO "SignReports" (id,status,"createdAt","updatedAt")
    SELECT gen_random_uuid(),status,now()-interval '100 days',now()-age
    FROM (VALUES ('approved',interval '100 days'),('open',interval '100 days'),('dismissed',interval '1 day')) r(status,age)`);
  await client.query('SET ROLE '+name);
  await assert.rejects(client.query('SELECT 1 FROM "ParkingSpots"'),/permission denied/);
  assert.deepEqual(await prune(client,{}),{apply:false,visits:1,reports:1,deliveries:0});
  const env = {PARKD_RETENTION_APPLY:'1'};
  assert.deepEqual(await prune(client,env),{apply:true,visits:1,reports:1,deliveries:0});
  assert.deepEqual(await prune(client,env),{apply:true,visits:0,reports:0,deliveries:0});
  assert.equal((await client.query('SELECT * FROM "SignReports"')).rowCount,2);
});
