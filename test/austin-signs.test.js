const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('csv-parse/sync');
const { detect } = require('../sign-profiles');
const austin = require('../sign-profiles/austin.json');
const stage = require('../stage-signs');

for (const labels of [false,true]) test('Austin matches code and message, display headers=' + labels, async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'austin-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const input = path.join(root,'in.csv');
  const fields = austin.headers;
  const headers = labels ? fields.map(k => k.replaceAll('_',' ').toUpperCase()) : fields;
  const rows = [{}, {sign_message:'NO PARKING AT ANY TIME'},
    {mutcd_code:'R7-22R',sign_message:'PAY TO PARK RIGHT ARROW'},
    {mutcd_code:'R7-201P',sign_message:'TOW-AWAY ZONE'}, {asset_status:'0'},
    {qc_status:'Pending'}, {sign_message:'NO PARKING AT ANY TIME EXCEPT PERMITS'},
    {mutcd_code:'R7-22R',sign_message:'PAY TO PARK LEFT ARROW'}, {asset_removal_date:'20250501'}];
  fs.writeFileSync(input,[headers.join(','), ...rows.map((extra,i) => {
    const row = { sign_asset_id:String(i), longitude:'-97.7', latitude:'30.2', asset_status:'1',
      asset_category:'SIGN_REGULATORY', asset_sub_category:'Parking', qc_status:'QC Complete',
      mutcd_code:'R7-2', sign_message:'NO PARKING SYMBOL LEFT ARROW', direction_facing:'E', ...extra };
    return fields.map(k => row[k]).join(',');
  })].join('\n'));
  const profile = detect(input);
  const report = await stage(input,path.join(root,'out'),profile,[],new Set());
  assert.equal(report.classifiedOnly,2);
  assert.equal(report.unresolved,7);
  assert.equal(report.excluded.filtered,1);
  const records = parse(fs.readFileSync(path.join(root,'out','signs.csv')),{columns:true});
  assert.deepEqual(records.map(r => r.category),['NO_PARKING','NO_PARKING','METERED_PARKING',...Array(5).fill('UNKNOWN')]);
  assert.equal(records[0].arrow,'LEFT');
  assert.equal(records[0].facing,'E');
  assert.equal(JSON.parse(records[1].rule).timezone,'America/Chicago');
  assert.ok(records.every((r,i) => i === 1 || r.rule === 'null'));
});
