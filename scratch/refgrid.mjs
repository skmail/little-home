// Draws a labelled (u,v) grid on the reference, so features can be read off as coordinates.
import sharp from 'sharp';
const [,, src, out, W = '1600'] = process.argv;
const w = +W; const meta = await sharp(src).metadata(); const h = Math.round(w * meta.height / meta.width);
let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">`;
for (let i = 1; i < 20; i++) {
  const x = (i / 20) * w, y = (i / 20) * h; const major = i % 2 === 0;
  svg += `<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="rgba(255,255,0,${major ? 0.7 : 0.35})" stroke-width="1"/>`;
  svg += `<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="rgba(0,255,255,${major ? 0.7 : 0.35})" stroke-width="1"/>`;
  svg += `<text x="${x + 2}" y="12" font-size="12" fill="yellow" font-family="monospace">${(i / 20).toFixed(2)}</text>`;
  svg += `<text x="2" y="${y - 2}" font-size="12" fill="cyan" font-family="monospace">${(i / 20).toFixed(2)}</text>`;
}
svg += '</svg>';
await sharp(src).resize(w, h).composite([{ input: Buffer.from(svg) }]).png().toFile(out);
