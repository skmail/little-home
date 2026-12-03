// Stop-vs-leave test. The real walker walks +x into a dense patch for 0.8 s, stops, stands 1.5 s,
// then walks on 1.2 s. A fixed plan camera over the stop point (narrow lens, raw render) shoots the
// push-on frame at each stage; every number is the mean pixel change vs the push-off frame there,
// i.e. how far the plants are from rest. Stays parted while standing = "stand" close to "stop";
// closes after leaving = "away" close to 0.
// Use: node scratch/push/stop_test.mjs <distDir>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=modern&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 120000 });
await page.waitForTimeout(1000);
const res = await page.evaluate(() => {
  window.requestAnimationFrame = () => 0;
  const R = window.__RENDERER__, S = window.__SCENE__, cam = window.__CAMERA__, fp = window.__FP__;
  window.__RENDER_FRAME__();
  let U = null; S.traverse((o) => { const u = o.material && R.properties.get(o.material)?.uniforms; if (!U && u && u.uPlayerPos) U = u; });
  Object.defineProperty(U.uWindStrength, 'value', { get: () => 0, set: () => {}, configurable: true });
  fp.setPose(-1.25, 2.2, 1.0, Math.PI * 1.5, -0.32);
  for (let i = 0; i < 70; i++) fp.stepInput(1 / 60, {});
  const steps = (n, fwd) => { for (let i = 0; i < n; i++) fp.stepInput(1 / 60, fwd ? { forward: 1 } : {}); };
  steps(48, true); steps(12, false); // walk 0.8 s, then 0.2 s to come to rest
  const stop = fp.getState();
  const gl = R.getContext();
  const grab = () => { const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
  const shot = (active) => {
    const saved = U.uPlayerActive.value; U.uPlayerActive.value = active;
    cam.position.set(stop.x, stop.y + 5, stop.z); cam.up.set(0, 0, -1); cam.fov = 10; cam.updateProjectionMatrix();
    cam.lookAt(stop.x, stop.y, stop.z); cam.updateMatrixWorld(true);
    R.setRenderTarget(null); R.render(S, cam);
    const px = grab(); U.uPlayerActive.value = saved; return px;
  };
  const off = shot(0);
  const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); return +(s / (a.length / 4) / 3).toFixed(3); };
  const out = { stop: diff(shot(1), off) };
  steps(90, false); out.stand = diff(shot(1), off);
  steps(72, true); out.away = diff(shot(1), off);
  out.walkerAt = { stop: [stop.x, stop.z], away: [fp.getState().x, fp.getState().z] };
  return out;
});
console.log(JSON.stringify(res));
await browser.close(); server.close();
