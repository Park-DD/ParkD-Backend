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

test('only explicit supported single days and valid local military times produce timed restrictions', () => {
  assert.deepEqual(parse(row).rule,{ type:'no_parking', timezone:'America/Los_Angeles',
    days:[1], startMinutes:450, endMinutes:600 });
  const sunday = parse({...row, STARTDAY:'1', ENDDAY:'1', STARTTIME:'0'}).rule;
  assert.deepEqual(sunday.days,[0]);
  assert.equal(sunday.startMinutes,0);
  for (const change of [{ENDDAY:'7'},{STARTDAY:'6',ENDDAY:'6'},{ENDTIME:'2359'},
    {ENDTIME:'2360'},{STARTTIME:''},{ENDTIME:'2400'},{STARTTIME:'2200'},
    {STARTTIME:'1000'},{SIGNTYPE:'R7-CLEAN4'},{ENDTIME:'9:00'}])
    assert.equal(parse({...row,...change}).rule,undefined);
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
