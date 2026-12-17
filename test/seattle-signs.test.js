const test = require('node:test');
const assert = require('node:assert/strict');
const { cityParser } = require('../city-panels');
const { suggest } = require('../rule-review');
const profile = require('../sign-profiles/seattle.json');
const parse = cityParser(profile,profile.headers);
const row = {
  CATEGORY:'PNP', CATEGORYDESCR:'No Parking, but "standing" allowed   ', SIGNTYPE:'R7-NPX',
  FIELDNOTES:'', STANDARDTEXT:'', CUSTOM:'N', CUSTOMTEXT:'',
  STARTDAY:'2', ENDDAY:'2', STARTTIME:'730', ENDTIME:'1000',
};

test('even single day numbers need matching inventory text', () => {
  assert.equal(parse(row).rule,undefined);
  assert.equal(parse({...row, STARTDAY:'1', ENDDAY:'1', STARTTIME:'0'}).rule,undefined);
  for (const change of [{ENDDAY:'7'},{STARTDAY:'6',ENDDAY:'6'},{ENDTIME:'2359'},
    {ENDTIME:'2360'},{STARTTIME:''},{ENDTIME:'2400'},{STARTTIME:'2200'},
    {STARTTIME:'1000'},{SIGNTYPE:'R7-CLEAN4'},{ENDTIME:'9:00'}])
    assert.equal(parse({...row,...change}).rule,undefined);
});

test('only a matching active asset with unqualified text resolves an anytime rule', () => {
  const { unique } = require('../city-inventory');
  const source = {...row, COMPKEY:'12', UNITID:'SGN-2', ELMNTKEY:'19', x:'10', y:'20',
    SIGNTYPE:'R7-NP', STARTDAY:'1', ENDDAY:'7', STARTTIME:'0', ENDTIME:'2359'};
  const sign = {...source, x:10, y:20, CURRENT_STATUS:'INSVC', TEXT:'NO PARKING ANYTIME'};
  const resolve = (...items) => cityParser(profile, profile.headers, { signs:unique(items,'COMPKEY') })(source);
  assert.equal(resolve(sign).rule.endMinutes,1440);
  assert.equal(resolve(sign,sign).rule,undefined);
  for (const change of [{x:14},{UNITID:'other'},{CURRENT_STATUS:'REMOVED'},{ENDDAY:'6'},
    {TEXT:'NO PARKING ANYTIME EXCEPT SUNDAY'},{CUSTOM:'Y'},{FIELDNOTES:'temp'}])
    assert.equal(resolve({...sign,...change}).rule,undefined);
});

test('rejects custom, conflicting and remapped panels before assigning a category', () => {
  for (const change of [{CATEGORY:'PNS'},{CUSTOM:'Y'},{CUSTOM:''},{CUSTOMTEXT:'EXCEPT PERMITS'},
    {FIELDNOTES:'TEMP'},{STANDARDTEXT:'BUS ONLY'},{CATEGORYDESCR:'No stopping'}])
    assert.equal(parse({...row,...change}).category,undefined);
  assert.equal(cityParser({...profile,timezone:'UTC'},profile.headers)(row).category,undefined);
});

test('common 1–7 range preserves a reviewable clock without granting an all-day ban or AI guess', async () => {
  const panel = parse({...row,SIGNTYPE:'R7-NP',STARTDAY:'1',ENDDAY:'7',STARTTIME:'0',ENDTIME:'2359'});
  assert.deepEqual(panel,{category:'NO_PARKING',clock:{startMinutes:0,endMinutes:1439},reason:'check_weekday_codes'});
  const budget = {remaining:2};
  await suggest([{description:row.CATEGORYDESCR,sourceSchedule:panel}],profile.timezone,
    {maxCents:1,predict:() => null},budget);
  assert.equal(budget.remaining,2);
});
