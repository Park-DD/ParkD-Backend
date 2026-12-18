const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { parse } = require('csv-parse');
const proj4 = require('proj4');
// Seattle SDOT exports Washington North coordinates in US survey feet.
proj4.defs('EPSG:2926', '+proj=lcc +lat_0=47 +lon_0=-120.833333333333 +lat_1=48.7333333333333 +lat_2=47.5 +x_0=500000.0001016 +y_0=0 +ellps=GRS80 +towgs84=-0.991,1.9072,0.5129,-1.25033e-07,-4.6785e-08,-5.6529e-08,0 +units=us-ft +no_defs');
const {validate,checkHeaders} = require('./sign-profiles');
const { cityParser } = require('./city-panels');
const { normalize } = require('./parking-rule');
const nyc = require('./sign-profiles/nyc.json');
const clean = value => value.trim().replace(/\s+/g, ' ');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const csv = fields => fields.map(v => '"' + String(v).replaceAll('"', '""') + '"').join(',') + '\n';

function parkingPanel(row, code, description) {
  const text = [description, row.sign_category, row['Asset Sub Category'], row.asset_sub_category].join(' ');
  return /^R[78](?:-|$)/i.test(code) ||
    /\b(parking|park only|n?prk|standing|stopping|tow[ -]?away|loading|unloading|street (?:cleaning|sweeping)|permit only|metered|bus (?:stop|zone)|load zone|load\/unload)\b/i.test(text);
}

// Write normalized signs and excluded rows separately. The optional repeatedIds set is
// both the switch for additional US publication checks and an output consumed by publish().
async function stage(input, dir, profile = nyc, previewRows, repeatedIds, reviewRows, limits = {}) {
  const budget = limits.outputBytes ?? 1024 * 1024 * 1024;
  let bytes = 0;
  const exceeded = () => { throw Object.assign(Error('Preview quota exceeded'),{code:'PREVIEW_LIMIT'}); };
  const account = value => {
    bytes += Buffer.byteLength(value);
    if (bytes > budget) exceeded();
    return value;
  };
  const lineCSV = fields => account(csv(fields));
  const snapshot = require('./city-inventory').inventory(profile);
  const publishingUS = !!repeatedIds;
  const seattle = require('./sign-profiles/seattle.json');
  const sdot = profile.dataset === seattle.dataset && profile.headers?.length === seattle.headers.length &&
    seattle.headers.every(header => profile.headers.includes(header));
  const sourceIds = new Set();
  validate(profile);
  let projection;
  try { projection = proj4(profile.crs, 'EPSG:4326'); }
  catch { throw Object.assign(new Error('Unsupported coordinate system'), { code: 'INVALID_CRS' }); }
  const [west,south,east,north] = profile.bounds;
  const scope = [profile.country,profile.region,profile.city,profile.dataset];
  let schema, parsePanel;
  fs.mkdirSync(dir);
  const seen = new Set(), catalog = new Map(), codes = new Map();
  const report = { rows: 0, staged: 0, unresolved: 0, classifiedOnly: 0, excluded: {} };
  const review = fs.openSync(path.join(dir, 'excluded.csv'), 'wx');
  try {
    await pipeline(fs.createReadStream(input), parse({
      max_record_size: limits.record ?? 65536,
      bom: true, delimiter: profile.delimiter, skip_empty_lines: true,
      // ArcGIS drops trailing coordinates entirely for missing geometries.
      relax_column_count_less: sdot,
      // SDOT includes literal quotes inside unquoted location descriptions.
      relax_quotes: sdot,
      columns(headers) {
        if (headers.length > 256) exceeded();
        checkHeaders(headers,profile);
        parsePanel = cityParser(profile, headers, snapshot);
        schema = [...headers].sort();
        fs.writeSync(review, lineCSV(['source_row','reason',...schema]));
        return headers;
      }
    }), async function* (records) {
      yield lineCSV(['country','region','city','dataset','timezone','source_row','panel_fingerprint','source_id','street','from_street','to_street','side','arrow','facing','latitude','longitude','sign_code','description','raw_description','notes','category','rule_status','rule','source_schedule','source_x','source_y','legacy_source_id','borough']);
      for await (const r of records) {
        const row = ++report.rows + 1;
        if (report.rows > (limits.rows ?? 1000000) ||
            Object.values(r).some(value => value.length > (limits.field ?? 16384))) exceeded();
        const incomplete = schema.some(k => !Object.hasOwn(r,k));
        if (incomplete) {
          report.excluded.incomplete_row = (report.excluded.incomplete_row || 0) + 1;
          fs.writeSync(review, lineCSV([row,'incomplete_row',...schema.map(k => r[k] ?? '')]));
          continue;
        }
        const raw = schema.map(k => r[k]);
        // Sort by header name before hashing to preserve row identity across column reordering.
        // Include unmapped fields because two panels can differ only in a source-specific column.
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
        else if (publishingUS && profile.parkingSignsOnly !== false && !parkingPanel(r,code,description))
          reason = 'not_recognized_as_parking';
        else if (publishingUS && (get('street').length > 255 || get('side').length > 8 ||
          get('from_street').length > 255 || get('to_street').length > 255 || code.length > 255)) reason = 'field_too_long';
        else if (seen.has(id)) reason = 'exact_duplicate';
        if (reason) {
          report.excluded[reason] = (report.excluded[reason] || 0) + 1;
          fs.writeSync(review, lineCSV([row,reason,...raw]));
          continue;
        }
        if (publishingUS) {
          const sourceId = get('source_id').trim();
          if (sourceIds.has(sourceId)) repeatedIds.add(sourceId);
          sourceIds.add(sourceId);
        }
        seen.add(id);
        report.staged++;
        const key = JSON.stringify([code, description]);
        if (!catalog.has(key)) {
          catalog.set(key, {code, description, count: 0});
          codes.set(code, (codes.get(code) || 0) + 1);
        }
        catalog.get(key).count++;
        const panel = parsePanel?.(r);
        const category = panel ? panel.category || 'UNKNOWN' : !profile.reviewOnly && code && Object.hasOwn(profile.categories || {},code)
          ? profile.categories[code] : 'UNKNOWN';
        const rule = panel ? panel.rule || null : normalize(description, profile.timezone, profile.dataset);
        if (panel?.category && !rule) report.classifiedOnly++;
        const sourceSchedule = sdot ? {
          evidence:panel?.evidence, reason:panel?.reason, clock:panel?.clock,
          startDay:r.STARTDAY, endDay:r.ENDDAY, startTime:r.STARTTIME, endTime:r.ENDTIME,
        } : panel?.evidence || panel?.reason ? { evidence:panel.evidence, reason:panel.reason } : null;
        if (!rule) {
          report.unresolved++;
          if (reviewRows && reviewRows.length < 10) {
            reviewRows.push({ source_row: row, description, sign_code: code, category, fingerprint: id, sourceSchedule });
          }
        }
        if (previewRows && previewRows.length < 5) {
          previewRows.push({
            source_row: row, sign_code: code, description, category, rule, sourceSchedule,
            street: clean(get('street')), side: clean(get('side')),
            latitude: lat.toFixed(7), longitude: lon.toFixed(7),
          });
        }
        // Preserve the existing NYC database key for the original export order.
        const legacy = profile === nyc ? 'csv:'+get('source_id').trim()+':'+hash({
          ...Object.fromEntries(nyc.headers.map(k => [k,r[k].trim()])),sign_x_coord:coords[0],sign_y_coord:coords[1]
        }) : '';
        yield lineCSV([...scope,profile.timezone,row,id,get('source_id').trim(),
          ...['street','from_street','to_street','side'].map(k => clean(get(k))),panel?.arrow || clean(get('arrow')),clean(get('facing')),
          lat.toFixed(7),lon.toFixed(7),code,description,get('description'),get('notes'),category,rule ? 'parsed' : 'unknown',JSON.stringify(rule),JSON.stringify(sourceSchedule),...coords,legacy,clean(r.borough || '')]);
      }
      if (!report.rows) throw Error('No sign records found');
    }, fs.createWriteStream(path.join(dir,'signs.csv'), {flags:'wx'}));
  } finally {
    fs.closeSync(review);
  }
  const variants = [...catalog.values()].sort((a,b) => b.count-a.count);
  fs.writeFileSync(path.join(dir,'catalog.csv'), lineCSV(['sign_code','description','panel_count','descriptions_for_code']) +
    variants.map(v => lineCSV([v.code,v.description,v.count,codes.get(v.code)])).join(''));
  report.codes = codes.size;
  report.variants = variants.length;
  report.multipleDescriptions = [...codes.values()].filter(n => n > 1).length;
  fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify(report,null,2)+'\n');
  fs.writeFileSync(path.join(dir,'profile.json'),JSON.stringify(profile,null,2)+'\n');
  return report;
}

module.exports = stage;
