// Which meshes draw the bright green on screen, and what makes them green (step 11b).
// Part 1 (who): the green pixels of the orbit shot (sRGB: g leads r and b, saturated, not dark),
// a ray through a sample of them, the nearest visible hit; counts per mesh and material.
// Part 2 (why, --ablate): for the meshes named by --match (a substring of the hit key), neutralise
// one colour source at a time and read the same pixels again: vertex colours (each vertex to its
// own grey), the material colour (to white), the albedo maps (pbr set to a grey), instance colours.
// The source whose removal takes the green away is the source.
// Use: node scratch/look/roof_source.mjs <dist> <case> [--match=roof] [--ablate] [--effect=name]
import path from 'node:path';
import sharp from 'sharp';
import { launch, openCase } from '../perf/lib.mjs';

const [dist, caseName] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flag = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=')[1] ?? d;
const match = flag('match', '');
const ablate = process.argv.includes('--ablate');
const effect = flag('effect', '');

const isGreen = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return g === mx && g > r * 1.12 && g > b * 1.3 && (mx - mn) / mx > 0.3 && mx > 70;
};

async function grab(page) {
  await page.evaluate(() => {
    for (let k = 0; k < 30; k++) { window.__SET_CAMERA__(...window.__PROBE_CAM__); window.__STEP_FRAME__(10000 + k * (1000 / 60)); }
  });
  const { data, info } = await sharp(await page.screenshot({ type: 'png' })).raw().removeAlpha().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(dist), caseName, { query: effect ? `&effect=${effect}` : '' });
  const shot = await grab(page);
  const green = [];
  for (let y = 0; y < shot.h; y += 3) for (let x = 0; x < shot.w; x += 3) {
    const i = (y * shot.w + x) * 3;
    if (isGreen(shot.data[i], shot.data[i + 1], shot.data[i + 2])) green.push([x, y]);
  }
  const sample = green.filter((_, i) => i % Math.max(1, Math.floor(green.length / 1500)) === 0);
  console.log(`${caseName}: ${green.length} green px of ${Math.round(shot.w * shot.h / 9)} sampled; ${sample.length} rays`);
  const hits = await page.evaluate(({ sample, w, h }) => {
    const THREE = window.__THREE__;
    const ray = new THREE.Raycaster();
    const visible = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
    const keyOf = (o, inst) => {
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      const chain = []; for (let p = o; p && p !== window.__SCENE__ && chain.length < 6; p = p.parent) chain.push(p.name || p.type);
      return `${chain.join('<')} | ${m.type} ${m.userData?.lookUse ?? m.name ?? ''}${m.userData?.foliageKind ? ' kind ' + m.userData.foliageKind : ''} vc=${!!m.vertexColors} ic=${!!o.instanceColor} map=${!!m.map}`;
    };
    const out = {}; const objs = {};
    window.__PROBE_HITS__ = [];
    for (const [x, y] of sample) {
      ray.setFromCamera(new THREE.Vector2(x / w * 2 - 1, -(y / h * 2 - 1)), window.__CAMERA__);
      const hit = ray.intersectObject(window.__SCENE__, true).find((r) => r.object.isMesh && visible(r.object));
      const k = hit ? keyOf(hit.object) : 'none';
      out[k] = (out[k] ?? 0) + 1;
      if (hit) window.__PROBE_HITS__.push({ x, y, o: hit.object, k });
    }
    return Object.entries(out).sort((a, b) => b[1] - a[1]);
  }, { sample, w: shot.w, h: shot.h });
  for (const [k, n] of hits.slice(0, +flag("top", "14"))) console.log(`  ${String(n).padStart(5)}  ${k}`);
  if (!ablate) process.exit(0);

  // The pixels whose hit matches --match, read again after each ablation (mean sRGB, green share).
  const px = await page.evaluate((match) => window.__PROBE_HITS__.filter((h) => h.k.includes(match)).map((h) => [h.x, h.y]), match);
  const read = (s) => {
    let r = 0, g = 0, b = 0, n = 0;
    for (const [x, y] of px) { const i = (y * s.w + x) * 3; r += s.data[i]; g += s.data[i + 1]; b += s.data[i + 2]; n += isGreen(s.data[i], s.data[i + 1], s.data[i + 2]) ? 1 : 0; }
    const k = px.length || 1;
    return `rgb ${(r / k).toFixed(0)} ${(g / k).toFixed(0)} ${(b / k).toFixed(0)}  still green ${(100 * n / k).toFixed(0)} %`;
  };
  console.log(`ablation on ${px.length} px matching "${match}"`);
  console.log(`  as drawn          ${read(shot)}`);
  for (const what of ['vertexColors', 'instanceColor', 'color', 'maps', 'mossCol']) {
    const changed = await page.evaluate(({ match, what }) => {
      const THREE = window.__THREE__;
      const objs = new Set(window.__PROBE_HITS__.filter((h) => h.k.includes(match)).map((h) => h.o));
      window.__PROBE_UNDO__ = [];
      let n = 0;
      for (const o of objs) {
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        if (what === 'vertexColors' && o.geometry.attributes.color) {
          const a = o.geometry.attributes.color; const old = a.array.slice();
          for (let i = 0; i < a.count; i++) { const l = 0.299 * a.getX(i) + 0.587 * a.getY(i) + 0.114 * a.getZ(i); a.setXYZ(i, l, l, l); }
          a.needsUpdate = true; n++;
          window.__PROBE_UNDO__.push(() => { a.array.set(old); a.needsUpdate = true; });
        }
        if (what === 'instanceColor' && o.instanceColor) {
          const a = o.instanceColor; const old = a.array.slice();
          for (let i = 0; i < a.count; i++) { const l = 0.299 * a.getX(i) + 0.587 * a.getY(i) + 0.114 * a.getZ(i); a.setXYZ(i, l, l, l); }
          a.needsUpdate = true; n++;
          window.__PROBE_UNDO__.push(() => { a.array.set(old); a.needsUpdate = true; });
        }
        if (what === 'color' && m.color) {
          const old = m.color.clone(); const l = 0.299 * old.r + 0.587 * old.g + 0.114 * old.b; m.color.setRGB(l, l, l); n++;
          window.__PROBE_UNDO__.push(() => m.color.copy(old));
        }
        if (what === 'maps') {
          // Map and the triplanar albedo uniforms, each to a 1x1 grey of its own mean luma (0.5 here).
          const grey = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1); grey.colorSpace = THREE.SRGBColorSpace; grey.needsUpdate = true;
          if (m.map) { const old = m.map; m.map = grey; m.needsUpdate = true; n++; window.__PROBE_UNDO__.push(() => { m.map = old; m.needsUpdate = true; }); }
          const u = window.__RENDERER__.properties.get(m).uniforms ?? m.uniforms;
          for (const [k, v] of Object.entries(u ?? {})) if (/alb|Albedo|diffuse/i.test(k) && v.value?.isTexture) { const old = v.value; v.value = grey; n++; window.__PROBE_UNDO__.push(() => { v.value = old; }); }
        }
        if (what === 'mossCol') {
          const v = window.__RENDERER__.properties.get(m).uniforms?.uMossCol?.value;
          if (v) { const old = v.clone(); const l = 0.299 * v.x + 0.587 * v.y + 0.114 * v.z; v.set(l, l, l); n++; window.__PROBE_UNDO__.push(() => v.copy(old)); }
        }
      }
      return n;
    }, { match, what });
    const s = await grab(page);
    console.log(`  ${what.padEnd(17)} ${read(s)}  (${changed} changed)`);
    await page.evaluate(() => window.__PROBE_UNDO__.forEach((f) => f()));
  }
} finally { await browser.close(); }
