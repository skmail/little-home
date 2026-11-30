import sharp from 'sharp';

const REF_PATH = 'analysis/ref_1024.png';
const renderPath = process.argv[2] || 'renders/latest.png';

const refImg = await sharp(REF_PATH).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const W = refImg.info.width, H = refImg.info.height;
const renImg = await sharp(renderPath).resize(W, H, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });

// Semantic diorama zones [name, u0, v0, u1, v1]
const ZONES = [
  ['table_bg_top',    0.02, 0.02, 0.16, 0.22],
  ['plate_rim_left',  0.07, 0.56, 0.12, 0.68],
  ['plate_rim_right', 0.88, 0.56, 0.93, 0.68],
  ['plate_rim_bot',   0.42, 0.88, 0.58, 0.92],
  ['forest_back',     0.18, 0.12, 0.52, 0.32],
  ['forest_left',     0.13, 0.30, 0.24, 0.60],
  ['village_houses',  0.25, 0.32, 0.48, 0.56],
  ['upper_river',     0.55, 0.32, 0.66, 0.50],
  ['bridge_arch',     0.50, 0.50, 0.65, 0.60],
  ['lower_waterfall', 0.44, 0.58, 0.59, 0.75],
  ['front_river_pool',0.36, 0.74, 0.53, 0.87],
  ['castle_keep',     0.70, 0.22, 0.84, 0.45],
  ['castle_crag',     0.65, 0.44, 0.85, 0.58],
  ['front_left_mdw',  0.18, 0.60, 0.40, 0.78],
  ['front_right_mdw', 0.56, 0.62, 0.82, 0.82],
  ['soil_cutout_bot', 0.58, 0.78, 0.82, 0.86],
];

function zoneStats(buf, u0, v0, u1, v1) {
  const x0 = Math.max(1, Math.floor(u0 * W));
  const x1 = Math.min(W - 2, Math.floor(u1 * W));
  const y0 = Math.max(1, Math.floor(v0 * H));
  const y1 = Math.min(H - 2, Math.floor(v1 * H));
  let sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0, sgx = 0, sgy = 0, n = 0;
  const lums = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 3;
      const r = buf[i], g = buf[i + 1], b = buf[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      sr += r; sg += g; sb += b; sl += l; sl2 += l * l;
      lums.push(l);

      const ir = (y * W + x + 1) * 3;
      const il = (y * W + x - 1) * 3;
      const id = ((y + 1) * W + x) * 3;
      const iu = ((y - 1) * W + x) * 3;
      const lr = 0.299 * buf[ir] + 0.587 * buf[ir + 1] + 0.114 * buf[ir + 2];
      const ll = 0.299 * buf[il] + 0.587 * buf[il + 1] + 0.114 * buf[il + 2];
      const ld = 0.299 * buf[id] + 0.587 * buf[id + 1] + 0.114 * buf[id + 2];
      const lu = 0.299 * buf[iu] + 0.587 * buf[iu + 1] + 0.114 * buf[iu + 2];
      sgx += Math.abs(lr - ll) * 0.5;
      sgy += Math.abs(ld - lu) * 0.5;
      n++;
    }
  }
  lums.sort((a, b) => a - b);
  const meanL = sl / n;
  const stdL = Math.sqrt(Math.max(0, sl2 / n - meanL * meanL));
  return {
    rgb: [Math.round(sr / n), Math.round(sg / n), Math.round(sb / n)],
    std: +stdL.toFixed(1),
    p10: Math.round(lums[Math.floor(n * 0.1)]),
    p50: Math.round(lums[Math.floor(n * 0.5)]),
    p90: Math.round(lums[Math.floor(n * 0.9)]),
    gx: +(sgx / n).toFixed(1),
    gy: +(sgy / n).toFixed(1),
  };
}

const rows = [];
for (const [name, u0, v0, u1, v1] of ZONES) {
  const a = zoneStats(refImg.data, u0, v0, u1, v1);
  const b = zoneStats(renImg.data, u0, v0, u1, v1);
  rows.push({
    zone: name,
    refRGB: a.rgb,
    renRGB: b.rgb,
    dRGB: [b.rgb[0] - a.rgb[0], b.rgb[1] - a.rgb[1], b.rgb[2] - a.rgb[2]],
    refStd: a.std,
    renStd: b.std,
    refP: [a.p10, a.p50, a.p90],
    renP: [b.p10, b.p50, b.p90],
    refG: [a.gx, a.gy],
    renG: [b.gx, b.gy],
  });
}

console.log('ZONE                REF RGB         REN RGB         dRGB             STD(ref/ren)  Gx/Gy(ref -> ren)        P10/50/90(ref -> ren)');
for (const r of rows) {
  const pad = (s, n) => String(s).padEnd(n);
  console.log(
    pad(r.zone, 19),
    pad(`[${r.refRGB.join(',')}]`, 15),
    pad(`[${r.renRGB.join(',')}]`, 15),
    pad(`[${r.dRGB.map(v => (v >= 0 ? '+' + v : v)).join(',')}]`, 16),
    pad(`${r.refStd}/${r.renStd}`, 13),
    pad(`${r.refG[0]},${r.refG[1]} -> ${r.renG[0]},${r.renG[1]}`, 24),
    `${r.refP.join('/')} -> ${r.renP.join('/')}`
  );
}
