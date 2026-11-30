import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2] || 'renders/closeups';
fs.mkdirSync(outDir, { recursive: true });
const distDir = path.resolve('dist');
const mimeTypes = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const candidates = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const executablePath = candidates.find(p => fs.existsSync(p));

const shots = [
  { name: 'closeup_castle_ivy_macro', pos: [5.45, 3.05, 1.45],   target: [6.45, 2.75, -0.35] },
  { name: 'closeup_castle_ref',       pos: [2.85, 5.15, 5.25],   target: [5.95, 2.45, -0.55] },
  { name: 'closeup_forest_sunbeams',  pos: [-1.85, 7.65, 5.15],  target: [-2.75, 1.75, -2.55] },
  { name: 'closeup_chimney_crown',    pos: [-3.15, 3.92, 1.05],  target: [-4.22, 3.40, -0.05] },
  { name: 'closeup_tailrace_rocks',   pos: [0.35, 2.35, 1.45],   target: [0.35, 0.95, -0.15] },
];

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  const page = await (await browser.newContext({ viewport: { width: 720, height: 480 }, deviceScaleFactor: 1 })).newPage();
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mimeTypes[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto('http://scene.local/?capture=1', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 15000 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

  for (const s of shots) {
    await page.evaluate(({ pos, target }) => {
      const cam = window.__CAMERA__;
      cam.position.set(pos[0], pos[1], pos[2]);
      cam.lookAt(target[0], target[1], target[2]);
      cam.updateProjectionMatrix();
      if (window.__LENS__ && window.__LENS__.uDofStrength) window.__LENS__.uDofStrength.value = 0;
      if (window.__RENDER_FRAME__) window.__RENDER_FRAME__();
      else window.__RENDERER__.render(window.__SCENE__, cam);
    }, s);
    await page.screenshot({ path: path.join(outDir, `${s.name}.png`), type: 'png' });
  }
  console.log(`Saved ${shots.length} close-ups to ${outDir}`);
} finally {
  await browser.close();
}
