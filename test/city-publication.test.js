const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const request = require('../test-support/http-request');

test('a new city publishes to map tiles and nearby search, updates and rolls back', {
  skip: !process.env.PARKD_TEST_LOCAL,
}, async t => {
  require('dotenv').config({ quiet: true });
  assert.ok(['127.0.0.1','localhost'].includes(new URL(process.env.DATABASE_URL).hostname));
  const models = require('../models');
  const { db, ParkingSign, SignMapping, Import, Snapshot, Event } = models;
  const schema = 'city_test_' + randomUUID().replaceAll('-', '');
  db.addHook('afterConnect', connection => connection.query('SET search_path TO ' + schema));
  await db.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    try { await db.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await db.close(); }
  });
  const [[{ active }]] = await db.query('SELECT current_schema() AS active');
  assert.equal(active, schema);
  for (const model of [ParkingSign, SignMapping, Import, Snapshot, Event])
    await db.getQueryInterface().createTable(model.tableName, model.rawAttributes);
  await db.query('CREATE TABLE "ParkingSpots" ("parkingSignId" uuid)');
  const app = express();
  app.use(express.json());
  app.use((req,res,next) => { req.factorAges = [0,0]; req.clerkUserId = 'admin'; next(); });
  app.use('/imports',require('../routes/adminImports')({
    models, getUser: async () => ({publicMetadata:{role:'admin'}}),
  }));
  app.use(require('../routes/parkingSignTiles').router);
  app.use('/api',require('../routes/parking'));
  const csv = 'Asset ID,Longitude,Latitude,Sign Text,Street Name\n1,-87.6298,41.8781,NO PARKING ANYTIME,State St\n2,-87.63,41.8782,STOP,State St';
  const tile = '/api/parking-signs/tiles/16/' + Math.floor((180-87.6298)/360*65536) + '/' +
    Math.floor((1-Math.asinh(Math.tan(41.8781*Math.PI/180))/Math.PI)*32768) + '.pbf';
  const empty = await request(app,tile);
  async function publish(rawBody, saved) {
    const upload = await request(app,'/imports',{method:'POST',headers:{'Content-Type':'text/csv'},rawBody});
    const job = await upload.json();
    assert.equal(job.profile.city,'Chicago');
    assert.equal(job.saved,saved);
    const path = '/imports/' + job.id;
    for (const action of ['/preview','/approve']) {
      const res = await request(app,path+action,{method:'POST',body:{profile:job.profile}});
      assert.equal(res.status,202);
      let status;
      for (let i=0; i<200; i++) {
        status = await (await request(app,path)).json();
        if (!['staging','publishing'].includes(status.state)) break;
        await new Promise(resolve => setTimeout(resolve,15));
      }
      assert.equal(status.state, action === '/preview' ? 'ready' : 'published', status.error);
      assert.equal(status.report.staged,1);
    }
    await request(app,path,{method:'DELETE'});
  }
  await publish(csv,false);
  const sign = await ParkingSign.findOne();
  assert.equal(sign.rule.type, 'no_parking');
  assert.equal(sign.provenance.original, 'NO PARKING ANYTIME');
  assert.equal(sign.borough,'Chicago, IL');
  assert.notEqual((await request(app,tile)).headers.get('etag'),empty.headers.get('etag'));
  const nearby = await (await request(app,'/api/parking-signs/nearby',{
    method:'POST',body:{latitude:41.8781,longitude:-87.6298}
  })).json();
  assert.deepEqual(nearby[0].signs[0].rule,sign.rule);
  assert.equal(nearby[0].signs[0].provenance,undefined);
  assert.equal(nearby[0].id,sign.id);
  assert.equal(nearby[0].distanceMeters,0);
  await publish(csv.replace('NO PARKING','NO STANDING'),true);
  assert.equal(await ParkingSign.count(),1);
  assert.equal((await sign.reload()).description,'NO STANDING ANYTIME');
  assert.equal(sign.rule.type, 'no_standing');
  const last = await Import.findOne({order:[['createdAt','DESC']]});
  await require('../sign-history').rollback(models,last.id,'admin','Regression test');
  assert.equal((await sign.reload()).description,'NO PARKING ANYTIME');
  assert.equal(sign.rule.type, 'no_parking');
});
