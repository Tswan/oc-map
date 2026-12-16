import { defineConfig, loadEnv, type Plugin } from 'vite';
import { getVehicles } from './server/feed';

// Dev/preview proxy: the OC Transpo API has no CORS headers, and the key must stay server-side.
function feedProxy(key: string): Plugin {
  const handler = async (req: any, res: any, next: any) => {
    if (req.url !== '/api/vehicles') return next();
    try {
      const data = await getVehicles(key);
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(data));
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

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  if (!env.OC_TRANSPO_KEY) throw new Error('OC_TRANSPO_KEY missing from .env');
  return {
    plugins: [feedProxy(env.OC_TRANSPO_KEY)],
    // MapLibre v6 loads its worker by a URL relative to its own module; pre-bundling breaks that.
    optimizeDeps: { exclude: ['maplibre-gl'] },
  };
});
