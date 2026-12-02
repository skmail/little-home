// Compares two shots: mean absolute difference (0-255) and the share of pixels that changed by more than 8.
// Use: node scratch/lamp_halo_diff.mjs <a.png> <b.png> [diffOut.png]
import sharp from 'sharp';
const [a, b, out] = process.argv.slice(2);
const A = await sharp(a).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const B = await sharp(b).removeAlpha().raw().toBuffer();
let sum = 0, big = 0, max = 0;
const n = A.info.width * A.info.height;
const diff = Buffer.alloc(n);
for (let i = 0; i < n; i++) {
  const d = Math.max(Math.abs(A.data[i * 3] - B[i * 3]), Math.abs(A.data[i * 3 + 1] - B[i * 3 + 1]), Math.abs(A.data[i * 3 + 2] - B[i * 3 + 2]));
  sum += d; if (d > 8) big++; if (d > max) max = d;
  diff[i] = Math.min(255, d * 4);
}
console.log(`${a.split('/').pop()}: mean ${(sum / n).toFixed(2)}  changed>8 ${(100 * big / n).toFixed(2)} %  max ${max}`);
if (out) await sharp(diff, { raw: { width: A.info.width, height: A.info.height, channels: 1 } }).png().toFile(out);
