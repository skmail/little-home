// Bollard placement probe: shoots each path bollard of the modern scene from above and from walking
// eye height, and reports how far each stands inside the island edge.
// Use: node scratch/rocket/bollards.mjs <outDir> [devUrl=http://localhost:5173/]
import path from 'node:path';
import fs from 'node:fs';
import { launch } from '../lib/probe.mjs';

const outDir = process.argv[2];
const devUrl = process.argv[3] || 'http://localhost:5173/';
fs.mkdirSync(outDir, { recursive: true });
const p = await launch({ devUrl, query: '?probe&scene=modern&solo=rocketTower', viewport: { width: 900, height: 700 } });
try {
  const posts = await p.page.evaluate(() => {
    const g = window.__SCENE__.getObjectByName('modernPathBollards');
    const box = new window.__THREE__.Box3();
    // After the merge the posts are one mesh: find each post as a cluster of vertices.
    const pts = [];
    g.traverse((o) => {
      if (!o.isMesh) return;
      const pos = o.geometry.getAttribute('position');
      const v = new window.__THREE__.Vector3();
      for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld); pts.push([v.x, v.y, v.z]); }
    });
    const clusters = [];
    for (const q of pts) {
      let c = clusters.find((k) => Math.hypot(k.x - q[0], k.z - q[2]) < 0.3);
      if (!c) clusters.push((c = { x: q[0], z: q[2], minY: q[1], maxY: q[1] }));
      c.minY = Math.min(c.minY, q[1]); c.maxY = Math.max(c.maxY, q[1]);
    }
    // What is under each post: cast a ray down from above and report the first hit outside the bollards.
    const ray = new window.__THREE__.Raycaster();
    return clusters.map((c) => {
      ray.set(new window.__THREE__.Vector3(c.x, c.maxY + 2, c.z), new window.__THREE__.Vector3(0, -1, 0));
      const hit = ray.intersectObjects(window.__SCENE__.children, true).find((h) => !g.getObjectById(h.object.id) && h.object.visible);
      return { ...c, r: Math.hypot(c.x, c.z), under: hit ? { name: hit.object.name || hit.object.parent?.name, y: hit.point.y } : null };
    });
  });
  for (const b of posts) console.log(`bollard at ${b.x.toFixed(2)}, ${b.z.toFixed(2)}  r ${b.r.toFixed(2)}  base y ${b.minY.toFixed(3)}  under: ${b.under ? `${b.under.name} at y ${b.under.y.toFixed(3)} (gap ${(b.minY - b.under.y).toFixed(3)})` : 'nothing'}`);
  for (const [i, b] of posts.entries()) {
    await p.setCamera([b.x, b.minY + 3.2, b.z + 0.01], [b.x, b.minY, b.z], 50);
    await p.shot(path.join(outDir, `top_${i}.jpg`));
    await p.setCamera([b.x - 0.4, b.minY + 0.35, b.z - 1.0], [b.x, b.minY + 0.15, b.z], 50);
    await p.shot(path.join(outDir, `eye_${i}.jpg`));
  }
  p.assertClean();
} finally {
  await p.close();
}
