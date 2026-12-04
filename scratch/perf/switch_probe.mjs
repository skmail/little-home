// Scene switch as the dropdown does it: the same tab navigates to another scene. Times each load
// (navigation start to __SCENE_READY__) and the longest rAF gap during it.
// Use: node scratch/perf/switch_probe.mjs <dist> [scene,scene,...]   (default classic,modern,train,classic)
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { VIEW } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const scenes = (process.argv[3] || 'classic,modern,train,classic').split(',');
// UNCAPPED=1: no vsync, no frame cap (as live.mjs; it slows the GPU process's shader compiles).
// LOADLOG=1: open each scene with ?loadlog and print the app's load panel.
const loadlog = process.env.LOADLOG ? '&loadlog' : '';
const executablePath = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--no-sandbox', ...(process.env.UNCAPPED ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : [])] });
const page = await (await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 })).newPage();
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname;
  const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.addInitScript(() => {
  window.__T__ = []; window.__L__ = [];
  const t = (x) => {
    window.__T__.push(x);
    const l = document.getElementById('loader-status')?.textContent || '';
    if (!window.__L__.length || window.__L__.at(-1)[1] !== l) window.__L__.push([x, l]);
    requestAnimationFrame(t);
  };
  requestAnimationFrame(t);
});
for (const s of scenes) {
  const t0 = Date.now();
  await page.goto(`http://scene.local/?probe=1${loadlog}${s === 'classic' ? '' : `&scene=${s}`}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
  const ms = Date.now() - t0;
  const gap = await page.evaluate(() => { const t = window.__T__; let m = 0; for (let i = 1; i < t.length; i++) m = Math.max(m, t[i] - t[i - 1]); return m; });
  console.log(`${s.padEnd(8)} ready ${ms} ms  max rAF gap ${gap.toFixed(0)} ms`);
  // Phases over 300 ms (label shown -> next label).
  const L = await page.evaluate(() => window.__L__);
  for (let i = 0; i + 1 < L.length; i++) if (L[i + 1][0] - L[i][0] > 300) console.log(`    ${(L[i + 1][0] - L[i][0]).toFixed(0)} ms  "${L[i][1]}"`);
  if (loadlog) { await page.waitForSelector('pre', { timeout: 20000 }).catch(() => {}); console.log(await page.$eval('pre', (e) => e.textContent).catch(() => 'no panel')); }
  await page.waitForTimeout(2500);
}
await browser.close();
