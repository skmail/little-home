// A/B for the diagonal stripes on the tie tops: as is, ties not receiving shadow, larger shadow bias.
// Use: node scratch/rail/stripes_ab.mjs <distDir> <outDir>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(process.argv[2]);
const outDir = process.argv[3];
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 2560, height: 1288 } })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto(`http://scene.local/?${process.env.Q || 'capture=1'}&scene=train&control=orbit`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });
  // Live mode: let the loader fade and the live loop settle before shooting.
  await page.waitForTimeout(4000);
  await page.evaluate(() => document.querySelectorAll('#loader, .loader').forEach((e) => e.remove()));
  fs.mkdirSync(outDir, { recursive: true });
  const shot = async (name, fn) => {
    await page.evaluate(fn);
    await page.evaluate(() => {
      window.__SET_NIGHT__(0);
      window.__SET_CAMERA__(-1.345, 3.771, 4.251, -0.849, 2.998, 3.070, 24.5);
      window.__RENDER_FRAME__(); window.__RENDER_FRAME__();
    });
    await page.screenshot({ path: path.join(outDir, name + '.png'), clip: { x: 900, y: 300, width: 900, height: 700 } });
    console.log('shot', name);
  };
  const find = `(() => { let t, l; window.__SCENE__.traverse((o) => { if (o.name === 'railwaySleepers') t = o; if (o.isDirectionalLight && o.castShadow) l = o; }); return { t, l }; })()`;
  await shot('a_asis', () => {});
  await shot('b_noreceive', new Function(`const { t } = ${find}; t.receiveShadow = false; t.material.needsUpdate = true;`));
  await shot('c_bias', new Function(`const { t, l } = ${find}; t.receiveShadow = true; t.material.needsUpdate = true; l.shadow.normalBias = 0.09; l.shadow.bias = -0.0015;`));
} finally { await browser.close(); }
