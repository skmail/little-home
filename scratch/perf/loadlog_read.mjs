// Opens a dist with ?loadlog under phone emulation and prints the panel text.
// Usage: node scratch/perf/loadlog_read.mjs <dist> [cpuRate] [query]
//   DESKTOP=1: the desktop probe viewport (lib VIEW at 2x), no touch emulation
import fs from 'node:fs';
import path from 'node:path';
import { VIEW, launch } from './lib.mjs';
const dist = path.resolve(process.argv[2]); const cpuRate = +(process.argv[3] ?? 4); const q = process.argv[4] ?? '';
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { browser } = await launch();
const ctx = await browser.newContext(process.env.DESKTOP ? { viewport: VIEW, deviceScaleFactor: 2 } : { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('PAGEERROR', e.message));
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
await page.goto(`http://scene.local/?probe=1&loadlog${q}`);
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 600000, polling: 200 });
await page.waitForSelector('pre', { timeout: 30000 });
console.log(await page.$eval('pre', (e) => e.textContent));
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
await browser.close();
