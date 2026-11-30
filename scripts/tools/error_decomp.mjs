import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

export const REF_PATH = 'analysis/ref_1024.png';

const renderPath = process.argv[2] || 'renders/latest.png';
const outDir = process.argv[3] || 'renders/diag';
fs.mkdirSync(outDir, { recursive: true });

const refRaw = await sharp(REF_PATH).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const W = refRaw.info.width, H = refRaw.info.height;
const renRaw = await sharp(renderPath).resize(W, H, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });

// Low-frequency blurred versions (sigma=5.0 -> captures macro color/lighting/layout)
const refBlur = (await sharp(REF_PATH).blur(5.0).removeAlpha().raw().toBuffer());
const renBlur = (await sharp(renderPath).resize(W, H, { fit: 'fill' }).blur(5.0).removeAlpha().raw().toBuffer());

const ref = refRaw.data;
const ren = renRaw.data;
const N = W * H;

let sumTotal = 0, sumLow = 0, sumHigh = 0;
let sumDL = 0, sumDR = 0, sumDG = 0, sumDB = 0;
let sumDL_island = 0, sumDR_island = 0, sumDG_island = 0, sumDB_island = 0, cntIsland = 0;

const lumaMap = Buffer.alloc(N * 3);
const chromaMap = Buffer.alloc(N * 3);

// 4x4 grid low-freq vs high-freq & signed luma bias
const ROWS = 4, COLS = 4;
const cells = Array.from({ length: ROWS * COLS }, () => ({ low: 0, high: 0, dL: 0, dR: 0, dG: 0, dB: 0, n: 0 }));

for (let y = 0; y < H; y++) {
  const gr = Math.min(ROWS - 1, Math.floor((y * ROWS) / H));
  for (let x = 0; x < W; x++) {
    const gc = Math.min(COLS - 1, Math.floor((x * COLS) / W));
    const i = y * W + x;
    const i3 = i * 3;

    const r0 = ref[i3], g0 = ref[i3 + 1], b0 = ref[i3 + 2];
    const r1 = ren[i3], g1 = ren[i3 + 1], b1 = ren[i3 + 2];
    const rb0 = refBlur[i3], gb0 = refBlur[i3 + 1], bb0 = refBlur[i3 + 2];
    const rb1 = renBlur[i3], gb1 = renBlur[i3 + 1], bb1 = renBlur[i3 + 2];

    const tot = (Math.abs(r1 - r0) + Math.abs(g1 - g0) + Math.abs(b1 - b0)) / 3;
    const low = (Math.abs(rb1 - rb0) + Math.abs(gb1 - gb0) + Math.abs(bb1 - bb0)) / 3;
    const hr0 = r0 - rb0, hg0 = g0 - gb0, hb0 = b0 - bb0;
    const hr1 = r1 - rb1, hg1 = g1 - gb1, hb1 = b1 - bb1;
    const high = (Math.abs(hr1 - hr0) + Math.abs(hg1 - hg0) + Math.abs(hb1 - hb0)) / 3;

    const l0 = 0.299 * rb0 + 0.587 * gb0 + 0.114 * bb0;
    const l1 = 0.299 * rb1 + 0.587 * gb1 + 0.114 * bb1;
    const dL = l1 - l0; // positive = render TOO BRIGHT, negative = render TOO DARK

    sumTotal += tot;
    sumLow += low;
    sumHigh += high;
    sumDL += dL;
    sumDR += (rb1 - rb0);
    sumDG += (gb1 - gb0);
    sumDB += (bb1 - bb0);

    // Inside central diorama ellipse approx
    const ex = (x / W - 0.5) / 0.37;
    const ey = (y / H - 0.54) / 0.36;
    if (ex * ex + ey * ey < 1.0) {
      sumDL_island += dL;
      sumDR_island += (rb1 - rb0);
      sumDG_island += (gb1 - gb0);
      sumDB_island += (bb1 - bb0);
      cntIsland++;
    }

    const cell = cells[gr * COLS + gc];
    cell.low += low;
    cell.high += high;
    cell.dL += dL;
    cell.dR += (rb1 - rb0);
    cell.dG += (gb1 - gb0);
    cell.dB += (bb1 - bb0);
    cell.n++;

    // Signed luminance bias map: RED = render too bright (+dL), BLUE = render too dark (-dL), gray = matched
    const tL = Math.max(-1, Math.min(1, dL / 65));
    const base = 36 + l0 * 0.22;
    if (tL >= 0) {
      lumaMap[i3]     = Math.min(255, Math.round(base + tL * 220));
      lumaMap[i3 + 1] = Math.round(base * (1 - tL * 0.65));
      lumaMap[i3 + 2] = Math.round(base * (1 - tL * 0.85));
    } else {
      const k = -tL;
      lumaMap[i3]     = Math.round(base * (1 - k * 0.85));
      lumaMap[i3 + 1] = Math.min(255, Math.round(base + k * 75));
      lumaMap[i3 + 2] = Math.min(255, Math.round(base + k * 225));
    }

    // Signed chroma bias map (R-G and B-Y shift): green = too green, magenta = too magenta, yellow = too warm, blue = too cool
    const dcR = (rb1 - l1) - (rb0 - l0);
    const dcG = (gb1 - l1) - (gb0 - l0);
    const dcB = (bb1 - l1) - (bb0 - l0);
    chromaMap[i3]     = Math.max(0, Math.min(255, Math.round(128 + dcR * 3.0)));
    chromaMap[i3 + 1] = Math.max(0, Math.min(255, Math.round(128 + dcG * 3.0)));
    chromaMap[i3 + 2] = Math.max(0, Math.min(255, Math.round(128 + dcB * 3.0)));
  }
}

await sharp(lumaMap, { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(outDir, 'signed_luma.png'));
await sharp(chromaMap, { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(outDir, 'signed_chroma.png'));

const cellSummary = cells.map((c, idx) => ({
  cell: `R${Math.floor(idx / COLS)}C${idx % COLS}`,
  lowMAE: +(c.low / c.n).toFixed(2),
  highMAE: +(c.high / c.n).toFixed(2),
  dL: +(c.dL / c.n).toFixed(1),
  dRGB: [+(c.dR / c.n).toFixed(1), +(c.dG / c.n).toFixed(1), +(c.dB / c.n).toFixed(1)],
}));

console.log(JSON.stringify({
  totalMAE: +(sumTotal / N).toFixed(2),
  lowFreqMAE: +(sumLow / N).toFixed(2),
  highFreqMAE: +(sumHigh / N).toFixed(2),
  globalBias: {
    dL: +(sumDL / N).toFixed(2),
    dRGB: [+(sumDR / N).toFixed(1), +(sumDG / N).toFixed(1), +(sumDB / N).toFixed(1)],
  },
  islandBias: {
    dL: +(sumDL_island / cntIsland).toFixed(2),
    dRGB: [+(sumDR_island / cntIsland).toFixed(1), +(sumDG_island / cntIsland).toFixed(1), +(sumDB_island / cntIsland).toFixed(1)],
  },
  worstLowFreqCells: [...cellSummary].sort((a, b) => b.lowMAE - a.lowMAE).slice(0, 8),
  worstHighFreqCells: [...cellSummary].sort((a, b) => b.highMAE - a.highMAE).slice(0, 6),
}, null, 2));
