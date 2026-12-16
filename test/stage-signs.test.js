const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('csv-parse/sync');
const stage = require('../stage-signs');
const columns = require('../sign-profiles/nyc.json').headers;

test('stages distinct panels at one point and reports exact duplicates across rows', async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'parkd-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const input = path.join(root,'source.csv');
  const output = path.join(root,'clean');
  const row = changes => {
    const data = {order_number:'001',record_type:'Current',sign_x_coord:'1031236',
      sign_y_coord:'188870',sign_code:'ps-9a',sign_description:'A,  B',...changes};
    return columns.map(k => JSON.stringify(data[k] || '')).join(',');
  };
  fs.writeFileSync(input,['\uFEFF'+columns.join(','),row({}),row({arrow_direction:'South'}),
    row({}),row({sign_x_coord:''}),row({sign_description:'different'})].join('\n'));
  const summary = await stage(input,output);
  assert.deepEqual(summary.excluded,{exact_duplicate:1,invalid_coordinates:1});
  assert.equal(summary.multipleDescriptions,1);
  const signs = parse(fs.readFileSync(path.join(output,'signs.csv')), {columns:true});
  assert.equal(signs.length,3);
  assert.equal(signs[0].raw_description,'A,  B');
  assert.equal(signs[0].description,'A, B');
  assert.equal(signs[0].source_id,'001');
  assert.equal(signs[1].arrow,'South');
  assert.equal(signs[0].rule_status,'unknown');
  const saved = [];
  const captured = [];
  const written = await publish(path.join(output,"signs.csv"), {
    ParkingSign: { bulkCreate(rows) {
      assert.deepEqual(captured, [...saved, ...rows]);
      saved.push(...rows);
    } },
  }, {}, async rows => captured.push(...rows));
  assert.equal(written, 3);
  assert.equal(saved.length,3);
  assert.match(saved[0].sourceId,/^csv:001:[a-f0-9]{64}$/);
  assert.equal(saved[0].signX,1031236);
  await assert.rejects(stage(input,output), /EEXIST/);
});

const { detect } = require('../sign-profiles');
const { publish } = require('../import-parking-signs');

test('drafts a mapping for unfamiliar headers and standardizes decimal commas and quoted text', async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'parkd-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const input = path.join(root,'source.csv'), output = path.join(root,'preview');
  fs.writeFileSync(input,'ID;Lat;Lon;Code;Text;Status\n007;48,85;2,35;P;"Rue; été";actif\n008;48;2;P;old;retiré\n009;2;48;P;bad;actif');
  assert.throws(() => detect(input,output),/Review/);
  const draft = JSON.parse(fs.readFileSync(output+'.mapping.json'));
  assert.equal(draft.columns.x,'Lon');
  const profile = {...draft,country:'FR',region:'IDF',city:'Paris',timezone:'Europe/Paris',dataset:'test',
    bounds:[2,48,3,49],crs:'EPSG:4326',decimal:',',filters:{Status:['actif']},reviewOnly:false,categories:{P:'NO_PARKING'}};
  const result = await stage(input,output,profile);
  assert.deepEqual(result.excluded,{filtered:1,outside_bounds:1});
  const [sign] = parse(fs.readFileSync(path.join(output,'signs.csv')), {columns:true});
  assert.equal(sign.source_id,'007');
  assert.equal(sign.longitude,'2.3500000');
  assert.equal(sign.description,'Rue; été');
  assert.equal(sign.category,'NO_PARKING');
  assert.equal(sign.legacy_source_id,'');
});

test('automatically recognizes Austin while keeping mixed assets under review', async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'parkd-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const input = path.join(root,'a.csv'), output = path.join(root,'out');
  const austin = require('../sign-profiles/austin.json');
  const row = {sign_asset_id:'01',latitude:'30.2',longitude:'-97.7',sign_message:'STOP'};
  fs.writeFileSync(input,austin.headers.join(',')+'\n'+austin.headers.map(k => row[k]).join(','));
  const profile = detect(input,output);
  assert.deepEqual(profile,austin);
  assert.equal((await stage(input,output,profile)).staged,1);
  assert.equal(profile.reviewOnly,true);
  fs.writeFileSync(input,'id,id,lat,lon\n');
  assert.throws(() => detect(input,output),/duplicate/);
});
