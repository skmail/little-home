// Sheep right after load, in the real app loop (not capture mode): samples every sheep instance matrix
// every 100 ms for 6 s and reports non-finite values, scale drift and yaw rate (spinning), plus
// full-frame shots at 0.3 s, 2 s and 5 s after ready. Usage: node scratch/sheep_load_probe.mjs [url]
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const url = process.argv[2] || 'http://localhost:5174/';
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1376, height: 768 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text().slice(0, 200)}`); });
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 90000 });

// Start sampling inside the page so samples follow the real rAF loop.
await page.evaluate(() => {
  const { scene } = window.__ANIMALS__;
  let sheep = null;
  scene.traverse((o) => { if (o.name === 'sculptedSheepFlock') sheep = o; });
  const m = new scene.matrixWorld.constructor();
  window.__SHEEP_SAMPLES__ = [];
  const t0 = performance.now();
  const id = setInterval(() => {
    const row = [];
    for (let i = 0; i < sheep.count; i++) {
      sheep.getMatrixAt(i, m);
      const e = m.elements;
      const s = Math.hypot(e[0], e[1], e[2]);
      row.push({ x: e[12], y: e[13], z: e[14], s, yaw: Math.atan2(-e[2], e[0]), finite: e.every(Number.isFinite) });
    }
    window.__SHEEP_SAMPLES__.push({ t: performance.now() - t0, row });
    if (performance.now() - t0 > 6000) clearInterval(id);
  }, 100);
});
fs.mkdirSync('scratch/shots', { recursive: true });
await page.waitForTimeout(300);
await page.screenshot({ path: 'scratch/shots/sheep_load_0.3s.png' });
await page.waitForTimeout(1700);
await page.screenshot({ path: 'scratch/shots/sheep_load_2s.png' });
await page.waitForTimeout(3000);
await page.screenshot({ path: 'scratch/shots/sheep_load_5s.png' });
await page.waitForTimeout(1200);

const samples = await page.evaluate(() => window.__SHEEP_SAMPLES__);
const n = samples[0].row.length;
for (let i = 0; i < n; i++) {
  let maxRate = 0, turned = 0, nonFinite = 0, sMin = Infinity, sMax = 0, moved = 0;
  for (let k = 1; k < samples.length; k++) {
    const a = samples[k - 1].row[i], b = samples[k].row[i];
    if (!b.finite) nonFinite++;
    let d = b.yaw - a.yaw;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    const dt = (samples[k].t - samples[k - 1].t) / 1000;
    maxRate = Math.max(maxRate, Math.abs(d) / dt);
    turned += Math.abs(d);
    moved += Math.hypot(b.x - a.x, b.z - a.z);
    sMin = Math.min(sMin, b.s); sMax = Math.max(sMax, b.s);
  }
  console.log(`sheep${i} nonFinite=${nonFinite} scale=[${sMin.toFixed(3)},${sMax.toFixed(3)}] maxYawRate=${maxRate.toFixed(2)} rad/s totalTurn=${turned.toFixed(2)} rad moved=${moved.toFixed(3)}`);
}
console.log('samples', samples.length, 'errors', JSON.stringify(errors.slice(0, 6)));
await browser.close();
