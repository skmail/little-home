// Lists the scene's meshes outside the round room that reach into its volume (rocketRoom.ts):
// any point of their triangles (a barycentric grid, so a big face with every corner outside still
// counts) inside the room's wall radius between its floor and loft ceiling, in the room's frame.
// Use: node scratch/rocket/roomIntruders.mjs <distDir>
import { launch } from '../lib/probe.mjs';

const p = await launch({ dist: process.argv[2], query: '?scene=modern&control=first&probe&solo=rocketTower' });
try {
  const out = await p.page.evaluate(() => {
    const T = window.__THREE__;
    const room = window.__SCENE__.getObjectByName('rocketRoundRoom');
    room.updateWorldMatrix(true, true);
    const inv = room.matrixWorld.clone().invert();
    const hits = new Map();
    const v = new T.Vector3();
    window.__SCENE__.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      for (let a = o; a; a = a.parent) if (a === room) return;
      const pos = o.geometry.attributes.position;
      const m = new T.Matrix4().multiplyMatrices(inv, o.matrixWorld);
      const insts = o.isInstancedMesh ? o.count : 1;
      const im = new T.Matrix4();
      for (let k = 0; k < insts; k++) {
        const mm = m.clone();
        if (o.isInstancedMesh) { o.getMatrixAt(k, im); mm.multiply(im); }
        const idx = o.geometry.index;
        const triCount = idx ? idx.count / 3 : pos.count / 3;
        const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3();
        for (let t = 0; t < triCount; t++) {
          const [i0, i1, i2] = [0, 1, 2].map((q) => (idx ? idx.getX(t * 3 + q) : t * 3 + q));
          a.fromBufferAttribute(pos, i0).applyMatrix4(mm);
          b.fromBufferAttribute(pos, i1).applyMatrix4(mm);
          c.fromBufferAttribute(pos, i2).applyMatrix4(mm);
          const N = 6;
          for (let u = 0; u <= N; u++) for (let w = 0; w <= N - u; w++) {
            v.copy(a).multiplyScalar(1 - (u + w) / N).addScaledVector(b, u / N).addScaledVector(c, w / N);
            const r = Math.hypot(v.x, v.z);
            if (v.y > 0.01 && v.y < 1.75 && r < 0.9) {
              const key = `${o.name || o.type} under ${o.parent?.name} [${o.material?.type} ${JSON.stringify(o.material?.userData)} ${o.geometry.attributes.position.count} verts] inst ${k}`;
              const h = hits.get(key) || { n: 0, minR: 9, phi: 0, y: 0, box: [9, -9, 9, -9] };
              h.n++;
              const phi = Math.atan2(v.x, v.z);
              h.box = [Math.min(h.box[0], phi), Math.max(h.box[1], phi), Math.min(h.box[2], v.y), Math.max(h.box[3], v.y)];
              if (r < h.minR) { h.minR = r; h.phi = phi; h.y = v.y; }
              hits.set(key, h);
            }
          }
        }
      }
    });
    return [...hits.entries()].map(([k, h]) => `${k}: ${h.n} points, deepest r ${h.minR.toFixed(3)} at phi ${h.phi.toFixed(2)} y ${h.y.toFixed(3)}; phi ${h.box[0].toFixed(2)}..${h.box[1].toFixed(2)}, y ${h.box[2].toFixed(2)}..${h.box[3].toFixed(2)}`);
  });
  console.log(out.join('\n') || 'none');
} finally {
  await p.close();
}
