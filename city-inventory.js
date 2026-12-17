const fs = require('node:fs');
const austin = require('./sign-profiles/austin.json');
const seattle = require('./sign-profiles/seattle.json');

// Only operator-provided local snapshots are read. Uploads never trigger a lookup.
function inventory(profile) {
  const file = profile.dataset === austin.dataset ? process.env.PARKD_AUSTIN_INVENTORY :
    profile.dataset === seattle.dataset && process.env.PARKD_SEATTLE_INVENTORY;
  if (!file) return null;
  const snapshot = JSON.parse(fs.readFileSync(file,'utf8'));
  const age = Date.now() - Date.parse(snapshot.fetchedAt);
  if (snapshot.dataset !== profile.dataset || !Number.isFinite(age) || age < 0 || age > 86400000)
    throw Error('Refresh city inventory before staging');
  if (profile.dataset === austin.dataset) {
    const zones = new Map();
    for (const zone of snapshot.zones) {
      if (!zones.has(zone.SEGMENT_ID)) zones.set(zone.SEGMENT_ID,[]);
      zones.get(zone.SEGMENT_ID).push(zone);
    }
    return { fetchedAt:snapshot.fetchedAt, signs:unique(snapshot.signs,'SIGN_ASSET_ID'),
      locations:unique(snapshot.locations,'ASSET_LOCATION_ID'), zones };
  }
  return { fetchedAt:snapshot.fetchedAt, signs:unique(snapshot.signs,'COMPKEY') };
}

function unique(rows, key) {
  const index = new Map();
  for (const row of rows) {
    const id = String(row[key]);
    index.set(id,index.has(id) ? null : row);
  }
  return index;
}

function seattleRule(row, snapshot) {
  const sign = snapshot?.signs.get(row.COMPKEY);
  if (!sign || sign.CURRENT_STATUS !== 'INSVC' || sign.CUSTOM !== 'N' || sign.FIELDNOTES?.trim() ||
      !row.UNITID || !row.ELMNTKEY || !Number.isFinite(sign.x) || !Number.isFinite(sign.y) ||
      Math.hypot(sign.x - Number(row.x), sign.y - Number(row.y)) > 1) return null;
  const keys = ['UNITID','ELMNTKEY','SIGNTYPE','CATEGORY','STARTDAY','ENDDAY','STARTTIME','ENDTIME'];
  if (keys.some(key => String(sign[key]) !== row[key])) return null;
  const legend = sign.TEXT?.trim().toUpperCase().replace(/\s+/g,' ');
  const signature = [sign.SIGNTYPE,sign.STARTDAY,sign.ENDDAY,sign.STARTTIME,sign.ENDTIME].join('/');
  const base = { timezone:seattle.timezone, type:'no_parking', days:[0,1,2,3,4,5,6] };
  let rule;
  if ((signature === 'R7-NP/1/7/0/2359' && legend === 'NO PARKING ANYTIME') ||
      (signature === 'R7-NPL/1/7/0/2359' && legend === 'NO PARKING ANYTIME [LT ARROW]') ||
      (signature === 'R7-NPR/1/7/0/2359' && legend === 'NO PARKING ANYTIME [RT ARROW]')) {
    rule = { ...base, startMinutes:0, endMinutes:1440 };
  } else if (signature === 'R7-2A5A/1/7/200/500' && legend === 'NO PARKING 2-5AM') {
    rule = { ...base, startMinutes:120, endMinutes:300 };
  } else if (signature === 'R7-CLEAN4/3/3/900/1300' &&
      legend === '{RED SLASHED CIRCLE OVER P] 9A-1P FIRST WEDNESDAY OF EVERY MONTH PRIMER MIERCOLES DE CADA MES, STREET CLEANING BARRIENDO CALLES') {
    rule = { ...base, type:'street_cleaning', days:[3], weeksOfMonth:[1], startMinutes:540, endMinutes:780 };
  } else if (signature === 'R7-CLEAN/2/7/200/700' &&
      /^NO PARKING 2-7 AM SUN-TUE-THUR,? STREET CLEANING$/.test(legend)) {
    rule = { ...base, type:'street_cleaning', days:[0,2,4], startMinutes:120, endMinutes:420 };
  }
  if (!rule) return null;
  return { category:'NO_PARKING', rule, evidence:{
    layer:'SDOT_Street_Signs/1', fetchedAt:snapshot.fetchedAt, unit:sign.UNITID, legend:sign.TEXT,
  } };
}

module.exports = { inventory, seattleRule, unique };
