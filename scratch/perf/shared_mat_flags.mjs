// Materials shared by meshes whose program-relevant flags differ (instancing, instance colour,
// receiveShadow, skinning, morph, batching): three re-resolves the program each time it alternates.
// Use: node scratch/perf/shared_mat_flags.mjs <dist> <case>
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  console.log(JSON.stringify(await page.evaluate(() => {
    const by = new Map();
    window.__SCENE__.traverse((o) => {
      if (!o.material || !o.visible) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        const f = [o.isInstancedMesh ? 'inst' : '', o.instanceColor ? 'icol' : '', o.receiveShadow ? 'rs' : '', o.isSkinnedMesh ? 'skin' : '', o.morphTargetInfluences ? 'morph' : '', o.isBatchedMesh ? 'batch' : '', o.geometry?.attributes?.color ? 'vcol' : '', o.geometry?.attributes?.tangent ? 'tan' : ''].filter(Boolean).join('+') || 'plain';
        if (!by.has(m)) by.set(m, new Map());
        const g = by.get(m);
        (g.get(f) ?? g.set(f, []).get(f)).push(o.name || o.type);
      }
    });
    const out = [];
    for (const [m, g] of by) if (g.size > 1) out.push({ id: m.id, type: m.type, name: m.name, users: Object.fromEntries([...g].map(([k, v]) => [k, `${v.length}: ${v.slice(0, 4).join(',')}`])) });
    return out;
  }), null, 1));
} finally { await browser.close(); }
