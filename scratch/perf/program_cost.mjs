// GPU cost per shader program: hides every mesh drawn with one program at a time (serial removal,
// base and removed runs alternate, median of 3), in the probe's own GPU process time. A program
// shared by many objects shows here even when each object is cheap alone (group_cost.mjs).
// Use: node scratch/perf/program_cost.mjs <case> <dist>
import path from 'node:path';
import { launch, openCase, measure } from './lib.mjs';
const [caseName, distArg] = process.argv.slice(2);
const { browser, gpuNs } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  const list = await page.evaluate(() => {
    const renderer = window.__COMPOSER__.renderer;
    const byProg = new Map();
    window.__PROG_MESHES__ = byProg;
    window.__SCENE__.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      const prog = renderer.properties.get(m)?.currentProgram;
      if (!prog) return;
      if (!byProg.has(prog.id)) byProg.set(prog.id, { name: prog.name, meshes: [], names: new Set(), tris: 0 });
      const e = byProg.get(prog.id);
      e.meshes.push(o);
      e.names.add(o.name || '?');
      const g = o.geometry;
      e.tris += ((g.index ? g.index.count : g.attributes.position?.count ?? 0) / 3) * (o.isInstancedMesh ? o.count : 1);
    });
    return [...byProg].map(([id, e]) => ({ id, name: e.name, n: e.meshes.length, tris: Math.round(e.tris), examples: [...e.names].slice(0, 4).join(', ') }));
  });
  const rows = [];
  for (const p of list) {
    const saves = [];
    for (let r = 0; r < 3; r++) {
      const a = (await measure(page, gpuNs, 40)).gpu;
      await page.evaluate((id) => { for (const o of window.__PROG_MESHES__.get(id).meshes) o.visible = false; }, p.id);
      const b = (await measure(page, gpuNs, 40)).gpu;
      await page.evaluate((id) => { for (const o of window.__PROG_MESHES__.get(id).meshes) o.visible = true; }, p.id);
      saves.push(a - b);
    }
    saves.sort((x, y) => x - y);
    rows.push({ ...p, save: saves[1], lo: saves[0], hi: saves[2] });
  }
  rows.sort((x, y) => y.save - x.save);
  for (const r of rows.slice(0, 14)) console.log(`${r.save.toFixed(2).padStart(5)} ms (${r.lo.toFixed(2)}..${r.hi.toFixed(2)})  ${String(r.name).slice(0, 26).padEnd(26)} meshes ${String(r.n).padStart(3)}  tris ${String(r.tris).padStart(7)}  ${r.examples.slice(0, 70)}`);
  console.log(`${rows.length} programs`);
} finally { await browser.close(); }
