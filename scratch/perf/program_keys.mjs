// Groups the live programs by output colour space and usedTimes, to find warm-up programs that are never drawn.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib.mjs';
const dist = path.resolve(process.argv[2]); const q = process.argv[3] ?? '';
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { browser } = await launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })).newPage();
await page.route('http://scene.local/**', async (route) => {
  const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
  else await route.fulfill({ status: 404, body: '' });
});
await page.goto(`http://scene.local/?probe=1${q}`);
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
await page.waitForTimeout(2000);
console.log(JSON.stringify(await page.evaluate(() => {
  const ps = window.__RENDERER__.info.programs;
  const out = { total: ps.length, srgb: 0, linear: 0, other: 0, usedOnce: 0, byName: {} };
  for (const p of ps) {
    const k = p.cacheKey;
    if (/p,srgb-linear,/.test(k)) out.linear++; else if (/p,srgb,/.test(k)) out.srgb++; else out.other++;
    if (p.usedTimes <= 1) out.usedOnce++;
    out.byName[p.name] = (out.byName[p.name] ?? 0) + 1;
  }
  return out;
}), null, 1));
await browser.close();
