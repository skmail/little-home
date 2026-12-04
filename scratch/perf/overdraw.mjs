// Overdraw probe: shaded fragments per pixel in the main opaque pass, under three.js's own sort.
// Use: node scratch/perf/overdraw.mjs <case> [<dist>]
// Each mesh draws with an additive counter material (depth test + write on, so the count is what
// the real pass shades given its draw order). Vertex deformation (wind, instancing) is kept only
// for instancing; alpha-tested cards count as solid, so foliage reads a little high.
import path from 'node:path';
import { buildDist, launch, openCase } from './lib.mjs';

const [caseName, distArg] = process.argv.slice(2);
const dist = distArg ? path.resolve(distArg) : buildDist();
const { browser } = await launch();
try {
  const { page } = await openCase(browser, dist, caseName);
  const res = await page.evaluate(() => {
    const THREE = window.__THREE__;
    const r = window.__RENDERER__;
    const scene = window.__SCENE__;
    const cam = window.__CAMERA__;
    window.__SET_CAMERA__(...window.__PROBE_CAM__);
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.FloatType, depthBuffer: true });
    const count = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0, 0), blending: THREE.AdditiveBlending, depthTest: true, depthWrite: true, transparent: false });
    count.color.setRGB(1, 0, 0, THREE.LinearSRGBColorSpace);
    const run = (opaqueOnly) => {
      const hidden = [];
      scene.traverse((o) => {
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        if (opaqueOnly && o.visible && m && m.transparent) { o.visible = false; hidden.push(o); }
      });
      const bg = scene.background;
      scene.background = null;
      scene.overrideMaterial = count;
      r.setRenderTarget(rt);
      r.setClearColor(0x000000, 0);
      r.clear();
      r.render(scene, cam);
      scene.overrideMaterial = null;
      scene.background = bg;
      for (const o of hidden) o.visible = true;
      const px = new Float32Array(size.x * size.y * 4);
      r.readRenderTargetPixels(rt, 0, 0, size.x, size.y, px);
      r.setRenderTarget(null);
      let sum = 0, covered = 0, max = 0;
      const hist = new Array(9).fill(0);
      for (let i = 0; i < px.length; i += 4) {
        const v = px[i];
        if (v > 0) covered++;
        sum += v;
        if (v > max) max = v;
        hist[Math.min(8, Math.round(v))]++;
      }
      const n = size.x * size.y;
      return { perPixel: +(sum / n).toFixed(2), perCovered: +(sum / Math.max(1, covered)).toFixed(2), max, histPct: hist.map((h) => +(100 * h / n).toFixed(1)) };
    };
    return { size: [size.x, size.y], opaque: run(true), all: run(false) };
  });
  console.log(caseName, JSON.stringify(res));
} finally {
  await browser.close();
}
