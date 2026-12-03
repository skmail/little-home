// ?capture must still reach __SCENE_READY__ (warm-up without yields) with no page errors.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { browser } = await launch();
for (const q of ['', '&scene=train&control=first']) {
  const page = await (await browser.newContext({ viewport: { width: 640, height: 360 } })).newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`http://scene.local/?capture${q}`);
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
  console.log(`capture${q}: ready, gen ${await page.evaluate(() => window.__GEN_TIME_MS__)} ms, errors ${errs.length}`, errs.slice(0, 3));
  await page.context().close();
}
await browser.close();
