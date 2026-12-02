// Crops the screen centre of a probe shot and enlarges it (nearest), so the halo shape is visible.
// Use: node scratch/lamp_halo_crop.mjs <in.png> <out.png> [cropSize=300] [zoom=3] [gamma=1]
import sharp from 'sharp';
const [inp, out, size = '300', zoom = '3', gamma = '1'] = process.argv.slice(2);
const meta = await sharp(inp).metadata();
const s = Number(size);
let img = sharp(inp).extract({ left: Math.round(meta.width / 2 - s / 2), top: Math.round(meta.height / 2 - s / 2), width: s, height: s });
// gamma > 1 lifts the dark range so a faint halo edge becomes visible.
if (Number(gamma) !== 1) img = img.gamma(Number(gamma));
await img.resize(s * Number(zoom), s * Number(zoom), { kernel: 'nearest' }).toFile(out);
