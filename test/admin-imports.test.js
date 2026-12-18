const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const router = require('../routes/adminImports');
const request = require('../test-support/http-request');
const nyc = require('../sign-profiles/nyc.json');

function setup(t, options = {}) {
  const app = express();
  const mappingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mapping-'));
  t.after(() => fs.rmSync(mappingDir, {recursive:true, force:true}));
  const writes = [];
  app.use(express.json());
  app.use((req, res, next) => { req.factorAges = [0,0]; req.clerkUserId = req.headers.owner; next(); });
  app.use(router({
    mappingDir, ...options,
    track: (models, actor, publish) => models.db.transaction(tx => publish(tx, async () => {})),
    invalidate() {},
    getUser: async id => ({publicMetadata:{role: id === 'ordinary' ? 'member' : 'admin'}}),
    models: {
      db: {transaction: fn => fn('transaction')},
      ParkingSign: {bulkCreate: async (rows, options) => {
        assert.equal(options.transaction, 'transaction');
        writes.push(...rows);
      }},
    },
  }));
  const call = (url, body, owner = 'admin', method = body ? 'POST' : 'GET') =>
    request(app, url, {method, headers: owner ? {owner} : {}, body: body ?? undefined});
  async function upload(rawBody) {
    const response = await request(app, '/', {method:'POST', headers:{owner:'admin','Content-Type':'text/csv'},rawBody});
    assert.equal(response.status,200);
    const job = await response.json();
    t.after(() => call('/'+job.id, null, 'admin', 'DELETE'));
    return job;
  }
  async function wait(url) {
    for (let i=0; i<1000; i++) {
      const result = await (await call(url)).json();
      if (!['staging','publishing'].includes(result.state)) return result;
      await new Promise(resolve => setTimeout(resolve,10));
    }
    assert.fail('Job timed out');
  }
  return {upload,call,wait,writes};
}

test('uploads and previews share a per-admin budget without blocking cleanup', async t => {
  const {upload,call} = setup(t);
  const job = await upload('longitude,latitude,legend\n-87,41,NO PARKING ANYTIME\n');
  const path = '/' + job.id;
  for (let i=0; i<11; i++) assert.equal((await call('/',{})).status,415);
  for (const url of ['/',path+'/preview']) {
    const response = await call(url,{});
    assert.equal(response.status,429);
    assert.ok(Number(response.headers.get('retry-after')) > 0);
  }
  assert.equal((await call('/',{},'second-admin')).status,415);
  assert.equal((await call(path,null,'admin','DELETE')).status,204);
});

test('only explicit current suggestions publish, even when the provider fails or returns extra fields', async t => {
  let calls = 0;
  const rule = { type: 'no_parking', days: [1], startMinutes: 60, endMinutes: 120 };
  const {upload,call,wait,writes} = setup(t, { budgetCents: 5, provider: {
    maxCents: 1, predict(text) {
      calls++;
      if (text.endsWith('C')) throw Error('offline');
      return text.endsWith('D') ? {...rule, approved:true} : rule;
    },
  } });
  const job = await upload('longitude,latitude,legend\n' +
    [...'ABCDE'].map(c => '-97,30,NO PARKING '+c).join('\n'));
  const url = '/'+job.id;
  const profile = {...job.profile,country:'US',region:'TX',city:'Test',dataset:'example',
    timezone:'America/Chicago',crs:'EPSG:4326',bounds:[-98,29,-96,31]};
  await call(url+'/preview',{profile});
  const {review} = await wait(url);
  assert.equal(calls,5);
  assert.equal(review[2].error,'Provider unavailable');
  assert.equal(review[3].error,'Invalid proposal');
  assert.equal(review[4].proposal,undefined);
  assert.equal((await call(url+'/approve',{accepted:['stale']})).status,409);
  assert.equal(writes.length,0);
  await call(url+'/approve',{accepted:[review[0].token]});
  assert.equal((await wait(url)).state,'published');
  assert.deepEqual(writes.map(w=>w.rule),[{...rule,timezone:profile.timezone},null,null,null,null]);
});

test('admin check, ownership, exact NYC mapping and one-time approval',async t => {
  const {upload,call,wait,writes} = setup(t);
  assert.equal((await call('/',{},null)).status,401);
  assert.equal((await call('/',{role:'admin'},'ordinary')).status,403);
  const data = {order_number:'1',record_type:'Current',sign_code:'A',sign_x_coord:'1031236',sign_y_coord:'188870'};
  const job = await upload(nyc.headers.join(',')+'\n'+nyc.headers.map(k=>data[k]||'').join(','));
  const url = '/'+job.id;
  assert.equal((await call(url,null,'another')).status,404);
  assert.equal((await call(url+'/approve',{})).status,409);
  assert.equal((await call(url+'/preview',{profile:{...job.profile,city:'Other'}})).status,202);
  assert.equal((await wait(url)).live,false);
  assert.equal((await call(url+'/approve',{})).status,409);
  assert.equal((await call(url+'/preview',{profile:job.profile})).status,202);
  const preview = await wait(url);
  assert.equal(preview.rows[0].sign_code,'A');
  assert.equal(writes.length,0);
  assert.equal((await call(url+'/approve',{},'ordinary')).status,403);
  assert.equal((await call(url+'/approve',{})).status,202);
  assert.equal((await wait(url)).state,'published');
  assert.equal((await call(url+'/approve',{})).status,409);
  assert.equal(writes.length,1);
  assert.match(writes[0].sourceId,/^csv:1:/);
});

test('draft mapping is reusable and excludes duplicate panels',async t=>{
  const {upload,call,wait,writes} = setup(t);
  const csv = 'longitude,latitude,legend\n-97,30,NO PARKING\n-97,30,NO PARKING';
  const job = await upload(csv);
  const url = '/'+job.id;
  assert.equal(job.profile.columns.description,'legend');
  const profile = {...job.profile,country:'US',region:'TX',city:'Test',dataset:'example',
    timezone:'America/Chicago',crs:'EPSG:4326',bounds:[-98,29,-96,31]};
  assert.equal((await call(url+'/preview',{profile})).status,202);
  const preview = await wait(url);
  assert.equal(preview.report.excluded.exact_duplicate,1);
  assert.equal(preview.live,true);
  assert.equal((await call(url+'/save',{})).status,204);
  assert.equal((await upload(csv)).profile.city,'Test');
  assert.equal(writes.length,0);
});

test('Seattle review retains raw days and times through approval without publishing an inferred ban', async t => {
  const {upload,call,wait,writes} = setup(t);
  const {headers} = require('../sign-profiles/seattle.json');
  const row = {COMPKEY:'901',SIGNTYPE:'R7-NP',CATEGORY:'PNP',CATEGORYDESCR:'No Parking, but "standing" allowed',
    CUSTOM:'N',STARTDAY:'1',ENDDAY:'7',STARTTIME:'0',ENDTIME:'2359',x:'1273941.539',y:'203832.127'};
  const values = headers.map(k => '"' + (row[k] || '').replaceAll('"','""') + '"');
  const job = await upload([headers.join(','),values.join(','),values.join(',')].join('\n'));
  const url = '/'+job.id;
  await call(url+'/preview',{profile:job.profile});
  const preview = await wait(url);
  assert.equal(preview.report.excluded.exact_duplicate,1);
  assert.equal(preview.report.classifiedOnly,1);
  assert.equal(preview.report.unresolved,1);
  assert.equal(preview.review[0].sourceSchedule.reason,'check_weekday_codes');
  await call(url+'/approve',{});
  assert.equal((await wait(url)).state,'published');
  assert.equal(writes.length,1);
  const [sign] = writes;
  assert.equal(sign.rule,null);
  assert.equal(sign.provenance.category,'NO_PARKING');
  assert.equal(sign.provenance.sourceSchedule.endDay,'7');
  assert.equal(sign.provenance.sourceSchedule.endTime,'2359');
  const { publicRule, getRestrictionType } = require('../parking-sign-classification');
  assert.equal(getRestrictionType([{description:sign.description,...publicRule(sign)}]),'unknown');
});

test('Seattle SDOT CSV fills source details and previews projected coordinates', async t => {
  const {upload,call,wait} = setup(t);
  const headers = 'OBJECTID,COMPKEY,COMPTYPE,SEGKEY,ELMNTKEY,DISTANCE,WIDTH,UNITID,UNITTYPE,SIGNTYPE,STANDARDTEXT,CATEGORY,CATEGORYDESCR,UNITDESC,FACING,SUPPORT,SUPPORTDESCR,COLOR1,SIGNSZ,REFLECTIVEYN,FIELDNOTES,CUSTOM,CUSTOMTEXT,STARTDAY,ENDDAY,STARTTIME,ENDTIME,SE_ANNO_CAD_DATA,x,y';
  const sign = {COMPKEY:'48437',SIGNTYPE:'R7-NP',CATEGORYDESCR:'No Parking',
    UNITDESC:'YALE AVE N (R8-2P6Z24 ""-08"")', FIELDNOTES:'""-08""',
    x:'1273941.539189294',y:'203832.12698076665'};
  const values = headers.split(',').map(k=>sign[k]);
  const job = await upload('\uFEFF'+headers+'\r\n'+values.join(',')+'\r\n'+values.slice(0,-2).join(','));
  assert.equal(job.recognized,true);
  assert.equal(job.profile.city,'Seattle');
  assert.equal(job.profile.timezone,'America/Los_Angeles');
  const url = '/'+job.id;
  assert.equal((await call(url+'/preview',{profile:job.profile})).status,202);
  const preview = await wait(url);
  assert.equal(preview.live,true);
  assert.equal((await call(url+'/approve',{})).status,202);
  assert.equal((await wait(url)).state,'published');
  const [row] = preview.rows;
  assert.equal(preview.report.excluded.incomplete_row,1);
  assert.equal(row.sign_code,'R7-NP');
  assert.equal(row.description,'No Parking');
  assert.ok(Math.abs(+row.latitude - 47.55) < 0.02);
  assert.ok(Math.abs(+row.longitude + 122.32) < 0.02);
});

test('other CSV formats report the offending line without exposing row data', async t => {
  const {upload,call,wait} = setup(t);
  const job = await upload('Lat,Lon,Description\n41.8781,-87.6298,NO PARKING\n41.88,-87.63,Private "text"');
  const url = '/'+job.id;
  assert.equal((await call(url+'/preview',{profile:job.profile})).status,202);
  const result = await wait(url);
  assert.equal(result.state,'failed');
  assert.match(result.error,/quoting error near line 3/);
  assert.doesNotMatch(result.error,/Private/);
  assert.equal((await call(url+'/approve',{})).status,409);
});

test('unknown city formats infer location, separate cities and keep panels sharing an ID', async t => {
  const {upload,call,wait,writes} = setup(t);
  const header = 'SignID;Lng;Lat;Sign Text;Street Name\n';
  for (const [city, coords] of [['Boston','-71.0589;42.3601'],['Chicago','-87.6298;41.8781']]) {
    const csv = header + ['NO PARKING','NO STOPPING','STOP'].map(text => '1;'+coords+';'+text+';Main').join('\n');
    const job = await upload(csv);
    assert.equal(job.inferred,true);
    assert.equal(job.saved,false);
    assert.equal(job.profile.city,city);
    assert.equal(job.profile.columns.source_id,'SignID');
    const url = '/'+job.id;
    assert.equal((await call(url+'/preview',{profile:job.profile})).status,202);
    const preview = await wait(url);
    assert.equal(preview.report.excluded.not_recognized_as_parking,1);
    assert.equal((await call(url+'/approve',{})).status,202);
    assert.equal((await wait(url)).state,'published');
    assert.equal((await upload(csv)).saved,true);
  }
  assert.equal(new Set(writes.map(row=>row.sourceId)).size,4);
});

test('ambiguous places and unsupported coordinates stay editable, empty previews cannot publish', async t => {
  const {upload,call,wait,writes} = setup(t);
  const mixed = await upload('City,Lat,Lon,Description\nChicago,41.88,-87.63,No Parking\nBoston,42.36,-71.05,No Parking');
  assert.equal(mixed.inferred,false);
  assert.equal((await upload('x,y,code\n123456,789012,R7-1')).inferred,false);
  const job = await upload('Lat,Lon,Description\n41.8781,-87.6298,STOP');
  const url = '/'+job.id;
  assert.equal((await call(url+'/preview',{profile:job.profile})).status,202);
  assert.equal((await wait(url)).report.staged,0);
  assert.equal((await call(url+'/approve',{})).status,409);
  assert.equal(writes.length,0);
});

test('admin quota rejects a fifth open job and over-budget rows never reach publication',async t => {
  const {upload,call,wait,writes} = setup(t,{limits:{rows:1}});
  const csv = 'Lat,Lon,Description\n41.8781,-87.6298,NO PARKING\n41.87,-87.63,NO PARKING';
  const job = await upload(csv);
  const url = '/'+job.id;
  await call(url+'/preview',{profile:job.profile});
  assert.match((await wait(url)).error,/processing limit/);
  assert.equal((await call(url+'/approve',{})).status,409);
  for (let i=0;i<3;i++) await upload(csv);
  await assert.rejects(upload(csv),error => error.actual === 429);
  assert.equal(writes.length,0);
});

test('large previews count the full file while returning only five sample rows', async t => {
  const {upload,call,wait} = setup(t);
  const austin = require('../sign-profiles/austin.json');
  const lines = Array.from({length: 500}, (_,i)=>{
    const row = {sign_asset_id:String(i),longitude:'-97.74',latitude:'30.26',sign_message:'NO PARKING'};
    return austin.headers.map(k=>row[k]||'').join(',');
  });
  const job = await upload([austin.headers.join(','),...lines].join('\n'));
  const url = '/'+job.id;
  assert.equal((await call(url+'/preview',{profile:job.profile})).status,202);
  const preview = await wait(url);
  assert.equal(preview.report.staged,500);
  assert.equal(preview.rows.length,5);
  assert.equal(preview.live,true);
  assert.equal((await call(url+'/approve',{})).status,202);
  assert.equal((await wait(url)).state,'published');
});
