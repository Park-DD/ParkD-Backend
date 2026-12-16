const fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { parse } = require('csv-parse/sync');
const timezone = require('tz-lookup');

// 2025 US Census National Places Gazetteer. Internal points are estimates,
// not municipal boundaries. Always show the inferred place for review.
let places;

function directory() {
  if (!places) {
    const data = gunzipSync(fs.readFileSync(require.resolve('./us-places.txt.gz')));
    places = data.toString().trim().split('\n').slice(1).map(line => {
      const [region, id,,, name,,, area,,,, lat, lon] = line.split('|');
      const city = name.replace(/ (CDP|city|town|village|borough|municipality|urban county|consolidated government)( \(balance\))?$/, '');
      // San Francisco's Census point includes the Farallon Islands, far offshore.
      if (id === '0667000') return {region,id,city,lat:37.76,lon:-122.44,radius:7};
      return { region, id, city, lat: +lat, lon: +lon, radius: Math.sqrt(+area / Math.PI) / 1000 };
    });
  }
  return places;
}

// Fill the draft in place only when one place stands out. An early return leaves city
// selection to the administrator. Staging still checks every row against the chosen bounds.
function inferCity(input, draft) {
  const { columns, delimiter, headers } = draft;
  if (!columns.x || !columns.y) return;
  const buffer = Buffer.alloc(512 * 1024);
  const fd = fs.openSync(input, 'r');
  let sample;
  try { sample = buffer.subarray(0, fs.readSync(fd, buffer)).toString(); }
  finally { fs.closeSync(fd); }
  const rows = [];
  // Ignore an incomplete final record when the sample ends inside a quoted field.
  try {
    parse(sample, { delimiter, columns: true, bom: true, skip_empty_lines: true, to: 500,
      on_record: row => { rows.push(row); return null; } });
  } catch { /* Full validation happens in staging. */ }
  const field = pattern => headers.find(h => pattern.test(h.trim()));
  const cityKey = field(/^(city|municipality|city[ _]?name|town)$/i);
  const stateKey = field(/^(state|state[ _]?(code|abbr)|region)$/i);
  const values = key => new Set(rows.map(r => r[key]?.trim().toLowerCase()).filter(Boolean));
  const cities = values(cityKey), states = values(stateKey);
  if (cities.size > 1 || states.size > 1) return;
  const [city] = cities, [state] = states;
  const points = [];
  for (const row of rows) {
    const raw = [row[columns.x], row[columns.y]];
    if (!raw.every(v => v?.trim())) continue;
    if (raw.every(v => /^-?\d+,\d+$/.test(v.trim()))) draft.decimal = ',';
    const [x,y] = raw.map(v => Number(v.replace(',', '.')));
    if (Number.isFinite(x) && Number.isFinite(y) && (x || y)) points.push([x,y]);
  }
  if (!points.length) return;
  const median = i => points.map(p => p[i]).sort((a,b) => a-b)[Math.floor(points.length / 2)];
  const lon = median(0), lat = median(1);
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return;
  const scale = 111 * Math.cos(lat * Math.PI / 180);
  const distance = (x,y) => Math.hypot((x-lon)*scale, (y-lat)*111);
  // Scale the distance by place size so a large city can compete with a nearby suburb.
  // The score ranks candidates and has no interpretation as a probability.
  const matches = [];
  for (const p of directory()) {
    if (Math.abs(p.lat-lat) > 1 || (state?.length === 2 && p.region.toLowerCase() !== state)) continue;
    if (city && p.city.toLowerCase() !== city) continue;
    const d = distance(p.lon,p.lat);
    if (d > Math.min(65, Math.max(3, p.radius * 1.8))) continue;
    matches.push({ p, score: d / Math.max(1, Math.sqrt(p.radius)) });
  }
  matches.sort((a,b) => a.score-b.score);
  if (!matches.length || (matches[1] && matches[1].score < matches[0].score * 1.2)) return;
  const { p } = matches[0];
  const km = Math.min(100, Math.max(8, p.radius * 2.5));
  if (points.some(([x,y]) => distance(x,y) > 2 * km)) return;
  const dx = km / scale, dy = km / 111;
  Object.assign(draft, {
    country:'US', region:p.region, city:p.city, dataset:'us-' + p.id + '-parking-signs',
    timezone:timezone(lat,lon), crs:'EPSG:4326',
    bounds:[p.lon-dx,p.lat-dy,p.lon+dx,p.lat+dy].map(v => +v.toFixed(6)),
  });
}

module.exports = inferCity;
