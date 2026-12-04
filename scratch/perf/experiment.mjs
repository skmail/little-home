// In-page removal experiments: each row runs `off` JS, measures, runs `on` JS (serial pairs, alternating).
// Use: node scratch/perf/experiment.mjs <case> <dist> <name>[,<name>...] [--base=<name>]
//   --base  applies that experiment's `off` for the whole run (e.g. meshes: the mesh-free frame)
import path from 'node:path';
import { launch, measure, openCase, quantile } from './lib.mjs';
function windVariant(edit) {
  const src = edit.toString();
  return {
    off: new Function(`const edit = ${src}; window.__X__ = []; window.__SCENE__.traverse((o) => { const m = Array.isArray(o.material) ? o.material[0] : o.material; if (!m || !m.customProgramCacheKey || !String(m.customProgramCacheKey()).startsWith('wind_')) return; if (window.__X__.some((e) => e.m === m)) return; const e = { m, obc: m.onBeforeCompile, key: m.customProgramCacheKey }; window.__X__.push(e); m.onBeforeCompile = (sh, r) => { e.obc(sh, r); sh.vertexShader = edit(sh.vertexShader); }; m.customProgramCacheKey = () => e.key() + '_exp'; m.needsUpdate = true; });`),
    on: () => { for (const e of window.__X__) { e.m.onBeforeCompile = e.obc; e.m.customProgramCacheKey = e.key; e.m.needsUpdate = true; } },
  };
}
const EXP = {
  points: {
    off: () => { window.__X__ = []; window.__SCENE__.traverse((o) => { if (o.isPointLight && o.visible) { o.visible = false; window.__X__.push(o); } }); },
    on: () => { for (const o of window.__X__) o.visible = true; },
  },
  fills: {
    off: () => { window.__X__ = []; window.__SCENE__.traverse((o) => { if (o.isDirectionalLight && !o.castShadow && o.visible) { o.visible = false; window.__X__.push(o); } }); },
    on: () => { for (const o of window.__X__) o.visible = true; },
  },
  // Grade pass replaced by a plain copy of its input: what the full-res grade costs.
  gradeCopy: {
    off: () => {
      const m = window.__COMPOSER__.passes.at(-1).material;
      window.__X__ = m.fragmentShader;
      m.fragmentShader = 'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ gl_FragColor = texture2D(tDiffuse, vUv); }';
      m.needsUpdate = true;
    },
    on: () => { const m = window.__COMPOSER__.passes.at(-1).material; m.fragmentShader = window.__X__; m.needsUpdate = true; },
  },
  // Every mesh hidden; then the composer passes alone (the mesh-free floor of a frame).
  meshes: {
    off: () => { window.__X__ = []; window.__SCENE__.traverse((o) => { if ((o.isMesh || o.isPoints || o.isLine) && o.visible) { o.visible = false; window.__X__.push(o); } }); },
    on: () => { for (const o of window.__X__) o.visible = true; },
  },
  shadows: {
    off: () => { const s = window.__HYBRID_SHADOWS__; s.__orig ??= s.update; s.update = () => {}; },
    on: () => { const s = window.__HYBRID_SHADOWS__; s.update = s.__orig; },
  },
  ...Object.fromEntries([1, 2, 3].map((i) => [`pass${i}`, {
    off: new Function(`window.__COMPOSER__.passes[${i}].enabled = false;`),
    on: new Function(`window.__COMPOSER__.passes[${i}].enabled = true;`),
  }])),
  // One material family hidden, by customProgramCacheKey prefix (FAMILY env), e.g. FAMILY=wind_lambert.
  family: {
    off: new Function(`window.__X__ = []; const f = ${JSON.stringify(process.env.FAMILY || '')}; window.__SCENE__.traverse((o) => { const m = Array.isArray(o.material) ? o.material[0] : o.material; if (o.visible && m && m.customProgramCacheKey && String(m.customProgramCacheKey()).startsWith(f)) { o.visible = false; window.__X__.push(o); } });`),
    on: () => { for (const o of window.__X__) o.visible = true; },
  },
  // Wind vertex variants (measurement only; they change the look): recompiles every wind material.
  windNoInverse: windVariant((v) => v.replaceAll('inverse(', 'transpose(')),
  windNone: windVariant((v) => v.replace('transformed += windInvBasis * worldDelta;', '').replace(/objectNormal = normalize\(objectNormal \+ windInvBasis[^;]*;/, '')),
  // Image-based lighting off for every material that takes scene.environment (measurement only).
  envOff: {
    off: () => { const s = window.__SCENE__; window.__X__ = s.environment; s.environment = null; },
    on: () => { window.__SCENE__.environment = window.__X__; },
  },
  // Foliage attributes interleaved into one buffer (same data). "saves" = gain from interleaving.
  interleaveFoliage: {
    off: () => {
      const T = window.__THREE__;
      window.__X__ = [];
      const seen = new Map();
      window.__SCENE__.traverse((o) => {
        const m = o.material;
        if (!o.isInstancedMesh || !m || !m.customProgramCacheKey || !String(m.customProgramCacheKey()).startsWith('wind_lambert')) return;
        const g = o.geometry;
        let ig = seen.get(g);
        if (!ig) {
          const names = Object.keys(g.attributes);
          const n = g.attributes.position.count;
          const stride = names.reduce((a, k) => a + g.attributes[k].itemSize, 0);
          const data = new Float32Array(n * stride);
          let off = 0;
          ig = new T.BufferGeometry();
          const ib = new T.InterleavedBuffer(data, stride);
          for (const k of names) {
            const a = g.attributes[k];
            for (let i = 0; i < n; i++) for (let c = 0; c < a.itemSize; c++) data[i * stride + off + c] = a.array[i * a.itemSize + c];
            ig.setAttribute(k, new T.InterleavedBufferAttribute(ib, a.itemSize, off, a.normalized));
            off += a.itemSize;
          }
          ig.setIndex(g.index);
          ig.boundingSphere = g.boundingSphere; ig.boundingBox = g.boundingBox;
          seen.set(g, ig);
        }
        window.__X__.push([o, g]);
        o.geometry = ig;
      });
    },
    on: () => { for (const [o, g] of window.__X__) o.geometry = g; },
  },
  // Static shadow casters re-rendered every frame, as during a day<->night shift. "saves" is
  // negative: the extra cost of a transition frame.
  staticEveryFrame: {
    off: () => {
      const hs = window.__HYBRID_SHADOWS__;
      window.__X__ = hs.update;
      const u = hs.update.bind(hs);
      hs.update = (r) => u(r, true);
    },
    on: () => { window.__HYBRID_SHADOWS__.update = window.__X__; },
  },
  // Terrain top drawn after every other opaque mesh (renderOrder 1), so early-Z rejects its covered
  // pixels. "saves" = gain of the later draw.
  terrainLast: {
    off: () => { window.__SCENE__.traverse((o) => { if (o.isMesh && o.material?.customProgramCacheKey && String(o.material.customProgramCacheKey()).startsWith('terrain')) o.renderOrder = 1; }); },
    on: () => { window.__SCENE__.traverse((o) => { if (o.isMesh && o.material?.customProgramCacheKey && String(o.material.customProgramCacheKey()).startsWith('terrain')) o.renderOrder = 0; }); },
  },
  // Opaque sort: meshes whose world bounding radius exceeds BIG_R (env, default 3) draw after the
  // others, front to back among themselves. "saves" = gain of the sort.
  bigLast: {
    off: new Function(`
      const R = ${+(process.env.BIG_R || 3)};
      const big = new WeakMap();
      const isBig = (o, g) => {
        let v = big.get(o);
        if (v === undefined) {
          if (!g.boundingSphere) g.computeBoundingSphere();
          const s = o.matrixWorld.getMaxScaleOnAxis();
          v = !o.isInstancedMesh && g.boundingSphere.radius * s > R;
          big.set(o, v);
        }
        return v;
      };
      window.__RENDERER__.setOpaqueSort((a, b) => {
        if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
        if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
        const ba = isBig(a.object, a.geometry), bb = isBig(b.object, b.geometry);
        if (ba !== bb) return ba ? 1 : -1;
        if (a.z !== b.z) return a.z - b.z;
        return a.id - b.id;
      });
    `),
    on: () => { window.__RENDERER__.setOpaqueSort(null); },
  },
  // The backdrop (opaque, non-instanced, world bounding radius > 4.5: table plane, plate, terrain
  // top, turf lip, soil skirt and roots) drawn after every other opaque mesh. "saves" = gain.
  backdropLast: {
    off: () => {
      window.__X__ = [];
      window.__SCENE__.traverseVisible((o) => {
        if (!o.isMesh || o.isInstancedMesh || o.material.transparent) return;
        if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
        if (o.geometry.boundingSphere.radius * o.matrixWorld.getMaxScaleOnAxis() > 4.5) { o.renderOrder = 1; window.__X__.push(o); }
      });
    },
    on: () => { for (const o of window.__X__) o.renderOrder = 0; },
  },
  // Opaque meshes whose material alpha-tests (alphaTest > 0 or a discard in the hooked shader is not
  // seen here) drawn after the solid ones, before the backdrop (renderOrder 0.5). "saves" = gain.
  alphaTestLate: {
    off: () => {
      window.__X__ = [];
      window.__SCENE__.traverseVisible((o) => {
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        if (o.isMesh && m && !m.transparent && m.alphaTest > 0 && o.renderOrder === 0) { o.renderOrder = 0.5; window.__X__.push(o); }
      });
      window.__XN__ = window.__X__.length;
    },
    on: () => { for (const o of window.__X__) o.renderOrder = 0; },
  },
  receiveShadow: {
    off: () => { window.__X__ = []; window.__SCENE__.traverse((o) => { if (o.receiveShadow) { o.receiveShadow = false; o.material.needsUpdate = true; window.__X__.push(o); } }); },
    on: () => { for (const o of window.__X__) { o.receiveShadow = true; o.material.needsUpdate = true; } },
  },
};
const argv = process.argv.slice(2);
const [caseName, distArg, names] = argv.filter((a) => !a.startsWith('--'));
const baseExp = (argv.find((a) => a.startsWith('--base=')) || '').slice(7);
const { browser, gpuNs } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  if (baseExp) await page.evaluate((b) => { window.__BASE_X__ = 1; }, baseExp), await page.evaluate(EXP[baseExp].off), await page.evaluate(() => { window.__BASE_KEEP__ = window.__X__; });
  const base = await measure(page, gpuNs, 30);
  console.log(`${caseName}: base ${base.gpu.toFixed(2)} ms gpu`);
  for (const name of names.split(',')) {
    const e = EXP[name];
    const d = [];
    // Warm both program sets first so compiles stay out of the numbers.
    await page.evaluate(e.off); await measure(page, gpuNs, 6); await page.evaluate(e.on); await measure(page, gpuNs, 6);
    // ROUNDS env: serial pairs per experiment (default 5).
    for (let r = 0; r < +(process.env.ROUNDS || 5); r++) {
      const a = await measure(page, gpuNs, 30);
      await page.evaluate(e.off);
      const b = await measure(page, gpuNs, 30);
      await page.evaluate(e.on);
      d.push(a.gpu - b.gpu);
    }
    console.log(`  ${name.padEnd(16)} saves ${quantile(d, 0.5).toFixed(2).padStart(6)} ms  (spread ${Math.min(...d).toFixed(2)}..${Math.max(...d).toFixed(2)})`);
  }
} finally { await browser.close(); }
