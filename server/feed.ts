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

export function createFeed(source: TripIndexSource) {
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
  // Last two distinct fixes per vehicle, kept across polls (for as long as this instance lives).
  const history = new Map<string, { last: Vehicle; prev?: Vehicle['prev'] }>();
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
        for (const v of vehicles) {
          const h = history.get(v.id);
          if (h && h.last.ts !== v.ts) h.prev = { lat: h.last.lat, lon: h.last.lon, ts: h.last.ts, trip: h.last.trip };
          const prev = h?.prev;
          history.set(v.id, { last: v, prev });
          if (prev && prev.trip === v.trip) v.prev = prev;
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
