// O-Trains, placed by the published timetable.
// OC Transpo's live feed carries no trains, so these are where each train is *scheduled* to be:
// delays, short-turns and shutdowns don't show. public/data/rail.json comes from build-gtfs.mjs.
import type * as GeoJSON from 'geojson';
import { loadShape, type LngLat, type Shape } from './motion';
import type { PlateName } from './plate';

type Stop = [arr: number, dep: number, dist: number, name: number];
interface RailData {
  lines: Record<string, { name: string; color: string }>;
  names: string[];
  patterns: { route: string; shape: string; stops: Stop[] }[];
  services: string[];
  calendar: Record<string, { days: boolean[]; start: string; end: string; add: string[]; remove: string[] }>;
  headsigns: string[];
  trips: [pattern: number, start: number, service: number, headsign: number][];
}

export interface Train {
  id: string;
  route: string;
  color: string;
  headsign: string;
  pos: LngLat;
  bearing: number;
  /** Where the front of the train is along its shape (m). */
  d: number;
  shape: Shape;
  length: number;
  /** Next station and seconds until it's reached, or the station it's stopped at (secs 0). */
  next: string;
  secs: number;
}

// Line 1: two coupled Alstom Citadis Spirit cars (~98 m). Lines 2 and 4: Stadler FLIRT (~81 m).
const LENGTH: Record<string, number> = { '1': 98, '2': 81, '4': 81 };
const CARS: Record<string, number> = { '1': 5, '2': 4, '4': 4 };
const MIN_DWELL = 25; // s; the timetable often gives arrival = departure

const KX = 111320 * Math.cos((45.4 * Math.PI) / 180), KY = 110540;

/** Today's date and seconds since midnight in Ottawa, whatever the viewer's time zone. */
function ottawaNow(ms: number) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Toronto',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return {
    ymd: `${parts.year}${parts.month}${parts.day}`,
    secs: +parts.hour * 3600 + +parts.minute * 60 + +parts.second + (ms % 1000) / 1000,
  };
}
function prevDay(ymd: string) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) - 1));
  return d.toISOString().slice(0, 10).replaceAll('-', '');
}
function weekday(ymd: string) {
  // calendar.txt order: Monday first
  return (new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8))).getUTCDay() + 6) % 7;
}

const smooth = (x: number) => x * x * (3 - 2 * x); // gentle acceleration and braking

export class Timetable {
  private data: RailData | null = null;
  private shapes = new Map<string, Shape>();
  private byDay = new Map<string, number[]>(); // service date -> trip indexes running that day

  async load() {
    const res = await fetch('/data/rail.json');
    this.data = await res.json();
    const ids = [...new Set(this.data!.patterns.map((p) => p.shape))];
    await Promise.all(ids.map(async (id) => {
      const s = await loadShape(id);
      if (s) this.shapes.set(id, s);
    }));
  }

  private tripsOn(ymd: string) {
    let list = this.byDay.get(ymd);
    if (list) return list;
    const D = this.data!;
    const wd = weekday(ymd);
    const active = D.services.map((sid) => {
      const c = D.calendar[sid];
      if (!c) return false;
      if (c.remove.includes(ymd)) return false;
      if (c.add.includes(ymd)) return true;
      return c.days[wd] && ymd >= c.start && ymd <= c.end;
    });
    list = D.trips.flatMap((t, i) => (active[t[2]] ? [i] : []));
    this.byDay.set(ymd, list);
    return list;
  }

  /** Every train that should be on the line at `ms` (epoch milliseconds). */
  at(ms: number): Train[] {
    const D = this.data;
    if (!D) return [];
    const { ymd, secs } = ottawaNow(ms);
    const out: Train[] = [];
    // Trips after midnight belong to yesterday's service day, with times past 24:00:00.
    for (const [day, t] of [[ymd, secs], [prevDay(ymd), secs + 86400]] as const) {
      for (const i of this.tripsOn(day)) {
        const [pi, start, , hi] = D.trips[i];
        const pat = D.patterns[pi];
        const st = pat.stops;
        const rel = t - start;
        if (rel < 0 || rel > st[st.length - 1][0]) continue;
        const shape = this.shapes.get(pat.shape);
        if (!shape) continue;
        const where = place(st, rel);
        const { pos, bearing } = shape.pointAt(where.d);
        out.push({
          id: `train:${day}:${i}`,
          route: pat.route,
          color: D.lines[pat.route]?.color ? `#${D.lines[pat.route].color.replace('#', '')}` : '#D30F1D',
          headsign: D.headsigns[hi],
          pos,
          bearing,
          d: where.d,
          shape,
          length: LENGTH[pat.route] ?? 80,
          next: D.names[st[where.stop][3]],
          secs: where.secs,
        });
      }
    }
    return out;
  }
}

/** Distance along the shape `rel` seconds into a trip, and the next (or current) station. */
function place(st: Stop[], rel: number) {
  for (let i = 0; i < st.length - 1; i++) {
    const [arr, dep, d0] = st[i];
    const [arr1, , d1] = st[i + 1];
    // When the timetable gives no dwell, borrow a little from the runs either side.
    const run = arr1 - dep;
    const pad = arr === dep ? Math.min(MIN_DWELL / 2, run * 0.15) : 0;
    const pad1 = st[i + 1][0] === st[i + 1][1] ? Math.min(MIN_DWELL / 2, run * 0.15) : 0;
    const leave = dep + pad, reach = arr1 - pad1;
    if (rel < leave) return { d: d0, stop: i, secs: 0 };
    if (rel < reach) {
      const k = smooth((rel - leave) / Math.max(1, reach - leave));
      return { d: d0 + (d1 - d0) * k, stop: i + 1, secs: reach - rel };
    }
  }
  const last = st.length - 1;
  return { d: st[last][2], stop: last, secs: 0 };
}

/** Metres covered by one screen pixel at this zoom (MapLibre's 512 px tiles). */
export function metresPerPixel(zoom: number, lat: number) {
  return (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
}

/** The train drawn as a line along the track, from its tail to its front. */
export function trainLine(t: Train, minLength: number): GeoJSON.Feature {
  const len = Math.max(t.length, minLength);
  return {
    type: 'Feature',
    properties: { id: t.id, route: t.route, color: t.color },
    geometry: { type: 'LineString', coordinates: t.shape.slice(Math.max(0, t.d - len), Math.max(t.d, 1)) },
  };
}

const GLASS: Record<PlateName, string> = { day: '#26303B', night: '#FFD27A' };
const ROOF: Record<PlateName, string> = { day: '#E9E4D8', night: '#CFC8B8' };

/** Close up: the train as a row of 3D cars following the curve of the track. */
export function train3d(t: Train, scale: number, plate: PlateName): GeoJSON.Feature[] {
  const n = CARS[t.route] ?? 4;
  const gap = 0.8;
  const car = (t.length - gap * (n - 1)) / n;
  const hw = (2.65 * scale) / 2;
  const out: GeoJSON.Feature[] = [];
  for (let k = 0; k < n; k++) {
    const front = t.d - k * (car + gap);
    const back = front - car;
    if (front <= 0) break;
    const a = t.shape.pointAt(Math.max(0, back)).pos;
    const b = t.shape.pointAt(front).pos;
    const dx = (b[0] - a[0]) * KX, dy = (b[1] - a[1]) * KY;
    const L = Math.hypot(dx, dy) || 1;
    const rx = (dy / L) * hw, ry = (-dx / L) * hw; // to the right, in metres
    const ring: LngLat[] = [
      [a[0] + rx / KX, a[1] + ry / KY],
      [b[0] + rx / KX, b[1] + ry / KY],
      [b[0] - rx / KX, b[1] - ry / KY],
      [a[0] - rx / KX, a[1] - ry / KY],
    ];
    ring.push(ring[0]);
    const part = (lo: number, hi: number, color: string): GeoJSON.Feature => ({
      type: 'Feature',
      properties: { id: t.id, b: lo * scale, h: hi * scale, color },
      geometry: { type: 'Polygon', coordinates: [ring] },
    });
    out.push(part(0.4, 1.5, t.color), part(1.5, 2.8, GLASS[plate]), part(2.8, 3.6, t.color), part(3.6, 3.75, ROOF[plate]));
  }
  return out;
}
