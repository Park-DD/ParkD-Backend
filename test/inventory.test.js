const test = require('node:test');
const assert = require('node:assert/strict');
const { seattleRule, inventory } = require('../city-inventory');
const { query } = require('../fetch-city-inventory');
const seattle = require('../sign-profiles/seattle.json');

test('weekday ranges can skip days and a single code can mean a monthly occurrence', () => {
  const row = { COMPKEY:'1', UNITID:'SGN-1', ELMNTKEY:'2', x:'3', y:'4', CATEGORY:'PNP',
    SIGNTYPE:'R7-CLEAN', STARTDAY:'2', ENDDAY:'7', STARTTIME:'200', ENDTIME:'700' };
  function resolve(TEXT) {
    const sign = {...row, CURRENT_STATUS:'INSVC', CUSTOM:'N', x:3, y:4, TEXT};
    return seattleRule(row,{signs:new Map([['1',sign]])})?.rule;
  }
  assert.deepEqual(resolve('NO PARKING 2-7 AM SUN-TUE-THUR STREET CLEANING').days,[0,2,4]);
  Object.assign(row,{SIGNTYPE:'R7-CLEAN4', STARTDAY:'3', ENDDAY:'3', STARTTIME:'900', ENDTIME:'1300'});
  const monthly = resolve('{RED SLASHED CIRCLE OVER P] 9A-1P FIRST WEDNESDAY OF EVERY MONTH PRIMER MIERCOLES DE CADA MES, STREET CLEANING BARRIENDO CALLES');
  assert.deepEqual(monthly.days,[3]);
  assert.deepEqual(monthly.weeksOfMonth,[1]);
  assert.equal(resolve('9A-1P FIRST WEDNESDAY EXCEPT HOLIDAYS'),undefined);
});

test('rejects stale snapshots and incomplete or unsolicited ArcGIS results', async t => {
  const old = process.env.PARKD_SEATTLE_INVENTORY;
  t.after(() => {
    if (old === undefined) delete process.env.PARKD_SEATTLE_INVENTORY;
    else process.env.PARKD_SEATTLE_INVENTORY = old;
  });
  process.env.PARKD_SEATTLE_INVENTORY = 'fixture';
  t.mock.method(require('node:fs'),'readFileSync',() => JSON.stringify({dataset:seattle.dataset,fetchedAt:'2000-01-01'}));
  assert.throws(() => inventory(seattle),/Refresh/);
  let data = {features:[],exceededTransferLimit:true};
  t.mock.method(global,'fetch',async () => ({ok:true,json:async () => data}));
  await assert.rejects(query('test','COMPKEY',['1'],'COMPKEY'),/Incomplete/);
  data = {features:[{attributes:{COMPKEY:2}}]};
  await assert.rejects(query('test','COMPKEY',['1'],'COMPKEY'),/Unexpected/);
});
