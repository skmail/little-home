// The worker-baked farmyard sculpts must equal the main-thread build bit for bit.
// Run 1: normal. Run 2: Worker removed, so every sculpt (and texture) builds on the main thread.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib.mjs';
const dist = path.resolve(process.argv[2]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { browser } = await launch();
const hashes = {};
for (const noWorker of [false, true]) {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', e.message));
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  if (noWorker) await page.addInitScript(() => { delete window.Worker; });
  await page.goto('http://scene.local/?probe=1');
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 600000, polling: 200 });
  hashes[noWorker ? 'main' : 'worker'] = await page.evaluate(() => {
    const out = {};
    const h = (a) => { let x = 2166136261 >>> 0; const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < u.length; i++) x = Math.imul(x ^ u[i], 16777619) >>> 0; return `${a.length}:${x.toString(16)}`; };
    window.__SCENE__.traverse((o) => {
      if (!/^(hen_russet|hen_cream|wildRabbit)$/.test(o.name)) return;
      const g = o.geometry;
      out[o.name] = ['position', 'normal', 'color'].map((k) => h(g.getAttribute(k).array)).concat(h(g.index.array)).join(' ');
    });
    return out;
  });
  await page.context().close();
}
await browser.close();
let same = true;
for (const k of Object.keys(hashes.worker)) { const eq = hashes.worker[k] === hashes.main[k]; same &&= eq; console.log(`${eq ? 'SAME' : 'DIFF'} ${k} ${hashes.worker[k]}${eq ? '' : ` vs ${hashes.main[k]}`}`); }
console.log(Object.keys(hashes.worker).length === 3 && same ? 'IDENTICAL' : 'MISMATCH');
