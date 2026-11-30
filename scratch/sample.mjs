// Prints mean RGB of small patches. Usage: node scratch/sample.mjs <img> u,v u,v ...
import sharp from 'sharp';
const [,, img, ...pts] = process.argv;
const { data, info } = await sharp(img).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height, R = Math.max(2, Math.round(W * 0.004));
for (const s of pts) {
  const [u, v] = s.split(',').map(Number); const cx = Math.round(u * (W - 1)), cy = Math.round(v * (H - 1));
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = Math.max(0, cy - R); y <= Math.min(H - 1, cy + R); y++) for (let x = Math.max(0, cx - R); x <= Math.min(W - 1, cx + R); x++) { const i = (y * W + x) * 3; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
  console.log(`${s}: [${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)}]`);
}
