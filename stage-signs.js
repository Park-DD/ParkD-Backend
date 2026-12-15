const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { parse } = require('csv-parse');
const proj4 = require('proj4');
const {validate,checkHeaders} = require('./sign-profiles');
const nyc = require('./sign-profiles/nyc.json');
const clean = value => value.trim().replace(/\s+/g, ' ');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const csv = fields => fields.map(v => '"' + String(v).replaceAll('"', '""') + '"').join(',') + '\n';

async function stage(input, dir, profile = nyc, previewRows) {
  validate(profile);
  const projection = proj4(profile.crs, 'EPSG:4326');
  const [west,south,east,north] = profile.bounds;
  const scope = [profile.country,profile.region,profile.city,profile.dataset];
  let schema;
  fs.mkdirSync(dir);
  const seen = new Set(), catalog = new Map(), codes = new Map();
  const report = { rows: 0, staged: 0, excluded: {} };
  const review = fs.openSync(path.join(dir, 'excluded.csv'), 'wx');
  try {
    await pipeline(fs.createReadStream(input), parse({
      bom: true, delimiter: profile.delimiter, skip_empty_lines: true,
      columns(headers) {
        checkHeaders(headers,profile);
        schema = [...headers].sort();
        fs.writeSync(review, csv(['source_row','reason',...schema]));
        return headers;
      }
    }), async function* (records) {
      yield csv(['country','region','city','dataset','timezone','source_row','panel_fingerprint','source_id','street','from_street','to_street','side','arrow','facing','latitude','longitude','sign_code','description','raw_description','notes','category','rule_status','source_x','source_y','legacy_source_id','borough']);
      for await (const r of records) {
        const row = ++report.rows + 1;
        const raw = schema.map(k => r[k]);
        const id = hash([scope,schema.map(k => [k,r[k]])]);
        const get = k => Object.hasOwn(profile.columns,k) ? r[profile.columns[k]] : '';
        const code = clean(get('sign_code')), description = clean(get('description'));
        const coords = [get('x'),get('y')].map(v => {
          const n = profile.decimal === ',' ? v.trim().replace(',','.') : v.trim();
          return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(n) ? Number(n) : NaN;
        });
        let lon, lat;
        if (coords.every(Number.isFinite)) {
          try { [lon,lat] = projection.forward(coords); } catch { /* Quarantine invalid points. */ }
        }
        let reason;
        if (Object.entries(profile.filters || {}).some(([k,allowed]) => !allowed.includes(r[k].trim()))) reason = 'filtered';
        else if (profile.columns.source_id && !get('source_id').trim()) reason = 'missing_id';
        else if (!code && !description) reason = 'missing_sign_details';
        else if (![lon,lat].every(Number.isFinite)) reason = 'invalid_coordinates';
        else if (!(lon >= west && lon <= east && lat >= south && lat <= north)) reason = 'outside_bounds';
        else if (seen.has(id)) reason = 'exact_duplicate';
        if (reason) {
          report.excluded[reason] = (report.excluded[reason] || 0) + 1;
          fs.writeSync(review, csv([row,reason,...raw]));
          continue;
        }
        seen.add(id);
        report.staged++;
        const key = JSON.stringify([code, description]);
        if (!catalog.has(key)) {
          catalog.set(key, {code, description, count: 0});
          codes.set(code, (codes.get(code) || 0) + 1);
        }
        catalog.get(key).count++;
        const category = !profile.reviewOnly && code && Object.hasOwn(profile.categories || {},code)
          ? profile.categories[code] : 'UNKNOWN';
        if (previewRows && previewRows.length < 5) {
          previewRows.push({
            source_row: row, sign_code: code, description, category,
            street: clean(get('street')), side: clean(get('side')),
            latitude: lat.toFixed(7), longitude: lon.toFixed(7),
          });
        }
        // Preserve the existing NYC database key for the original export order.
        const legacy = profile === nyc ? 'csv:'+get('source_id').trim()+':'+hash({
          ...Object.fromEntries(nyc.headers.map(k => [k,r[k].trim()])),sign_x_coord:coords[0],sign_y_coord:coords[1]
        }) : '';
        yield csv([...scope,profile.timezone,row,id,get('source_id').trim(),
          ...['street','from_street','to_street','side','arrow','facing'].map(k => clean(get(k))),
          lat.toFixed(7),lon.toFixed(7),code,description,get('description'),get('notes'),category,'unknown',...coords,legacy,clean(r.borough || '')]);
      }
      if (!report.rows) throw Error('No sign records found');
    }, fs.createWriteStream(path.join(dir,'signs.csv'), {flags:'wx'}));
  } finally {
    fs.closeSync(review);
  }
  const variants = [...catalog.values()].sort((a,b) => b.count-a.count);
  fs.writeFileSync(path.join(dir,'catalog.csv'), csv(['sign_code','description','panel_count','descriptions_for_code']) +
    variants.map(v => csv([v.code,v.description,v.count,codes.get(v.code)])).join(''));
  report.codes = codes.size;
  report.variants = variants.length;
  report.multipleDescriptions = [...codes.values()].filter(n => n > 1).length;
  fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify(report,null,2)+'\n');
  fs.writeFileSync(path.join(dir,'profile.json'),JSON.stringify(profile,null,2)+'\n');
  return report;
}
module.exports = stage;
