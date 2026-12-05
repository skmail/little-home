import { PaintCanvas } from './paintCanvas';
import { fbm2D, ridged2D, smoothstep } from './noise';

/** The oak bark colour and bump paintings (pure, so the paint worker can run them: ~20 ms on the main
 * thread, measured 2026-12-04). Returns [colour, bump]. */
export function paintOakBark(): PaintCanvas[] {
  const S = 256;
  const colCanvas = new PaintCanvas();
  colCanvas.width = S;
  colCanvas.height = S;
  const colCtx = colCanvas.getContext('2d')!;
  const colImg = colCtx.createImageData(S, S);

  const bmpCanvas = new PaintCanvas();
  bmpCanvas.width = S;
  bmpCanvas.height = S;
  const bmpCtx = bmpCanvas.getContext('2d')!;
  const bmpImg = bmpCtx.createImageData(S, S);

  const tau = Math.PI * 2;
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      // Seamless toroidal coordinates so bark wraps cleanly around trunks & limbs with zero seam!
      const cx = Math.cos(u * tau) * 1.85;
      const sx = Math.sin(u * tau) * 1.85;
      const cy = Math.cos(v * tau) * 0.65;
      const sy = Math.sin(v * tau) * 0.65;

      // Vertical anastomosing oak bark fissures + secondary flaky bark plates
      const warp = (fbm2D(cx * 1.4 + 3.1, sy * 2.2 + cy * 1.1, 2, 131) - 0.5) * 0.65;
      const ridge1 = ridged2D(cx * 3.1 + warp, sy * 1.6 + cy * 1.6 + sx * 0.35, 3, 271);
      const ridge2 = ridged2D(sx * 5.8 - warp * 0.8, cy * 3.4 - sy * 2.2, 2, 409);
      const grain = fbm2D(cx * 9.0 + sx * 4.5, cy * 6.5 + sy * 6.5, 2, 557);
      const lichen = smoothstep(0.68, 0.86, fbm2D(cx * 4.2 - 1.9, cy * 4.2 + sy * 4.2 + 2.4, 3, 733));
      const moss = smoothstep(0.60, 0.82, fbm2D(sx * 3.2 + 4.8, sy * 2.6 + cy * 2.6 - 1.3, 3, 887));

      const furrow = Math.min(1, Math.max(0, ridge1 * 0.68 + ridge2 * 0.24 + grain * 0.14));
      const plate = Math.pow(furrow, 1.35);

      // Deep umber crevices -> warm weathered grey-brown oak bark ridges (readable in canopy shadow)
      let r = 86 + plate * 102 + (grain - 0.5) * 22;
      let g = 75 + plate * 90 + (grain - 0.5) * 19;
      let b = 62 + plate * 76 + (grain - 0.5) * 16;

      // Subtle damp forest moss in deeper fissures
      const mossAmt = moss * (1 - plate * 0.65) * 0.52;
      r = r * (1 - mossAmt) + 78 * mossAmt;
      g = g * (1 - mossAmt) + 108 * mossAmt;
      b = b * (1 - mossAmt) + 52 * mossAmt;

      // Delicate pale-sage alpine bark lichen specks on raised plates
      const lichAmt = lichen * plate * 0.38;
      r = r * (1 - lichAmt) + 178 * lichAmt;
      g = g * (1 - lichAmt) + 184 * lichAmt;
      b = b * (1 - lichAmt) + 166 * lichAmt;

      const idx = (y * S + x) * 4;
      colImg.data[idx] = Math.min(255, Math.max(0, r));
      colImg.data[idx + 1] = Math.min(255, Math.max(0, g));
      colImg.data[idx + 2] = Math.min(255, Math.max(0, b));
      colImg.data[idx + 3] = 255;

      const hVal = Math.min(255, Math.max(0, Math.round(plate * 230 + grain * 25)));
      bmpImg.data[idx] = hVal;
      bmpImg.data[idx + 1] = hVal;
      bmpImg.data[idx + 2] = hVal;
      bmpImg.data[idx + 3] = 255;
    }
  }
  colCtx.putImageData(colImg, 0, 0);
  bmpCtx.putImageData(bmpImg, 0, 0);
  return [colCanvas, bmpCanvas];
}
