// Cloudflare Pages function: GET /api/vehicles
// Holds the OC Transpo key (a secret set in the Cloudflare dashboard, never sent to the browser)
// and adds the CORS-free, cached access the map needs. Same logic as the Vite dev proxy.
import { CACHE_MS, createFeed } from '../../server/feed';
import type { TripVariants } from '../../server/triplookup';

interface Env {
  OC_TRANSPO_KEY?: string;
  /** Cloudflare's binding to this site's own static files. */
  ASSETS: { fetch(input: Request | string | URL): Promise<Response> };
}
interface Context {
  request: Request;
  env: Env;
  waitUntil(p: Promise<unknown>): void;
}

let getVehicles: ReturnType<typeof createFeed> | null = null;

const json = (body: unknown, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    },
  });

export async function onRequestGet({ request, env, waitUntil }: Context): Promise<Response> {
  if (!env.OC_TRANSPO_KEY) return json({ error: 'OC_TRANSPO_KEY is not set for this deployment' }, 500);

  // Share one upstream request across this data centre, not just this instance (best effort:
  // the Cache API may be unavailable, in which case each instance still caches for 15 s).
  const edge: Cache | undefined = (globalThis as any).caches?.default;
  const cacheKey = new Request(new URL('/api/vehicles#edge-cache', request.url).toString());
  const hit = await edge?.match(cacheKey).catch(() => undefined);
  if (hit) return hit;

  getVehicles ??= createFeed({
    bin: () => asset(env, request, '/data/trips.bin').then((r) => r.arrayBuffer()),
    variants: () => asset(env, request, '/data/trip-variants.json').then((r) => r.json() as Promise<TripVariants>),
  });
  try {
    const data = await getVehicles(env.OC_TRANSPO_KEY);
    const res = json(data, 200, Math.floor(CACHE_MS / 1000));
    if (edge) waitUntil(edge.put(cacheKey, res.clone()).catch(() => {}));
    return res;
  } catch (err) {
    return json({ error: String(err) }, 502);
  }
}

async function asset(env: Env, request: Request, path: string) {
  const res = await env.ASSETS.fetch(new URL(path, request.url));
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res;
}
