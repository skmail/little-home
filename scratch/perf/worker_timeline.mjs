// Load timeline of every worker (start, close) against navigation and scene ready (desktop probe).
// Use: node scratch/perf/worker_timeline.mjs <dist> [case=modern-orbit]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { CASES, VIEW } from './lib.mjs';
const [distArg, caseName = 'modern-orbit'] = process.argv.slice(2);
const dist = path.resolve(distArg);
const executablePath = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--no-sandbox'] });
const page = await (await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 })).newPage();
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname;
  const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
const t0 = Date.now();
const rows = [];
page.on('worker', (w) => {
  const name = path.basename(new URL(w.url()).pathname).replace(/-[\w-]+\.js$/, '');
  const r = { name, start: Date.now() - t0, close: null };
  rows.push(r);
  w.on('close', () => { r.close = Date.now() - t0; });
});
await page.goto(`http://scene.local/?probe=1${CASES[caseName].q}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 180000 });
const ready = Date.now() - t0;
await page.waitForTimeout(1000);
for (const r of rows) console.log(`${r.name.padEnd(14)} ${String(r.start).padStart(5)} -> ${r.close == null ? 'open' : String(r.close).padStart(5)} ms`);
console.log(`ready ${ready} ms`);
await browser.close();
