// Proves two dists give every material the same values. Triplanar materials (stone, roofs): material
// parameters and the uniforms the renderer binds (program sources alone do not hold uniform values).
// Every other MeshStandardMaterial / MeshPhysicalMaterial (wood, metal and the rest): its look
// parameters and its maps. Textures are compared by size and content hash. Lists what differs.
// Use: node scratch/look/stone_values.mjs <distA> <distB> [case,case] [--ignore=key,key]
// --ignore drops keys from the comparison: for a uniform a change removed on purpose (say which).
import path from 'node:path';
import { launch, openCase } from '../perf/lib.mjs';
const args = process.argv.slice(2);
const ignore = (args.find((x) => x.startsWith('--ignore=')) ?? '--ignore=').slice(9).split(',').filter(Boolean);
const [a, b, only] = args.filter((x) => !x.startsWith('--'));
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
      v?.isTexture ? hash(v) : v?.isVector2 || v?.isVector3 || v?.isColor ? v.toArray().map((n) => +n.toFixed(6)) : typeof v === 'number' ? +v.toFixed(6) : v;
    const mats = new Set();
    const others = new Set();
    window.__SCENE__.traverse((o) => {
      for (const m of [o.material].flat()) {
        if (m?.customProgramCacheKey?.().startsWith('triplanar_v6_')) mats.add(m);
        else if (m?.isMeshStandardMaterial) others.add(m);
      }
    });
    const STD = ['type', 'name', 'color', 'roughness', 'metalness', 'envMapIntensity', 'vertexColors', 'flatShading', 'normalScale',
      'bumpScale', 'emissive', 'emissiveIntensity', 'transparent', 'opacity', 'side', 'alphaTest', 'depthWrite', 'clearcoat',
      'transmission', 'ior', 'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'bumpMap', 'emissiveMap', 'alphaMap', 'aoMap'];
    const std = [...others].map((m) =>
      `standard ${STD.filter((k) => m[k] !== undefined && m[k] !== null).map((k) => `${k}=${JSON.stringify(val(m[k]))}`).join(' ')}` +
      ` key=${m.customProgramCacheKey()}`.slice(0, 200)
    );
    return std.concat([...mats].map((m) => {
      const u = r.properties.get(m).uniforms ?? {};
      const tri = Object.keys(u)
        .filter((k) => /^u(Tri|Top|Moss|Wet|Micro|Stone|Masonry|Ground|Pbr|Joint)/.test(k))
        .sort()
        .map((k) => `${k}=${JSON.stringify(val(u[k].value))}`);
      const surf = ['color', 'roughness', 'metalness', 'envMapIntensity', 'vertexColors'].map((k) => `${k}=${JSON.stringify(val(m[k]))}`);
      return `${m.customProgramCacheKey()} ${surf.join(' ')} ${tri.join(' ')}`;
    })).sort();
  });
  await page.context().close();
  return list.map((l) => l.split(' ').filter((t) => !ignore.includes(t.split('=')[0])).join(' '));
};

const { browser } = await launch();
let same = true;
try {
  for (const name of cases) {
    const [va, vb] = [await values(browser, a, name), await values(browser, b, name)];
    const onlyA = va.filter((k) => !vb.includes(k));
    const onlyB = vb.filter((k) => !va.includes(k));
    same &&= onlyA.length === 0 && onlyB.length === 0;
    const count = (l) => `${l.filter((k) => k.startsWith('triplanar')).length} triplanar + ${l.filter((k) => k.startsWith('standard')).length} standard`;
    console.log(`${name}: A ${count(va)}, B ${count(vb)}; differ: ${onlyA.length + onlyB.length}`);
    // A pair with the same keys in the same order prints only its differing values.
    const keysOf = (l) => l.split(' ').map((t) => t.split('=')[0]).join(' ');
    const paired = new Set();
    for (const k of onlyA) {
      const m = onlyB.find((x) => !paired.has(x) && keysOf(x) === keysOf(k));
      if (!m) { console.log(`  only A: ${k.slice(0, 220)}`); continue; }
      paired.add(m);
      const [ta, tb] = [k.split(' '), m.split(' ')];
      const d = ta.map((t, i) => (t === tb[i] ? null : `${t} -> ${tb[i].split('=')[1]}`)).filter(Boolean);
      console.log(`  ${k.slice(0, 60)}... differs: ${d.join(', ')}`);
    }
    for (const k of onlyB) if (!paired.has(k)) console.log(`  only B: ${k.slice(0, 220)}`);
  }
} finally {
  await browser.close();
}
process.exit(same ? 0 : 1);
