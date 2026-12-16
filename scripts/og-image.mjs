// Remakes public/og.jpg, the 1200×630 link-preview image, from the running dev server
// (`npm run dev` first): opens /?still in headless Google Chrome, waits for the map and buses,
// and saves a screenshot. No dependencies: talks to Chrome over its DevTools protocol.
//   node scripts/og-image.mjs [url]
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.argv[2] ?? 'http://localhost:5173/?still';
const PORT = 9333;
const profile = mkdtempSync(join(tmpdir(), 'og-chrome-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  'about:blank',
]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    await sleep(200);
    page = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      .then((r) => r.json())
      .then((l) => l.find((t) => t.type === 'page'))
      .catch(() => null);
  }
  if (!page) throw new Error('Chrome did not start');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) (pending.get(m.id)(m), pending.delete(m.id));
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      pending.set(n, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });

  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 630, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL });
  // Wait until the tiles are in and the first buses have arrived (up to 60 s), then a little more.
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    const { result } = await send('Runtime.evaluate', {
      expression: "window.ocmap?.areTilesLoaded() && document.getElementById('count')?.textContent !== '—'",
      returnByValue: true,
    });
    if (result.value) break;
  }
  await sleep(4000);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  // JPEG keeps it small (a PNG is over 1 MB); `sips` ships with macOS.
  writeFileSync(join(profile, 'og.png'), Buffer.from(data, 'base64'));
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '84', join(profile, 'og.png'), '--out', 'public/og.jpg'], { stdio: 'ignore' });
  console.log('wrote public/og.jpg');
  ws.close();
} finally {
  chrome.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
