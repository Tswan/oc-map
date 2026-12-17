import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MLMap, MapLayerMouseEvent } from 'maplibre-gl';
import type * as GeoJSON from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import { Veil } from './veil';
import { buildStyle, PLATES, type PlateName } from './plate';
import { Bus } from './motion';
import { bus3d, busIcon } from './busart';
import * as analytics from './analytics';
import { metresPerPixel, Timetable, train3d, trainLine, type Train } from './rail';
import { providePatterns, setupContours } from './engrave';
import { addLettering } from './lettering';
import { hideReplacedBuildings, ParliamentLayer } from './parliament';
import { Camera, framed, HOME, INTRO_START, type Tracked } from './camera';
// Load MapLibre's worker through Vite's worker pipeline; served raw, Vite injects its HMR client,
// which crashes inside a worker.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

maplibregl.setWorkerUrl(workerUrl);
analytics.pageViewed();
const CONTOURS = setupContours(maplibregl);
const style = (name: PlateName) => buildStyle(PLATES[name], name, CONTOURS);

interface Vehicle {
  id: string;
  route: string;
  trip: string;
  headsign: string;
  dir: number;
  shape: string;
  lat: number;
  lon: number;
  bearing: number;
  ts: number;
  prev?: { lat: number; lon: number; ts: number };
}
interface Snapshot {
  feedTs: number;
  fetchedAt: number;
  vehicles: Vehicle[];
}

const POLL_MS = 15_000;

let plateName: PlateName = new Date().getHours() >= 17 || new Date().getHours() < 7 ? 'night' : 'day';

// ?still: a clean, motionless frame for making the link-preview image (public/og.jpg); no intro
// flight and no buttons. See scripts/og-image.mjs.
const STILL = new URLSearchParams(location.search).has('still');
// People who ask for less motion get the finished view, with no flight.
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;
// The map starts where the intro flight begins, hidden by the loading screen, so nothing jumps.
const start = STILL || REDUCED_MOTION ? framed(HOME) : framed(INTRO_START);

const map = new maplibregl.Map({
  container: 'map',
  style: style(plateName),
  center: start.center,
  zoom: start.zoom,
  // Phones have very dense screens; rendering at up to 2× (1.5× on touch devices) keeps 3D smooth.
  pixelRatio: Math.min(window.devicePixelRatio, matchMedia('(hover: none)').matches ? 1.5 : 2),
  pitch: start.pitch,
  bearing: start.bearing,
  maxPitch: 80,
  attributionControl: {
    compact: true,
    // Required by the City of Ottawa Open Data Terms of Use; the feed itself comes with no warranty.
    customAttribution:
      'Transit data: contains information licensed under the <a href="https://ottawa.ca/en/city-hall/get-know-your-city/open-data" target="_blank" rel="noopener">Open Government Licence – City of Ottawa</a>. Positions may be delayed or incomplete. Anonymous usage statistics (Mixpanel; no IP addresses; off when your browser asks not to be tracked).',
  },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
addLettering(map);
providePatterns(map);
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

// ---- Transit layers, re-added whenever the base plate changes. ----
function addTransitLayers() {
  const p = PLATES[plateName];
  map.addSource('routes', { type: 'geojson', data: '/data/routes.geojson' });
  map.addSource('buses', { type: 'geojson', data: EMPTY });
  // lineMetrics enables line-gradient, which fades each trail from nothing to full glow.
  map.addSource('trails', { type: 'geojson', data: EMPTY, lineMetrics: true });
  map.addSource('buses-3d', { type: 'geojson', data: EMPTY });
  map.addSource('trains', { type: 'geojson', data: EMPTY });
  if (map.hasImage('bus')) map.removeImage('bus');
  map.addImage('bus', busIcon(plateName), { pixelRatio: 2 });

  const busWidth = ['interpolate', ['linear'], ['get', 'trips'], 20, 0.35, 400, 1.3] as any;
  map.addLayer({
    id: 'route-glow',
    type: 'line',
    source: 'routes',
    filter: ['!', ['get', 'rail']],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': p.routeGlow, 'line-width': ['*', busWidth, 5], 'line-blur': 5, 'line-opacity': plateName === 'night' ? 0.1 : 0.08 },
  });
  map.addLayer({
    id: 'route-line',
    type: 'line',
    source: 'routes',
    filter: ['!', ['get', 'rail']],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': p.route, 'line-width': busWidth, 'line-opacity': 0.7 },
  });
  // O-Train: double-ruled like railways on period maps (outer line in line colour, inner in paper).
  map.addLayer({
    id: 'rail-outer',
    type: 'line',
    source: 'routes',
    filter: ['get', 'rail'],
    paint: { 'line-color': ['get', 'color'], 'line-width': 5 },
  });
  map.addLayer({
    id: 'rail-inner',
    type: 'line',
    source: 'routes',
    filter: ['get', 'rail'],
    paint: { 'line-color': p.paper, 'line-width': 2, 'line-dasharray': [3, 3] },
  });
  map.addLayer({
    id: 'trail-glow',
    type: 'line',
    source: 'trails',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5, 16, 16],
      'line-blur': ['interpolate', ['linear'], ['zoom'], 10, 4, 16, 10],
      'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, 'rgba(0,0,0,0)', 1, p.busGlow],
      'line-opacity': plateName === 'night' ? 0.45 : 0.3,
    },
  });
  map.addLayer({
    id: 'trail',
    type: 'line',
    source: 'trails',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.2, 16, 3.5],
      'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, 'rgba(0,0,0,0)', 0.6, p.busGlow, 1, p.bus],
    },
  });
  // O-Trains (by timetable): a dark casing, the train in its line colour, and a pale roof line.
  const trainFade = ['interpolate', ['linear'], ['zoom'], BUS_3D_ZOOM - 0.3, 1, BUS_3D_ZOOM + 0.3, 0] as any;
  map.addLayer({
    id: 'train-casing',
    type: 'line',
    source: 'trains',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': plateName === 'night' ? '#FFB547' : '#3E3426',
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5, 14, 8, 16, 12],
      'line-opacity': trainFade,
      'line-blur': plateName === 'night' ? 2 : 0,
    },
  });
  map.addLayer({
    id: 'train',
    type: 'line',
    source: 'trains',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 14, 5.5, 16, 9], 'line-opacity': trainFade },
  });
  map.addLayer({
    id: 'train-roof',
    type: 'line',
    source: 'trains',
    paint: {
      'line-color': plateName === 'night' ? '#FFD27A' : '#F4F0E6',
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 14, 1, 16, 1.8],
      'line-dasharray': [4, 1],
      'line-opacity': trainFade,
    },
  });
  map.addLayer({
    id: 'bus-halo',
    type: 'circle',
    source: 'buses',
    paint: {
      'circle-color': p.busGlow,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 9, 16, 22],
      'circle-blur': 1,
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], BUS_3D_ZOOM - 0.3, plateName === 'night' ? 0.6 : 0.3, BUS_3D_ZOOM + 0.3, plateName === 'night' ? 0.25 : 0.1],
      'circle-pitch-alignment': 'map',
    },
  });
  // Close up, buses become small 3D vehicles on the street; the flat icon fades out.
  map.addLayer({
    id: 'bus-3d',
    type: 'fill-extrusion',
    source: 'buses-3d',
    minzoom: BUS_3D_ZOOM - 0.3,
    paint: {
      'fill-extrusion-color': ['get', 'color'],
      'fill-extrusion-base': ['get', 'b'],
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], BUS_3D_ZOOM - 0.3, 0, BUS_3D_ZOOM + 0.3, 1],
    },
  });
  map.addLayer({
    id: 'bus',
    type: 'symbol',
    source: 'buses',
    layout: {
      'icon-image': 'bus',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.35, 12, 0.45, 14, 0.75, 16, 1.1],
      'icon-rotate': ['get', 'bearing'],
      'icon-rotation-alignment': 'map',
      'icon-pitch-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-field': ['step', ['zoom'], '', 14.5, ['get', 'route']],
      'text-font': ['Noto Sans Bold'],
      'text-size': 11,
      'text-offset': [0, 2],
      'text-allow-overlap': true,
    },
    paint: {
      'icon-opacity': ['interpolate', ['linear'], ['zoom'], BUS_3D_ZOOM - 0.3, 1, BUS_3D_ZOOM + 0.3, 0],
      'text-color': p.label,
      'text-halo-color': p.labelHalo,
      'text-halo-width': 1.5,
    },
  });
}
const parliament = new ParliamentLayer();
hideReplacedBuildings(map);
map.on('style.load', () => {
  addTransitLayers();
  // Custom layers don't survive setStyle; re-add under the routes and buses.
  parliament.setPlate(plateName);
  map.addLayer(parliament, 'trail-glow');
});

// ---- Live vehicles: snapped to their route shapes, with continuous motion (see motion.ts). ----
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const BUS_3D_ZOOM = 16.6; // above this, buses are drawn in 3D
const buses = new Map<string, Bus>();
const drawn = new Map<string, Tracked>(); // where each bus was drawn this frame, for the camera
const info = new Map<string, Vehicle>();
const timetable = new Timetable();
const trainInfo = new Map<string, Train>();
let trainCount = -1;
timetable.load().catch((e) => console.warn('O-Train timetable unavailable', e));

// The map is drawn `delay` seconds behind real time, so each bus sits between two known fixes.
// OC Transpo's fixes are already ~1–1.5 min old when they arrive; the delay tracks that.
let delay = 0;
let delayTarget = 0;
let solid3dShown = false;
let feedGap = 65; // seconds between OC Transpo feed updates (measured as we go)

function render(dt: number) {
  delay = delay ? delay + Math.max(-0.2, Math.min(0.2, delayTarget - delay)) * dt * 5 : delayTarget;
  const nowS = Date.now() / 1000 - delay;
  const points: GeoJSON.Feature[] = [];
  drawn.clear();
  const trails: GeoJSON.Feature[] = [];
  const solid: GeoJSON.Feature[] = [];
  const zoom = map.getZoom();
  const show3d = zoom >= BUS_3D_ZOOM - 0.3;
  // Larger than life just after the switch to 3D, true size from about zoom 18.
  const scale = Math.min(2.5, Math.max(1, 2 ** (18 - zoom)));
  const view = show3d ? map.getBounds() : null;
  if (view) view.extend([view.getWest() - 0.003, view.getSouth() - 0.003]).extend([view.getEast() + 0.003, view.getNorth() + 0.003]);
  for (const [id, b] of buses) {
    const { pos, bearing, trail } = b.step(dt, nowS);
    const v = info.get(id)!;
    drawn.set(id, { pos, bearing, route: v.route, headsign: v.headsign });
    points.push({
      type: 'Feature',
      properties: { id, route: v.route, headsign: v.headsign, bearing, ts: v.ts, kmh: b.kmh, snapped: !!b.shape },
      geometry: { type: 'Point', coordinates: pos },
    });
    if (view && view.contains(pos)) solid.push(...bus3d(id, pos, bearing, scale, plateName));
    if (trail) trails.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: trail } });
  }
  (map.getSource('buses') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: points });
  (map.getSource('trails') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: trails });
  // O-Trains run on real time: they come from the timetable, not the delayed live feed.
  const trains = timetable.at(Date.now());
  const minLen = 26 * metresPerPixel(zoom, map.getCenter().lat); // keep short trains visible zoomed out
  const lines: GeoJSON.Feature[] = [];
  trainInfo.clear();
  for (const t of trains) {
    trainInfo.set(t.id, t);
    drawn.set(t.id, { pos: t.pos, bearing: t.bearing, route: `Line ${t.route}`, headsign: t.headsign });
    lines.push(trainLine(t, minLen));
    if (view && view.contains(t.pos)) solid.push(...train3d(t, Math.min(scale, 1.6), plateName));
  }
  (map.getSource('trains') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: lines });
  if (trains.length !== trainCount) {
    trainCount = trains.length;
    elRail.hidden = false;
    elRail.textContent = trainCount ? `O-Train: ${trainCount} trains, placed by timetable` : 'O-Train: none scheduled right now';
  }
  if (show3d || solid3dShown) (map.getSource('buses-3d') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: solid });
  solid3dShown = show3d;
}

const elCount = document.getElementById('count')!;
const elRoutes = document.getElementById('routes')!;
const elUpdated = document.getElementById('updated')!;
const elStatus = document.getElementById('status')!;
const elRail = document.getElementById('rail-note')!;
let lastFeedTs = 0;

async function poll() {
  try {
    const res = await fetch('/api/vehicles');
    if (!res.ok) throw new Error(`${res.status}`);
    const snap: Snapshot = await res.json();
    // Several server instances answer polls; one may be a little behind. Never step back in time.
    if (lastFeedTs && snap.feedTs && snap.feedTs < lastFeedTs) return;
    const seen = new Set<string>();
    for (const v of snap.vehicles) {
      seen.add(v.id);
      info.set(v.id, v);
      const b = buses.get(v.id);
      if (b) b.update(v);
      else buses.set(v.id, new Bus(v));
    }
    for (const id of buses.keys()) if (!seen.has(id)) (buses.delete(id), info.delete(id));
    // Delay = how stale a typical fix can get before a newer one reaches us: its age when the
    // feed was published, plus the gap between feed updates, plus our polling lag.
    if (lastFeedTs && snap.feedTs > lastFeedTs) feedGap = feedGap * 0.7 + Math.min(180, snap.feedTs - lastFeedTs) * 0.3;
    const ages = snap.vehicles.map((v) => snap.feedTs - v.ts).sort((a, b) => a - b);
    if (ages.length) delayTarget = ages[Math.floor(ages.length * 0.9)] + feedGap + POLL_MS / 1000;
    lastFeedTs = snap.feedTs;
    elCount.textContent = String(snap.vehicles.length);
    elRoutes.textContent = String(new Set(snap.vehicles.map((v) => v.route)).size);
    elStatus.classList.remove('error');
  } catch (err) {
    console.error('poll failed', err);
    elStatus.classList.add('error');
  }
}

function tickClock() {
  if (!lastFeedTs) return;
  const age = Math.max(0, Math.round(Date.now() / 1000 - lastFeedTs));
  elUpdated.textContent = age < 5 ? 'just now' : `${age}s ago`;
  elUpdated.title = `Feed updated ${age}s ago; map shows positions from ~${Math.round(delay)}s ago`;
}

let lastFrame = 0;
function frame(now: number) {
  if (now - lastFrame > 33) {
    const dt = lastFrame ? Math.min(5, (now - lastFrame) / 1000) : 0;
    render(dt);
    camera.tick(dt);
    lastFrame = now;
  }
  requestAnimationFrame(frame);
}

const firstPoll = poll();
setInterval(poll, POLL_MS);

// ---- Loading screen ----
// Stays up until the first map tiles and the first bus positions are in (8 s at most), then fades
// while the camera starts its flight, so the first thing seen is the city already drawn.
const veil = new Veil(document.getElementById('veil')!);
const tilesReady = new Promise<void>((resolve) => {
  const check = () => (map.loaded() && map.areTilesLoaded() ? resolve() : setTimeout(check, 100));
  map.once('load', check);
});
// On a fast connection it would only flicker, so it stays at least about a second after page start.
const shownLongEnough = new Promise((r) => setTimeout(r, Math.max(0, 1100 - performance.now())));
const loaded = Promise.race([Promise.all([tilesReady, firstPoll]), new Promise((r) => setTimeout(r, 8000))]);
Promise.all([loaded, shownLongEnough]).then(() => {
  veil.lift();
  if (!STILL && !REDUCED_MOTION) camera.intro();
});
setInterval(tickClock, 1000);
requestAnimationFrame(frame);

// ---- Camera ----
const camera = new Camera(map, (id) => drawn.get(id));
const elCaption = document.getElementById('caption')!;
const btnTour = document.getElementById('tour') as HTMLButtonElement;
const btnStop = document.getElementById('stop-follow') as HTMLButtonElement;
camera.onChange = (caption, kind) => {
  elCaption.textContent = caption ?? '';
  elCaption.parentElement!.classList.toggle('show', !!caption);
  btnStop.hidden = kind !== 'follow';
  btnTour.textContent = kind === 'tour' ? 'End tour' : 'Tour the capital';
};
btnTour.addEventListener('click', () => camera.toggleTour());
document.getElementById('overview')!.addEventListener('click', () => camera.overview());
btnStop.addEventListener('click', () => camera.stop());
map.once('load', () => analytics.mapLoaded(map, `maplibre-gl ${maplibregl.getVersion()}`));
if (STILL) document.body.classList.add('still');

// ---- Vehicle cards ----
// Mouse: hover shows the card, click follows. Touch (no hover): tap shows the card, with a Follow
// button; tapping empty map closes it. Taps get a generous hit area, since vehicles are small.
const TOUCH = matchMedia('(hover: none)').matches;
// MapLibre opens the credits on load; on a phone they'd cover the camera buttons, so start closed
// (the ⓘ button opens them).
if (window.innerWidth <= 640)
  map.once('load', () => {
    const el = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
    el?.classList.remove('maplibregl-compact-show');
    el?.removeAttribute('open');
  });
const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'bus-card', offset: 14, maxWidth: '260px' });

function busCard(p: any) {
  const age = Math.round(Date.now() / 1000 - p.ts);
  return (
    `<div class="route">${p.route}</div><div class="head">${p.headsign || '—'}</div>` +
    `<div class="meta">Vehicle ${p.id} · ${p.snapped ? `~${p.kmh} km/h` : 'off route'} · fix ${age}s old</div>`
  );
}
function trainCard(t: Train) {
  const when = t.secs < 1 ? `at ${t.next}` : `${t.next} in ${t.secs < 60 ? `${Math.round(t.secs)} s` : `${Math.round(t.secs / 60)} min`}`;
  return (
    `<div class="route" style="color:${t.color}">Line ${t.route}</div><div class="head">${t.headsign}</div>` +
    `<div class="meta">${when} · scheduled position, not live</div>`
  );
}
/** The card for a bus or train feature, or null if it's gone. */
function card(f: maplibregl.MapGeoJSONFeature): { id: string; pos: [number, number]; html: string } | null {
  const id = String(f.properties?.id);
  if (f.layer.id === 'train-casing') {
    const t = trainInfo.get(id);
    return t ? { id, pos: t.pos, html: trainCard(t) } : null;
  }
  return { id, pos: (f.geometry as GeoJSON.Point).coordinates as [number, number], html: busCard(f.properties) };
}
/** What analytics needs to know about a bus or train feature. */
function selected(f: maplibregl.MapGeoJSONFeature): analytics.Selected | null {
  const id = String(f.properties?.id);
  if (f.layer.id === 'train-casing') {
    const t = trainInfo.get(id);
    return t ? { kind: 'o-train', route: t.route, headsign: t.headsign, vehicle: id } : null;
  }
  const v = info.get(id);
  return { kind: 'bus', route: String(v?.route ?? f.properties?.route ?? ''), headsign: v?.headsign ?? '', vehicle: id };
}

function showCard(f: maplibregl.MapGeoJSONFeature, method: 'selection' | 'hover') {
  const c = card(f);
  if (!c) return;
  const s = selected(f);
  if (s) analytics.detailsOpened(s, method);
  popup
    .setLngLat(c.pos)
    .setHTML(c.html + (TOUCH ? `<button class="follow" type="button">Follow</button>` : `<div class="hint">Click to follow</div>`))
    .addTo(map);
  popup.getElement()?.querySelector('button.follow')?.addEventListener('click', () => {
    analytics.detailsClosed('follow');
    popup.remove();
    camera.follow(c.id);
  });
}

const VEHICLE_LAYERS = ['bus', 'train-casing'];
map.on('click', (e) => {
  const r = TOUCH ? 18 : 3;
  const hits = map.queryRenderedFeatures(
    [
      [e.point.x - r, e.point.y - r],
      [e.point.x + r, e.point.y + r],
    ],
    { layers: VEHICLE_LAYERS.filter((l) => map.getLayer(l)) },
  );
  if (!hits.length) {
    if (TOUCH && popup.isOpen()) {
      analytics.detailsClosed('click outside');
      popup.remove();
    }
    return;
  }
  const s = selected(hits[0]);
  if (s) analytics.routeSelected(map, s, TOUCH ? 'tap' : 'click');
  if (TOUCH) showCard(hits[0], 'selection');
  else camera.follow(String(hits[0].properties?.id));
});
if (!TOUCH) {
  for (const layer of VEHICLE_LAYERS) {
    map.on('mousemove', layer, (e: MapLayerMouseEvent) => {
      const f = e.features?.[0];
      if (!f) return;
      map.getCanvas().style.cursor = 'pointer';
      showCard(f, 'hover');
    });
    map.on('mouseleave', layer, () => {
      map.getCanvas().style.cursor = '';
      analytics.detailsClosed('mouse left');
      popup.remove();
    });
  }
}

// ---- Panel folding (phones): the ▴ button hides the stats to free up the map; remembered. ----
const cartouche = document.querySelector('.cartouche') as HTMLElement;
const fold = document.getElementById('fold') as HTMLButtonElement;
function setFolded(folded: boolean) {
  cartouche.classList.toggle('folded', folded);
  fold.textContent = folded ? '▾' : '▴';
  fold.setAttribute('aria-expanded', String(!folded));
  fold.setAttribute('aria-label', folded ? 'Show details' : 'Hide details');
}
setFolded(localStorage.getItem('oc-map:folded') === '1');
fold.addEventListener('click', () => {
  const folded = !cartouche.classList.contains('folded');
  localStorage.setItem('oc-map:folded', folded ? '1' : '0');
  setFolded(folded);
});

// ---- Plate toggle ----
const btn = document.getElementById('plate') as HTMLButtonElement;
function syncPlate() {
  document.body.dataset.plate = plateName;
  // "plate" is dropped on phones to keep the button small (see styles.css).
  btn.innerHTML = `${plateName === 'day' ? 'Night' : 'Day'}<span class="long"> plate</span>`;
}
btn.addEventListener('click', () => {
  plateName = plateName === 'day' ? 'night' : 'day';
  syncPlate();
  map.setStyle(style(plateName), { diff: false });
});
syncPlate();

declare global {
  interface Window {
    ocmap: MLMap;
    occam: Camera;
  }
}
window.ocmap = map;
window.occam = camera;
