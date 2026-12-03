// Prints camera vs push uniforms while the real walker walks (+x). Use: node scratch/push/uniform_trace.mjs <distDir>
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
  const R = window.__RENDERER__; window.__RENDER_FRAME__();
  let U = null; window.__SCENE__.traverse((o) => { const u = o.material && R.properties.get(o.material)?.uniforms; if (!U && u && u.uPlayerPos) U = u; });
  const fp = window.__FP__, cam = window.__CAMERA__;
  fp.setPose(-1.25, 2.2, 1.0, Math.PI * 1.5, -0.32);
  for (let i = 0; i < 70; i++) fp.stepInput(1 / 60, {});
  const f = (v) => v.toArray().map((n) => n.toFixed(3)).join(',');
  const lines = [];
  for (let k = 0; k < 6; k++) {
    for (let i = 0; i < 10; i++) fp.stepInput(1 / 60, { forward: 1 });
    const d = cam.getWorldDirection(cam.position.clone());
    lines.push(`cam ${f(cam.position)} dir ${f(d)} | pos ${f(U.uPlayerPos.value)} trail ${f(U.uPlayerTrailPos.value)} vel ${f(U.uPlayerVel.value)} active ${U.uPlayerActive.value}`);
  }
  // Plan view straight down over the walker, narrow lens: push off then on, as raw RGBA.
  const shots = [];
  const sx = cam.position.x, sz = cam.position.z, gy = U.uPlayerPos.value.y - 0.3;
  for (const a of [0, 1]) {
    U.uPlayerActive.value = a;
    cam.position.set(sx + 0.3, gy + 6, sz); cam.up.set(0, 0, -1); cam.fov = 14; cam.updateProjectionMatrix();
    cam.lookAt(sx + 0.3, gy, sz); cam.updateMatrixWorld(true);
    R.setRenderTarget(null); R.render(window.__SCENE__, cam);
    shots.push(R.domElement.toDataURL('image/png'));
  }
  return { lines: lines.join('\n'), shots, walker: [sx, sz] };
});
console.log(res.lines);
fs.mkdirSync('scratch/push/plan', { recursive: true });
res.shots.forEach((d, i) => fs.writeFileSync(`scratch/push/plan/${i ? 'on' : 'off'}.png`, Buffer.from(d.split(',')[1], 'base64')));
await browser.close(); server.close();
