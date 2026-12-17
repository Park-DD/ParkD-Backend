const { timezone } = require('./sign-profiles/austin.json');

// Distance from the sign to the zone line in a local tangent plane. Proximity
// can veto an ID match but never selects the side or overrides a conflict.
function nearby(paths, lon, lat) {
  const project = ([x,y]) => [(x-lon)*111320*Math.cos(lat*Math.PI/180),(y-lat)*111320];
  return paths?.some(path => path.slice(1).some((point,i) => {
    const [x,y] = project(path[i]);
    const [u,v] = project(point);
    const dx = u-x, dy = v-y;
    const t = Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy || 1)));
    return Math.hypot(x+t*dx,y+t*dy) <= 8;
  }));
}

function assetId(value) {
  return /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value) ? value.replaceAll(',','') : null;
}

function agrees(zone, hours, days, start, end) {
  if (!zone.PARKING_ZONE_ID || zone.ZONE_TYPE !== 'Regular' || zone.COMMENTS || zone.ZONE_DESCRIPTION ||
      zone.PARKING_TYPE !== zone.ALL_RESTRICTION_TYPES || zone.HOURS_OF_OPERATION !== hours) return false;
  try {
    const bands = JSON.parse(zone.DAY_HOUR_CONCATENATE);
    return Array.isArray(bands) && bands.length === 1 && bands[0].days.join(',') === days &&
      bands[0].start_time === start && bands[0].end_time === end;
  } catch { return false; }
}

function corroborate(get, panel, snapshot) {
  if (!snapshot || panel.rule) return panel;
  const sign = snapshot.signs.get(assetId(get('sign_asset_id')));
  const locationId = assetId(get('asset_location_id'));
  const location = snapshot.locations.get(locationId);
  const hold = { ...panel, reason:'check_inventory_match' };
  if (!sign || !location || sign.ASSET_STATUS !== 1 || sign.ASSET_REMOVAL_DATE ||
      location.LOCATION_STATUS !== 1 || String(sign.ASSET_LOCATION_ID) !== locationId ||
      sign.SIGN_MESSAGE !== get('sign_message') || sign.MUTCD_CODE !== get('mutcd_code') ||
      sign.DIRECTION_FACING !== get('direction_facing') || !location.SEGMENT_ID) return hold;
  const messages = (location.SIGN_MESSAGES_AT_LOCATION || '').split(', ');
  if (messages.filter(m => m === sign.SIGN_MESSAGE).length !== 1) return hold;
  const zones = snapshot.zones.get(String(location.SEGMENT_ID)) || [];
  const matches = z => nearby(z.paths, Number(get('longitude')), Number(get('latitude')));
  const weekdays = 'mon,tue,wed,thu,fri,sat';
  let rule, candidates;
  if (panel.category === 'NO_PARKING') {
    // Require unanimous segment coverage and an unqualified sign assembly.
    if (!panel.arrow || messages.some(m => m !== sign.SIGN_MESSAGE && !/^TOW[- ]AWAY ZONE( SYMBOL)?$/.test(m)) ||
        !zones.every(z => z.PARKING_TYPE === 'No Parking' && (!z.TIME_LIMIT || z.TIME_LIMIT === 'All Day') &&
          agrees(z,'Mon-Sun: All Day',weekdays+',sun','00:00','23:59'))) return hold;
    candidates = zones;
    rule = { type:'no_parking', timezone, days:[0,1,2,3,4,5,6], startMinutes:0, endMinutes:1440 };
  } else {
    const hours = messages.filter(m => /^HOURS MON-SAT 8AM-(6PM|12MID)$/.test(m));
    if (hours.length !== 1) return hold;
    const opposite = {LEFT:'RIGHT',RIGHT:'LEFT'}[panel.arrow];
    for (const message of messages) {
      if ([sign.SIGN_MESSAGE,hours[0],'TOW AWAY ZONE SYMBOL','TOW-AWAY ZONE',
        'PAY TO PARK ATX PAYSTATION','PAY WITH THE APP PARK ATX OR PAY AT PAYSTATION'].includes(message)) continue;
      if (opposite && ['NO PARKING ','NO PARKING SYMBOL '].some(prefix => message === prefix+opposite+' ARROW')) continue;
      return hold;
    }
    const midnight = hours[0].endsWith('12MID');
    candidates = zones.filter(z => ['Paystation Zone','Mobile Pay'].includes(z.PARKING_TYPE));
    if (!candidates.every(z => agrees(z,midnight ? 'Mon-Sat: 8AM-12MID' : 'Mon-Sat: 8AM-6PM',
      weekdays,'08:00',midnight ? '00:00' : '18:00'))) return hold;
    const limit = candidates[0]?.TIME_LIMIT;
    if (candidates.some(z => z.TIME_LIMIT !== limit) || (limit && !/^[1-9] hr$/.test(limit))) return hold;
    rule = { type:'metered_parking', timezone, days:[1,2,3,4,5,6], startMinutes:480,
      endMinutes:midnight ? 1440 : 1080, ...(limit ? {limitMinutes:parseInt(limit,10)*60} : {}) };
  }
  const ids = candidates.filter(matches).map(z => z.PARKING_ZONE_ID);
  if (!ids.length) return hold;
  return { ...panel, rule:{...rule, arrow:panel.arrow}, evidence:{
    layer:'Parking_Inventory_FME_UPDATE_view/0', fetchedAt:snapshot.fetchedAt,
    locationId, segment:location.SEGMENT_ID, zones:ids, messages,
  } };
}

module.exports = { corroborate };
