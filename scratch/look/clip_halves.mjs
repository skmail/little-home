// Taste check for a look.mjs sheet: per row, the share of near-white pixels (all channels >= 250)
// and the mean luma, default half vs effect half. Use: node scratch/look/clip_halves.mjs <sheet.jpg> [rows]
import sharp from 'sharp';
const [file, rowsArg] = process.argv.slice(2);
const rows = Number(rowsArg ?? 4);
const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
const rh = Math.floor(info.height / rows), half = info.width / 2;
for (let r = 0; r < rows; r++) {
  const out = [0, 1].map((side) => {
    let white = 0, luma = 0, n = 0;
    for (let y = r * rh + 40; y < (r + 1) * rh - 40; y++) {
      for (let x = side * half; x < (side + 1) * half; x++) {
        const i = (y * info.width + x) * 3;
        const [R, G, B] = [data[i], data[i + 1], data[i + 2]];
        if (R >= 250 && G >= 250 && B >= 250) white++;
        luma += 0.2126 * R + 0.7152 * G + 0.0722 * B; n++;
      }
    }
    return `white ${(100 * white / n).toFixed(3)} % luma ${(luma / n).toFixed(1)}`;
  });
  console.log(`row ${r}: default ${out[0]} | effect ${out[1]}`);
}
