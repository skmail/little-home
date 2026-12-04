// GPU cost per scene group: hides one group at a time (serial removal, base and removed runs
// alternate, best of rounds by median), in the probe's own GPU process time.
// Use: node scratch/perf/group_cost.mjs <case> <dist> [path]   path = dotted child indices to descend
//   (e.g. "12" ranks the children of top-level child 12). Prints groups saving >= 0.15 ms.
import path from 'node:path';
import { launch, openCase, measure } from './lib.mjs';
const [caseName, distArg, at = ''] = process.argv.slice(2);
const dist = path.resolve(distArg);
const { browser, gpuNs } = await launch();
try {
  const { page } = await openCase(browser, dist, caseName);
  const list = await page.evaluate((at) => {
    let node = window.__SCENE__;
    for (const i of at.split('.').filter(Boolean)) node = node.children[+i];
    window.__GROUP_ROOT__ = node;
    return node.children.map((c, i) => {
      let tris = 0, meshes = 0;
      c.traverse((o) => { if (o.isMesh && o.geometry) { meshes++; const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position?.count ?? 0) / 3 * (o.isInstancedMesh ? o.count : 1); } });
      return { i, name: c.name || c.type, meshes, tris: Math.round(tris), visible: c.visible };
    });
  }, at);
  const rounds = 3, frames = 40;
  const rows = [];
  for (const g of list) {
    if (!g.visible || g.meshes === 0) continue;
    const saves = [];
    for (let r = 0; r < rounds; r++) {
      const a = (await measure(page, gpuNs, frames)).gpu;
      await page.evaluate((i) => { window.__GROUP_ROOT__.children[i].visible = false; }, g.i);
      const b = (await measure(page, gpuNs, frames)).gpu;
      await page.evaluate((i) => { window.__GROUP_ROOT__.children[i].visible = true; }, g.i);
      saves.push(a - b);
    }
    saves.sort((x, y) => x - y);
    rows.push({ ...g, save: saves[1], lo: saves[0], hi: saves[2] });
  }
  rows.sort((x, y) => y.save - x.save);
  for (const r of rows) if (r.save >= 0.15) console.log(`${String(r.i).padStart(3)} ${r.name.slice(0, 34).padEnd(34)} saves ${r.save.toFixed(2)} ms (${r.lo.toFixed(2)}..${r.hi.toFixed(2)})  meshes ${r.meshes}  tris ${r.tris}`);
  console.log(`${rows.length} groups measured, ${rows.filter((r) => r.save < 0.15).length} under 0.15 ms`);
} finally { await browser.close(); }
