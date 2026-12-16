// Builds map-ready data from OC Transpo's static GTFS export.
//   public/data/routes.geojson  one line per route + direction (most-used shape), for drawing
//   public/data/shapes/<id>.json every shape as [[lon,lat],…], loaded on demand to snap buses to the street
//   public/data/trips.bin       trip_id -> variant, a compact index the feed proxy reads (see writeTripIndex)
//   public/data/trip-variants.json  the variants: [route, headsign, direction, shape_id]
//   public/data/rail.json       O-Train timetables (the live feed has no trains), see buildRail below
// Run nightly (OC Transpo recommends refreshing between 00:00 and 02:00 ET).
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { parse } from 'csv-parse/sync';

const ZIP_URL = 'https://oct-gtfs-emasagcnfmcgeham.z01.azurefd.net/public-access/GTFSExport.zip';
const ZIP = '.cache/GTFSExport.zip';
const MAX_AGE_H = 20;

mkdirSync('.cache', { recursive: true });
mkdirSync('public/data', { recursive: true });

const fresh = existsSync(ZIP) && (Date.now() - statSync(ZIP).mtimeMs) / 36e5 < MAX_AGE_H;
if (!fresh || process.argv.includes('--force')) {
  console.log('Downloading GTFS…');
  const res = await fetch(ZIP_URL);
  if (!res.ok) throw new Error(`GTFS download failed: ${res.status}`);
  writeFileSync(ZIP, Buffer.from(await res.arrayBuffer()));
}

// `unzip` where it exists (macOS, most Linux); Python's zipfile otherwise (e.g. some CI build images).
const hasUnzip = (() => {
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const PY_UNZIP = 'import sys,zipfile,shutil; shutil.copyfileobj(zipfile.ZipFile(sys.argv[1]).open(sys.argv[2]), sys.stdout.buffer)';
const unzipArgs = (name) => (hasUnzip ? ['unzip', ['-p', ZIP, name]] : ['python3', ['-c', PY_UNZIP, ZIP, name]]);

const read = (name) =>
  parse(execFileSync(...unzipArgs(name), { maxBuffer: 1 << 30 }), {
    columns: true,
    skip_empty_lines: true,
    bom: true,
  });

// Routes: several route_ids share one short name (service variants); key by short name.
const routes = new Map();
for (const r of read('routes.txt')) {
  if (routes.has(r.route_short_name)) continue;
  routes.set(r.route_short_name, {
    name: r.route_short_name,
    long: r.route_long_name,
    color: `#${r.route_color || '6D6E70'}`,
    rail: r.route_type !== '3',
  });
}
const routeIdToName = new Map(read('routes.txt').map((r) => [r.route_id, r.route_short_name]));

// Trips: count trips per shape so each route/direction gets its most representative shape.
const trips = {};
const railTrips = new Map(); // trip_id -> { route, headsign, shape, service }
const shapeCount = new Map(); // `${route}|${dir}` -> Map(shape -> n)
for (const t of read('trips.txt')) {
  const route = routeIdToName.get(t.route_id) ?? t.route_id;
  trips[t.trip_id] = [route, t.trip_headsign, Number(t.direction_id || 0), t.shape_id];
  if (routes.get(route)?.rail) railTrips.set(t.trip_id, { route, headsign: t.trip_headsign, shape: t.shape_id, service: t.service_id });
  const key = `${route}|${t.direction_id || 0}`;
  if (!shapeCount.has(key)) shapeCount.set(key, new Map());
  const m = shapeCount.get(key);
  m.set(t.shape_id, (m.get(t.shape_id) ?? 0) + 1);
}
writeTripIndex(trips);

/**
 * The feed proxy needs each live trip's headsign and shape. As JSON that's 5 MB, too much to parse
 * inside a Cloudflare function's CPU budget, so it's stored as a binary index instead:
 *   trips.bin: Uint32 n, Uint32 hash[n] (sorted FNV-1a of trip_id), Uint16 variant[n]
 *   trip-variants.json: { variants: [[route, headsign, dir, shape], …], collisions: { trip_id: variant } }
 * Keep fnv1a in step with server/triplookup.ts.
 */
function writeTripIndex(trips) {
  const fnv1a = (str) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193);
    return h >>> 0;
  };
  const variants = [], variantIdx = new Map();
  const byHash = new Map(); // hash -> [[tripId, variant], …]
  for (const [id, info] of Object.entries(trips)) {
    const key = info.join('|');
    if (!variantIdx.has(key)) variantIdx.set(key, variants.push(info) - 1);
    const h = fnv1a(id);
    if (!byHash.has(h)) byHash.set(h, []);
    byHash.get(h).push([id, variantIdx.get(key)]);
  }
  const collisions = {};
  const rows = [];
  for (const [h, list] of byHash) {
    rows.push([h, list[0][1]]);
    if (list.length > 1) for (const [id, v] of list) collisions[id] = v; // rare; listed explicitly
  }
  rows.sort((a, b) => a[0] - b[0]);
  const n = rows.length;
  const buf = new ArrayBuffer(4 + n * 4 + n * 2);
  new Uint32Array(buf, 0, 1)[0] = n;
  const hashes = new Uint32Array(buf, 4, n), vars = new Uint16Array(buf, 4 + n * 4, n);
  rows.forEach(([h, v], i) => ((hashes[i] = h), (vars[i] = v)));
  writeFileSync('public/data/trips.bin', Buffer.from(buf));
  writeFileSync('public/data/trip-variants.json', JSON.stringify({ variants, collisions }));
  console.log(`trips: ${Object.keys(trips).length} → ${variants.length} variants, ${Object.keys(collisions).length} hash collisions, trips.bin ${(buf.byteLength / 1e3).toFixed(0)} kB`);
}

const wanted = new Map(); // shape_id -> {route, dir, trips}
for (const [key, m] of shapeCount) {
  const [route, dir] = key.split('|');
  const total = [...m.values()].reduce((a, b) => a + b, 0);
  const [best] = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
  wanted.set(best, { route, dir: Number(dir), trips: total });
}

// Shapes: load every shape (live buses can be on any of them).
const pts = new Map();
for (const s of read('shapes.txt')) {
  if (!pts.has(s.shape_id)) pts.set(s.shape_id, []);
  pts.get(s.shape_id).push([Number(s.shape_pt_sequence), Number(s.shape_pt_lon), Number(s.shape_pt_lat)]);
}

// Douglas–Peucker in rough metres (fine at Ottawa's latitude).
const KX = 111320 * Math.cos((45.4 * Math.PI) / 180), KY = 110540;
function simplify(line, tol) {
  if (line.length < 3) return line;
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack = [[0, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = [line[a][0] * KX, line[a][1] * KY];
    const [bx, by] = [line[b][0] * KX, line[b][1] * KY];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
    let max = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = line[i][0] * KX, py = line[i][1] * KY;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > max) (max = d), (idx = i);
    }
    if (max > tol) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

const r5 = (n) => Math.round(n * 1e5) / 1e5;
const lines = new Map();
for (const [id, p] of pts) lines.set(id, p.sort((a, b) => a[0] - b[0]).map(([, x, y]) => [r5(x), r5(y)]));

rmSync('public/data/shapes', { recursive: true, force: true });
mkdirSync('public/data/shapes', { recursive: true });
let shapeBytes = 0;
for (const [id, line] of lines) {
  const json = JSON.stringify(simplify(line, 2));
  shapeBytes += json.length;
  writeFileSync(`public/data/shapes/${encodeURIComponent(id)}.json`, json);
}
console.log(`shapes: ${lines.size} files, ${(shapeBytes / 1e6).toFixed(1)} MB total`);

const features = [];
for (const [shapeId, meta] of wanted) {
  const line = lines.get(shapeId) ?? [];
  if (line.length < 2) continue;
  const r = routes.get(meta.route) ?? { name: meta.route, long: '', color: '#6D6E70', rail: false };
  features.push({
    type: 'Feature',
    properties: { route: r.name, long: r.long, color: r.color, rail: r.rail, dir: meta.dir, trips: meta.trips, shape: shapeId },
    geometry: { type: 'LineString', coordinates: simplify(line, 4) },
  });
}
// Draw busiest routes last so they sit on top.
features.sort((a, b) => a.properties.trips - b.properties.trips);
writeFileSync('public/data/routes.geojson', JSON.stringify({ type: 'FeatureCollection', features }));
console.log(`routes.geojson: ${features.length} lines, ${(statSync('public/data/routes.geojson').size / 1e6).toFixed(1)} MB`);

// ---- O-Train timetables ----
// Trips sharing a shape and the same relative timings are stored once as a "pattern";
// each trip is then just [pattern, start second, service, headsign].
await buildRail();

async function buildRail() {
  const stops = new Map(); // trip_id -> [[arrS, depS, distM], …]
  const sec = (hms) => {
    const [h, m, s2] = hms.split(':').map(Number);
    return h * 3600 + m * 60 + s2;
  };
  const proc = spawn(...unzipArgs('stop_times.txt'));
  let cols = null;
  for await (const line of createInterface({ input: proc.stdout })) {
    const f = line.split(',');
    if (!cols) {
      cols = Object.fromEntries(f.map((c, i) => [c.replace(/^﻿/, ''), i]));
      continue;
    }
    const id = f[cols.trip_id];
    if (!railTrips.has(id)) continue;
    if (!stops.has(id)) stops.set(id, []);
    stops.get(id).push([Number(f[cols.stop_sequence]), sec(f[cols.arrival_time]), sec(f[cols.departure_time]), f[cols.stop_id]]);
  }

  const patterns = [], patternIdx = new Map();
  const services = [], serviceIdx = new Map();
  const headsigns = [], headsignIdx = new Map();
  const idx = (list, map, key, value = key) => {
    if (!map.has(key)) map.set(key, list.push(value) - 1);
    return map.get(key);
  };
  // OC Transpo leaves shape_dist_traveled at 0 for trains, so place each station on the track
  // ourselves: project it onto the trip's shape, never behind the previous station.
  const stopRows = read('stops.txt');
  const stopXY = new Map(stopRows.map((r) => [r.stop_id, [Number(r.stop_lon), Number(r.stop_lat)]]));
  // Station names for hover cards: the parent station's name ("LIMEBANK", not "LIMEBANK A"), title-cased.
  const rawName = new Map(stopRows.map((r) => [r.stop_id, r.stop_name]));
  const title = (n) =>
    n.toLowerCase().replace(/(^|[\s\-/(])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(' ~ ', ' / ').replace('Uottawa', 'uOttawa');
  const stationName = new Map(stopRows.map((r) => [r.stop_id, title(rawName.get(r.parent_station) ?? r.stop_name)]));
  const names = [], nameIdx = new Map();
  const cumCache = new Map();
  const along = (shapeId, stopIds) => {
    const line = lines.get(shapeId);
    if (!line) return null;
    if (!cumCache.has(shapeId)) {
      const cum = [0];
      for (let i = 1; i < line.length; i++)
        cum.push(cum[i - 1] + Math.hypot((line[i][0] - line[i - 1][0]) * KX, (line[i][1] - line[i - 1][1]) * KY));
      cumCache.set(shapeId, cum);
    }
    const cum = cumCache.get(shapeId);
    let prev = 0;
    return stopIds.map((sid) => {
      const p = stopXY.get(sid);
      if (!p) return prev;
      let best = Infinity, bestD = prev;
      for (let i = 0; i < line.length - 1; i++) {
        if (cum[i + 1] < prev - 20) continue;
        const ax = line[i][0] * KX, ay = line[i][1] * KY, bx = line[i + 1][0] * KX, by = line[i + 1][1] * KY;
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
        const k = Math.max(0, Math.min(1, ((p[0] * KX - ax) * dx + (p[1] * KY - ay) * dy) / l2));
        const off = Math.hypot(p[0] * KX - (ax + k * dx), p[1] * KY - (ay + k * dy));
        if (off < best - 1) (best = off), (bestD = cum[i] + k * Math.sqrt(l2));
      }
      return (prev = Math.max(prev, bestD));
    });
  };

  const out = [];
  let skipped = 0;
  for (const [id, t] of railTrips) {
    const st = (stops.get(id) ?? []).sort((a, b) => a[0] - b[0]);
    const dist = st.length >= 2 ? along(t.shape, st.map((x) => x[3])) : null;
    if (!dist) {
      skipped++;
      continue;
    }
    const t0 = st[0][2];
    // [arrival offset, departure offset, distance along shape in m, station name] per stop
    const p = st.map(([, a, d, sid], i) => [a - t0, d - t0, Math.round(dist[i]), idx(names, nameIdx, stationName.get(sid) ?? sid)]);
    const key = t.shape + '|' + JSON.stringify(p);
    const pi = idx(patterns, patternIdx, key, { route: t.route, shape: t.shape, stops: p });
    out.push([pi, t0, idx(services, serviceIdx, t.service), idx(headsigns, headsignIdx, t.headsign)]);
  }

  // Calendars for just the services trains use.
  const wanted = new Set(services);
  const calendar = {};
  for (const c of read('calendar.txt')) {
    if (!wanted.has(c.service_id)) continue;
    calendar[c.service_id] = {
      days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => c[d] === '1'),
      start: c.start_date,
      end: c.end_date,
      add: [],
      remove: [],
    };
  }
  for (const c of read('calendar_dates.txt')) {
    if (!wanted.has(c.service_id)) continue;
    calendar[c.service_id] ??= { days: [false, false, false, false, false, false, false], start: c.date, end: c.date, add: [], remove: [] };
    (c.exception_type === '1' ? calendar[c.service_id].add : calendar[c.service_id].remove).push(c.date);
  }

  const lineInfo = {};
  for (const r of ['1', '2', '4']) {
    const info = routes.get(r);
    if (info) lineInfo[r] = { name: info.long, color: info.color };
  }
  writeFileSync('public/data/rail.json', JSON.stringify({ lines: lineInfo, names, patterns, services, calendar, headsigns, trips: out }));
  console.log(
    `rail.json: ${out.length} trips, ${patterns.length} patterns, ${skipped} skipped, ${(statSync('public/data/rail.json').size / 1e3).toFixed(0)} kB`,
  );
}
