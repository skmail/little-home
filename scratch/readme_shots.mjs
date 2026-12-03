// README screenshots: the live app (button bar visible) at 1280x800, whole-plate camera (preset 3),
// day, then night after the 2.2 s transition. Usage: node scratch/readme_shots.mjs <dist> <outDir>
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './perf/lib.mjs';
const dist = path.resolve(process.argv[2]);
const outDir = path.resolve(process.argv[3]);
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };
// Preset 3 of each variant (src/main.ts CAMERA_PRESETS) and the file stem used in docs/.
const SHOTS = [
  { q: '', stem: 'screenshot', cam: [4.8, 20.6, 33.5, 0.3, 1.0, 1.2] },
  { q: '&scene=modern', stem: 'screenshot-modern', cam: [4.8, 20.6, 33.5, 0.3, 1.0, 1.2] },
  { q: '&scene=train', stem: 'screenshot-train', cam: [0.4, 18.5, 31.0, 0.0, 1.0, 0.0] },
];
const { browser } = await launch();
for (const s of SHOTS) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })).newPage();
  page.on('pageerror', (e) => console.error('PAGEERROR', s.stem, e.message));
  await page.route('http://scene.local/**', async (route) => {
    const p = new URL(route.request().url()).pathname; const f = path.join(dist, p === '/' ? '/index.html' : p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) await route.fulfill({ status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`http://scene.local/?probe=1${s.q}`);
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 300000, polling: 200 });
  await page.waitForFunction(() => !document.getElementById('loader'), { timeout: 30000 });
  await page.keyboard.press('Space'); // stop the auto-orbit
  // Preset 3 framed tighter for a 1280x800 still: 94 % of the distance, aimed 0.3 higher so the
  // plate fills the frame like the original README shots.
  const [px, py, pz, tx, ty, tz] = s.cam;
  const k = 0.94;
  const aimY = ty + 0.3;
  await page.evaluate((c) => window.__SET_CAMERA__(...c), [tx + (px - tx) * k, aimY + (py - ty) * k, tz + (pz - tz) * k, tx, aimY, tz]);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(outDir, `${s.stem}-day.png`) });
  await page.keyboard.press('t');
  await page.waitForTimeout(3500);
  await page.screenshot({ path: path.join(outDir, `${s.stem}-night.png`) });
  console.log('shot', s.stem);
  await page.context().close();
}
await browser.close();
