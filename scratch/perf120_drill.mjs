// Serial removal A/B for the 120 fps work: which mesh holds the frame time?
// Use: node scratch/perf120_drill.mjs <case> [<dist>] [--top=30] [--min-tris=0] [--pairs=3] [--families]
//   case      one of scratch/perf/lib.mjs CASES (classic-orbit, modern-orbit, ...)
//   no dist   builds the working tree first (scratch/perf/dist_now)
// Hides one renderable at a time and steps whole live frames. Base and hidden runs alternate, so a
// drift in machine load hits both. Columns: gpu = GPU ms per frame saved (the probe's own process,
// other apps do not change it), wall = wall ms saved (valid only on a quiet GPU).
// One mesh resolves to about +-0.3 ms; read the family sums and the top rows, not the small ones.
// Timer queries break the pass on Apple GPUs, so removal is the per-part instrument here.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, buildDist, gpuLoad, launch, measure, openCase, quantile } from './perf/lib.mjs';

const args = process.argv.slice(2);
const flag = (name, def) => (args.find((a) => a.startsWith(`--${name}=`)) || `--${name}=${def}`).slice(name.length + 3);
const [caseName, distArg] = args.filter((a) => !a.startsWith('--'));
const dist = distArg ? path.resolve(distArg) : buildDist();
const top = +flag('top', 30);
const minTris = +flag('min-tris', 0);
const FRAMES = 24;
const PAIRS = +flag('pairs', 3);
const familiesOnly = args.includes('--families');

const load = await gpuLoad();
console.log(`GPU load before the probe: ${load.total} % (${load.rows.map((r) => `${r.name} ${r.pct}`).join(', ') || 'idle'})`);

const { browser, gpuNs } = await launch();
try {
  const { page } = await openCase(browser, dist, caseName);
  const list = await page.evaluate(() => {
    const objs = [];
    window.__SCENE__.traverse((o) => { if (o.isMesh || o.isPoints || o.isLine) objs.push(o); });
    window.__DRILL__ = objs;
    return objs.map((o, i) => {
      const g = o.geometry;
      const n = g.index ? g.index.count : g.attributes.position ? g.attributes.position.count : 0;
      const inst = o.isInstancedMesh ? o.count : g.isInstancedBufferGeometry ? g.instanceCount : 1;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      const key = m.customProgramCacheKey ? String(m.customProgramCacheKey()) : '';
      let p = o.parent;
      let chain = '';
      while (p && p !== window.__SCENE__) { if (p.name) chain = p.name + '/' + chain; p = p.parent; }
      return {
        i,
        name: chain + (o.name || `(${o.type})`),
        tris: Math.round((n / 3) * (Number.isFinite(inst) ? inst : 1)),
        // A custom key is short; the default key is the whole onBeforeCompile source.
        family: m.type.replace('Mesh', '').replace('Material', '') + (key && key.length < 60 ? ':' + key.replace(/[_\d.]+$/, '') : ''),
        flags: (m.transparent ? 'T' : '') + (m.alphaTest > 0 ? 'A' : '') + (m.side === 2 ? 'D' : ''),
        visible: o.visible,
      };
    });
  });
  const setHidden = (ids, hidden) => page.evaluate(({ ids, hidden }) => {
    for (const i of ids) window.__DRILL__[i].visible = !hidden;
  }, { ids, hidden });
  // Median over alternating base/hidden pairs of what hiding `ids` saves.
  const saved = async (ids) => {
    const gpu = [];
    const wall = [];
    let base = 0;
    for (let r = 0; r < PAIRS; r++) {
      const a = await measure(page, gpuNs, FRAMES);
      await setHidden(ids, true);
      const b = await measure(page, gpuNs, FRAMES);
      await setHidden(ids, false);
      gpu.push(a.gpu - b.gpu);
      wall.push(quantile(a.times, 0.5) - quantile(b.times, 0.5));
      base = a.gpu;
    }
    return { gpu: +quantile(gpu, 0.5).toFixed(2), wall: +quantile(wall, 0.5).toFixed(2), base };
  };

  const shown = list.filter((o) => o.visible);
  const all = await saved(shown.map((o) => o.i));
  console.log(`${caseName}: frame ${all.base.toFixed(2)} ms gpu; all ${shown.length} renderables hidden saves ${all.gpu} ms gpu (${all.wall} ms wall); the rest is post, shadows and clears`);

  const families = new Map();
  for (const o of shown) (families.get(o.family) ?? families.set(o.family, []).get(o.family)).push(o);
  console.log('\nby material family (all its meshes hidden together):');
  const famRows = [];
  for (const [family, members] of families) {
    const s = await saved(members.map((o) => o.i));
    famRows.push({ family, meshes: members.length, tris: members.reduce((a, o) => a + o.tris, 0), ...s });
  }
  famRows.sort((a, b) => b.gpu - a.gpu);
  for (const r of famRows) console.log(`  gpu ${String(r.gpu).padStart(6)}  wall ${String(r.wall).padStart(6)}  ${String(r.tris).padStart(8)} tris  ${String(r.meshes).padStart(3)} meshes  ${r.family}`);

  console.log(`\nby mesh (top ${top}):`);
  const rows = [];
  for (const o of familiesOnly ? [] : shown) {
    if (o.tris < minTris) continue;
    rows.push({ ...o, ...(await saved([o.i])) });
  }
  rows.sort((a, b) => b.gpu - a.gpu);
  for (const r of rows.slice(0, top)) console.log(`  gpu ${String(r.gpu).padStart(6)}  wall ${String(r.wall).padStart(6)}  ${String(r.tris).padStart(8)} tris  ${r.flags.padEnd(3)} ${r.family.padEnd(34)} ${r.name}`);

  const outFile = path.join(ROOT, 'scratch/perf', `drill_${caseName}.json`);
  fs.writeFileSync(outFile, JSON.stringify({ gpuLoadBefore: load, all, families: famRows, meshes: rows }, null, 1));
  console.log(`\nfull list: ${path.relative(ROOT, outFile)}`);
} finally {
  await browser.close();
}
