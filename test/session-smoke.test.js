const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('../test-support/http-request');
const { Client } = require('pg');

test('review a proposal, park, send once across concurrent workers, clear and rollback', {
  skip: !process.env.PARKD_TEST_MIGRATION,
}, async t => {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
  const admin = new Client({ connectionString: url.href });
  await admin.connect();
  const name = 'session_' + require('crypto').randomBytes(8).toString('hex');
  await admin.query('CREATE DATABASE ' + name);
  url.pathname = '/' + name;
  process.env.DATABASE_URL = url.href;
  process.env.RESEND_API_KEY = 'mock';
  process.env.PARKING_REMINDER_FROM = 'mock@example.test';
  process.env.NYC_ASP_EXTRA_SUSPENSIONS = '';
  const models = require('../models');
  const { db, syncDatabase, ParkingSign, Import, User, Car, Event } = models;
  const role = 'runtime_' + name;
  await admin.query('CREATE ROLE ' + role);
  t.after(async () => {
    await db.close();
    await admin.query('DROP DATABASE ' + name);
    await admin.query('DROP ROLE ' + role);
    await admin.end();
  });
  await syncDatabase();
  const { grantRuntime, runtimeReady } = require('../database-access');
  await assert.rejects(runtimeReady(models,true),/unprivileged/);
  await grantRuntime(db,role);
  db.addHook('afterConnect',connection => connection.query('SET ROLE '+role));
  await db.query('SET ROLE '+role);
  await runtimeReady(models,true);
  await assert.rejects(db.query('CREATE TABLE public.forbidden (id integer)'),/permission denied/);
  await assert.rejects(db.query('DELETE FROM "AdminEvents"'),/permission denied/);
  t.mock.timers.enable({ apis:['Date'], now:Date.parse('2026-12-14T01:30Z') });
  const user = await User.create({ clerkUserId:'tester' });
  const car = await Car.create({ userId:user.id, name:'Demo', make:'Test', model:'Sample' });
  const app = express();
  app.use(express.json());
  app.use((req,res,next) => { req.factorAges = [0,0]; req.clerkUserId = 'tester'; next(); });
  app.use('/imports', require('../routes/adminImports')({
    models, getUser:async () => ({publicMetadata:{role:'admin'}}), budgetCents:1,
    provider:{ maxCents:1, predict:async () => ({
      type:'street_cleaning', days:[1], startMinutes:1320, endMinutes:120,
    }) },
  }));
  app.use(require('../routes/parking'));
  const { headers } = require('../sign-profiles/nyc.json');
  const data = { order_number:'1', record_type:'Current', sign_x_coord:'1031236', sign_y_coord:'188870',
    sign_description:'STREET CLEANING MONDAY NIGHT 10PM TO 2AM', side_of_street:'N', on_street:'Test St' };
  const rawBody = headers.join(',') + '\n' + headers.map(key => data[key] || '').join(',');
  const job = await (await request(app,'/imports',{method:'POST',headers:{'Content-Type':'text/csv'},rawBody})).json();
  const path = '/imports/' + job.id;
  t.after(() => request(app,path,{method:'DELETE'}));
  async function submit(action, body, state) {
    assert.equal((await request(app,path+action,{method:'POST',body})).status,202);
    for (let i=0; i<150; i++) {
      const status = await (await request(app,path)).json();
      if (status.state === state) return status;
      assert.notEqual(status.state,'failed');
      await new Promise(resolve => setTimeout(resolve,20));
    }
    assert.fail('import timeout');
  }
  const preview = await submit('/preview',{profile:job.profile},'ready');
  assert.equal(await ParkingSign.count(),0);
  await submit('/approve',{accepted:[preview.review[0].token]},'published');
  const event = await Event.findOne({where:{action:'import.published'}});
  const sign = await ParkingSign.findOne();
  assert.equal(event.details.approvals[0].fingerprint,sign.provenance.fingerprint);
  const location = {latitude:sign.latitude,longitude:sign.longitude};
  const saved = await (await request(app,'/parking-state/current',{ method:'PUT',
    body:{carId:car.id,signId:sign.id,location,reminderEnabled:true} })).json();
  assert.equal(saved.reminderEnabled,true);
  const sent = [];
  const run = () => require('../parking-reminder-worker').runParkingReminders(new Date(),{
    getAddress:async () => 'mock@example.test', send:async message => sent.push(message.deadline.time),
  });
  await Promise.all([run(),run()]);
  assert.deepEqual(sent,['10:00 PM']);
  assert.equal((await request(app,'/cars/'+car.id+'/parking/'+saved.id,{method:'DELETE'})).status,204);
  assert.deepEqual(await run(),{sent:0,failed:0});
  await require('../sign-history').rollback(models,(await Import.findOne()).id,'tester','Smoke test');
  assert.equal(await ParkingSign.count(),0);
});
