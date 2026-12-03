// The train scene's orbit view, as the user first sees it, or from a camera they sent:
// node scratch/train/hero_shot.mjs <distDir> <outPng> [px py pz tx ty tz fov]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [distDir, outPng] = [path.resolve(process.argv[2]), process.argv[3]];
const cam = process.argv.slice(4).map(Number);
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'application/javascript' : f.endsWith('.html') ? 'text/html' : 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await browser.newPage({ viewport: cam.length ? { width: 1280, height: 644 } : { width: 960, height: 600 } });
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=train`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, null, { timeout: 180000 });
await page.waitForTimeout(2500);
if (cam.length) {
  await page.evaluate((c) => { window.requestAnimationFrame = () => 0; window.__SET_CAMERA__(...c); window.__RENDER_FRAME__(); }, cam);
  // Report what stands near the bridge the user picked.
  const info = await page.evaluate(() => {
    const S = window.__SCENE__, b = S.getObjectByName('bridge_merged');
    if (!b) return 'no bridge_merged';
    const B = new (b.position.constructor)(); const box = { min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] };
    b.updateMatrixWorld(true);
    b.traverse((o) => { if (!o.isMesh) return; o.geometry.computeBoundingBox(); const bb = o.geometry.boundingBox; for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) { B.set(x, y, z).applyMatrix4(o.matrixWorld); for (let k = 0; k < 3; k++) { box.min[k] = Math.min(box.min[k], B.getComponent(k)); box.max[k] = Math.max(box.max[k], B.getComponent(k)); } } });
    return { bridge: box.min.map((v, k) => [+v.toFixed(2), +box.max[k].toFixed(2)]), parent: b.parent?.name };
  });
  console.log(JSON.stringify(info));
}
await page.screenshot({ path: outPng });
await browser.close(); server.close();
