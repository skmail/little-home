// Identifies opaque meshes with a world bounding radius over R: parent chain, depth state, renderOrder.
// Use: node scratch/perf/mesh_ident.mjs <dist> <case> [R=4]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName, R = '4'] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  console.log((await page.evaluate((R) => {
    const out = [];
    window.__SCENE__.traverseVisible((o) => {
      if (!o.isMesh || o.isInstancedMesh) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (m.transparent) return;
      const g = o.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      const r = g.boundingSphere.radius * o.matrixWorld.getMaxScaleOnAxis();
      if (r <= R) return;
      const chain = []; for (let p = o; p && p !== window.__SCENE__; p = p.parent) chain.push(`${p.name || p.type}#${p.parent ? p.parent.children.indexOf(p) : -1}`);
      out.push(`${r.toFixed(1)} ${chain.join(' < ')} | ${m.type} depthTest ${m.depthTest} depthWrite ${m.depthWrite} side ${m.side} renderOrder ${o.renderOrder} frustumCulled ${o.frustumCulled} geo ${g.type} uniforms ${m.uniforms ? Object.keys(m.uniforms).slice(0, 6).join(',') : '-'}`);
    });
    return out;
  }, +R)).join('\n'));
} finally { await browser.close(); }
