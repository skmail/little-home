import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const REF_PATH = 'analysis/reference_full.jpeg';
const OUT_DIR = path.resolve('analysis');
fs.mkdirSync(OUT_DIR, { recursive: true });

const img = sharp(REF_PATH);
const meta = await img.metadata();
const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width;
const H = info.height;

function getRGB(x, y) {
  const cx = Math.max(0, Math.min(W - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(H - 1, Math.round(y)));
  const i = (cy * W + cx) * 4;
  return [data[i], data[i + 1], data[i + 2]];
}

function rgbHex([r, g, b]) {
  return '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
}

function avgRegion(x0, y0, x1, y1) {
  let sr = 0, sg = 0, sb = 0, n = 0;
  let minL = 255, maxL = 0;
  for (let y = Math.floor(y0 * H); y < Math.floor(y1 * H); y++) {
    for (let x = Math.floor(x0 * W); x < Math.floor(x1 * W); x++) {
      const [r, g, b] = getRGB(x, y);
      sr += r; sg += g; sb += b; n++;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
  }
  const avg = [sr / n, sg / n, sb / n];
  return { rgb: avg.map(v => Math.round(v)), hex: rgbHex(avg), minL: Math.round(minL), maxL: Math.round(maxL) };
}

console.log(`Resolution: ${W} x ${H} (aspect ${(W / H).toFixed(4)})`);

// 1. Sample background gradient (top-left, top-mid, top-right, mid-left, mid-right, bot-left, bot-mid, bot-right)
const bgSamples = {
  topLeft: avgRegion(0.01, 0.01, 0.12, 0.12),
  topMid: avgRegion(0.45, 0.01, 0.55, 0.06),
  topRight: avgRegion(0.88, 0.01, 0.99, 0.12),
  midLeft: avgRegion(0.01, 0.45, 0.05, 0.55),
  midRight: avgRegion(0.95, 0.45, 0.99, 0.55),
  botLeft: avgRegion(0.01, 0.88, 0.12, 0.99),
  botMid: avgRegion(0.45, 0.95, 0.55, 0.99),
  botRight: avgRegion(0.88, 0.88, 0.99, 0.99),
};
console.log('\nBackground samples:', JSON.stringify(bgSamples, null, 2));

// 2. Detect plate outer silhouette by scanning luminance/chroma jump against background
// Plate is white/bright ceramic rim around the diorama, sitting on warm beige background (~190,180,165)
const plateEdges = { left: null, right: null, top: null, bottom: null };

// Scan horizontal centerline around y=0.60 for left and right plate edges
// Better: scan all y from 0.25 to 0.96 to find leftmost and rightmost plate pixels (where pixel differs from bg gradient)
function bgEstimate(x, y) {
  // Linear interpolation from corners
  const u = x / W;
  const v = y / H;
  const tl = bgSamples.topLeft.rgb;
  const tr = bgSamples.topRight.rgb;
  const bl = bgSamples.botLeft.rgb;
  const br = bgSamples.botRight.rgb;
  return [0, 1, 2].map(c =>
    (1 - u) * (1 - v) * tl[c] + u * (1 - v) * tr[c] + (1 - u) * v * bl[c] + u * v * br[c]
  );
}

// Find plate rim pixels: significantly brighter than background OR strong edge near outer contour
// Scan along vertical lines and horizontal lines to find plate outer ellipse
let leftMost = { x: W, y: 0 }, rightMost = { x: 0, y: 0 }, bottomMost = { x: 0, y: 0 }, topRim = { x: 0, y: H };

for (let y = Math.floor(H * 0.28); y < Math.floor(H * 0.97); y++) {
  // From left: find first pixel with |rgb - bg| > 22
  for (let x = 20; x < Math.floor(W * 0.35); x++) {
    const rgb = getRGB(x, y);
    const bg = bgEstimate(x, y);
    const diff = Math.abs(rgb[0] - bg[0]) + Math.abs(rgb[1] - bg[1]) + Math.abs(rgb[2] - bg[2]);
    // White plate rim has high brightness (>205)
    if (diff > 30 && rgb[0] > 205 && rgb[1] > 205 && rgb[2] > 200) {
      if (x < leftMost.x) leftMost = { x, y };
      break;
    }
  }
  // From right
  for (let x = W - 20; x > Math.floor(W * 0.65); x--) {
    const rgb = getRGB(x, y);
    const bg = bgEstimate(x, y);
    const diff = Math.abs(rgb[0] - bg[0]) + Math.abs(rgb[1] - bg[1]) + Math.abs(rgb[2] - bg[2]);
    if (diff > 30 && rgb[0] > 205 && rgb[1] > 205 && rgb[2] > 200) {
      if (x > rightMost.x) rightMost = { x, y };
      break;
    }
  }
}

// Scan vertical x = W/2 from bottom up to find bottom edge of plate (white rim / drop shadow transition)
const centerProfile = [];
for (let y = Math.floor(H * 0.25); y < H; y += 2) {
  const rgb = getRGB(W * 0.5, y);
  if (y > H * 0.85 || (y > H * 0.26 && y < H * 0.35)) {
    centerProfile.push({ y, yn: +(y / H).toFixed(4), rgb });
  }
}

// Find top edge of white plate rim at x=0.62*W (open gap between forest and castle!)
const topGapProfile = [];
for (let y = Math.floor(H * 0.25); y < Math.floor(H * 0.36); y++) {
  const rgb = getRGB(W * 0.62, y);
  topGapProfile.push({ y, yn: +(y / H).toFixed(4), rgb });
}

// Find bottom edge of white plate rim at x=0.50*W
const botProfile = [];
for (let y = Math.floor(H * 0.86); y < Math.floor(H * 0.98); y++) {
  const rgb = getRGB(W * 0.50, y);
  botProfile.push({ y, yn: +(y / H).toFixed(4), rgb });
}

console.log('\nPlate extreme left/right (bright rim):', {
  leftMost: { ...leftMost, xn: +(leftMost.x / W).toFixed(4), yn: +(leftMost.y / H).toFixed(4) },
  rightMost: { ...rightMost, xn: +(rightMost.x / W).toFixed(4), yn: +(rightMost.y / H).toFixed(4) },
});

console.log('\nTop gap (x=0.62W) profile (plate top rim):');
for (const p of topGapProfile.filter((_, i) => i % 2 === 0)) {
  console.log(`  y=${p.y} (${p.yn}): rgb(${p.rgb.join(',')})`);
}

console.log('\nBottom center (x=0.50W) profile (plate bottom rim + shadow):');
for (const p of botProfile.filter((_, i) => i % 2 === 0)) {
  console.log(`  y=${p.y} (${p.yn}): rgb(${p.rgb.join(',')})`);
}

// Find left/right edge of plate at y = 0.61*H (near widest point)
console.log('\nLeft rim scan at y=0.60H:');
for (let x = Math.floor(W * 0.04); x < Math.floor(W * 0.16); x += 4) {
  console.log(`  x=${x} (${(x/W).toFixed(4)}): rgb(${getRGB(x, H*0.60).join(',')})`);
}
console.log('\nRight rim scan at y=0.60H:');
for (let x = Math.floor(W * 0.84); x < Math.floor(W * 0.96); x += 4) {
  console.log(`  x=${x} (${(x/W).toFixed(4)}): rgb(${getRGB(x, H*0.60).join(',')})`);
}

// 3. Measure shadow under plate (left vs right vs bottom)
console.log('\nShadow under plate at y=0.80H (left vs right):');
const shadowLeft = avgRegion(0.08, 0.78, 0.14, 0.84);
const shadowRight = avgRegion(0.86, 0.78, 0.92, 0.84);
const shadowBottom = avgRegion(0.45, 0.935, 0.55, 0.965);
console.log({ shadowLeft, shadowRight, shadowBottom });

// 4. Sample dominant colors of key regions
const regions = {
  plateRimLeft: avgRegion(0.08, 0.56, 0.11, 0.64),
  plateRimRight: avgRegion(0.89, 0.56, 0.92, 0.64),
  plateRimBottom: avgRegion(0.45, 0.885, 0.55, 0.915),
  plateRimTopGap: avgRegion(0.59, 0.295, 0.65, 0.315),
  forestDarkPine: avgRegion(0.18, 0.20, 0.26, 0.32),
  forestLightTree: avgRegion(0.32, 0.12, 0.40, 0.24),
  forestMidBack: avgRegion(0.44, 0.18, 0.53, 0.30),
  mainHouseRoof: avgRegion(0.32, 0.33, 0.39, 0.40),
  mainHouseWall: avgRegion(0.33, 0.42, 0.39, 0.48),
  frontHouseRoof: avgRegion(0.26, 0.46, 0.32, 0.52),
  millRoof: avgRegion(0.41, 0.37, 0.46, 0.42),
  windowGlow: avgRegion(0.425, 0.445, 0.435, 0.460),
  smokePlume: avgRegion(0.305, 0.22, 0.335, 0.31),
  riverTopFoam: avgRegion(0.58, 0.36, 0.64, 0.42),
  riverMidWater: avgRegion(0.57, 0.44, 0.63, 0.50),
  riverLowerDeep: avgRegion(0.50, 0.64, 0.56, 0.72),
  riverLowerTurquoise: avgRegion(0.42, 0.76, 0.50, 0.84),
  bridgeArch: avgRegion(0.52, 0.51, 0.62, 0.56),
  castleTower: avgRegion(0.73, 0.22, 0.79, 0.32),
  castleLowerWall: avgRegion(0.71, 0.34, 0.82, 0.43),
  castleIvy: avgRegion(0.79, 0.34, 0.83, 0.44),
  castleCliffRock: avgRegion(0.78, 0.46, 0.83, 0.52),
  dirtPathRight: avgRegion(0.70, 0.57, 0.76, 0.62),
  foregroundFlowersRight: avgRegion(0.56, 0.72, 0.68, 0.82),
  foregroundGrassLeft: avgRegion(0.22, 0.64, 0.36, 0.76),
  soilCutoutEdge: avgRegion(0.20, 0.72, 0.28, 0.78),
  soilCutoutRight: avgRegion(0.76, 0.70, 0.84, 0.78),
};

console.log('\nRegion dominant colors:');
for (const [k, v] of Object.entries(regions)) {
  console.log(`  ${k.padEnd(24)} ${v.hex}  rgb(${v.rgb.join(',')})  L:[${v.minL}-${v.maxL}]`);
}

// 5. Generate a labeled grid overlay image so we can read exact (u,v) normalized coordinates of every single object!
const svgLines = [];
for (let i = 1; i < 20; i++) {
  const x = (W * i) / 20;
  const y = (H * i) / 20;
  const major = i % 2 === 0;
  svgLines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}" stroke="${major ? 'rgba(255,50,50,0.6)' : 'rgba(255,255,255,0.28)'}" stroke-width="${major ? 1.5 : 0.8}" />`);
  svgLines.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="${major ? 'rgba(255,50,50,0.6)' : 'rgba(255,255,255,0.28)'}" stroke-width="${major ? 1.5 : 0.8}" />`);
  if (major) {
    svgLines.push(`<text x="${x + 2}" y="14" fill="yellow" font-size="12" font-family="monospace">${(i/20).toFixed(1)}</text>`);
    svgLines.push(`<text x="4" y="${y - 3}" fill="yellow" font-size="12" font-family="monospace">${(i/20).toFixed(1)}</text>`);
  }
}
const gridSvg = Buffer.from(`<svg width="${W}" height="${H}">${svgLines.join('')}</svg>`);
await sharp(REF_PATH)
  .composite([{ input: gridSvg, top: 0, left: 0 }])
  .png()
  .toFile(path.join(OUT_DIR, 'reference_grid.png'));

console.log(`\nSaved coordinate grid overlay to ${path.join(OUT_DIR, 'reference_grid.png')}`);
