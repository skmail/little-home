// Shadow-camera fit at the scene's sun (look system step 11c): every shadow caster and receiver, in
// the key light's shadow-camera space, against the camera's box (left/right/top/bottom, near/far).
// A point outside the box casts or gets no shadow (cut-off shadows). Also prints the ground size of
// one shadow texel along the sun (texel / sin(elevation)): the blockiness of a low sun's shadow.
// Meshes: every vertex (world matrix); instanced meshes: each instance's geometry box corners.
// Use: node scratch/look/shadow_bounds.mjs <dist> [--cases=classic-orbit,modern-orbit,train-orbit] [--query=&effect=goldenEvening]
import path from 'node:path';
import { launch, openCase, SCENES } from '../perf/lib.mjs';

const [dist] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flag = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
if (!dist) throw new Error('use: node scratch/look/shadow_bounds.mjs <dist> [--cases=a,b] [--query=&effect=x]');
const cases = flag('cases', SCENES.map((s) => `${s}-orbit`).join(',')).split(',');
const query = flag('query', '');

const { browser } = await launch();
try {
  for (const name of cases) {
    const { page } = await openCase(browser, path.resolve(dist), name, { query });
    const r = await page.evaluate(() => {
      const THREE = window.__THREE__;
      const key = window.__HYBRID_SHADOWS__.keyLight;
      key.updateMatrixWorld();
      key.target.updateMatrixWorld();
      key.shadow.updateMatrices(key);
      const cam = key.shadow.camera;
      const inv = cam.matrixWorldInverse;
      const box = { left: cam.left, right: cam.right, top: cam.top, bottom: cam.bottom, near: cam.near, far: cam.far };
      const sets = { cast: { n: 0, out: 0, min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9], who: {} }, recv: { n: 0, out: 0, min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9], who: {} } };
      const v = new THREE.Vector3();
      const m = new THREE.Matrix4();
      const im = new THREE.Matrix4();
      const add = (s, p, label) => {
        // Light view looks down -z: depth = -z.
        const x = p.x, y = p.y, d = -p.z;
        s.n++;
        const c = [x, y, d];
        for (let i = 0; i < 3; i++) { s.min[i] = Math.min(s.min[i], c[i]); s.max[i] = Math.max(s.max[i], c[i]); }
        if (x < box.left || x > box.right || y < box.bottom || y > box.top || d < box.near || d > box.far) {
          s.out++;
          s.who[label] = (s.who[label] ?? 0) + 1;
        }
      };
      const label = (o) => {
        let c = o;
        while (c && !c.name) c = c.parent;
        return c?.name || o.type;
      };
      window.__SCENE__.updateMatrixWorld(true);
      window.__SCENE__.traverseVisible((o) => {
        if (!o.isMesh || !o.geometry?.attributes?.position) return;
        const targets = [o.castShadow && sets.cast, o.receiveShadow && sets.recv].filter(Boolean);
        if (!targets.length) return;
        const g = o.geometry;
        const lab = label(o);
        if (o.isInstancedMesh || o.isBatchedMesh) {
          if (!g.boundingBox) g.computeBoundingBox();
          const b = g.boundingBox;
          const count = o.isInstancedMesh ? o.count : 0;
          const mats = [];
          if (o.isInstancedMesh) for (let i = 0; i < count; i++) { o.getMatrixAt(i, im); mats.push(im.clone()); }
          else { o.computeBoundingBox(); mats.push(new THREE.Matrix4()); }
          const bb = o.isBatchedMesh ? o.boundingBox : b;
          for (const mi of mats) {
            m.multiplyMatrices(inv, o.matrixWorld).multiply(mi);
            for (let k = 0; k < 8; k++) {
              v.set(k & 1 ? bb.max.x : bb.min.x, k & 2 ? bb.max.y : bb.min.y, k & 4 ? bb.max.z : bb.min.z).applyMatrix4(m);
              for (const s of targets) add(s, v, lab);
            }
          }
          return;
        }
        m.multiplyMatrices(inv, o.matrixWorld);
        const pos = g.attributes.position;
        const step = Math.max(1, Math.floor(pos.count / 20000));
        for (let i = 0; i < pos.count; i += step) {
          v.fromBufferAttribute(pos, i).applyMatrix4(m);
          for (const s of targets) add(s, v, lab);
        }
      });
      const dir = key.position.clone().sub(key.target.position).normalize();
      const elev = Math.asin(dir.y) * 180 / Math.PI;
      const texel = (box.right - box.left) / key.shadow.mapSize.x;
      const fmt = (s) => ({
        x: [s.min[0], s.max[0]].map((a) => +a.toFixed(2)),
        y: [s.min[1], s.max[1]].map((a) => +a.toFixed(2)),
        depth: [s.min[2], s.max[2]].map((a) => +a.toFixed(2)),
        points: s.n,
        outside: s.out,
        who: Object.entries(s.who).sort((a, b) => b[1] - a[1]).slice(0, 6),
      });
      return {
        sun: key.position.toArray().map((a) => +a.toFixed(2)),
        elevation: +elev.toFixed(1),
        box,
        texelAcross: +texel.toFixed(4),
        texelAlongSun: +(texel / Math.sin(elev * Math.PI / 180)).toFixed(4),
        cast: fmt(sets.cast),
        recv: fmt(sets.recv),
      };
    });
    console.log(`${name}${query}:`, JSON.stringify(r));
    await page.context().close();
  }
} finally {
  await browser.close();
}
