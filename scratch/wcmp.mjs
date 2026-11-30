// Water check: crops the river from the reference and from a main-camera render (both 1024 wide),
// writes them side by side, and prints mean colour + luminance spread for boxes along the river.
// Usage: node scratch/wcmp.mjs <render_1024.png> <out.png>
import sharp from 'sharp';
const [render, out] = process.argv.slice(2);
const REF = 'analysis/ref_1024.png';
const crop = { left: 400, top: 150, width: 360, height: 400 };
// [cx, cy, rx, ry] in the reference; a second entry overrides the centre for the render where the framing differs.
const boxes = { upper_pool: [[640, 185, 16, 8]], below_upper: [[615, 262, 14, 10]], below_bridge: [[585, 345, 12, 8]], lower_pile: [[520, 395, 14, 8]], front_pool: [[460, 450, 22, 12]], eddy: [[412, 420, 8, 5], [436, 395, 7, 4]] };
async function stats(file, which) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const res = {};
  for (const [name, list] of Object.entries(boxes)) {
    const [cx, cy, rx, ry] = list[Math.min(which, list.length - 1)];
    let s = [0, 0, 0], n = 0, l1 = 0, l2 = 0;
    for (let y = cy - ry; y <= cy + ry; y++) for (let x = cx - rx; x <= cx + rx; x++) {
      const k = (y * info.width + x) * 3; const r = data[k], g = data[k + 1], b = data[k + 2];
      s[0] += r; s[1] += g; s[2] += b; const l = 0.2126 * r + 0.7152 * g + 0.0722 * b; l1 += l; l2 += l * l; n++;
    }
    const m = s.map(v => Math.round(v / n));
    res[name] = { rgb: m.join(','), lumSd: Math.sqrt(l2 / n - (l1 / n) ** 2).toFixed(1) };
  }
  return res;
}
const [a, b] = [await stats(REF, 0), await stats(render, 1)];
for (const k of Object.keys(boxes)) console.log(k.padEnd(13), 'ref', a[k].rgb.padEnd(12), 'sd', a[k].lumSd.padEnd(5), '| ours', b[k].rgb.padEnd(12), 'sd', b[k].lumSd);
const W = crop.width * 2, H = crop.height * 2;
const L = await sharp(REF).extract(crop).resize(W, H, { kernel: 'lanczos3' }).png().toBuffer();
const R = await sharp(render).extract(crop).resize(W, H, { kernel: 'lanczos3' }).png().toBuffer();
await sharp({ create: { width: W * 2 + 8, height: H, channels: 3, background: '#ff0000' } })
  .composite([{ input: L, left: 0, top: 0 }, { input: R, left: W + 8, top: 0 }]).png().toFile(out);
