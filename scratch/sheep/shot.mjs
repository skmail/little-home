// Sheep refine shots: the user's report camera, plus a head close-up and a side view framed on
// sheep instance #1 in its own space (so they follow it wherever it grazes).
// Use: node scratch/sheep/shot.mjs <dist> <prefix> [views]  -> scratch/sheep/<prefix>_<view>.jpg
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { launch } from '../perf/lib.mjs';

const [dist, prefix, only] = process.argv.slice(2);
const OUT = path.join(import.meta.dirname);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };
// world: [px,py,pz, tx,ty,tz, fov]; local: same in sheep-local units (+x to the muzzle, +y up).
const VIEWS = {
  // The user's report (2026-12-05_20-58-36-954).
  report: { world: [2.643, 3.362, -0.446, -0.634, 1.344, -3.603, 23] },
  // Front 3/4 head close-up, the camera ~0.5 units from the head.
  head: { local: [0.60, 0.28, 0.24, 0.21, 0.215, 0.0, 30] },
  // Side view at ~0.8 units.
  side: { local: [0.02, 0.24, 0.80, 0.02, 0.17, 0.0, 30] },
  // Tight eye check (diagnostic).
  eye: { local: [0.36, 0.25, 0.24, 0.19, 0.225, 0.03, 16] },
  // The user's camera, zoomed on the flock (diagnostic).
  reportZoom: { world: [2.643, 3.362, -0.446, -0.45, 1.40, -3.55, 7] },
};
const { browser } = await launch();
const ctx = await browser.newContext({ viewport: { width: 838, height: 644 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname; const f = path.join(path.resolve(dist), p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.goto('http://scene.local/?probe=1&effect=amberink', { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
await page.waitForTimeout(1500);
await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
await page.addStyleTag({ content: 'body * { visibility: hidden !important; } canvas { visibility: visible !important; }' });
// One settle at a fixed clock, so every dist shows the flock in the same pose.
await page.evaluate(() => { for (let k = 0; k < 90; k++) window.__STEP_FRAME__(10000 + k * (1000 / 60)); });
for (const [name, v] of Object.entries(VIEWS)) {
  if (only && !only.split(',').includes(name)) continue;
  await page.evaluate((v) => {
    let c = v.world;
    const flock = window.__SCENE__.getObjectByName('sculptedSheepFlock');
    if (v.local) {
      flock.updateMatrixWorld(true);
      const M = new window.__THREE__.Matrix4();
      flock.getMatrixAt(1, M);
      M.premultiply(flock.matrixWorld);
      const P = new window.__THREE__.Vector3(v.local[0], v.local[1], v.local[2]).applyMatrix4(M);
      const T = new window.__THREE__.Vector3(v.local[3], v.local[4], v.local[5]).applyMatrix4(M);
      c = [P.x, P.y, P.z, T.x, T.y, T.z, v.local[6]];
      // Close views: drop the instances and meshes between the lens and the sheep (ferns, grass),
      // so the sheep is seen whole. Rays go to a grid of points over the sheep's local box.
      const THREE = window.__THREE__;
      const rc = new THREE.Raycaster();
      const hidden = new Set();
      const zero = new THREE.Matrix4().makeScale(0, 0, 0);
      window.__HIDDEN__ = [];
      for (let i = 0; i <= 6; i++) for (let j = 0; j <= 4; j++) for (const lz of [-0.06, 0, 0.06]) {
        const Q = new THREE.Vector3(-0.17 + i * 0.07, 0.02 + j * 0.065, lz).applyMatrix4(M);
        const dir = Q.clone().sub(P); const far = dir.length(); dir.normalize();
        rc.set(P, dir); rc.far = far - 0.02;
        for (const h of rc.intersectObjects(window.__SCENE__.children, true)) {
          const o = h.object;
          if (o === flock || /terrain|sheep/i.test(o.name)) continue;
          // The ground is one big unnamed mesh: keep anything larger than a shrub.
          if (!o.isInstancedMesh) { if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere(); if (o.geometry.boundingSphere.radius > 1.5) continue; }
          const key = o.uuid + ':' + (h.instanceId ?? '-');
          if (hidden.has(key)) continue; hidden.add(key);
          if (o.isInstancedMesh && h.instanceId !== undefined) {
            const old = new THREE.Matrix4(); o.getMatrixAt(h.instanceId, old);
            window.__HIDDEN__.push([o, h.instanceId, old]);
            o.setMatrixAt(h.instanceId, zero); o.instanceMatrix.needsUpdate = true;
          } else if (o.visible) { window.__HIDDEN__.push([o]); o.visible = false; }
        }
      }
    }
    window.__SET_CAMERA__(...c);
    // The orbit controls clamp to a 2.8 minimum distance: put the close camera back and render again.
    if (v.local) {
      // Close views look at the sculpt: no depth of field, and sheep #1 holds its head half up
      // (a fixed pose, the same in every dist) so the face is seen.
      window.__DOF0__ ??= window.__LENS__.uDofStrength.value;
      window.__LENS__.uDofStrength.value = 0;
      const anim = flock.geometry.getAttribute('aSheepAnim');
      window.__ANIM1__ = [anim.getX(1), anim.getY(1), anim.getW(1)];
      anim.setXYZW(1, v.pitch ?? 0.08, 0.0, anim.getZ(1), 0.0); anim.needsUpdate = true;
      const cam = window.__CAMERA__;
      // The scene camera's near plane is 0.5: a walker-distance view needs a closer one.
      window.__NEAR0__ ??= cam.near;
      cam.near = 0.05; cam.updateProjectionMatrix();
      cam.position.set(c[0], c[1], c[2]); cam.lookAt(c[3], c[4], c[5]); cam.updateMatrixWorld(true);
      window.__RENDER_FRAME__();
    }
  }, v);
  const buf = await page.screenshot({ type: 'png' });
  await sharp(buf).jpeg({ quality: 88 }).toFile(path.join(OUT, `${prefix}_${name}.jpg`));
  console.log('wrote', `${prefix}_${name}.jpg`);
  const nHidden = await page.evaluate(() => {
    const list = window.__HIDDEN__ || []; window.__HIDDEN__ = [];
    if (window.__DOF0__ !== undefined) window.__LENS__.uDofStrength.value = window.__DOF0__;
    if (window.__NEAR0__ !== undefined) { window.__CAMERA__.near = window.__NEAR0__; window.__CAMERA__.updateProjectionMatrix(); }
    if (window.__ANIM1__) { const flock = window.__SCENE__.getObjectByName('sculptedSheepFlock'); const a = flock.geometry.getAttribute('aSheepAnim'); a.setXYZW(1, window.__ANIM1__[0], window.__ANIM1__[1], a.getZ(1), window.__ANIM1__[2]); a.needsUpdate = true; window.__ANIM1__ = null; }
    for (const [o, id, old] of list) { if (old) { o.setMatrixAt(id, old); o.instanceMatrix.needsUpdate = true; } else o.visible = true; }
    return list.map(([o]) => o.name || o.type).join(',');
  });
  if (nHidden) console.log('  hid', nHidden);
}
console.log('errors:', errors.length ? errors.join(' | ') : 'none');
await browser.close();
