// Proves two dists give every material the same values. Triplanar materials (stone, roofs): material
// parameters and the uniforms the renderer binds (program sources alone do not hold uniform values).
// Every other MeshStandardMaterial / MeshPhysicalMaterial (wood, metal and the rest) and every
// MeshLambertMaterial: its look parameters, its maps and its program key. Textures are compared by
// size and content hash. Batched meshes: a hash of their vertex colours (the tints). The light rig
// (lights, shadows, backdrop, environment strength, exposure, the post chain). Lists what differs.
// Use: node scratch/look/stone_values.mjs <distA> <distB> [case,case] [--ignore=key,key]
// --ignore drops keys from the comparison: for a uniform a change removed on purpose (say which).
import path from 'node:path';
import { launch, openCase, SCENES } from '../perf/lib.mjs';
const args = process.argv.slice(2);
const ignore = (args.find((x) => x.startsWith('--ignore=')) ?? '--ignore=').slice(9).split(',').filter(Boolean);
const [a, b, only] = args.filter((x) => !x.startsWith('--'));
const cases = only ? only.split(',') : [...SCENES.map((s) => `${s}-orbit`), `${SCENES.at(-1)}-walk`];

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
    const lamberts = new Set();
    const vcols = [];
    window.__SCENE__.traverse((o) => {
      for (const m of [o.material].flat()) {
        if (m?.customProgramCacheKey?.().startsWith('triplanar_v6_')) mats.add(m);
        else if (m?.isMeshStandardMaterial) others.add(m);
        else if (m?.isMeshLambertMaterial) lamberts.add(m);
      }
      const c = o.geometry?.attributes?.color;
      if (c && o.material?.vertexColors) {
        let x = 2166136261;
        for (let i = 0; i < c.array.length; i++) x = Math.imul(x ^ Math.round(c.array[i] * 1e5), 16777619);
        vcols.push(`vcolors ${o.material.type} ${o.name || '-'} ${c.count}:${(x >>> 0).toString(16)}`);
      }
    });
    const STD = ['type', 'name', 'color', 'roughness', 'metalness', 'envMapIntensity', 'vertexColors', 'flatShading', 'normalScale',
      'bumpScale', 'emissive', 'emissiveIntensity', 'transparent', 'opacity', 'side', 'alphaTest', 'depthWrite', 'clearcoat',
      'transmission', 'ior', 'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'bumpMap', 'emissiveMap', 'alphaMap', 'aoMap'];
    const std = [...others].map((m) =>
      `standard ${STD.filter((k) => m[k] !== undefined && m[k] !== null).map((k) => `${k}=${JSON.stringify(val(m[k]))}`).join(' ')}` +
      ` key=${m.customProgramCacheKey()}`.slice(0, 200)
    );
    const LAM = ['type', 'name', 'color', 'vertexColors', 'flatShading', 'bumpScale', 'emissive', 'emissiveIntensity', 'transparent',
      'opacity', 'side', 'alphaTest', 'depthWrite', 'map', 'bumpMap', 'normalMap', 'emissiveMap', 'alphaMap', 'aoMap'];
    const lam = [...lamberts].map((m) =>
      `lambert ${LAM.filter((k) => m[k] !== undefined && m[k] !== null).map((k) => `${k}=${JSON.stringify(val(m[k]))}`).join(' ')}` +
      ` key=${m.customProgramCacheKey()}`.slice(0, 200)
    );
    // The light rig (step 6): every light with its shadow, the scene's backdrop and environment
    // strength, the grade's exposure, the ivy's sun, and the post chain's passes in order.
    const v3 = (v) => v.toArray().map((n) => +n.toFixed(6));
    const rig = [];
    window.__SCENE__.traverse((o) => {
      if (!o.isLight) return;
      const LIGHT = ['type', 'name', 'color', 'groundColor', 'intensity', 'distance', 'decay', 'angle', 'penumbra', 'castShadow', 'visible'];
      let l = `light ${LIGHT.filter((k) => o[k] !== undefined).map((k) => `${k}=${JSON.stringify(val(o[k]))}`).join(' ')} pos=${v3(o.position)} parent=${o.parent?.name || o.parent?.type}`;
      if (o.target) l += ` target=${v3(o.target.position)}`;
      if (o.castShadow && o.shadow) {
        const s = o.shadow;
        const c = s.camera;
        l += ` mapSize=${v3(s.mapSize)} bias=${s.bias} normalBias=${s.normalBias} radius=${s.radius} blurSamples=${s.blurSamples}`;
        l += ` cam=${['near', 'far', 'left', 'right', 'top', 'bottom'].map((k) => c[k]).filter((x) => x !== undefined).join(',')}`;
      }
      rig.push(l);
    });
    const sc = window.__SCENE__;
    rig.push(`light scene background=${JSON.stringify(val(sc.background))} environmentIntensity=${sc.environmentIntensity} env=${sc.environment ? `${sc.environment.image?.width}x${sc.environment.image?.height}` : 'none'}`);
    const passes = window.__COMPOSER__?.passes ?? [];
    rig.push(`light passes=${passes.length}:${passes.map((p) => (p.needsSwap ? "s" : "n") + (p.material?.fragmentShader?.length ?? "")).join(",")} exposure=${passes.map((p) => p.uniforms?.uExposure?.value).filter((x) => x !== undefined).join(',')}`);
    const ivy = new Set();
    sc.traverse((o) => [o.material].flat().forEach((m) => { const u = m && r.properties.get(m).uniforms?.uIvySunDir; if (u) ivy.add(JSON.stringify(v3(u.value))); }));
    rig.push(`light ivySun=${[...ivy].join(',') || 'none'}`);
    // Step 7: look uniforms of shader-patched and shader materials (water body, table, foliage
    // translucency) and of the post passes (lens). Time-driven uniforms are left out.
    // Step 11c: the table shadow's shape (uCenter, uRadius, uSoft, uReach).
    const LOOKU = ['uDeep', 'uMid', 'uShallow', 'uFoam', 'uBump', 'uLit', 'uShade', 'uCenter', 'uRadius', 'uSoft', 'uReach', 'uFoliageSSS', 'uFoliageSpec', 'uAperture', 'uFocusRange', 'uMaxCoc', 'uDofStrength'];
    const uset = new Set();
    const addU = (who, u) => { for (const k of LOOKU) if (u?.[k]) uset.add(`light uniform ${who} ${k}=${JSON.stringify(val(u[k].value))}`); };
    sc.traverse((o) => [o.material].flat().forEach((m) => m && addU(m.type, m.isShaderMaterial ? m.uniforms : r.properties.get(m).uniforms)));
    passes.forEach((p, i) => { addU(`pass${i}`, p.uniforms); addU(`pass${i}`, p.material?.uniforms); });
    rig.push(...uset);
    return std.concat(lam, vcols, rig, [...mats].map((m) => {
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
    // DUMP=1 prints A's light lines, to see what the rig comparison holds.
    if (process.env.DUMP) for (const l of va.filter((k) => k.startsWith('light'))) console.log(`  A ${l.slice(0, 400)}`);
    const onlyA = va.filter((k) => !vb.includes(k));
    const onlyB = vb.filter((k) => !va.includes(k));
    same &&= onlyA.length === 0 && onlyB.length === 0;
    const count = (l) => ['triplanar', 'standard', 'lambert', 'vcolors', 'light'].map((t) => `${l.filter((k) => k.startsWith(t)).length} ${t}`).join(' + ');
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
