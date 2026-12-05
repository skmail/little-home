// Dump the spruce whorl texture (RGB and alpha) from the running dev server to PNGs.
// Usage: node scratch/foliage/dump_spruce_texture.mjs [url] ['{"underlay":[r,g,b]}' param override]
// Prints the share of kept (alpha-test pass) pixels that read near-black.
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
const override = JSON.parse(process.argv[3] || '{}');
const out = await page.evaluate(async (override) => {
  const tx = await import('/src/scene/textures.ts');
  // Same values as 'texture.spruceWhorl' in src/look/atlas/texture.ts (importing the atlas twice throws).
  const params = { underlay: [-8, 6, -12], needle: [-10, 14, -18], fresh: [24, 18, -38], twig: [64, 46, 30], ...override };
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
  let kept = 0, dark = 0, dim = 0;
  for (let i = 0; i < w * h; i++) {
    const o = i * 4; if (data[o + 3] / 255 < 0.36) continue; kept++;
    const l = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2];
    if (l < 40) dark++; else if (l < 70) dim++;
  }
  return { comp, rgb, stats: { kept, darkPct: +(100 * dark / kept).toFixed(1), dimPct: +(100 * dim / kept).toFixed(1) } };
}, override);
const fs = await import('node:fs');
for (const k of ['comp', 'rgb']) fs.writeFileSync(`scratch/out/foliage/spruce_${k}.png`, Buffer.from(out[k].split(',')[1], 'base64'));
console.log('kept px', out.stats.kept, '| luma<40:', out.stats.darkPct + '%', '| luma 40-70:', out.stats.dimPct + '%');
await browser.close();
