// Dump the spruce whorl texture (RGB and alpha) from the running dev server to PNGs.
// Usage: node scratch/foliage/dump_spruce_texture.mjs [url]
import { chromium } from 'playwright-core';
import fsx from 'node:fs';
const executablePath = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fsx.existsSync(p));
const url = process.argv[2] || 'http://localhost:5173/';
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage();
await page.goto(url + 'scratch-blank-404', { waitUntil: 'domcontentloaded' }).catch(() => {});
const out = await page.evaluate(async () => {
  const tx = await import('/src/scene/textures.ts');
  // Same values as 'texture.spruceWhorl' in src/look/atlas/texture.ts (importing the atlas twice throws).
  const params = { underlay: [-8, 6, -12], needle: [-10, 14, -18], fresh: [24, 18, -38], twig: [64, 46, 30] };
  const raw = tx.drawSpruceWhorl(params).map;
  const { width: w, height: h, data } = raw;
  const toUrl = (fn) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'); const img = ctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) fn(data, i * 4, img.data);
    ctx.putImageData(img, 0, 0); return c.toDataURL('image/png');
  };
  // Over mid grey so dark fringes show; opaque = alphaTest pass.
  const comp = toUrl((d, o, t) => { const a = d[o + 3] / 255 >= 0.36 ? 1 : 0; for (let k = 0; k < 3; k++) t[o + k] = a ? d[o + k] : 160; t[o + 3] = 255; });
  const rgb = toUrl((d, o, t) => { for (let k = 0; k < 3; k++) t[o + k] = d[o + k]; t[o + 3] = 255; });
  return { comp, rgb };
});
const fs = await import('node:fs');
for (const k of ['comp', 'rgb']) fs.writeFileSync(`scratch/out/foliage/spruce_${k}.png`, Buffer.from(out[k].split(',')[1], 'base64'));
await browser.close();
