// Hashes every InstancedMesh's matrices and colours (and plain meshes' world matrices) per scene
// variant for two dists, and lists what differs. Used to prove a change moved only what it meant to.
// Usage: node scratch/perf/instance_hashes.mjs <distA> <distB>
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib.mjs';
const dists = process.argv.slice(2, 4).map((d) => path.resolve(d));
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { browser } = await launch();
const grab = async (dist, variant) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', variant, e.message));
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`http://scene.local/?capture&scene=${variant}`);
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
  const out = await page.evaluate(() => {
    const h = (a) => { let x = 2166136261 >>> 0; const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < u.length; i++) x = Math.imul(x ^ u[i], 16777619) >>> 0; return `${a.length}:${x.toString(16)}`; };
    const res = {}; const seen = {};
    window.__SCENE__.traverse((o) => {
      if (!o.isMesh) return;
      const v = o.isInstancedMesh ? `${h(o.instanceMatrix.array)} ${o.instanceColor ? h(o.instanceColor.array) : '-'}` : h(new Float32Array(o.matrixWorld.elements));
      // Unnamed meshes are keyed by content (a multiset), so removing one does not renumber the rest.
      let k = o.name || `(unnamed ${o.isInstancedMesh ? 'inst' : 'mesh'} ${v})`; seen[k] = (seen[k] ?? 0) + 1; if (seen[k] > 1) k += `#${seen[k]}`;
      res[k] = v;
    });
    return res;
  });
  await page.context().close();
  return out;
};
for (const v of ['classic', 'modern', 'train']) {
  const [A, B] = [await grab(dists[0], v), await grab(dists[1], v)];
  const keys = [...new Set([...Object.keys(A), ...Object.keys(B)])];
  const diff = keys.filter((k) => A[k] !== B[k]);
  console.log(`${v}: ${keys.length} meshes, ${diff.length} differ: ${diff.map((k) => `${k}${A[k] ? '' : ' (new)'}${B[k] ? '' : ' (gone)'}`).join(', ') || '-'}`);
}
await browser.close();
