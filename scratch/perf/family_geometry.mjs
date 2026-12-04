// Geometry layout of one material family: vertices, indices, reuse (indices per vertex), attributes,
// instancing, shadow casting. Use: node scratch/perf/family_geometry.mjs <dist> <case> <keyPrefix>
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName, prefix] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  console.log(JSON.stringify(await page.evaluate((prefix) => {
    const rows = [];
    window.__SCENE__.traverse((o) => {
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m || !m.customProgramCacheKey || !String(m.customProgramCacheKey()).startsWith(prefix)) return;
      const g = o.geometry;
      const v = g.attributes.position.count;
      const idx = g.index ? g.index.count : 0;
      rows.push({
        name: o.name, visible: o.visible, inst: o.isInstancedMesh ? o.count : 0, verts: v, indices: idx,
        reuse: idx ? +(idx / v).toFixed(2) : 0, drawRange: g.drawRange.count,
        attrs: Object.entries(g.attributes).map(([k, a]) => `${k}${a.itemSize}${a.array.constructor.name[0]}${a.isInterleavedBufferAttribute ? 'i' : ''}`).join(' '),
        cast: o.castShadow, recv: o.receiveShadow, side: m.side, alphaTest: m.alphaTest, transparent: m.transparent,
      });
    });
    return rows;
  }, prefix), null, 0).replaceAll('},{', '},\n{'));
} finally { await browser.close(); }
