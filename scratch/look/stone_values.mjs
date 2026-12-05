// Proves two dists give every triplanar material the same values: material parameters and the
// uniforms the renderer binds (program sources alone do not hold uniform values). Textures are
// compared by size and content hash. Lists what differs, case by case.
// Use: node scratch/look/stone_values.mjs <distA> <distB> [case,case]
import path from 'node:path';
import { launch, openCase } from '../perf/lib.mjs';
const [a, b, only] = process.argv.slice(2);
const cases = (only ?? 'classic-orbit,modern-orbit,train-orbit,train-walk').split(',');

const values = async (browser, dist, name) => {
  const { page } = await openCase(browser, path.resolve(dist), name);
  const list = await page.evaluate(() => {
    const r = window.__RENDERER__;
    const hash = (t) => {
      const d = t.image?.data;
      if (!d) return `${t.image?.width}x${t.image?.height}`;
      const u8 = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
      let x = 2166136261;
      for (let i = 0; i < u8.length; i += 7) x = Math.imul(x ^ u8[i], 16777619);
      return `${t.image.width}x${t.image.height}:${(x >>> 0).toString(16)}`;
    };
    const val = (v) =>
      v?.isTexture ? hash(v) : v?.isVector3 || v?.isColor ? v.toArray().map((n) => +n.toFixed(6)) : typeof v === 'number' ? +v.toFixed(6) : v;
    const mats = new Set();
    window.__SCENE__.traverse((o) => {
      for (const m of [o.material].flat()) if (m?.customProgramCacheKey?.().startsWith('triplanar_v6_')) mats.add(m);
    });
    return [...mats].map((m) => {
      const u = r.properties.get(m).uniforms ?? {};
      const tri = Object.keys(u)
        .filter((k) => /^u(Tri|Top|Moss|Wet|Micro|Stone|Masonry|Ground|Pbr|Joint)/.test(k))
        .sort()
        .map((k) => `${k}=${JSON.stringify(val(u[k].value))}`);
      const surf = ['color', 'roughness', 'metalness', 'envMapIntensity', 'vertexColors'].map((k) => `${k}=${JSON.stringify(val(m[k]))}`);
      return `${m.customProgramCacheKey()} ${surf.join(' ')} ${tri.join(' ')}`;
    }).sort();
  });
  await page.context().close();
  return list;
};

const { browser } = await launch();
let same = true;
try {
  for (const name of cases) {
    const [va, vb] = [await values(browser, a, name), await values(browser, b, name)];
    const onlyA = va.filter((k) => !vb.includes(k));
    const onlyB = vb.filter((k) => !va.includes(k));
    same &&= onlyA.length === 0 && onlyB.length === 0;
    console.log(`${name}: A ${va.length} materials, B ${vb.length}; differ: ${onlyA.length + onlyB.length}`);
    for (const k of onlyA) console.log(`  only A: ${k}`);
    for (const k of onlyB) console.log(`  only B: ${k}`);
  }
} finally {
  await browser.close();
}
process.exit(same ? 0 : 1);
