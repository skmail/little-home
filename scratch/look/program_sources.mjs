// Proves two dists compile the same shaders. For every live program it hashes three's cache key
// AND the source text the GPU compiled (gl.getShaderSource), whitespace collapsed: a material
// with onBeforeCompile keeps its key when its shader text changes, so the key alone is not proof.
// Programs whose key matches but whose source differs are written to scratch/look/program_diff/
// (<case>/<name>_<key>.{a,b}.{vert,frag}) for a text diff.
// Use: node scratch/look/program_sources.mjs <distA> <distB> [case,case]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch, openCase, SCENES } from '../perf/lib.mjs';
const [a, b, only] = process.argv.slice(2);
const cases = only ? only.split(',') : SCENES.map((s) => `${s}-orbit`);
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
const DIFF = path.join(ROOT, 'scratch/look/program_diff');

const programs = async (browser, dist, name) => {
  const { page } = await openCase(browser, path.resolve(dist), name);
  const list = await page.evaluate(() => {
    const r = window.__RENDERER__;
    const gl = r.getContext();
    return r.info.programs.map((p) => {
      const src = (type) => {
        const s = gl.getAttachedShaders(p.program).find((x) => gl.getShaderParameter(x, gl.SHADER_TYPE) === type);
        return s ? gl.getShaderSource(s) : '';
      };
      return { name: p.name, key: p.cacheKey, vert: src(gl.VERTEX_SHADER), frag: src(gl.FRAGMENT_SHADER) };
    });
  });
  await page.context().close();
  const flat = (s) => s.replace(/\s+/g, ' ');
  return list.map((p) => ({ ...p, id: `${p.name} ${sha(flat(p.key))}`, src: sha(flat(p.vert) + '\n' + flat(p.frag)) }));
};

const { browser } = await launch();
let same = true;
try {
  for (const name of cases) {
    const [pa, pb] = [await programs(browser, a, name), await programs(browser, b, name)];
    const full = (p) => `${p.id} ${p.src}`;
    const fb = new Set(pb.map(full));
    const fa = new Set(pa.map(full));
    const onlyA = pa.filter((p) => !fb.has(full(p)));
    const onlyB = pb.filter((p) => !fa.has(full(p)));
    same &&= onlyA.length === 0 && onlyB.length === 0;
    // By source text alone: a cache key renamed on purpose (say which) leaves this at 0.
    const sa = new Set(pa.map((p) => p.src));
    const sb = new Set(pb.map((p) => p.src));
    const srcDiff = pa.filter((p) => !sb.has(p.src)).length + pb.filter((p) => !sa.has(p.src)).length;
    console.log(`${name}: A ${pa.length} programs, B ${pb.length}; differ: A ${onlyA.length}, B ${onlyB.length}; by source alone: ${srcDiff}`);
    for (const p of onlyA) {
      const q = onlyB.find((x) => x.id === p.id);
      if (q) {
        const dir = path.join(DIFF, name);
        fs.mkdirSync(dir, { recursive: true });
        const base = path.join(dir, p.id.replace(/\W+/g, '_'));
        for (const [k, v] of [['a', p], ['b', q]]) {
          fs.writeFileSync(`${base}.${k}.vert`, v.vert);
          fs.writeFileSync(`${base}.${k}.frag`, v.frag);
        }
        console.log(`  same key, other source: ${p.id} -> ${path.relative(ROOT, base)}.{a,b}.{vert,frag}`);
      } else console.log(`  only A: ${p.id}`);
    }
    for (const p of onlyB) if (!onlyA.some((x) => x.id === p.id)) console.log(`  only B: ${p.id}`);
  }
} finally {
  await browser.close();
}
process.exit(same ? 0 : 1);
