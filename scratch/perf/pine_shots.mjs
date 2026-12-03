// Shots of the conifer forest (hero view + close-up) per dist/variant, plus renderer.info.
// Usage: node scratch/perf/pine_shots.mjs <outDir> <label>=<dist>:<variant> ...
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib.mjs';
const outDir = path.resolve(process.argv[2]);
const runs = process.argv.slice(3).map((a) => { const [label, rest] = a.split('='); const [dist, variant] = rest.split(':'); return { label, dist: path.resolve(dist), variant }; });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const VIEWS = process.env.CLOSE ? { close: [1.2, 2.4, -1.6, -0.9, 1.9, -4.9, 36] } : { hero: null, forest: [1.6, 3.2, 3.4, -4.6, 1.6, -3.6, 40] };
const { browser } = await launch();
for (const r of runs) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', r.label, e.message));
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname; const f = path.join(r.dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`http://scene.local/?capture&scene=${r.variant}`);
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
  for (const [name, cam] of Object.entries(VIEWS)) {
    const info = await page.evaluate((cam) => {
      if (cam) window.__SET_CAMERA__(...cam); else window.__RENDER_FRAME__();
      const i = window.__RENDERER__.info.render;
      let pine = 0;
      window.__SCENE__.traverse((o) => { if (o.name === 'pineBoughs' || o.name === 'treeTrunks') { const g = o.geometry; pine += ((g.index ? g.index.count : g.attributes.position.count) / 3) * (o.count ?? 1); } });
      return { calls: i.calls, tris: i.triangles, pineAndTrunkTris: Math.round(pine) };
    }, cam);
    await page.screenshot({ path: path.join(outDir, `${r.label}_${name}.png`) });
    console.log(r.label, name, JSON.stringify(info));
  }
  await page.context().close();
}
await browser.close();
