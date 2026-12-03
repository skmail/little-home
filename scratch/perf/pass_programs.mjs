// For every material owned by a composer pass (same reflection as shaderWarmup.passWarmJobs):
// how many programs it holds. 2+ means the warm-up keyed a program the frame does not use.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { browser } = await launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })).newPage();
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.goto('http://scene.local/?probe=1');
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
await page.waitForTimeout(1500);
console.log(JSON.stringify(await page.evaluate(() => {
  const r = window.__RENDERER__;
  const out = [];
  for (const pass of window.__COMPOSER__.passes) {
    const mats = [];
    for (const [k, v] of Object.entries(pass)) {
      if (v && v.isMaterial) mats.push([k, v]);
      else if (v && typeof v === 'object' && !Array.isArray(v) && !v.isObject3D && !v.isTexture) for (const [k2, w] of Object.entries(v)) if (w && w.isMaterial) mats.push([`${k}.${k2}`, w]);
    }
    for (const [k, m] of mats) {
      const pr = r.properties.get(m).programs;
      const keys = pr ? [...pr.keys()] : [];
      // Show where two keys differ.
      let diff = '';
      if (keys.length === 2) { const a = keys[0].split(','), b = keys[1].split(','); diff = a.map((x, i) => (x !== b[i] ? `${i}:${x}|${b[i]}` : '')).filter(Boolean).slice(0, 6).join(' '); }
      out.push(`${pass.constructor.name}.${k}: ${keys.length} ${diff}`);
    }
  }
  return out;
}), null, 1));
await browser.close();
