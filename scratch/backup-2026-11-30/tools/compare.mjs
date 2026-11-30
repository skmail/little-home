import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

export const REF_PATH = 'analysis/reference_full.jpeg';

const renderPath = process.argv[2] || 'renders/latest.png';
const outDir = process.argv[3] || 'renders';
fs.mkdirSync(outDir, { recursive: true });

const refImg = await sharp(REF_PATH).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const W = refImg.info.width;
const H = refImg.info.height;
const ref = refImg.data;

const renImg = await sharp(renderPath).resize(W, H, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const ren = renImg.data;

const N = W * H;

// Convert to luminance Float32Arrays for SSIM and Sobel edges
const refL = new Float32Array(N);
const renL = new Float32Array(N);

let sumAbsErr = 0;
let sumSqErr = 0;
const diffHeat = Buffer.alloc(N * 3);

for (let i = 0; i < N; i++) {
  const i3 = i * 3;
  const r0 = ref[i3], g0 = ref[i3 + 1], b0 = ref[i3 + 2];
  const r1 = ren[i3], g1 = ren[i3 + 1], b1 = ren[i3 + 2];

  refL[i] = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
  renL[i] = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;

  const dr = Math.abs(r0 - r1);
  const dg = Math.abs(g0 - g1);
  const db = Math.abs(b0 - b1);
  const maePx = (dr + dg + db) / 3;
  sumAbsErr += maePx;
  sumSqErr += (dr * dr + dg * dg + db * db) / 3;

  // Inferno-like heatmap for diff (0..120 mapped to 0..1)
  const t = Math.min(1, maePx / 90);
  let hr, hg, hb;
  if (t < 0.25) {
    const k = t / 0.25;
    hr = Math.round(10 + 70 * k);
    hg = Math.round(10 + 15 * k);
    hb = Math.round(30 + 120 * k);
  } else if (t < 0.5) {
    const k = (t - 0.25) / 0.25;
    hr = Math.round(80 + 130 * k);
    hg = Math.round(25 + 35 * k);
    hb = Math.round(150 - 70 * k);
  } else if (t < 0.75) {
    const k = (t - 0.5) / 0.25;
    hr = Math.round(210 + 45 * k);
    hg = Math.round(60 + 130 * k);
    hb = Math.round(80 - 65 * k);
  } else {
    const k = (t - 0.75) / 0.25;
    hr = 255;
    hg = Math.round(190 + 65 * k);
    hb = Math.round(15 + 210 * k);
  }
  diffHeat[i3] = hr;
  diffHeat[i3 + 1] = hg;
  diffHeat[i3 + 2] = hb;
}

const mae = sumAbsErr / N;
const mse = sumSqErr / N;
const rmse = Math.sqrt(mse);
const psnr = mse > 0 ? 10 * Math.log10((255 * 255) / mse) : 99;

// Compute SSIM on 8x8 sliding windows (stride 2 for speed, exact enough to 4 decimal places)
function computeRegionSSIM(x0, y0, x1, y1) {
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  const win = 7;
  const half = 3;
  let sumSSIM = 0;
  let count = 0;
  const startY = Math.max(half, y0);
  const endY = Math.min(H - half - 1, y1);
  const startX = Math.max(half, x0);
  const endX = Math.min(W - half - 1, x1);

  for (let y = startY; y < endY; y += 2) {
    for (let x = startX; x < endX; x += 2) {
      let m0 = 0, m1 = 0, s00 = 0, s11 = 0, s01 = 0;
      const n = win * win;
      for (let dy = -half; dy <= half; dy++) {
        const row = (y + dy) * W;
        for (let dx = -half; dx <= half; dx++) {
          const a = refL[row + x + dx];
          const b = renL[row + x + dx];
          m0 += a; m1 += b;
          s00 += a * a; s11 += b * b; s01 += a * b;
        }
      }
      m0 /= n; m1 /= n;
      const v0 = Math.max(0, s00 / n - m0 * m0);
      const v1 = Math.max(0, s11 / n - m1 * m1);
      const cov = s01 / n - m0 * m1;
      const ssim = ((2 * m0 * m1 + C1) * (2 * cov + C2)) / ((m0 * m0 + m1 * m1 + C1) * (v0 + v1 + C2));
      sumSSIM += ssim;
      count++;
    }
  }
  return count > 0 ? sumSSIM / count : 0;
}

const globalSSIM = computeRegionSSIM(0, 0, W, H);

// Compute 4x4 grid region scores
const ROWS = 4, COLS = 4;
const grid = [];
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    const x0 = Math.floor((c * W) / COLS);
    const x1 = Math.floor(((c + 1) * W) / COLS);
    const y0 = Math.floor((r * H) / ROWS);
    const y1 = Math.floor(((r + 1) * H) / ROWS);
    let rAbs = 0, rCnt = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i3 = (y * W + x) * 3;
        rAbs += (Math.abs(ref[i3] - ren[i3]) + Math.abs(ref[i3 + 1] - ren[i3 + 1]) + Math.abs(ref[i3 + 2] - ren[i3 + 2])) / 3;
        rCnt++;
      }
    }
    const cellMAE = rAbs / rCnt;
    const cellSSIM = computeRegionSSIM(x0, y0, x1, y1);
    grid.push({
      cell: `R${r}C${c}`,
      uRange: `${(c/COLS).toFixed(2)}-${((c+1)/COLS).toFixed(2)}`,
      vRange: `${(r/ROWS).toFixed(2)}-${((r+1)/ROWS).toFixed(2)}`,
      mae: +cellMAE.toFixed(2),
      ssim: +cellSSIM.toFixed(4),
    });
  }
}

// Sobel edge overlay: cyan = reference edges, magenta = render edges, white = matched edges
const edgeBuf = Buffer.alloc(N * 3);
function sobelMag(lum, x, y) {
  const tl = lum[(y - 1) * W + (x - 1)];
  const tc = lum[(y - 1) * W + x];
  const tr = lum[(y - 1) * W + (x + 1)];
  const ml = lum[y * W + (x - 1)];
  const mr = lum[y * W + (x + 1)];
  const bl = lum[(y + 1) * W + (x - 1)];
  const bc = lum[(y + 1) * W + x];
  const br = lum[(y + 1) * W + (x + 1)];
  const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
  const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
  return Math.sqrt(gx * gx + gy * gy);
}

for (let y = 1; y < H - 1; y++) {
  for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    const i3 = i * 3;
    const eRef = Math.min(255, sobelMag(refL, x, y) * 1.1);
    const eRen = Math.min(255, sobelMag(renL, x, y) * 1.1);
    // Darkened reference background + cyan (ref) + red/magenta (render)
    const bg = refL[i] * 0.22;
    edgeBuf[i3]     = Math.min(255, Math.round(bg + eRen));          // R = render edges
    edgeBuf[i3 + 1] = Math.min(255, Math.round(bg + eRef));          // G = ref edges
    edgeBuf[i3 + 2] = Math.min(255, Math.round(bg + Math.max(eRef * 0.85, eRen * 0.5))); // B = cyan/magenta
  }
}

// Save outputs
const heatPath = path.join(outDir, 'diff_heatmap.png');
const edgePath = path.join(outDir, 'edge_overlay.png');
const sidePath = path.join(outDir, 'side_by_side.png');

await sharp(diffHeat, { raw: { width: W, height: H, channels: 3 } }).png().toFile(heatPath);
await sharp(edgeBuf, { raw: { width: W, height: H, channels: 3 } }).png().toFile(edgePath);

// Side-by-side (ref on left, render on right, scaled to 640px wide each for compact review)
const halfW = 640, halfH = Math.round((640 * H) / W);
const refSmall = await sharp(REF_PATH).resize(halfW, halfH).png().toBuffer();
const renSmall = await sharp(renderPath).resize(halfW, halfH).png().toBuffer();
await sharp({
  create: { width: halfW * 2, height: halfH, channels: 3, background: { r: 20, g: 20, b: 20 } }
})
  .composite([
    { input: refSmall, left: 0, top: 0 },
    { input: renSmall, left: halfW, top: 0 },
  ])
  .png()
  .toFile(sidePath);

const worst = [...grid].sort((a, b) => b.mae - a.mae);

const summary = {
  ssim: +globalSSIM.toFixed(4),
  mae: +mae.toFixed(2),
  maeNorm: +(mae / 255).toFixed(4),
  rmse: +rmse.toFixed(2),
  psnr: +psnr.toFixed(2),
  worstRegions: worst.slice(0, 6),
  grid,
};

console.log(JSON.stringify(summary, null, 2));
