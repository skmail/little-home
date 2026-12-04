// Opaque, non-instanced visible meshes with a world bounding radius over R: name, radius, triangles, program key.
// Use: node scratch/perf/big_meshes.mjs <dist> <case> [R=2]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName, R = '2'] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  const rows = await page.evaluate((R) => {
    const out = [];
    window.__SCENE__.traverseVisible((o) => {
      if (!o.isMesh || o.isInstancedMesh) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (m.transparent) return;
      const g = o.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      const r = g.boundingSphere.radius * o.matrixWorld.getMaxScaleOnAxis();
      if (r > R) out.push(`${r.toFixed(1).padStart(5)}  ${(o.name || o.parent?.name || '?').slice(0, 30).padEnd(30)} tris ${Math.round((g.index ? g.index.count : g.attributes.position.count) / 3)}  ${m.type} ${m.customProgramCacheKey ? m.customProgramCacheKey().slice(0, 30) : ''} ${m.alphaTest ? 'alphaTest' : ''}`);
    });
    return out.sort().reverse();
  }, +R);
  console.log(rows.join('\n'));
} finally { await browser.close(); }
