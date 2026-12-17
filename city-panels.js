const austin = require('./sign-profiles/austin.json');
const { normalize } = require('./parking-rule');

// Resolve display headers once per upload. Never apply the city grammar to
// an edited mapping or fall back to generic text after a city check fails.
function cityParser(profile, headers) {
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

module.exports = { cityParser };
