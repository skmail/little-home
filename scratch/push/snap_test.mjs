// Snap/flicker test: the real walker zigzags (forward + strafe flipping every 0.4 s) through a dense
// patch; a fixed plan camera records every frame (raw render, wind and wind clock frozen, so only
// the push moves). Reports the per-frame mean pixel change (p50 / p95 / max: snaps are spikes) and
// the flicker count: pixels whose change reverses sign over 3 frames by > 6 levels each way.
// Use: node scratch/push/snap_test.mjs <distDir> <scene> <x> <z>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [distDir, scene, sx, sz] = [path.resolve(process.argv[2]), process.argv[3], +process.argv[4], +process.argv[5]];
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 480, height: 480 } });
page.on('console', (m) => { if (m.type() === 'error') console.log('console', m.text().slice(0, 300)); });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=${scene}&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 120000 });
await page.waitForTimeout(1000);
const res = await page.evaluate(([sx, sz]) => {
  window.requestAnimationFrame = () => 0;
  const R = window.__RENDERER__, S = window.__SCENE__, cam = window.__CAMERA__, fp = window.__FP__;
  window.__RENDER_FRAME__();
  let U = null; S.traverse((o) => { const u = o.material && R.properties.get(o.material)?.uniforms; if (!U && u && u.uPlayerPos) U = u; });
  Object.defineProperty(U.uWindStrength, 'value', { get: () => 0, set: () => {}, configurable: true });
  Object.defineProperty(U.uWindTime, 'value', { get: () => 0, set: () => {}, configurable: true });
  fp.setPose(sx, 2.2, sz, Math.PI * 1.5, -0.32);
  for (let i = 0; i < 70; i++) fp.stepInput(1 / 60, {});
  const gy = fp.getState().y;
  const gl = R.getContext();
  const W = gl.drawingBufferWidth, Hh = gl.drawingBufferHeight;
  const bufs = [new Uint8Array(W * Hh * 4), new Uint8Array(W * Hh * 4), new Uint8Array(W * Hh * 4)];
  const shoot = (buf) => {
    cam.position.set(sx + 1.25, gy + 3.5, sz); cam.up.set(0, 0, -1); cam.fov = 40; cam.updateProjectionMatrix();
    cam.lookAt(sx + 1.25, gy, sz); cam.updateMatrixWorld(true);
    R.setRenderTarget(null); R.render(S, cam);
    gl.readPixels(0, 0, W, Hh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  };
  const jumps = []; let flicker = 0, nFrames = 0;
  shoot(bufs[0]); shoot(bufs[1]);
  for (let f = 0; f < 150; f++) {
    const strafe = (Math.floor(f / 12) % 2) ? 1 : -1;
    for (let s = 0; s < 2; s++) fp.stepInput(1 / 60, { forward: f < 120 ? 1 : 0, right: f < 120 ? strafe : 0 });
    const a = bufs[f % 3], b = bufs[(f + 1) % 3], c = bufs[(f + 2) % 3];
    shoot(c);
    let sum = 0, fl = 0;
    for (let i = 0; i < c.length; i += 4) {
      const d1 = b[i + 1] - a[i + 1], d2 = c[i + 1] - b[i + 1];
      sum += Math.abs(d2);
      if ((d1 > 6 && d2 < -6) || (d1 < -6 && d2 > 6)) fl++;
    }
    jumps.push(sum / (c.length / 4)); flicker += fl; nFrames++;
  }
  const sorted = jumps.slice().sort((x, y) => x - y);
  return { p50: +sorted[75].toFixed(3), p95: +sorted[142].toFixed(3), max: +sorted[149].toFixed(3), flickerPerFrame: Math.round(flicker / nFrames), settleLast10: +(jumps.slice(-10).reduce((x, y) => x + y, 0) / 10).toFixed(3), walker: fp.getState().x };
}, [sx, sz]);
console.log(JSON.stringify(res));
await browser.close(); server.close();
