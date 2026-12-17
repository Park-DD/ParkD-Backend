const test = require('node:test');
const assert = require('node:assert/strict');
const { cityParser } = require('../city-panels');
const profile = require('../sign-profiles/austin.json');

function sample(paid = true) {
  const message = paid ? 'PAY TO PARK RIGHT ARROW' : 'NO PARKING SYMBOL RIGHT ARROW';
  const code = paid ? 'R7-22R' : 'R7-2';
  const row = { sign_asset_id:'1,234', asset_location_id:'999', asset_status:'1', qc_status:'QC Complete',
    asset_category:'SIGN_REGULATORY', asset_sub_category:'Parking', direction_facing:'S',
    longitude:'-97.7',latitude:'30.2',sign_message:message,mutcd_code:code };
  const sign = { ASSET_LOCATION_ID:999, ASSET_STATUS:1, MUTCD_CODE:code, SIGN_MESSAGE:message,DIRECTION_FACING:'S' };
  const location = { LOCATION_STATUS:1, SEGMENT_ID:11, SIGN_MESSAGES_AT_LOCATION:paid ?
    'HOURS MON-SAT 8AM-6PM, NO PARKING SYMBOL LEFT ARROW, '+message : message+', TOW AWAY ZONE SYMBOL' };
  const type = paid ? 'Paystation Zone' : 'No Parking';
  const zone = { PARKING_ZONE_ID:'z', ZONE_TYPE:'Regular', PARKING_TYPE:type, ALL_RESTRICTION_TYPES:type,
    TIME_LIMIT:paid ? '5 hr' : 'All Day', HOURS_OF_OPERATION:paid ? 'Mon-Sat: 8AM-6PM' : 'Mon-Sun: All Day',
    DAY_HOUR_CONCATENATE:JSON.stringify([{days:'mon tue wed thu fri sat sun'.split(' ').slice(0,paid?6:7),
      start_time:paid?'08:00':'00:00',end_time:paid?'18:00':'23:59'}]),
    paths:[[[-97.701,30.2],[-97.699,30.2]]] };
  const zones = [zone];
  const parse = cityParser(profile,profile.headers,{ signs:new Map([['1234',sign]]),
    locations:new Map([['999',location]]),zones:new Map([['11',zones]]),fetchedAt:'fixture' });
  return { row, sign, location, zone, zones, resolve:() => parse(row) };
}

test('paid panel needs a companion schedule and consistent inventory including time limits', () => {
  const { resolve, location, zones, zone } = sample();
  assert.deepEqual(resolve().rule,{type:'metered_parking',timezone:'America/Chicago',days:[1,2,3,4,5,6],
    startMinutes:480,endMinutes:1080,limitMinutes:300,arrow:'RIGHT'});
  assert.deepEqual(resolve().evidence.zones,['z']);
  zones.push({...zone,TIME_LIMIT:'3 hr'});
  assert.equal(resolve().rule,undefined);
  zones.pop();
  location.SIGN_MESSAGES_AT_LOCATION = location.SIGN_MESSAGES_AT_LOCATION.replace('6PM','12MID');
  assert.equal(resolve().rule,undefined);
  zone.HOURS_OF_OPERATION = 'Mon-Sat: 8AM-12MID';
  zone.DAY_HOUR_CONCATENATE = zone.DAY_HOUR_CONCATENATE.replace('18:00','00:00');
  assert.equal(resolve().rule.endMinutes,1440);
});

test('conflicting assemblies, stale IDs, malformed bands and remote paths stay unverified', () => {
  for (const mutate of [
    s => s.location.SIGN_MESSAGES_AT_LOCATION = s.location.SIGN_MESSAGES_AT_LOCATION.replace('LEFT','RIGHT'),
    s => s.location.SIGN_MESSAGES_AT_LOCATION += ', EXCEPT HOLIDAYS',
    s => s.location.SIGN_MESSAGES_AT_LOCATION = s.row.sign_message,
    s => s.row.sign_asset_id = '12,34',
    s => s.sign.ASSET_STATUS = 0,
    s => s.sign.ASSET_LOCATION_ID = 111,
    s => s.sign.SIGN_MESSAGE = 'NEW HOURS',
    s => s.location.LOCATION_STATUS = 0,
    s => s.zone.DAY_HOUR_CONCATENATE = '[]',
    s => s.zone.DAY_HOUR_CONCATENATE = '{',
    s => s.zone.ZONE_TYPE = 'Flex',
    s => s.zone.paths = [[[-97.8,30.2],[-97.9,30.2]]],
    s => s.zones.length = 0,
  ]) {
    const s = sample();
    mutate(s);
    assert.equal(s.resolve().rule,undefined,String(mutate));
  }
});

test('an all-day ban needs an unqualified assembly and unanimous nearby zone data', () => {
  const { resolve, zone, zones } = sample(false);
  assert.equal(resolve().rule.endMinutes,1440);
  zones.push({...zone,PARKING_TYPE:'Unrestricted Parking'});
  assert.equal(resolve().rule,null);
});
