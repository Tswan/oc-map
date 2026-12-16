import { readFile } from 'node:fs/promises';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { createFeed } from './server/feed';

// Dev/preview proxy: the OC Transpo API has no CORS headers, and the key must stay server-side.
// In production the same job is done by the Cloudflare Pages function in functions/api/vehicles.ts.
function feedProxy(key: string | undefined): Plugin {
  const getVehicles = createFeed({
    bin: async () => {
      const b = await readFile('public/data/trips.bin');
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    },
    variants: async () => JSON.parse(await readFile('public/data/trip-variants.json', 'utf8')),
  });
  const handler = async (req: any, res: any, next: any) => {
    if (req.url !== '/api/vehicles') return next();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    if (!key) {
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'OC_TRANSPO_KEY missing from .env (copy .env.example)' }));
    }
    try {
      res.end(JSON.stringify(await getVehicles(key)));
    } catch (err) {
      res.statusCode = 502;
      res.end(JSON.stringify({ error: String(err) }));
    }
  };
  return {
    name: 'oc-feed-proxy',
    configureServer: (s) => void s.middlewares.use(handler),
    configurePreviewServer: (s) => void s.middlewares.use(handler),
  };
}

export default defineConfig(({ command, mode }) => {
  // The key is only needed to serve the feed locally; a production build doesn't touch it.
  const key = loadEnv(mode, process.cwd(), '').OC_TRANSPO_KEY;
  if (command === 'serve' && !key) console.warn('[oc-map] OC_TRANSPO_KEY missing from .env; live buses will not load');
  return {
    plugins: [feedProxy(key)],
    // MapLibre v6 loads its worker by a URL relative to its own module; pre-bundling breaks that.
    optimizeDeps: { exclude: ['maplibre-gl'] },
  };
});
