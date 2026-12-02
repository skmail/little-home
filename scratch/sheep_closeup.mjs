// Sheep close-up sheet: shoots one sheep from walker distance at several angles.
// Use: node scratch/sheep_closeup.mjs <distDir> <outDir> [sheepIndex=0] [night=0]
// Angles are relative to the sheep's own heading (front = looking at its face).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const distDir = path.resolve(process.argv[2]);
const outDir = process.argv[3];
const idx = Number(process.argv[4] || 0);
const night = Number(process.argv[5] || 0);
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

// name, angle around the sheep from its heading (deg), distance, eye height above the sheep origin
const VIEWS = [
  ['front', 0, 0.50, 0.26],
  ['front34', 40, 0.52, 0.30],
  ['side', 90, 0.55, 0.26],
  ['rear34', 140, 0.55, 0.32],
  ['face', 12, 0.30, 0.20],
  ['above', 60, 0.45, 0.52],
];
// HEAD_VIEWS=1 shoots the head only, from close: [name, angle, distance, eye height]; the target is the head.
const HEAD_VIEWS = [
  ['head_front', 0, 0.36, 0.25],
  ['head_34', 35, 0.36, 0.27],
  ['head_side', 80, 0.36, 0.25],
  ['head_rear34', 125, 0.40, 0.30],
  ['head_above', 45, 0.34, 0.42],
  ['head_low', 30, 0.36, 0.14],
];

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 800 }, deviceScaleFactor: 1 })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mime[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto('http://scene.local/?capture=1&scene=modern&control=first', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 60000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  // SOLO=1 hides the instanced plants around the sheep (ferns and flowers cover a close-up).
  if (process.env.SOLO) await page.evaluate(() => {
    const flock = window.__SCENE__.getObjectByName('sheepFlock');
    window.__SCENE__.traverse((o) => { if (o.isInstancedMesh && o.parent !== flock) o.visible = false; });
  });
  // DIP=<dip>,<turn> poses the head rig of every sheep (graze is about 0.38; look-around turn about 0.3).
  if (process.env.DIP) await page.evaluate(([dip, turn]) => {
    const a = window.__SCENE__.getObjectByName('sculptedSheepFlock').geometry.getAttribute('aSheepAnim');
    for (let i = 0; i < a.count; i++) { a.setX(i, dip); a.setY(i, turn || 0); }
    a.needsUpdate = true;
  }, process.env.DIP.split(',').map(Number));
  const sheep = await page.evaluate((i) => {
    const inst = window.__SCENE__.getObjectByName('sculptedSheepFlock');
    const m = inst.matrixWorld.clone();
    const local = m.clone().identity();
    inst.getMatrixAt(i, local);
    m.multiply(local);
    const e = m.elements;
    inst.geometry.computeBoundingBox();
    const bb = inst.geometry.boundingBox;
    return {
      pos: [e[12], e[13], e[14]],
      scale: Math.hypot(e[0], e[1], e[2]),
      // local +X and +Z axes in the world, to find which one is the heading
      ax: [e[0], e[1], e[2]], az: [e[8], e[9], e[10]],
      bbMin: bb.min.toArray(), bbMax: bb.max.toArray(),
      tris: (inst.geometry.index ? inst.geometry.index.count : inst.geometry.attributes.position.count) / 3,
    };
  }, idx);
  console.log('sheep', JSON.stringify(sheep));

  // The head end is the long local axis; HEAD=x|z|-x|-z picks the heading (default +x).
  const head = process.env.HEAD || 'x';
  const base = head.endsWith('x') ? sheep.ax : sheep.az;
  const sign = head.startsWith('-') ? -1 : 1;
  const len = Math.hypot(base[0], base[2]);
  const fx = (sign * base[0]) / len, fz = (sign * base[2]) / len;
  const files = [];
  const headOnly = Boolean(process.env.HEAD_VIEWS);
  for (const [name, deg, dist, up] of headOnly ? HEAD_VIEWS : VIEWS) {
    const a = (deg * Math.PI) / 180;
    const dx = fx * Math.cos(a) - fz * Math.sin(a), dz = fx * Math.sin(a) + fz * Math.cos(a);
    const eye = [sheep.pos[0] + dx * dist, sheep.pos[1] + up, sheep.pos[2] + dz * dist];
    const tgt = headOnly
      ? [sheep.pos[0] + fx * 0.17, sheep.pos[1] + 0.21, sheep.pos[2] + fz * 0.17]
      : [sheep.pos[0] + fx * 0.06, sheep.pos[1] + 0.14, sheep.pos[2] + fz * 0.06];
    await page.evaluate(({ eye, tgt, night }) => {
      window.__SET_NIGHT__(night);
      window.__SET_CAMERA__(eye[0], eye[1], eye[2], tgt[0], tgt[1], tgt[2], 62);
      window.__RENDER_FRAME__();
    }, { eye, tgt, night });
    const file = path.join(outDir, `${name}.png`);
    await page.screenshot({ path: file, type: 'png' });
    files.push(file);
  }
  // One contact sheet, 3 x 2.
  const tiles = await Promise.all(files.map((f) => sharp(f).resize(733).toBuffer()));
  const th = (await sharp(tiles[0]).metadata()).height;
  await sharp({ create: { width: 733 * 3, height: th * 2, channels: 3, background: '#000' } })
    .composite(tiles.map((b, i) => ({ input: b, left: (i % 3) * 733, top: Math.floor(i / 3) * th })))
    .png().toFile(path.join(outDir, 'sheet.png'));
  console.log('sheet', path.join(outDir, 'sheet.png'));
} finally {
  await browser.close();
}
