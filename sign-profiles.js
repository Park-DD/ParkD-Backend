const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('csv-parse/sync');

const directory = path.join(__dirname, 'sign-profiles');
const aliases = {
  source_id: ['id','objectid','asset_id','sign_id','order_number','sign_asset_id'],
  sign_code: ['code','mutcd_code'], description: ['legend','sign_message','sign_description','text'],
  street: ['streetname','on_street'], from_street: ['from_st'], to_street: ['to_st'],
  side: ['side_of_street'], facing: ['direction_facing','facing_direction'],
  arrow: ['arrow_direction','arrow_dir'], notes: ['sign_notes'],
  x: ['longitude','lon','lng','sign_x_coord'], y: ['latitude','lat','sign_y_coord']
};
const categories = ['METERED_PARKING','TIME_LIMITED','STREET_CLEANING','NO_PARKING',
  'NO_STANDING','NO_STOPPING','COMMERCIAL','LOADING_ZONE','PERMIT_ONLY','BUS_STOP','INFORMATIONAL','UNKNOWN'];

function validate(profile) {
  const {columns, country, region, city, dataset, timezone, bounds, filters = {}, crs, delimiter, decimal} = profile;
  if (!/^[A-Z]{2}$/.test(country) || ![region,city,dataset,timezone,crs].every(v => typeof v === 'string' && v.trim()))
    throw Error('Fill in country, region, city, dataset, timezone and CRS in the mapping');
  new Intl.DateTimeFormat('en',{timeZone:timezone});
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite) ||
      bounds[0] >= bounds[2] || bounds[1] >= bounds[3] || bounds[0] < -180 || bounds[2] > 180 || bounds[1] < -90 || bounds[3] > 90)
    throw Error('Set bounds to [west,south,east,north]');
  if (![',',';','\t','|'].includes(delimiter) || !['.',','].includes(decimal)) throw Error('Invalid delimiter or decimal');
  if (!columns?.x || !columns.y || (!columns.sign_code && !columns.description) ||
      Object.keys(columns).some(k => !Object.hasOwn(aliases,k)) ||
      new Set(Object.values(columns)).size !== Object.keys(columns).length)
    throw Error('Map distinct columns for x, y and at least one of sign_code or description');
  for (const allowed of Object.values(filters))
    if (!Array.isArray(allowed) || !allowed.length) throw Error('Filters must be non-empty arrays');
  for (const value of Object.values(profile.categories || {}))
    if (!categories.includes(value)) throw Error('Unknown category: '+value);
  return profile;
}

function checkHeaders(headers, profile) {
  if (headers.some(h => !h.trim()) || new Set(headers).size !== headers.length) throw Error('Blank or duplicate CSV headers');
  const required = [...Object.values(profile.columns),...Object.keys(profile.filters || {}),...(profile.headers || [])];
  const missing = required.filter(k => !headers.includes(k));
  if (missing.length || (profile.headers && profile.headers.length !== headers.length))
    throw Error('CSV header mismatch. Check added columns and missing fields: '+[...new Set(missing)].join(', '));
}

function detect(input, output) {
  const fd = fs.openSync(input,'r');
  const bytes = Buffer.alloc(65536);
  let sample;
  try { sample = bytes.subarray(0,fs.readSync(fd,bytes)).toString('utf8'); }
  finally { fs.closeSync(fd); }
  const choices = [];
  for (const delimiter of [',',';','\t','|']) {
    try {
      const [headers] = parse(sample,{delimiter,bom:true,to:1,skip_empty_lines:true});
      if (headers?.length > 1) choices.push({headers,delimiter});
    } catch { /* Try another delimiter. */ }
  }
  const guess = choices.sort((a,b) => b.headers.length-a.headers.length)[0];
  if (!guess) throw Error('No readable UTF-8 CSV header found');
  const {headers,delimiter} = guess;
  checkHeaders(headers,{columns:{}});
  const matches = fs.readdirSync(directory).filter(f => f.endsWith('.json')).map(f =>
    JSON.parse(fs.readFileSync(path.join(directory,f),'utf8'))).filter(p =>
    p.delimiter === delimiter && p.headers?.length === headers.length && p.headers.every(h => headers.includes(h)));
  if (matches.length === 1) return matches[0];
  const columns = {};
  for (const [field,names] of Object.entries(aliases)) {
    const found = headers.filter(h => [field,...names].includes(h.trim().toLowerCase().replace(/[ -]+/g,'_')));
    if (found.length === 1) columns[field] = found[0];
  }
  const draft = {country:'',region:'',city:'',dataset:'',timezone:'',crs:'',bounds:[],
    delimiter,decimal:'.',columns,headers,filters:{},categories:{},reviewOnly:true};
  if (output === undefined) return draft;
  fs.writeFileSync(output+'.mapping.json',JSON.stringify(draft,null,2)+'\n',{flag:'wx'});
  throw Error('Unrecognized or ambiguous source. Review '+output+'.mapping.json and rerun with --profile <mapping.json>');
}
module.exports = {detect,validate,checkHeaders,fields:Object.keys(aliases)};
