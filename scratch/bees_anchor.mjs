// Reads the summit tree of the train scene: skeleton instance, lowest camera-side limb points, and
// the wildflowers near it. Usage: node scratch/bees_anchor.mjs <dist>
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './perf/lib.mjs';
const dist = path.resolve(process.argv[2]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { browser } = await launch();
const page = await (await browser.newContext({ viewport: { width: 640, height: 400 } })).newPage();
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.goto('http://scene.local/?capture&scene=train');
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
console.log(JSON.stringify(await page.evaluate(() => {
  const scene = window.__SCENE__;
  const M = window.__CAMERA__.matrixWorld.constructor; const V = window.__CAMERA__.position.constructor;
  const out = {};
  for (const name of ['deciduousTreeSkeletonsOak', 'deciduousTreeSkeletonsBeech']) {
    const inst = scene.getObjectByName(name); if (!inst) continue;
    const m = new M();
    for (let i = 0; i < inst.count; i++) {
      inst.getMatrixAt(i, m);
      const t = new V().setFromMatrixPosition(m);
      if (Math.hypot(t.x - 6.18, t.z + 1.18) > 0.2) continue;
      const pos = inst.geometry.attributes.position; const v = new V();
      const cands = [];
      let yMin = 1e9, yMax = -1e9;
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k).applyMatrix4(m);
        yMin = Math.min(yMin, v.y); yMax = Math.max(yMax, v.y);
        const dx = v.x - t.x, dz = v.z - t.z, r = Math.hypot(dx, dz);
        const ang = Math.atan2(dx, dz); // 0 = +z (toward the user's camera)
        if (r > 0.14 && r < 0.34 && Math.abs(ang) < 0.9) cands.push([+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3), +r.toFixed(3), +ang.toFixed(2)]);
      }
      cands.sort((a, b) => a[1] - b[1]);
      out.tree = { name, index: i, pos: [t.x, t.y, t.z].map((x) => +x.toFixed(3)), matrix: m.elements.map((x) => +x.toFixed(5)), yMin, yMax, lowestCameraSideLimb: cands.slice(0, 8) };
    }
  }
  const fl = []; const m = new M(); const v = new V();
  scene.traverse((o) => {
    if (!o.isInstancedMesh || !/wildflower|flower/i.test(o.name)) return;
    for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m); v.setFromMatrixPosition(m); const d = Math.hypot(v.x - 6.18, v.z + 1.18); if (d < 1.6) fl.push([o.name, +v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3), +d.toFixed(2)]); }
  });
  out.flowersNear = fl.sort((a, b) => a[4] - b[4]).slice(0, 30);
  // Canopy bottom over the tree.
  const can = scene.getObjectByName('deciduousCanopyFoliage'); let cb = 1e9;
  if (can) for (let i = 0; i < can.count; i++) { can.getMatrixAt(i, m); v.setFromMatrixPosition(m); if (Math.hypot(v.x - 6.18, v.z + 1.18) < 0.9) cb = Math.min(cb, v.y); }
  out.canopyInstanceMinY = cb;
  return out;
}), null, 1));
await browser.close();
