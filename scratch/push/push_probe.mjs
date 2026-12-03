// Foliage push-away probe: does a walker part plants and tree boughs around itself?
// Use: node scratch/push/push_probe.mjs <distDir> <outDir> [scene]
// Orbit mode, wind frozen to 0. The walker is simulated by writing the shared push uniforms
// (uPlayerPos / uPlayerTrailPos / uPlayerActive) straight into the compiled programs, so the camera
// can watch from the side. For each target (spruce, ground shrub, grass, fern) it shoots:
//   rest   - walker far away
//   edge   - walker torso at the plant's outer edge (where a real walker first touches it)
//   inside - walker as far in as its collider allows
// and writes per-shot mean pixel change vs rest inside the crop.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import sharp from 'sharp';

const distDir = path.resolve(process.argv[2] || 'scratch/push/dist_before');
const outDir = path.resolve(process.argv[3] || 'scratch/push/before');
const scene = process.argv[4] || 'modern';
fs.mkdirSync(outDir, { recursive: true });

const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname;
  const file = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://localhost:${server.address().port}`;

const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const browser = await chromium.launch({
  executablePath, headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.goto(`${origin}/?probe=1&scene=${scene}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 120000 });
await page.waitForTimeout(1500);

// Collect the push programs and pick targets.
const targets = await page.evaluate(() => {
  const R = window.__RENDERER__;
  window.__RENDER_FRAME__();
  const meshes = [];
  window.__SCENE__.traverse((o) => {
    if (!o.isInstancedMesh) return;
    const u = R.properties.get(o.material)?.uniforms;
    if (!u || !u.uPushScale) return;
    meshes.push({ o, u });
  });
  const U = meshes[0].u;
  window.__PUSH__ = U;
  // Freeze wind so only the push moves vertices.
  Object.defineProperty(U.uWindStrength, 'value', { get: () => 0, set: () => {}, configurable: true });
  Object.defineProperty(U.uWindTime, 'value', { get: () => 0, set: () => {}, configurable: true });
  const m = new window.__CAMERA__.matrix.constructor();
  const pos = (o, i) => { o.getMatrixAt(i, m); return [m.elements[12], m.elements[13], m.elements[14], Math.hypot(m.elements[0], m.elements[1], m.elements[2])]; };
  const by = (pred) => meshes.find(({ u }) => pred(u));
  const pine = by((u) => u.uWindCanopy.value > 0.5 && u.uPushScale.value > 0.8 && u.uPushScale.value < 0.9);
  const sprig = by((u) => u.uWindCanopy.value > 0.5 && Math.abs(u.uPushScale.value - 1.0) < 1e-3);
  const grass = by((u) => u.uWindHeightSpan.value > 0.21 && u.uWindHeightSpan.value < 0.23);
  const fern = by((u) => u.uRadialPush.value > 0.5 && u.uWindHeightSpan.value > 0.27);
  const out = [];
  // Spruce: lowest whorl of the tree nearest the plate centre-ish; ground y from its first tier.
  if (pine) {
    const all = []; for (let i = 0; i < pine.o.count; i++) all.push(pos(pine.o, i));
    const t0 = all.sort((a, b) => Math.hypot(a[0], a[2]) - Math.hypot(b[0], b[2]))[0];
    const tree = all.filter((p) => Math.hypot(p[0] - t0[0], p[2] - t0[2]) < 0.15);
    const groundY = Math.min(...tree.map((p) => p[1])) - 0.15;
    // Collapse every other tree's tiers so the camera sees this one tree alone.
    const keep = new Set(); for (let i = 0; i < pine.o.count; i++) { const p = pos(pine.o, i); if (Math.hypot(p[0] - t0[0], p[2] - t0[2]) < 0.15) keep.add(i); }
    window.__HIDE_OTHERS__ = () => { for (let i = 0; i < pine.o.count; i++) if (!keep.has(i)) { pine.o.getMatrixAt(i, m); m.scale(new window.__CAMERA__.position.constructor(0, 0, 0)); pine.o.setMatrixAt(i, m); } pine.o.instanceMatrix.needsUpdate = true; };
    out.push({ name: 'spruce', x: t0[0], y: groundY, z: t0[2], reach: Math.max(...tree.slice(0, 4).map((p) => p[3])) * 0.5, look: 0.3, dist: 2.4 });
  }
  // Ground shrub: a low sprig instance.
  if (sprig && grass) {
    const gr = []; for (let i = 0; i < grass.o.count; i++) gr.push(pos(grass.o, i));
    const groundAt = (x, z) => { let best = 1e9, y = 1e9; for (const g of gr) { const d = Math.hypot(g[0] - x, g[2] - z); if (d < best) { best = d; y = g[1]; } } return best < 0.6 ? y : 1e9; };
    const all = []; for (let i = 0; i < sprig.o.count; i++) all.push(pos(sprig.o, i));
    const low = all.filter((p) => Math.abs(p[1] - groundAt(p[0], p[2])) < 0.15 && Math.hypot(p[0], p[2]) < 5.5 && p[3] > 0.7).sort((a, b) => b[3] - a[3])[0];
    if (low) out.push({ name: 'shrub', x: low[0], y: low[1], z: low[2], reach: 0.3 * low[3], look: 0.15, dist: 1.1 });
  }
  for (const [name, g, reach] of [['grass', grass, 0.1], ['fern', fern, 0.25]]) {
    if (!g) continue;
    const all = []; for (let i = 0; i < g.o.count; i++) all.push(pos(g.o, i));
    const p = all.filter((q) => Math.hypot(q[0], q[2]) < 5)[7] || all[0];
    out.push({ name, x: p[0], y: p[1], z: p[2], reach, look: 0.12, dist: 0.9 });
  }
  return out;
});
console.log(JSON.stringify(targets));

// Stop the app's rAF loop so the probe owns every frame (no composer pass overwrites the shot).
await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
await page.waitForTimeout(300);
const setWalker = (x, y, z, active) => page.evaluate(([x, y, z, a]) => {
  const U = window.__PUSH__;
  U.uPlayerActive.value = a;
  U.uPlayerPos.value.set(x, y, z);
  U.uPlayerTrailPos.value.set(x, y, z);
  U.uPlayerVel.value.set(0, 0, 0);
}, [x, y, z, active]);

const report = {};
const isolate = (on) => page.evaluate((on) => {
  const R = window.__RENDERER__;
  window.__SCENE__.traverse((o) => {
    if (!o.isMesh && !o.isPoints && !o.isLine && !o.isSprite) return;
    if (o.userData.__vis === undefined) o.userData.__vis = o.visible;
    const u = R.properties.get(o.material)?.uniforms;
    const keep = u && u.uPushScale && (Math.abs(u.uPushScale.value - 0.85) < 1e-3 || (u.uPushScale.value === 0 && u.uWindCanopy.value < 0.5));
    o.visible = on ? Boolean(keep) && o.userData.__vis : o.userData.__vis;
  });
}, on);
for (const t of targets) {
  await isolate(t.name === 'spruce');
  if (t.name === 'spruce') await page.evaluate(() => window.__HIDE_OTHERS__());
  // Walker comes from -x. side: eye-level elevation from -z (shows lift vs dip); top: plan (shows parting).
  const views = {
    side: [[t.x, t.y + 0.45, t.z - t.dist * 1.1], [t.x, t.y + 0.45, t.z]],
    top: [[t.x + 0.001, t.y + 0.3 + t.dist * 1.3, t.z + 0.001], [t.x, t.y, t.z]],
  };
  const shots = {
    rest: null,
    edge: [t.x - (t.reach + 0.14), t.y + 0.30, t.z],
    inside: [t.x - Math.max(0.16, t.reach * 0.35), t.y + 0.30, t.z],
  };
  report[t.name] = {};
  for (const [vn, [cam, look]] of Object.entries(views)) {
    let restBuf = null;
    for (const [k, w] of Object.entries(shots)) {
      await setWalker(...(w || [0, -100, 0]), w ? 1 : 0);
      await page.evaluate(([c, l, w]) => {
        const cam = window.__CAMERA__, R = window.__RENDERER__;
        cam.position.set(...c); cam.fov = 50; cam.up.set(0, 1, 0);
        if (Math.abs(c[1] - l[1]) > Math.hypot(c[0] - l[0], c[2] - l[2]) * 50) cam.up.set(0, 0, 1);
        cam.updateProjectionMatrix(); cam.lookAt(...l); cam.updateMatrixWorld(true);
        R.setRenderTarget(null); R.render(window.__SCENE__, cam);
        let cv = document.getElementById('__mk');
        if (!cv) { cv = document.createElement('canvas'); cv.id = '__mk'; cv.width = innerWidth; cv.height = innerHeight; cv.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99'; document.body.appendChild(cv); }
        const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height);
        if (w) { const v = new cam.position.constructor(...w).project(cam); g.fillStyle = '#f00'; g.beginPath(); g.arc((v.x * 0.5 + 0.5) * cv.width, (-v.y * 0.5 + 0.5) * cv.height, 6, 0, 7); g.fill(); }
      }, [cam, look, w]);
      const file = path.join(outDir, `${t.name}_${vn}_${k}.png`);
      await page.screenshot({ path: file });
      const raw = await sharp(file).raw().toBuffer();
      if (!restBuf) restBuf = raw;
      let s = 0; for (let i = 0; i < raw.length; i++) s += Math.abs(raw[i] - restBuf[i]);
      report[t.name][`${vn}_${k}`] = +(s / raw.length).toFixed(3);
    }
  }
}
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ targets, report }, null, 2));
console.log(JSON.stringify(report));
await browser.close();
server.close();
