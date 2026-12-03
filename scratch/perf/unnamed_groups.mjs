// Lists unnamed top-level groups of one variant with their named descendants.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib.mjs';
const dist = path.resolve(process.argv[2]); const variant = process.argv[3] ?? 'train';
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { browser } = await launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.goto(`http://scene.local/?probe=1&scene=${variant}`);
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
console.log(JSON.stringify(await page.evaluate(() => window.__SCENE__.children.filter((c) => !c.name && c.isGroup).map((g) => {
  const out = []; g.traverse((o) => { if (o.isMesh) out.push(`${o.name || '?'}:${o.material.type}:${o.isInstancedMesh ? o.count : 1}`); }); return out;
})), null, 1));
await browser.close();
