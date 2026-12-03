// Push direction test, no parallax: one plant instance alone, a narrow camera straight above it.
// Walker at root.x - 0.2 (west). Centroid of the plant's pixels, push off vs on. +dx = east =
// away from the walker (correct); -dx = toward the walker (inverted).
// Use: node scratch/push/direction_test.mjs <distDir>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const distDir = path.resolve(process.argv[2]);
const OFFSET = +(process.argv[3] || 0.2);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 400, height: 400 } });
page.on('console', (m) => { if (m.type() === 'error') console.log('console', m.text().slice(0, 200)); });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=${process.argv[4] || "modern"}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 120000 });
await page.waitForTimeout(1000);
const out = await page.evaluate((OFFSET) => {
  window.requestAnimationFrame = () => 0;
  const R = window.__RENDERER__, S = window.__SCENE__, cam = window.__CAMERA__;
  window.__RENDER_FRAME__();
  const meshes = [];
  S.traverse((o) => { const u = o.isInstancedMesh && R.properties.get(o.material)?.uniforms; if (u && u.uPushScale && u.uPushScale.value > 0) meshes.push({ o, u }); });
  const U = meshes[0].u;
  Object.defineProperty(U.uWindStrength, 'value', { get: () => 0, set: () => {}, configurable: true });
  const gl = R.getContext();
  const M = cam.matrix.constructor, V3 = cam.position.constructor;
  const results = [];
  for (const { o, u } of meshes) {
    const kind = u.uWindCanopy.value > 0.5 ? 'canopy' : u.uRadialPush.value > 0.5 ? 'radial' : 'rooted';
    // Pick a mid-sized instance near the plate centre.
    const m = new M(); let pick = -1, best = 1e9;
    for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m); const d = Math.hypot(m.elements[12], m.elements[14]); if (d < best && m.elements[13] < 2.5) { best = d; pick = i; } }
    if (pick < 0) continue;
    const saved = o.instanceMatrix.array.slice();
    o.getMatrixAt(pick, m);
    const root = new V3(m.elements[12], m.elements[13], m.elements[14]);
    // Collapse every other instance; hide all other objects.
    const zero = new M().makeScale(0, 0, 0);
    for (let i = 0; i < o.count; i++) if (i !== pick) o.setMatrixAt(i, zero);
    o.instanceMatrix.needsUpdate = true;
    const vis = [];
    S.traverse((x) => { if ((x.isMesh || x.isPoints || x.isLine || x.isSprite) && x !== o) { vis.push([x, x.visible]); x.visible = false; } });
    const bg = S.background; S.background = null;
    const shoot = (active, vel, zOff = 0, xOff = OFFSET) => {
      U.uPlayerActive.value = active;
      U.uPlayerPos.value.set(root.x - xOff, root.y + 0.3, root.z + zOff);
      U.uPlayerTrailPos.value.copy(U.uPlayerPos.value);
      U.uPlayerVel.value.set(vel, Math.abs(vel), 0);
      cam.position.set(root.x, root.y + 4, root.z); cam.up.set(0, 0, -1); cam.fov = 14; cam.updateProjectionMatrix();
      cam.lookAt(root.x, root.y, root.z); cam.updateMatrixWorld(true);
      R.setRenderTarget(null); R.setClearColor(0x000000, 0); R.clear(); R.render(S, cam);
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let n = 0, sx = 0, sy = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (px[i + 3] > 0 || px[i] + px[i + 1] + px[i + 2] > 0) { n++; sx += x; sy += y; } }
      // Screen -> world: with up = -z, screen right = +x world. Units per pixel at the root plane:
      const upp = (2 * 4 * Math.tan((14 * Math.PI) / 360)) / h;
      return { n, cx: n ? (sx / n) * upp : 0, cz: n ? -(sy / n) * upp : 0 };
    };
    const off = shoot(0, 0), on = shoot(1, 0), onMoving = shoot(1, 1.4);
    // Walker passes over the root, 0.05 to its +z side, heading east: the plant should lean to -z, not widen.
    const straddle = shoot(1, 1.4, 0.05, 0);
    results.push({ kind, push: +u.uPushScale.value.toFixed(2), span: +u.uWindHeightSpan.value.toFixed(2), pixels: off.n,
      dxStill: +(on.cx - off.cx).toFixed(4), dxMovingEast: +(onMoving.cx - off.cx).toFixed(4),
      straddleDz: +(straddle.cz - off.cz).toFixed(4), straddleArea: +(straddle.n / Math.max(1, off.n)).toFixed(3) });
    o.instanceMatrix.array.set(saved); o.instanceMatrix.needsUpdate = true;
    for (const [x, v] of vis) x.visible = v;
    S.background = bg;
  }
  return results;
}, OFFSET);
for (const r of out) console.log(JSON.stringify(r));
await browser.close(); server.close();
