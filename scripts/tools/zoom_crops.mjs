import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const REF_PATH = 'analysis/ref_1024.png';
const renderPath = process.argv[2] || 'renders/latest.png';
const outDir = process.argv[3] || 'renders/diag/crops';
fs.mkdirSync(outDir, { recursive: true });

const meta = await sharp(REF_PATH).metadata();
const W = meta.width, H = meta.height;

// 1:1 full-resolution side-by-side crops of each key region (no downscaling!)
const CROPS = [
  ['village',      0.22, 0.25, 0.30, 0.38],
  ['castle',       0.64, 0.18, 0.26, 0.46],
  ['river_bridge', 0.34, 0.30, 0.34, 0.58],
  ['forest',       0.11, 0.06, 0.46, 0.32],
  ['foreground',   0.14, 0.56, 0.74, 0.38],
];

for (const [name, u, v, uw, vh] of CROPS) {
  const left = Math.round(u * W);
  const top = Math.round(v * H);
  const width = Math.min(W - left, Math.round(uw * W));
  const height = Math.min(H - top, Math.round(vh * H));

  const refCrop = await sharp(REF_PATH).extract({ left, top, width, height }).png().toBuffer();
  const renCrop = await sharp(renderPath).resize(W, H, { fit: 'fill' }).extract({ left, top, width, height }).png().toBuffer();

  await sharp({
    create: { width: width * 2 + 4, height, channels: 3, background: { r: 255, g: 50, b: 50 } }
  })
    .composite([
      { input: refCrop, left: 0, top: 0 },
      { input: renCrop, left: width + 4, top: 0 },
    ])
    .png()
    .toFile(path.join(outDir, `crop_${name}.png`));
}

console.log(`Saved ${CROPS.length} 1:1 crops to ${outDir}`);
