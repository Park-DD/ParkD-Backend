const seattle = require('./sign-profiles/seattle.json');
const austin = require('./sign-profiles/austin.json');
const { normalize } = require('./parking-rule');

// Resolve display headers once per upload. Never apply the city grammar to
// an edited mapping or fall back to generic text after a city check fails.
function cityParser(profile, headers) {
  if (profile.dataset === seattle.dataset) {
    const matches = profile.timezone === seattle.timezone && profile.region === seattle.region &&
      profile.country === seattle.country && profile.city === seattle.city && profile.crs === seattle.crs &&
      seattle.headers.every(h => headers.includes(h)) &&
      Object.entries(seattle.columns).every(([key, name]) => profile.columns[key] === name);
    return matches ? seattlePanel : () => ({ reason:'mapping_changed' });
  }
  if (profile.dataset !== austin.dataset) return null;
  const fields = new Map(headers.map(h => [h.toLowerCase().replace(/[ -]/g, '_'), h]));
  const matches = profile.timezone === austin.timezone && profile.region === austin.region &&
    profile.city === austin.city && profile.country === austin.country &&
    austin.headers.every(key => fields.has(key)) &&
    Object.entries(austin.columns).every(([key, name]) => profile.columns[key] === fields.get(name));

  return row => {
    const get = name => row[fields.get(name)]?.trim() || '';
    if (!matches || get('asset_removal_date') || get('asset_status') !== '1' ||
        get('qc_status') !== 'QC Complete' || get('asset_category') !== 'SIGN_REGULATORY' ||
        get('asset_sub_category') !== 'Parking') return {};
    const code = get('mutcd_code');
    const text = get('sign_message').toUpperCase().replace(/\s+/g, ' ');
    const ban = /^NO PARKING(?: SYMBOL)?( AT ANY TIME| ANY ?TIME)?(?: (LEFT|RIGHT|DOUBLE) ARROW)?$/.exec(text);
    if (ban && code === 'R7-2') {
      return { category:'NO_PARKING', arrow:ban[2],
        rule:ban[1] ? normalize('NO PARKING ANYTIME', austin.timezone) : null };
    }
    const pay = /^PAY TO PARK (LEFT|RIGHT|DOUBLE) ARROW$/.exec(text);
    if (pay && code === { LEFT:'R7-22L', RIGHT:'R7-22R', DOUBLE:'R7-22' }[pay[1]])
      return { category:'METERED_PARKING', arrow:pay[1] };
    // A supplemental towing plaque alone does not identify the prohibited act.
    return {};
  };
}

// CATEGORYDESCR describes a family, not the legend. Require agreement with
// both the short category and a supported sign type before reporting it.
const families = new Map([
  ['PNP', [/^R7-(?:NP[LRWENS]?|NPLR|NPX|2A5A|WI30|CLEAN4?)$/, 'No Parking, but "standing" allowed', 'NO_PARKING']],
  ['PNS', [/^R7-STOPS$/, 'No stopping, standing or parking', 'NO_STOPPING']],
  ['PBZ', [/^R7-BUS[LR]?$/, 'Bus Zone', 'BUS_STOP']],
  ['PTIML', [/^R8-(?:15MIN|30MIN|[1-4]HR)$/, 'Short term parking, 15, 30 minute or 1-4 hours', 'TIME_LIMITED']],
]);

function minutes(value) {
  if (!/^\d{1,4}$/.test(value)) return null;
  const hour = Math.floor(Number(value) / 100);
  const minute = Number(value) % 100;
  return hour < 24 && minute < 60 ? 60 * hour + minute : null;
}

function seattlePanel(row) {
  const family = families.get(row.CATEGORY.trim());
  const code = row.SIGNTYPE.trim();
  if (!family || !family[0].test(code) || row.CATEGORYDESCR.trim() !== family[1])
    return { reason:'unsupported_or_conflicting_category' };
  if (row.CUSTOM.trim() !== 'N' || [row.CUSTOMTEXT,row.STANDARDTEXT,row.FIELDNOTES].some(v => v.trim()))
    return { reason:'check_custom_text_or_notes' };
  const category = family[2];
  const startMinutes = minutes(row.STARTTIME.trim());
  const endMinutes = minutes(row.ENDTIME.trim());
  if (startMinutes === null || endMinutes === null || startMinutes >= endMinutes)
    return { category, reason:'check_clock_range' };
  const clock = { startMinutes, endMinutes };
  // SDOT's dictionary gives 1=Sunday and 2=Monday, but calls 6 Saturday
  // and does not define 7. Do not extrapolate or treat 2359 as midnight.
  const day = row.STARTDAY.trim();
  if (day !== row.ENDDAY.trim() || !['1','2'].includes(day))
    return { category, clock, reason:'check_weekday_codes' };
  if (code !== 'R7-NPX' || endMinutes === 1439)
    return { category, clock, reason:'check_panel_limits' };
  return { category, rule:{ type:'no_parking', timezone:seattle.timezone,
    days:[Number(day)-1], ...clock } };
}

module.exports = { cityParser };
