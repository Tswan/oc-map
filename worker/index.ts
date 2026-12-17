// Cloudflare Worker for the hosted site.
// Static files (the map, data) are served straight from ./dist by Cloudflare; only /api/* reaches
// this code (see run_worker_first in wrangler.toml). /api/vehicles holds the OC Transpo key (a
// secret set in the Cloudflare dashboard, never sent to the browser) and relays the live feed with
// a 15 s cache. Same logic as the Vite dev proxy (server/feed.ts).
//
// A cron trigger (every 2 minutes, wrangler.toml) also reads the feed on its own and saves each
// bus's last two positions to Workers KV. Every data centre reads that, so even the first visitor
// after a quiet spell gets two positions per bus and sees them moving straight away.
import { CACHE_MS, createFeed, type HistoryStore } from '../server/feed';
import type { TripVariants } from '../server/triplookup';

interface Env {
  OC_TRANSPO_KEY?: string;
  /** Cloudflare's binding to this site's own static files (wrangler.toml [assets]). */
  ASSETS: { fetch(input: Request | string | URL): Promise<Response> };
  /** Workers KV namespace holding the bus history (wrangler.toml [[kv_namespaces]]). */
  HISTORY?: KV;
}
interface KV {
  get(key: string, options: { type: 'json'; cacheTtl?: number }): Promise<unknown>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}
interface ExecutionContext {
  waitUntil(p: Promise<unknown>): void;
}

let getVehicles: ReturnType<typeof createFeed> | null = null;
let cronVehicles: ReturnType<typeof createFeed> | null = null;
const HISTORY_KEY = 'history';
/** Site origin for reading the static trip index from the cron, which has no request. */
const ORIGIN = 'https://oc-map.internal';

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

  /** Cron: refresh the shared bus history, whether or not anyone has the map open. */
  async scheduled(_event: unknown, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!env.OC_TRANSPO_KEY || !env.HISTORY) return;
    cronVehicles ??= createFeed(tripIndex(env, ORIGIN), historyStore(env.HISTORY, true));
    ctx.waitUntil(cronVehicles(env.OC_TRANSPO_KEY).then(() => undefined));
  },
};

async function vehicles(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!env.OC_TRANSPO_KEY) return json({ error: 'OC_TRANSPO_KEY is not set for this deployment' }, 500);

  // Share one upstream request across this data centre, not just this instance.
  const edge: Cache | undefined = (globalThis as any).caches?.default;
  const cacheKey = new Request(new URL('/api/vehicles', request.url).toString());
  const hit = await edge?.match(cacheKey).catch(() => undefined);
  if (hit) return forBrowser(hit);

  // Visitors only read the history; the cron writes it (KV's free plan allows 1,000 writes a day).
  getVehicles ??= createFeed(tripIndex(env, request.url), env.HISTORY && historyStore(env.HISTORY, false));
  try {
    const data = await getVehicles(env.OC_TRANSPO_KEY);
    const res = json(data, 200, Math.floor(CACHE_MS / 1000));
    if (edge) ctx.waitUntil(edge.put(cacheKey, res.clone()).catch(() => {}));
    return forBrowser(res);
  } catch (err) {
    return json({ error: String(err) }, 502);
  }
}

function tripIndex(env: Env, base: string) {
  return {
    bin: () => asset(env, base, '/data/trips.bin').then((r) => r.arrayBuffer()),
    variants: () => asset(env, base, '/data/trip-variants.json').then((r) => r.json() as Promise<TripVariants>),
  };
}

async function asset(env: Env, base: string, path: string) {
  const res = await env.ASSETS.fetch(new URL(path, base));
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res;
}

/** The edge keeps its copy for 15 s; the browser must always ask again, or polls would see old data. */
function forBrowser(res: Response) {
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', 'no-store');
  return out;
}

/**
 * Each vehicle's last two fixes, kept in Workers KV so every Worker instance in every data centre
 * can give a newly opened page the previous fix it needs to animate straight away. Only the cron
 * saves (`writable`); visitors' requests read it, through a 60 s local cache.
 */
function historyStore(kv: KV, writable: boolean): HistoryStore {
  return {
    load: async () => ((await kv.get(HISTORY_KEY, { type: 'json', cacheTtl: writable ? undefined : 60 })) as Awaited<ReturnType<HistoryStore['load']>>) ?? null,
    save: async (h) => {
      if (writable) await kv.put(HISTORY_KEY, JSON.stringify(h), { expirationTtl: 900 });
    },
  };
}
