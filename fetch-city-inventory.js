// Offline preparation only. Run on a public city export, never on an admin upload.
const fs = require('node:fs');
const { parse } = require('csv-parse');
const { detect } = require('./sign-profiles');
const seattle = require('./sign-profiles/seattle.json');

const streetSigns = 'ZOyb2t4B0UYuYNYH/arcgis/rest/services/SDOT_Street_Signs/FeatureServer/1';

async function query(layer, key, ids, fields, geometry = false, strings = false) {
  const results = [];
  for (let i = 0; i < ids.length; i += 120) {
    const batch = ids.slice(i,i + 120);
    if (!batch.every(id => /^\d{1,12}$/.test(id))) throw Error('Invalid inventory ID');
    const values = batch.map(id => strings ? "'" + id + "'" : id);
    const params = new URLSearchParams({
      where:key + ' IN (' + values.join(',') + ')', outFields:fields,
      returnGeometry:String(geometry), f:'json',
    });
    const response = await fetch('https://services.arcgis.com/' + layer + '/query?' + params,
      { signal:AbortSignal.timeout(30000), redirect:'error' });
    if (!response.ok) throw Error('Inventory HTTP ' + response.status);
    const data = await response.json();
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
        (geometry && data.features.length && data.spatialReference?.wkid !== 2926))
      throw Error('Incomplete or unexpected ArcGIS response');
    for (const {attributes,geometry:point} of data.features) {
      if (!batch.includes(String(attributes[key]))) throw Error('Unexpected inventory key');
      results.push(point ? {...attributes,x:point.x,y:point.y} : attributes);
    }
  }
  return results;
}

async function prepare(input, output) {
  const profile = detect(input);
  if (profile.dataset !== seattle.dataset) throw Error('Expected Seattle Parking Signs');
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
