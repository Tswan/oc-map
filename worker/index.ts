// Cloudflare Worker for the hosted site.
// Static files (the map, data) are served straight from ./dist by Cloudflare; only /api/* reaches
// this code (see run_worker_first in wrangler.toml). /api/vehicles holds the OC Transpo key (a
// secret set in the Cloudflare dashboard, never sent to the browser) and relays the live feed with
// a 15 s cache. Same logic as the Vite dev proxy (server/feed.ts).
import { CACHE_MS, createFeed } from '../server/feed';
import type { TripVariants } from '../server/triplookup';

interface Env {
  OC_TRANSPO_KEY?: string;
  /** Cloudflare's binding to this site's own static files (wrangler.toml [assets]). */
  ASSETS: { fetch(input: Request | string | URL): Promise<Response> };
}
interface ExecutionContext {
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

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/vehicles' && request.method === 'GET') return vehicles(request, env, ctx);
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};

async function vehicles(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!env.OC_TRANSPO_KEY) return json({ error: 'OC_TRANSPO_KEY is not set for this deployment' }, 500);

  // Share one upstream request across this data centre, not just this instance (best effort:
  // the Cache API is a no-op on *.workers.dev, where each instance still caches for 15 s).
  const edge: Cache | undefined = (globalThis as any).caches?.default;
  const cacheKey = new Request(new URL('/api/vehicles', request.url).toString());
  const hit = await edge?.match(cacheKey).catch(() => undefined);
  if (hit) return hit;

  getVehicles ??= createFeed({
    bin: () => asset(env, request, '/data/trips.bin').then((r) => r.arrayBuffer()),
    variants: () => asset(env, request, '/data/trip-variants.json').then((r) => r.json() as Promise<TripVariants>),
  });
  try {
    const data = await getVehicles(env.OC_TRANSPO_KEY);
    const res = json(data, 200, Math.floor(CACHE_MS / 1000));
    if (edge) ctx.waitUntil(edge.put(cacheKey, res.clone()).catch(() => {}));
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
