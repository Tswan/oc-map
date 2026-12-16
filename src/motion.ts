// Bus motion along GTFS route shapes.
//
// The live feed gives a GPS fix per bus every ~30–60 s. Each fix is projected onto the trip's
// shape to get a distance along the route; speed is estimated from successive fixes; and every
// frame the bus is drawn where it most likely is now (last fix + speed × fix age), eased so it
// never jumps and never runs backwards. Trails are the stretch of route the bus just covered.

export type LngLat = [number, number];

// Local equirectangular metres; accurate to well under 1% across Ottawa.
const KX = 111320 * Math.cos((45.4 * Math.PI) / 180);
const KY = 110540;

export class Shape {
  readonly length: number;
  private readonly cum: Float64Array;

  constructor(readonly coords: LngLat[]) {
    this.cum = new Float64Array(coords.length);
    for (let i = 1; i < coords.length; i++) {
      const dx = (coords[i][0] - coords[i - 1][0]) * KX;
      const dy = (coords[i][1] - coords[i - 1][1]) * KY;
      this.cum[i] = this.cum[i - 1] + Math.hypot(dx, dy);
    }
    this.length = this.cum[coords.length - 1] ?? 0;
  }

  /** Index of the segment containing distance d. */
  private seg(d: number): number {
    let lo = 0, hi = this.cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= d) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  pointAt(d: number): { pos: LngLat; bearing: number } {
    d = Math.max(0, Math.min(this.length, d));
    const i = this.seg(d);
    const a = this.coords[i], b = this.coords[Math.min(i + 1, this.coords.length - 1)];
    const len = this.cum[i + 1] - this.cum[i] || 1;
    const k = (d - this.cum[i]) / len;
    const bearing = (Math.atan2((b[0] - a[0]) * KX, (b[1] - a[1]) * KY) * 180) / Math.PI;
    return { pos: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], bearing };
  }

  /** The route between distances d0 and d1, as a polyline. */
  slice(d0: number, d1: number): LngLat[] {
    d0 = Math.max(0, d0);
    d1 = Math.min(this.length, d1);
    if (d1 - d0 < 1) return [];
    const out: LngLat[] = [this.pointAt(d0).pos];
    for (let i = this.seg(d0) + 1; i < this.coords.length && this.cum[i] < d1; i++) out.push(this.coords[i]);
    out.push(this.pointAt(d1).pos);
    return out;
  }

  /**
   * Distance along the shape nearest to a GPS fix, plus how far off the route the fix is (m).
   * Routes that loop pass near the same point twice; `hint` (the previous distance) picks the
   * pass the bus is actually on.
   */
  project(p: LngLat, hint?: number): { d: number; off: number } {
    const px = p[0] * KX, py = p[1] * KY;
    const hits: { d: number; off: number }[] = [];
    let best = Infinity;
    for (let i = 0; i < this.coords.length - 1; i++) {
      const ax = this.coords[i][0] * KX, ay = this.coords[i][1] * KY;
      const bx = this.coords[i + 1][0] * KX, by = this.coords[i + 1][1] * KY;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
      const off = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (off < best + 30) hits.push({ d: this.cum[i] + t * Math.sqrt(l2), off });
      best = Math.min(best, off);
    }
    const near = hits.filter((h) => h.off <= best + 30);
    if (hint === undefined) return near.reduce((a, b) => (b.off < a.off ? b : a));
    return near.reduce((a, b) => (Math.abs(b.d - hint) < Math.abs(a.d - hint) ? b : a));
  }
}

const shapes = new Map<string, Promise<Shape | null>>();
export function loadShape(id: string): Promise<Shape | null> {
  if (!shapes.has(id)) {
    shapes.set(
      id,
      fetch(`/data/shapes/${encodeURIComponent(id)}.json`)
        .then((r) => (r.ok ? r.json() : null))
        .then((c: LngLat[] | null) => (c && c.length > 1 ? new Shape(c) : null))
        .catch(() => null),
    );
  }
  return shapes.get(id)!;
}

export interface Fix {
  id: string;
  shape: string;
  trip: string;
  lat: number;
  lon: number;
  bearing: number;
  ts: number; // seconds
  prev?: { lat: number; lon: number; ts: number };
}

const OFF_ROUTE_M = 80; // fixes further than this from the shape are drawn as raw GPS
const MAX_SPEED = 25; // m/s, ~90 km/h: anything faster is GPS noise
const COAST_S = 20; // past the newest fix, keep rolling at the last speed for at most this long
const EASE_S = 0.4; // smooths over corrections (new trip, coasting overshoot)
const TRAIL_S = 35; // trail covers ~this many seconds of travel
const TRAIL_MAX_M = 450;

/**
 * One bus. The map is played back slightly behind real time (see `step`'s `t`), so there are
 * almost always two fixes either side of the moment drawn, and the bus is interpolated between
 * them along its route shape: exact positions, no guessing, no backwards jumps.
 */
export class Bus {
  fix: Fix;
  shape: Shape | null = null;
  private shapeId = '';
  private hist: { ts: number; d: number }[] = []; // fixes projected onto the shape, oldest first
  private shownD = -1;
  private speed = 0; // m/s at the drawn moment
  private trailM = 0;
  private pos: LngLat; // off-route / shape-less fallback

  constructor(fix: Fix) {
    this.fix = fix;
    this.pos = [fix.lon, fix.lat];
    this.update(fix);
  }

  /** Feed the latest fix for this vehicle (repeats are ignored). */
  update(fix: Fix) {
    const repeat = this.hist.length > 0 && fix.ts === this.fix.ts && fix.shape === this.shapeId;
    this.fix = fix;
    // We only had one fix, and a later response knows the one before it: add it, so the bus
    // starts moving now rather than at the next feed update.
    if (this.shape && fix.prev && this.hist.length === 1 && fix.prev.ts < this.hist[0].ts) {
      const first = this.hist[0];
      const { d, off } = this.shape.project([fix.prev.lon, fix.prev.lat], first.d);
      if (off <= OFF_ROUTE_M && d <= first.d && first.d - d < 3000) this.hist.unshift({ ts: fix.prev.ts, d });
    }
    if (repeat) return;
    if (!fix.shape) return this.detach();
    if (fix.shape !== this.shapeId) {
      // New trip or first sighting: load the shape, then start a fresh history on it.
      this.shapeId = fix.shape;
      this.shape = null;
      this.hist = [];
      this.shownD = -1;
      loadShape(fix.shape).then((s) => {
        if (this.shapeId !== fix.shape || !s) return;
        this.shape = s;
        if (fix.prev) this.add({ ...fix.prev });
        this.add(this.fix);
      });
      return;
    }
    if (this.shape) this.add(fix);
  }

  private add(p: { lat: number; lon: number; ts: number }) {
    const s = this.shape!;
    const last = this.hist[this.hist.length - 1];
    if (last && p.ts <= last.ts) return;
    const { d, off } = s.project([p.lon, p.lat], last?.d);
    if (off > OFF_ROUTE_M) return; // ignore this fix; keep following the route
    if (last && d < last.d - 30) this.hist = []; // ran backwards along the route: start over
    this.hist.push({ ts: p.ts, d: last && d < last.d ? last.d : d });
    if (this.hist.length > 6) this.hist.shift();
  }

  private detach() {
    this.shape = null;
    this.shapeId = '';
    this.hist = [];
    this.speed = 0;
    this.trailM = 0;
  }

  /** Where the history says the bus was at time t (s), and how fast it was going. */
  private at(t: number): { d: number; v: number } {
    const h = this.hist;
    if (t <= h[0].ts) return { d: h[0].d, v: 0 };
    for (let i = 0; i < h.length - 1; i++) {
      const a = h[i], b = h[i + 1];
      if (t <= b.ts) {
        const v = Math.min(MAX_SPEED, (b.d - a.d) / (b.ts - a.ts));
        return { d: a.d + (b.d - a.d) * ((t - a.ts) / (b.ts - a.ts)), v };
      }
    }
    // Past the newest fix: coast briefly at the last known speed, then hold.
    const a = h[h.length - 2], b = h[h.length - 1];
    const v = a ? Math.min(MAX_SPEED, (b.d - a.d) / (b.ts - a.ts)) : 0;
    const coast = Math.min(COAST_S, t - b.ts);
    return { d: b.d + v * coast, v: t - b.ts < COAST_S ? v : 0 };
  }

  /** Advance by dt seconds and draw the bus as it was at time t (s). */
  step(dt: number, t: number): { pos: LngLat; bearing: number; trail: LngLat[] | null } {
    const k = 1 - Math.exp(-dt / EASE_S);
    if (!this.shape || !this.hist.length) {
      this.pos = [this.pos[0] + (this.fix.lon - this.pos[0]) * k, this.pos[1] + (this.fix.lat - this.pos[1]) * k];
      return { pos: this.pos, bearing: this.fix.bearing, trail: null };
    }
    const { d, v } = this.at(t);
    this.shownD = this.shownD < 0 ? d : this.shownD + (d - this.shownD) * k;
    this.speed += (v - this.speed) * k;
    this.trailM += (Math.min(TRAIL_MAX_M, this.speed * TRAIL_S) - this.trailM) * k * 0.25;
    const here = this.shape.pointAt(this.shownD);
    this.pos = here.pos;
    const trail = this.trailM > 15 ? this.shape.slice(this.shownD - this.trailM, this.shownD) : null;
    return { pos: here.pos, bearing: here.bearing, trail: trail && trail.length > 1 ? trail : null };
  }

  get kmh() {
    return Math.round(this.speed * 3.6);
  }
}
