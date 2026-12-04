// Meshes with >= 4000 vertices: how many vertices are exact duplicates (every attribute bit-equal),
// i.e. what an exact weld (no tolerance) would remove. Use: node scratch/perf/weld_scan.mjs <dist> <case>
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  console.log((await page.evaluate(() => {
    const out = [];
    const seenGeo = new Set();
    window.__SCENE__.traverse((o) => {
      if (!o.isMesh || seenGeo.has(o.geometry)) return;
      const g = o.geometry; seenGeo.add(g);
      const v = g.attributes.position.count;
      if (v < 4000 || g.morphAttributes.position) return;
      const attrs = Object.values(g.attributes);
      const map = new Map();
      for (let i = 0; i < v; i++) {
        let key = '';
        for (const a of attrs) for (let c = 0; c < a.itemSize; c++) key += a.getComponent ? a.getComponent(i, c) + ',' : a.array[i * a.itemSize + c] + ',';
        if (!map.has(key)) map.set(key, map.size);
      }
      const idx = g.index ? g.index.count : v;
      let chain = []; for (let p = o; p && p !== window.__SCENE__; p = p.parent) chain.push(p.name || p.type);
      out.push(`${chain.slice(0, 2).join('<').padEnd(36)} v ${String(v).padStart(7)} unique ${String(map.size).padStart(7)} (${(100 * map.size / v).toFixed(0)}%) idx/v ${(idx / v).toFixed(2)} inst ${o.isInstancedMesh ? o.count : 1} ${o.isSkinnedMesh ? 'SKINNED' : ''}`);
    });
    return out.sort((a, b) => +b.match(/ v +(\d+)/)[1] - +a.match(/ v +(\d+)/)[1]);
  })).join('\n'));
} finally { await browser.close(); }
