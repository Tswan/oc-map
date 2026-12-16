// Anonymous usage analytics (Mixpanel).
//
// Privacy, and the City of Ottawa API terms (clause 4h: don't enable personal identification of
// users): no IP addresses are stored, no user profiles, no autocapture, no session recording, and
// nothing is sent at all when the browser asks not to be tracked (Do Not Track or Global Privacy
// Control) or when running on localhost (add ?analytics to test locally).
//
// The project token is public by design: Mixpanel tokens only allow sending events.
//
// Events (the brief's names). The map has buses and trains rather than stops, so:
//   route_selected            a bus or train is clicked (desktop) or tapped (touch)
//   details_panel_viewed      its card is shown (tap, or hovered for over 0.8 s on desktop)
//   details_closed_or_dismissed
//   stop_selected             not sent: there are no stops on this map
import mixpanel from 'mixpanel-browser';
import type * as maplibregl from 'maplibre-gl';
import type { Map as MLMap } from 'maplibre-gl';

const TOKEN = 'a1fa86dd86b70659fe8c6a2ad1bf33a5';
const PAGE_VARIANT = 'engraved-v1'; // bump when the landing page changes in a way worth comparing
const HOVER_DWELL_MS = 800;

const params = new URLSearchParams(location.search);
const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const dnt = (navigator as any).globalPrivacyControl === true || navigator.doNotTrack === '1';
const enabled = !dnt && !params.has('still') && (!local || params.has('analytics'));

if (enabled) {
  mixpanel.init(TOKEN, {
    ip: false,
    persistence: 'localStorage',
    track_pageview: false,
    autocapture: false,
    record_sessions_percent: 0,
    batch_requests: true,
    skip_first_touch_marketing: true, // no profile properties from UTM tags; events only
  } as any);
}

function track(event: string, props: Record<string, unknown> = {}, beacon = false) {
  if (!enabled) return;
  if (local) console.info('[analytics]', event, props);
  mixpanel.track(event, props, beacon ? { transport: 'sendBeacon', send_immediately: true } : undefined);
}

// ---- Session state (a session is one page load) ----
const t0 = performance.now();
let loadedAt = 0;
let firstInteractionAt = 0;
let pans = 0;
let zooms = 0;
let selections = 0;
const detailsSeen = new Set<string>();

const secs = (from: number) => Math.round((performance.now() - from) / 100) / 10;
const zoomOf = (map: MLMap) => Math.round(map.getZoom() * 100) / 100;
const boundsOf = (map: MLMap) =>
  map
    .getBounds()
    .toArray()
    .flat()
    .map((n) => n.toFixed(4))
    .join(',');

function deviceType() {
  const coarse = matchMedia('(pointer: coarse)').matches;
  const w = Math.min(screen.width, screen.height);
  if (coarse && w < 600) return 'mobile';
  if (coarse) return 'tablet';
  return 'desktop';
}

function referrerSource() {
  if (!document.referrer) return 'direct';
  try {
    const host = new URL(document.referrer).hostname.replace(/^www\./, '');
    return host === location.hostname ? 'internal' : host;
  } catch {
    return 'unknown';
  }
}

// ---- 1. page_viewed ----
export function pageViewed() {
  track('page_viewed', {
    referrer: referrerSource(),
    campaign: params.get('utm_campaign') ?? undefined,
    page_variant: params.get('variant') ?? PAGE_VARIANT,
    landing_timestamp: new Date().toISOString(),
  });
}

// ---- 2. map_loaded ----
export function mapLoaded(map: MLMap, provider: string) {
  loadedAt = performance.now();
  track('map_loaded', {
    map_provider: provider,
    load_time_ms: Math.round(loadedAt - t0),
    device_type: deviceType(),
    locale: navigator.language,
  });
  watchGestures(map);
}

// ---- 3. first_map_interaction ----
function interacted(map: MLMap, type: string) {
  if (firstInteractionAt) return;
  firstInteractionAt = performance.now();
  track('first_map_interaction', {
    interaction_type: type,
    time_to_first_interaction_sec: loadedAt ? secs(loadedAt) : null,
    zoom_level: zoomOf(map),
    viewport_bounds: boundsOf(map),
  });
}

// ---- 4, 5. map_panned, map_zoomed (user gestures only; camera moves have no originalEvent) ----
function watchGestures(map: MLMap) {
  // Pan distance: how far (in screen pixels) the point that was at the centre has moved.
  let pan: { at: number; centre: maplibregl.LngLat } | null = null;
  map.on('dragstart', (e) => {
    if (e.originalEvent) pan = { at: performance.now(), centre: map.getCenter() };
  });
  map.on('dragend', (e) => {
    if (!pan || !e.originalEvent) return;
    const start = pan;
    pan = null;
    const p = map.project(start.centre);
    const c = map.getCanvas();
    interacted(map, 'pan');
    track('map_panned', {
      pan_distance_units: Math.round(Math.hypot(p.x - c.clientWidth / 2, p.y - c.clientHeight / 2)),
      pan_count_in_session: ++pans,
      duration_sec: secs(start.at),
      zoom_level: zoomOf(map),
    });
  });

  // MapLibre doesn't attach the wheel or touch event to zoomstart, so remember the latest one:
  // a zoom that starts right after it is the user's, not the camera's.
  let lastInput = { type: '', at: 0 };
  map.on('wheel', () => (lastInput = { type: 'wheel', at: performance.now() }));
  map.on('touchstart', () => (lastInput = { type: 'pinch', at: performance.now() }));
  map.on('touchmove', () => (lastInput = { type: 'pinch', at: performance.now() }));
  let zoomFrom: { z: number; method: string } | null = null;
  map.on('zoomstart', (e) => {
    const method = e.originalEvent
      ? zoomMethod(e.originalEvent)
      : performance.now() - lastInput.at < 400
        ? lastInput.type
        : null;
    zoomFrom = method ? { z: map.getZoom(), method } : null;
  });
  map.on('zoomend', () => {
    if (!zoomFrom) return;
    const { z, method } = zoomFrom;
    zoomFrom = null;
    const delta = map.getZoom() - z;
    if (Math.abs(delta) < 0.05) return;
    interacted(map, 'zoom');
    track('map_zoomed', {
      zoom_delta: Math.round(delta * 100) / 100,
      zoom_level_after: zoomOf(map),
      zoom_method: method,
      zoom_count_in_session: ++zooms,
    });
  });
}

function zoomMethod(e: Event) {
  if (e.type === 'wheel') return 'wheel';
  if (e.type.startsWith('touch') || (e as PointerEvent).pointerType === 'touch') return 'pinch';
  if (e.type === 'dblclick') return 'double_click';
  if (e.type.startsWith('key')) return 'keyboard';
  if (e.type === 'click') return 'buttons';
  return e.type;
}

// ---- 7. route_selected ----
export interface Selected {
  kind: 'bus' | 'o-train';
  route: string;
  headsign: string;
  vehicle: string;
}
const routeName = (s: Selected) => (s.kind === 'o-train' ? `O-Train Line ${s.route}` : `Route ${s.route}`) + (s.headsign ? ` → ${s.headsign}` : '');

export function routeSelected(map: MLMap, s: Selected, source: 'click' | 'tap') {
  interacted(map, 'select_route');
  selections++;
  track('route_selected', {
    route_id: s.kind === 'o-train' ? `O-${s.route}` : s.route,
    route_name: routeName(s),
    selection_source: source,
    zoom_level_at_selection: zoomOf(map),
    mode: s.kind,
    vehicle_id: s.vehicle,
  });
}

// ---- 8, 9. details_panel_viewed / details_closed_or_dismissed (the vehicle card) ----
let open: { s: Selected; method: string; at: number; viewed: boolean; timer?: ReturnType<typeof setTimeout> } | null = null;

function viewed() {
  if (!open || open.viewed) return;
  open.viewed = true;
  open.at = performance.now();
  const id = open.s.kind === 'o-train' ? `O-${open.s.route}` : open.s.route;
  detailsSeen.add(id);
  track('details_panel_viewed', {
    details_type: 'route',
    details_id: id,
    open_method: open.method,
    time_since_first_interaction_sec: firstInteractionAt ? secs(firstInteractionAt) : null,
    route_name: routeName(open.s),
    vehicle_id: open.s.vehicle,
  });
}

/** A card was shown for this vehicle. Hover cards count once they've stayed up a moment. */
export function detailsOpened(s: Selected, method: 'selection' | 'hover') {
  if (open?.s.vehicle === s.vehicle) return;
  detailsClosed('replaced');
  open = { s, method, at: performance.now(), viewed: false };
  if (method === 'hover') open.timer = setTimeout(viewed, HOVER_DWELL_MS);
  else viewed();
}

export function detailsClosed(reason: 'close button' | 'click outside' | 'mouse left' | 'follow' | 'replaced' | 'navigate away') {
  if (!open) return;
  const o = open;
  open = null;
  clearTimeout(o.timer);
  if (!o.viewed) return;
  track(
    'details_closed_or_dismissed',
    {
      details_type: 'route',
      details_id: o.s.kind === 'o-train' ? `O-${o.s.route}` : o.s.route,
      time_in_details_sec: secs(o.at),
      details_dismiss_reason: reason,
    },
    reason === 'navigate away',
  );
}

// ---- 10. session_engaged: sent once, when the page is hidden or closed, if the visit was real ----
// starter: ≥30 s and ≥3 interactions (or a card opened)
// intermediate: ≥2 min and ≥10 interactions (or ≥2 cards)
// deep: ≥5 min and ≥25 interactions (or ≥5 cards)
let engagedSent = false;
function engagement() {
  const dur = secs(t0);
  const n = pans + zooms + selections;
  const d = detailsSeen.size;
  if (dur >= 300 && (n >= 25 || d >= 5)) return 'deep';
  if (dur >= 120 && (n >= 10 || d >= 2)) return 'intermediate';
  if (dur >= 30 && (n >= 3 || d >= 1)) return 'starter';
  return null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden' || engagedSent) return;
  detailsClosed('navigate away');
  const level = engagement();
  if (!level) return;
  engagedSent = true;
  track(
    'session_engaged',
    {
      session_duration_sec: Math.round(secs(t0)),
      interaction_count: pans + zooms + selections,
      distinct_details_count: detailsSeen.size,
      engagement_level: level,
    },
    true,
  );
});
