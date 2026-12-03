// First-person walk-through A/B: real app, full post stack. Walker starts 1.1 behind a target,
// faces it, and walks in with stepInput; a frame is shot every 0.25 s.
// Use: node scratch/push/fp_walk.mjs <distDir> <outDir> <x> <z>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [distDir, outDir, tx, tz] = [path.resolve(process.argv[2]), path.resolve(process.argv[3]), +process.argv[4], +process.argv[5]];
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = [process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=modern&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 120000 });
await page.waitForTimeout(1500);
// Own the frame loop; pick the yaw that faces the target.
const start = await page.evaluate(([tx, tz]) => {
  window.requestAnimationFrame = () => 0;
  const fp = window.__FP__, cam = window.__CAMERA__;
  const sx = tx - 1.1, sz = tz;
  let best = 0, bestDot = -2;
  for (let k = 0; k < 16; k++) {
    const yaw = (k / 16) * Math.PI * 2;
    fp.setPose(sx, 5, sz, yaw, -0.12);
    for (let i = 0; i < 30; i++) fp.stepInput(1 / 60, {});
    const d = cam.getWorldDirection(cam.position.clone());
    if (d.x > bestDot) { bestDot = d.x; best = yaw; }
  }
  fp.setPose(sx, 5, sz, best, -0.12);
  for (let i = 0; i < 60; i++) fp.stepInput(1 / 60, {});
  return { yaw: best, state: fp.getState() };
}, [tx, tz]);
console.log(JSON.stringify(start));
let t = performance.now();
for (let s = 0; s < 7; s++) {
  await page.evaluate((t0) => {
    const fp = window.__FP__;
    for (let i = 0; i < 15; i++) { fp.stepInput(1 / 60, { forward: 1 }); }
    window.__STEP_FRAME__(t0); window.__STEP_FRAME__(t0 + 16.7);
  }, t + s * 250);
  await page.screenshot({ path: path.join(outDir, `walk_${s}.png`) });
}
console.log(JSON.stringify(await page.evaluate(() => window.__FP__.getState().foliageContact)));
await browser.close(); server.close();
