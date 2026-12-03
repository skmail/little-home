// Serial frame-time A/B with the walker inside dense foliage (push branch taken). Each frame is one
// full app frame (__STEP_FRAME__) followed by a 1-px readPixels so the GPU work is inside the timing.
// Rounds interleave the builds; the best round per build is reported (busy machine).
// Use: node scratch/push/frame_ab.mjs <distA> <distB> [rounds]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const dists = [path.resolve(process.argv[2]), path.resolve(process.argv[3])];
const rounds = +(process.argv[4] || 3);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const serve = (dir) => new Promise((r) => {
  const s = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const f = path.join(dir, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
  });
  s.listen(0, '127.0.0.1', () => r(s));
});
const servers = await Promise.all(dists.map(serve));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
const best = [null, null];
for (let r = 0; r < rounds; r++) for (let b = 0; b < 2; b++) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`http://localhost:${servers[b].address().port}/?probe=1&scene=modern&control=first`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 120000 });
  await page.waitForTimeout(1500);
  const t = await page.evaluate(() => {
    window.requestAnimationFrame = () => 0;
    const fp = window.__FP__, gl = window.__RENDERER__.getContext(), px = new Uint8Array(4);
    fp.setPose(-0.3, 2.2, 1.0, Math.PI * 1.5, -0.32);
    for (let i = 0; i < 70; i++) fp.stepInput(1 / 60, {});
    let now = performance.now();
    for (let i = 0; i < 30; i++) { now += 16.7; window.__STEP_FRAME__(now); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
    const ts = [];
    for (let i = 0; i < 240; i++) {
      // Walk back and forth through the patch so the push and its motion terms are live.
      fp.stepInput(1 / 60, { forward: (i >> 5) & 1 ? -1 : 1 });
      const t0 = performance.now(); now += 16.7;
      window.__STEP_FRAME__(now); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      ts.push(performance.now() - t0);
    }
    ts.sort((a, b) => a - b);
    return { p50: ts[120], p95: ts[228], calls: window.__RENDERER__.info.render.calls };
  });
  await page.close();
  if (!best[b] || t.p50 < best[b].p50) best[b] = t;
  console.log(`round ${r} ${b ? 'B' : 'A'} p50 ${t.p50.toFixed(2)} p95 ${t.p95.toFixed(2)} calls ${t.calls}`);
}
console.log(`best A p50 ${best[0].p50.toFixed(2)} p95 ${best[0].p95.toFixed(2)} | best B p50 ${best[1].p50.toFixed(2)} p95 ${best[1].p95.toFixed(2)}`);
await browser.close(); servers.forEach((s) => s.close());
