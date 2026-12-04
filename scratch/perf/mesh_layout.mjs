// Geometry layout of named meshes: vertices, indices, indices per vertex, attributes (size, type),
// instance count, castShadow, and whether a dynamic shadow pass draws it.
// Use: node scratch/perf/mesh_layout.mjs <dist> <case> name[,name...]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName, names] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  console.log((await page.evaluate((names) => {
    const want = new Set(names.split(','));
    const out = [];
    const hs = window.__HYBRID_SHADOWS__;
    const dyn = new Set(hs.dynamicCasters ?? []);
    window.__SCENE__.traverse((o) => {
      if (!o.isMesh) return;
      let hit = false; for (let p = o; p; p = p.parent) if (want.has(p.name)) hit = true;
      if (!hit) return;
      const g = o.geometry;
      const v = g.attributes.position.count;
      const idx = g.index ? g.index.count : v;
      const attrs = Object.entries(g.attributes).map(([k, a]) => `${k}:${a.itemSize}${a.array.constructor.name.replace('Array', '')}${a.isInterleavedBufferAttribute ? 'i' : ''}${a.normalized ? 'n' : ''}`).join(' ');
      const bytes = Object.values(g.attributes).reduce((s, a) => s + a.itemSize * a.array.BYTES_PER_ELEMENT, 0);
      out.push(`${(o.name || o.parent.name).padEnd(24)} v ${v} idx ${idx} (${(idx / v).toFixed(2)}/v) inst ${o.isInstancedMesh ? o.count : 1} ${bytes} B/v  cast ${o.castShadow} dyn ${dyn.has(o)}  ${attrs}  mat ${o.material.type}`);
    });
    return out;
  }, names)).join('\n'));
} finally { await browser.close(); }
