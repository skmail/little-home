// Visible ShaderMaterial / RawShaderMaterial meshes: name, triangles, blend state, bounding radius.
// Use: node scratch/perf/shader_meshes.mjs <dist> <case>
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  console.log((await page.evaluate(() => {
    const rows = [];
    window.__SCENE__.traverse((o) => {
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m || !m.isShaderMaterial) return;
      let vis = true; for (let p = o; p; p = p.parent) vis &&= p.visible;
      const g = o.geometry; g.computeBoundingSphere?.();
      rows.push(`${o.name || o.type} vis=${vis} type=${o.type} tris=${g.index ? g.index.count / 3 : g.attributes.position.count / 3} inst=${o.count ?? ''} transp=${m.transparent} depthW=${m.depthWrite} depthT=${m.depthTest} blend=${m.blending} side=${m.side} r=${g.boundingSphere?.radius.toFixed(1)} order=${o.renderOrder}`);
    });
    return rows;
  })).join('\n'));
} finally { await browser.close(); }
