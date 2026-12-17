// Offline preparation only. Run on a public city export, never on an admin upload.
const fs = require('node:fs');
const { parse } = require('csv-parse');
const { detect } = require('./sign-profiles');
const seattle = require('./sign-profiles/seattle.json');

const austin = require('./sign-profiles/austin.json');
const coa = '0L95CJ0VTaxqcmED/arcgis/rest/services/';
const assets = coa + 'Sign_Assets_Maint_Public_View/FeatureServer/';
const parking = coa + 'Parking_Inventory_FME_UPDATE_view/FeatureServer/0';
const streetSigns = 'ZOyb2t4B0UYuYNYH/arcgis/rest/services/SDOT_Street_Signs/FeatureServer/1';

async function query(layer, key, ids, fields, geometry = false, strings = false) {
  const results = [];
  const size = strings ? 50 : 120;
  for (let i = 0; i < ids.length; i += size) {
    const batch = ids.slice(i,i + size);
    if (!batch.every(id => /^\d{1,12}$/.test(id))) throw Error('Invalid inventory ID');
    const values = batch.map(id => strings ? "'" + id + "'" : id);
    const params = new URLSearchParams({
      where:key + ' IN (' + values.join(',') + ')', outFields:fields,
      ...(geometry === 'paths' ? {outSR:'4326'} : {}),
      returnGeometry:String(Boolean(geometry)), f:'json',
    });
    const response = await fetch('https://services.arcgis.com/' + layer + '/query?' + params,
      { signal:AbortSignal.timeout(30000), redirect:'error' });
    if (!response.ok) throw Error(layer + ' HTTP ' + response.status);
    const data = await response.json();
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
        (geometry && data.features.length && data.spatialReference?.wkid !== (geometry === 'paths' ? 4326 : 2926)))
      throw Error('Incomplete or unexpected ArcGIS response');
    for (const {attributes,geometry:point} of data.features) {
      if (!batch.includes(String(attributes[key]))) throw Error('Unexpected inventory key');
      if (geometry === 'paths') results.push({...attributes,paths:point?.paths});
      else results.push(point ? {...attributes,x:point.x,y:point.y} : attributes);
    }
  }
  return results;
}

async function austinSnapshot(input, output) {
  const ids = new Set();
  const records = fs.createReadStream(input).pipe(parse({
    columns:headers => headers.map(h => h.toLowerCase().replace(/[ -]/g,'_')),
    bom:true, skip_empty_lines:true,
  }));
  for await (const r of records) {
    if (/^R7-(?:2|22[LR]?)$/.test(r.mutcd_code)) ids.add(r.sign_asset_id.replaceAll(',',''));
  }
  const signs = await query(assets+'0','SIGN_ASSET_ID',[...ids],
    'SIGN_ASSET_ID,ASSET_LOCATION_ID,MUTCD_CODE,SIGN_MESSAGE,ASSET_STATUS,ASSET_REMOVAL_DATE,DIRECTION_FACING');
  const keys = (rows,key) => [...new Set(rows.filter(r => r[key]).map(r => String(r[key])))];
  const locations = await query(assets+'1','ASSET_LOCATION_ID',keys(signs,'ASSET_LOCATION_ID'),
    'ASSET_LOCATION_ID,SEGMENT_ID,LOCATION_STATUS,SIGN_MESSAGES_AT_LOCATION');
  const zones = await query(parking,'SEGMENT_ID',keys(locations,'SEGMENT_ID'),
    'PARKING_ZONE_ID,SEGMENT_ID,PARKING_TYPE,HOURS_OF_OPERATION,ALL_RESTRICTION_TYPES,ZONE_TYPE,DAY_HOUR_CONCATENATE,TIME_LIMIT,COMMENTS,ZONE_DESCRIPTION','paths',true);
  const snapshot = {dataset:austin.dataset, fetchedAt:new Date().toISOString(), signs, locations, zones};
  fs.writeFileSync(output,JSON.stringify(snapshot),{flag:'wx',mode:0o600});
  console.log('Austin signs, locations, zones:', signs.length, locations.length, zones.length);
}

async function prepare(input, output) {
  const profile = detect(input);
  if (profile.dataset === austin.dataset) return austinSnapshot(input,output);
  if (profile.dataset !== seattle.dataset) throw Error('Expected Seattle or Austin signs');
  const ids = new Set();
  const records = fs.createReadStream(input).pipe(parse({columns:true,bom:true,
    relax_quotes:true,relax_column_count_less:true,skip_empty_lines:true}));
  for await (const r of records) {
    if (['PNP','PNS'].includes(r.CATEGORY) && /^\d+$/.test(r.COMPKEY)) ids.add(r.COMPKEY);
  }
  const signs = await query(streetSigns,'COMPKEY',[...ids],
    'COMPKEY,UNITID,ELMNTKEY,SIGNTYPE,CATEGORY,TEXT,CURRENT_STATUS,CUSTOM,FIELDNOTES,STARTDAY,ENDDAY,STARTTIME,ENDTIME',true);
  const snapshot = {dataset:profile.dataset, fetchedAt:new Date().toISOString(), signs};
  fs.writeFileSync(output,JSON.stringify(snapshot),{flag:'wx',mode:0o600});
  console.log('Inventory records:', signs.length);
}

if (require.main === module) prepare(...process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { query };
