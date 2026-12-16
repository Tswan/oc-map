// Live vehicle feed: fetches OC Transpo GTFS-RT, caches briefly, returns slim JSON.
// Runtime-neutral (no Node or Vite APIs): the Vite dev server and the Cloudflare Pages function
// (functions/api/vehicles.ts) both use it, each supplying how to read the trip index.
import { TripLookup, type TripVariants } from './triplookup';

const VP_URL = 'https://nextrip-public-api.azure-api.net/octranspo/gtfs-rt-vp/beta/v1/VehiclePositions?format=json';
/** One upstream request per 15 s at most, however many people have the map open. */
export const CACHE_MS = 15_000;

export interface Vehicle {
  id: string;
  route: string;
  trip: string;
  headsign: string;
  dir: number;
  shape: string; // GTFS shape_id, '' if the trip is unknown
  lat: number;
  lon: number;
  bearing: number;
  ts: number; // seconds
  /** The fix before this one, so a freshly loaded page can animate immediately. */
  prev?: { lat: number; lon: number; ts: number; trip: string };
}
export interface Snapshot {
  feedTs: number;
  fetchedAt: number;
  vehicles: Vehicle[];
}

export interface TripIndexSource {
  /** public/data/trips.bin */
  bin(): Promise<ArrayBuffer>;
  /** public/data/trip-variants.json */
  variants(): Promise<TripVariants>;
}

/** Each vehicle's last fix and the one before it, so a new page can animate straight away. */
type Fix = { lat: number; lon: number; ts: number; trip: string };
export type History = Map<string, { last: Fix; prev?: Fix }>;

/**
 * Optional shared storage for that history. Serverless hosts (Cloudflare) run many short-lived
 * instances; without this, a fresh instance knows no previous fixes and buses sit still on load
 * until the next feed update, one to two minutes later.
 */
export interface HistoryStore {
  load(): Promise<Record<string, [Fix, Fix?]> | null>;
  save(h: Record<string, [Fix, Fix?]>): Promise<void>;
}

export function createFeed(source: TripIndexSource, store?: HistoryStore) {
  let lookup: Promise<TripLookup | null> | null = null;
  const getLookup = () =>
    (lookup ??= Promise.all([source.bin(), source.variants()])
      .then(([bin, meta]) => new TripLookup(bin, meta))
      .catch((err) => {
        console.warn('[feed] trip index unavailable (run `npm run gtfs`); no headsigns or shapes', err);
        lookup = null; // try again next time
        return null;
      }));

  let cache: { at: number; data: Snapshot } | null = null;
  // Last two distinct fixes per vehicle, kept across polls (and shared via `store` if given).
  const history: History = new Map();
  let inflight: Promise<Snapshot> | null = null;

  return async function getVehicles(key: string): Promise<Snapshot> {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;
    inflight ??= (async () => {
      try {
        const [res, trips] = await Promise.all([
          fetch(VP_URL, { headers: { 'Ocp-Apim-Subscription-Key': key } }),
          getLookup(),
        ]);
        if (!res.ok) throw new Error(`VehiclePositions ${res.status}`);
        const raw: any = await res.json();
        const vehicles: Vehicle[] = [];
        for (const e of raw.Entity ?? []) {
          const v = e.Vehicle;
          if (!v?.Position?.HasLatitude) continue;
          const tripId = v.Trip?.TripId ?? '';
          const info = trips?.get(tripId);
          vehicles.push({
            id: v.Vehicle?.Id ?? e.Id,
            route: v.Trip?.RouteId ?? info?.[0] ?? '?',
            trip: tripId,
            headsign: info?.[1] ?? '',
            dir: info?.[2] ?? v.Trip?.DirectionId ?? 0,
            shape: info?.[3] ?? '',
            lat: v.Position.Latitude,
            lon: v.Position.Longitude,
            bearing: v.Position.Bearing ?? 0,
            ts: v.Timestamp,
          });
        }
        if (store) {
          // Merge what other instances saw, keeping whichever is newer per vehicle.
          const saved = await store.load().catch(() => null);
          for (const [id, [last, prev]] of Object.entries(saved ?? {})) {
            const mine = history.get(id);
            if (!mine || last.ts > mine.last.ts) history.set(id, { last, prev: prev ?? (mine && mine.last.ts < last.ts ? mine.last : undefined) });
            else if (last.ts === mine.last.ts && !mine.prev && prev) mine.prev = prev;
          }
        }
        for (const v of vehicles) {
          const h = history.get(v.id);
          const fix = { lat: v.lat, lon: v.lon, ts: v.ts, trip: v.trip };
          let prev = h?.prev;
          if (h && v.ts > h.last.ts) prev = h.last; // a newer fix: the old "last" becomes "prev"
          else if (h && v.ts < h.last.ts) continue; // an older copy of the feed; keep what we know
          history.set(v.id, { last: fix, prev });
          if (prev && prev.trip === v.trip && prev.ts < v.ts) v.prev = prev;
        }
        if (store) {
          const out: Record<string, [Fix, Fix?]> = {};
          for (const [id, h] of history) if (Date.now() / 1000 - h.last.ts < 900) out[id] = h.prev ? [h.last, h.prev] : [h.last];
          await store.save(out).catch(() => {});
        }
        const data = { feedTs: raw.Header?.Timestamp ?? 0, fetchedAt: Date.now(), vehicles };
        cache = { at: Date.now(), data };
        return data;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };
}
