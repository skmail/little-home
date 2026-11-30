import sharp from 'sharp';

const REF_PATH = 'analysis/ref_1024.png';
const renderPath = process.argv[2] || 'renders/latest.png';

const refImg = await sharp(REF_PATH).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const W = refImg.info.width, H = refImg.info.height;
const renImg = await sharp(renderPath).resize(W, H, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });

// Compute IoU + exact centroid (dx, dy) in pixels for key objects inside ROI boxes
// bg is warm beige ~[191, 180, 164]
function isForeground(r, g, b) {
  const diff = Math.abs(r - 191) + Math.abs(g - 180) + Math.abs(b - 164);
  return diff > 32;
}

function isWater(r, g, b) {
  // Cyan/turquoise or bright white foam inside river corridor
  const blueGreen = (b + g) * 0.5 - r;
  const brightWhite = r > 175 && g > 180 && b > 175 && Math.abs(r - b) < 25;
  return (blueGreen > 10 && g > 70) || brightWhite;
}

function isFoliageSky(r, g, b) {
  // Dark/green silhouette against beige sky in upper half
  return (r + g + b) < 470 && (g >= r - 12);
}

const OBJECTS = [
  { name: 'forest_skyline', roi: [0.10, 0.05, 0.58, 0.34], pred: isFoliageSky },
  { name: 'castle_silhouette', roi: [0.68, 0.18, 0.86, 0.44], pred: isForeground },
  { name: 'upper_river_mask', roi: [0.54, 0.31, 0.69, 0.52], pred: isWater },
  { name: 'lower_river_mask', roi: [0.33, 0.55, 0.63, 0.88], pred: isWater },
  { name: 'diorama_overall', roi: [0.05, 0.06, 0.95, 0.95], pred: isForeground },
];

const results = [];
for (const obj of OBJECTS) {
  const [u0, v0, u1, v1] = obj.roi;
  const x0 = Math.floor(u0 * W), x1 = Math.floor(u1 * W);
  const y0 = Math.floor(v0 * H), y1 = Math.floor(v1 * H);
  let inter = 0, union = 0;
  let rx = 0, ry = 0, rn = 0;
  let nx = 0, ny = 0, nn = 0;

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 3;
      const a = obj.pred(refImg.data[i], refImg.data[i + 1], refImg.data[i + 2]);
      const b = obj.pred(renImg.data[i], renImg.data[i + 1], renImg.data[i + 2]);
      if (a && b) inter++;
      if (a || b) union++;
      if (a) { rx += x; ry += y; rn++; }
      if (b) { nx += x; ny += y; nn++; }
    }
  }
  const iou = union > 0 ? inter / union : 0;
  const dx = (nn > 0 && rn > 0) ? (nx / nn - rx / rn) : 0;
  const dy = (nn > 0 && rn > 0) ? (ny / nn - ry / rn) : 0;
  const areaRatio = rn > 0 ? nn / rn : 0;
  results.push({
    object: obj.name,
    iou: +iou.toFixed(3),
    dxPx: +dx.toFixed(1),
    dyPx: +dy.toFixed(1),
    areaRatio: +areaRatio.toFixed(2),
  });
}

console.log(JSON.stringify(results, null, 2));
