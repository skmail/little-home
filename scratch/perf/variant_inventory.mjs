// Per ?scene= variant: what the live scene holds that the variant does not show.
//   hidden: meshes with visible=false on themselves or an ancestor (built, never drawn at load)
//   emptyInstanced: InstancedMesh with count 0
//   top: top-level scene children (name, meshes, triangles)
//   textures: GPU textures vs. textures any scene material references
// Usage: node scratch/perf/variant_inventory.mjs <dist>
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };
const { browser } = await launch();
const result = {};
for (const variant of ['classic', 'modern', 'train']) {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', variant, e.message));
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`http://scene.local/?probe=1&scene=${variant}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
  result[variant] = await page.evaluate(() => {
    const scene = window.__SCENE__, r = window.__RENDERER__;
    const tri = (m) => {
      const g = m.geometry; const n = g.index ? g.index.count : (g.attributes.position?.count ?? 0);
      return Math.round(n / 3) * (m.isInstancedMesh ? m.count : 1);
    };
    const label = (o) => { const c = []; for (let p = o; p && p !== scene; p = p.parent) c.push(p.name || p.type); return c.reverse().join('/'); };
    const hidden = {}, emptyInst = [], top = {}, matTex = new Set();
    let meshes = 0, tris = 0;
    const walk = (o, hiddenRoot) => {
      const h = hiddenRoot ?? (o.visible ? null : o);
      if (o.isMesh || o.isPoints || o.isLine) {
        meshes++; const t = tri(o); tris += t;
        if (h) { const k = label(h); hidden[k] ??= { meshes: 0, tris: 0 }; hidden[k].meshes++; hidden[k].tris += t; }
        if (o.isInstancedMesh && o.count === 0) emptyInst.push(label(o));
        for (const m of [].concat(o.material)) for (const v of Object.values(m)) if (v && v.isTexture) matTex.add(v.uuid);
        for (const m of [].concat(o.material)) if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u.value && u.value.isTexture) matTex.add(u.value.uuid);
      }
      for (const c of o.children) walk(c, h);
    };
    walk(scene, null);
    for (const c of scene.children) {
      let n = 0, t = 0; c.traverse((o) => { if (o.isMesh) { n++; t += tri(o); } });
      const k = c.name || c.type; top[k] ??= { n: 0, meshes: 0, tris: 0 }; top[k].n++; top[k].meshes += n; top[k].tris += t;
    }
    return { genMs: window.__GEN_TIME_MS__, meshes, tris, programs: r.info.programs.length, gpuTextures: r.info.memory.textures, sceneMaterialTextures: matTex.size, geometries: r.info.memory.geometries, hidden, emptyInstanced: emptyInst, top };
  });
  await page.context().close();
}
await browser.close();
fs.writeFileSync(path.join(ROOT, 'scratch/perf/variant_inventory.json'), JSON.stringify(result, null, 1));
for (const [v, x] of Object.entries(result)) {
  console.log(`\n== ${v}: gen ${x.genMs} ms, meshes ${x.meshes}, tris ${x.tris}, programs ${x.programs}, gpuTex ${x.gpuTextures}, matTex ${x.sceneMaterialTextures}, geos ${x.geometries}`);
  console.log(' hidden:', JSON.stringify(Object.entries(x.hidden).sort((a, b) => b[1].tris - a[1].tris).slice(0, 25)));
  console.log(' emptyInstanced:', x.emptyInstanced.length, JSON.stringify(x.emptyInstanced.slice(0, 15)));
}
