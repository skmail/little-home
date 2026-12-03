// Bush close-up: the densest low cluster of bushFoliage sprigs (one bush = many sprigs). Walker
// stands 0.30 west of its centre; camera at eye height looks across from the south. Shots: push
// off, push on. Use: node scratch/push/bush_probe.mjs <distDir> <outPrefix> [scene]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
const out = path.resolve(process.argv[3]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
page.on('console', (m) => { if (m.type() === 'error') console.log('console', m.text().slice(0, 300)); });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=${process.argv[4] || 'modern'}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 120000 });
await page.waitForTimeout(1000);
const info = await page.evaluate(() => {
  window.requestAnimationFrame = () => 0;
  const R = window.__RENDERER__, S = window.__SCENE__;
  window.__RENDER_FRAME__();
  let bush = null, grass = null;
  S.traverse((o) => { if (o.name === 'bushFoliage') bush = o; if (o.name === 'grassTufts') grass = o; });
  const U = R.properties.get(bush.material).uniforms;
  window.__U__ = U;
  Object.defineProperty(U.uWindStrength, 'value', { get: () => 0, set: () => {}, configurable: true });
  const m = new window.__CAMERA__.matrix.constructor();
  const P = []; for (let i = 0; i < bush.count; i++) { bush.getMatrixAt(i, m); P.push([m.elements[12], m.elements[13], m.elements[14]]); }
  const G = []; for (let i = 0; i < grass.count; i++) { grass.getMatrixAt(i, m); G.push([m.elements[12], m.elements[13], m.elements[14]]); }
  const ground = (x, z) => { let b = 1e9, y = 0; for (const g of G) { const d = Math.hypot(g[0] - x, g[2] - z); if (d < b) { b = d; y = g[1]; } } return b < 0.8 ? y : null; };
  // Densest cluster of sprigs that sit near the ground (not tree crowns), inside the plate.
  let best = null;
  for (const p of P) {
    const gy = ground(p[0], p[2]); if (gy === null || p[1] - gy > 0.45 || Math.hypot(p[0], p[2]) > 5.5) continue;
    const n = P.filter((q) => Math.hypot(q[0] - p[0], q[2] - p[2]) < 0.35 && q[1] - gy < 0.6).length;
    if (!best || n > best.n) best = { x: p[0], z: p[2], gy, n };
  }
  return best;
});
console.log(JSON.stringify(info));
for (const [k, a] of [['off', 0], ['on', 1]]) {
  await page.evaluate(([b, a]) => {
    const U = window.__U__, cam = window.__CAMERA__, R = window.__RENDERER__;
    U.uPlayerActive.value = a;
    U.uPlayerPos.value.set(b.x - 0.30, b.gy + 0.30, b.z);
    U.uPlayerTrailPos.value.copy(U.uPlayerPos.value);
    U.uPlayerVel.value.set(0, 0, 0);
    if (U.uPlayerHeading) U.uPlayerHeading.value.set(0, 0);
    cam.position.set(b.x, b.gy + 0.42, b.z - 1.25); cam.up.set(0, 1, 0); cam.fov = 50; cam.updateProjectionMatrix();
    cam.lookAt(b.x, b.gy + 0.22, b.z); cam.updateMatrixWorld(true);
    R.setRenderTarget(null); R.render(window.__SCENE__, cam);
    let cv = document.getElementById('__mk');
    if (!cv) { cv = document.createElement('canvas'); cv.id = '__mk'; cv.width = innerWidth; cv.height = innerHeight; cv.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99'; document.body.appendChild(cv); }
    const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height);
    const pr = (y) => { const v = cam.position.clone().set(b.x - 0.30, y, b.z).project(cam); return [(v.x * 0.5 + 0.5) * cv.width, (-v.y * 0.5 + 0.5) * cv.height]; };
    g.strokeStyle = 'rgba(255,50,30,0.8)'; g.lineWidth = 10; g.lineCap = 'round';
    g.beginPath(); g.moveTo(...pr(b.gy + 0.02)); g.lineTo(...pr(b.gy + 0.52)); g.stroke();
    g.fillStyle = '#fff'; g.font = '600 18px system-ui'; g.fillText(a ? 'push ON' : 'push OFF', 12, 24);
  }, [info, a]);
  await page.screenshot({ path: `${out}_${k}.png` });
}
await browser.close(); server.close();
