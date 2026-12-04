import { fbm2D, smoothstep } from './noise';
import { PaintCanvas } from './paintCanvas';

/*
 * The rocket's painted maps (hull, fins, hatch steel) as plain pixels: no DOM and no three.js, so the
 * paint worker runs them during the texture forge (hull 740 ms, fins 225 ms, hatch 50 ms on the
 * desktop main thread, measured 2026-12-04). rocketTower.ts turns the pixels into textures.
 */

export const ROCKET_TOTAL_HEIGHT = 5.95;

/**
 * Exact continuous retro-ogive fuselage radius profile shared by the Lathe hull,
 * nose collar, windows, hatch doors, viewing balcony, spiral staircase, fins, and ivy.
 * Calibrated to match the stocky, classic rounded retro-rocket silhouette of reference_modern.jpg.
 */
export function rocketRadiusAtY(y: number): number {
  const h = ROCKET_TOTAL_HEIGHT;
  const t = Math.max(0, Math.min(1, y / h));
  if (t < 0.082) {
    // Recessed corrugated rusty thruster engine skirt
    const u = t / 0.082;
    return 0.78 + u * 0.14;
  }
  if (t < 0.12) {
    const u = (t - 0.082) / 0.038;
    return 0.92 + smoothstep(0, 1, u) * 0.10;
  }
  const u = (t - 0.12) / 0.88; // 0..1
  if (u < 0.34) {
    const k = u / 0.34;
    return 1.02 + Math.sin(k * Math.PI * 0.5) * 0.13; // full vintage belly R_max = 1.15
  }
  // Smooth C1-continuous classic rounded retro bullet ogive to dome tip
  const k = (u - 0.34) / 0.66;
  const ogive = Math.pow(Math.max(0, 1 - Math.pow(k, 1.92)), 0.56);
  return Math.max(0.008, 1.15 * ogive);
}

/** Converts a scalar heightfield into a tangent-space RGB normal map (wrapped horizontally for cylinders). */
function cylHeightToNormalCanvas(heights: Float32Array, W: number, H: number, strength: number): PaintCanvas {
  return cylHeightBandToNormalCanvas(heights, 0, W, H, strength, 0, H);
}

/**
 * Normals for rows [y0, y1) of an H-row map, from a band of heights that starts at row `bandY0`
 * and holds every row the Sobel taps reach (y0 - 1 to y1, clamped to the map).
 */
function cylHeightBandToNormalCanvas(
  heights: Float32Array, bandY0: number, W: number, H: number, strength: number, y0: number, y1: number
): PaintCanvas {
  const c = new PaintCanvas();
  c.width = W;
  c.height = y1 - y0;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(W, y1 - y0);
  const at = (x: number, y: number) => heights[(Math.max(0, Math.min(H - 1, y)) - bandY0) * W + ((x + W) % W)];
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < W; x++) {
      const tl = at(x - 1, y - 1), tc = at(x, y - 1), tr = at(x + 1, y - 1);
      const ml = at(x - 1, y),                        mr = at(x + 1, y);
      const bl = at(x - 1, y + 1), bc = at(x, y + 1), br = at(x + 1, y + 1);
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const dz = 1.0;
      const inv = 1.0 / Math.hypot(dx, dy, dz);
      const idx = ((y - y0) * W + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round((-dx * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round((dy * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round((dz * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Smooth 5-stop desaturated earthy weathering ramp for natural painted-metal -> dusty-grey -> smoky-rust blending.
 * Calibrated specifically for warm sunlit shading so rust stays rich smoky chestnut-umber (never saturated orange!).
 */
function sampleWeatheringRamp(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  // [stop, R, G, B]
  const stops: Array<[number, number, number, number]> = [
    [0.00, 178, 177, 171], // weathered chalky dove-white / cool bone paint
    [0.24, 142, 141, 134], // softly aged warm-grey primer & mineral dust
    [0.50, 114,  84,  64], // muted dusty taupe-ochre transition patina
    [0.76,  84,  49,  32], // rich earthy smoky chestnut / burnt-umber rust
    [1.00,  46,  27,  18], // deep velvety iron-oxide shadow umber
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (c <= b[0]) {
      const f = (c - a[0]) / Math.max(1e-5, b[0] - a[0]);
      const sf = f * f * (3 - 2 * f);
      return [
        a[1] + (b[1] - a[1]) * sf,
        a[2] + (b[2] - a[2]) * sf,
        a[3] + (b[3] - a[3]) * sf,
      ];
    }
  }
  return [46, 27, 18];
}

/**
 * True tileable periodic 2D value-noise FBM (wraps seamlessly at integer periodX in X).
 * Gives exact 1:1 isotropic physical-meter detail all around a 360° cylinder with ZERO stretching or polar smearing!
 */
function periodicHash2(ix: number, iy: number, periodX: number, seed: number): number {
  const wx = ((ix % periodX) + periodX) % periodX;
  let h = (wx * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value-noise FBM in 3D, in metres on the hull surface. It has no pole, so it does not pinch at the nose tip. */
function surfaceFbm3D(x: number, y: number, z: number, octaves: number, seed: number): number {
  const hash3 = (ix: number, iy: number, iz: number, s: number) => {
    let h = (ix * 374761393 + iy * 668265263 + iz * 1103515245 + s * 1442695041) | 0;
    h = ((h ^ (h >>> 13)) * 1274126177) | 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  let sum = 0, amp = 0.5, norm = 0;
  for (let o = 0; o < octaves; o++) {
    const f = 1 << o, s = seed + o * 97;
    const px = x * f, py = y * f, pz = z * f;
    const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
    const fx = px - ix, fy = py - iy, fz = pz - iz;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    const lo = lerp(
      lerp(hash3(ix, iy, iz, s), hash3(ix + 1, iy, iz, s), sx),
      lerp(hash3(ix, iy + 1, iz, s), hash3(ix + 1, iy + 1, iz, s), sx), sy);
    const hi = lerp(
      lerp(hash3(ix, iy, iz + 1, s), hash3(ix + 1, iy, iz + 1, s), sx),
      lerp(hash3(ix, iy + 1, iz + 1, s), hash3(ix + 1, iy + 1, iz + 1, s), sx), sy);
    sum += lerp(lo, hi, sz) * amp;
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

function periodicValue2D(x: number, y: number, periodX: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const v00 = periodicHash2(ix, iy, periodX, seed);
  const v10 = periodicHash2(ix + 1, iy, periodX, seed);
  const v01 = periodicHash2(ix, iy + 1, periodX, seed);
  const v11 = periodicHash2(ix + 1, iy + 1, periodX, seed);
  return (v00 + (v10 - v00) * sx) + ((v01 + (v11 - v01) * sx) - (v00 + (v10 - v00) * sx)) * sy;
}

function periodicFbm2D(
  u: number,
  yMeters: number,
  basePeriodU: number,
  metersPerCycle: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let pU = Math.max(1, Math.round(basePeriodU));
  let freqY = 1.0 / Math.max(0.05, metersPerCycle);
  for (let o = 0; o < octaves; o++) {
    sum += periodicValue2D(u * pU, yMeters * freqY, pU, seed + o * 97) * amp;
    norm += amp;
    amp *= 0.52;
    pU *= 2;
    freqY *= 2;
  }
  return sum / norm;
}


/**
 * Generates crisp, 1024x1024 wrap-seamless ISOTROPIC retro rocket fuselage PBR maps
 * (albedo + tactile Sobel normalMap + roughnessMap + metalnessMap):
 *   - True physical-meter isotropic periodic FBM (ZERO vertical stretching or blurry smearing!)
 *   - Organically chipped weathered dove-white/grey enamel paint with crisp flaked rust boundaries
 *   - Tactile micro-pitted smoky chestnut-umber iron oxide + fine mineral speckle & soft rain patina
 *   - Oxidized satin-pewter nose cone above v = 0.842 with crisp pitted collar & tip rust
 */
export const ROCKET_HULL_ROWS = 1024;

/**
 * Rows [y0, y1) of the hull maps [colour, normal, roughness, metalness]. Rows do not depend on each other, so two workers can paint the
 * halves and stackPaintRows() joins them into the same pixels as one pass; the band also paints the
 * row on each side of the cut, which the normal filter reads.
 */
export function paintRocketHullRows(y0: number, y1: number): PaintCanvas[] {
  const W = 1024;
  const H = ROCKET_HULL_ROWS;
  const bandY0 = Math.max(0, y0 - 1);
  const bandY1 = Math.min(H, y1 + 1);
  const makeC = () => {
    const c = new PaintCanvas();
    c.width = W;
    c.height = y1 - y0;
    const ctx = c.getContext('2d')!;
    return { c, ctx, img: ctx.createImageData(W, y1 - y0) };
  };
  const col = makeC();
  const rgh = makeC();
  const mtl = makeC();
  const heights = new Float32Array(W * (bandY1 - bandY0));

  const ringVs = [0.18, 0.42, 0.65, 0.842];
  const strakeCount = 8;
  const circM = Math.PI * 2 * 1.12; // ~7.04 m circumference
  const heightM = ROCKET_TOTAL_HEIGHT; // 5.95 m height

  for (let py = bandY0; py < bandY1; py++) {
    const inBand = py >= y0 && py < y1;
    const v = 1.0 - py / (H - 1); // v=1 top nose tip, v=0 base
    const yM = v * heightM;
    const isNoseCone = smoothstep(0.832, 0.852, v);

    let minRingD = 1.0;
    let ringDrip = 0.0;
    for (const rv of ringVs) {
      const d = Math.abs(v - rv);
      if (d < minRingD) minRingD = d;
      if (v < rv && rv - v < 0.095) {
        ringDrip = Math.max(ringDrip, Math.pow(1.0 - (rv - v) / 0.095, 1.9));
      }
    }
    const hSeam = 1.0 - smoothstep(0.0, 0.0022, minRingD);
    // Toward the tip the circumference goes to zero, so noise laid out in (u, height) pinches into
    // wedges. From v = 0.89 up, the nose reads its noise from the 3D surface point instead.
    const poleT = smoothstep(0.89, 0.93, v);
    const rowR = rocketRadiusAtY(yM);

    for (let px = 0; px < W; px++) {
      const u = px / W;

      // Exact 1:1 physical-meter isotropic multi-scale periodic FBM (ZERO stretching!)
      const warpU = (periodicFbm2D(u, yM, 6, circM / 6, 3, 179) - 0.5) * 0.055;
      const warpY = (periodicFbm2D(u + 0.37, yM + 2.1, 6, circM / 6, 3, 223) - 0.5) * 0.38;
      const uW = ((u + warpU) % 1 + 1) % 1;
      const yW = yM + warpY;

      const nMacro = periodicFbm2D(uW, yW, 7, circM / 7, 4, 307);        // ~1.0 m broad patina zones
      const nMed = periodicFbm2D(uW, yW, 18, circM / 18, 4, 521);        // ~0.39 m flaking rust islands
      const nChip = periodicFbm2D(u, yM, 42, circM / 42, 3, 733);        // ~0.16 m crisp chipped paint detail
      const nPits = periodicFbm2D(u, yM, 112, circM / 112, 3, 919);      // ~0.06 m oxidized iron pitting!
      const nGrit = periodicValue2D(u * 256, yM * (256 / circM), 256, 1217); // ~2.7 cm crisp rust grain!
      const nStreak = periodicFbm2D(u, yM * 0.32, 24, circM / 24, 3, 641); // gentle natural vertical rain runoff
      // Pole-safe copies for the nose block, at the same feature sizes (1.0, 0.39, 0.16, 0.06, 0.027 m).
      let tMacro = nMacro, tMed = nMed, tChip = nChip, tPits = nPits, tGrit = nGrit;
      if (poleT > 0) {
        const sx = rowR * Math.cos(u * Math.PI * 2), sz = rowR * Math.sin(u * Math.PI * 2);
        tMacro += (surfaceFbm3D(sx, yM, sz, 2, 307) - nMacro) * poleT;
        tMed += (surfaceFbm3D(sx * 2.56, yM * 2.56, sz * 2.56, 3, 521) - nMed) * poleT;
        tChip += (surfaceFbm3D(sx * 6.25, yM * 6.25, sz * 6.25, 3, 733) - nChip) * poleT;
        tPits += (surfaceFbm3D(sx * 16.7, yM * 16.7, sz * 16.7, 2, 919) - nPits) * poleT;
        tGrit += (surfaceFbm3D(sx * 37, yM * 37, sz * 37, 1, 1217) - nGrit) * poleT;
      }

      // Subtle vertical plate panel seams & crisp horizontal rivet rows
      const strakePhase = (u * strakeCount) % 1.0;
      const vDist = Math.min(strakePhase, 1.0 - strakePhase);
      // The plate seams stop below the tip: eight lines that meet in one point read as a pinch.
      const vSeam = (1.0 - smoothstep(0.0, 0.0045, vDist)) * (1.0 - isNoseCone * 0.85) * (1.0 - poleT);
      const vSeamGrime =
        (1.0 - smoothstep(0.0, 0.026, vDist)) * smoothstep(0.35, 0.80, nMed) * (1.0 - isNoseCone * 0.78) * (1.0 - poleT);
      const rivetPhaseU = Math.abs(((u * strakeCount * 8) % 1) - 0.5);
      const rivetDistV = Math.abs(minRingD - 0.0085);
      const rivet = (1.0 - smoothstep(0.06, 0.15, rivetPhaseU)) * (1.0 - smoothstep(0.0009, 0.0028, rivetDistV));

      // Continuous underlying weathering driver + CRISP chipped paint-to-rust transition!
      const lowerWash = Math.pow(1.0 - smoothstep(0.03, 0.28, v), 1.25) * (0.72 + nMed * 0.45);
      const collarWash =
        Math.exp(-Math.pow((v - 0.822) / 0.056, 2)) *
        smoothstep(0.28, 0.74, nMed * 0.62 + nStreak * 0.38) *
        0.78;
      const seamWash = ringDrip * smoothstep(0.34, 0.76, nStreak * 0.55 + nMed * 0.45) * 0.48;
      const midField =
        Math.pow(smoothstep(0.38, 0.80, nMacro * 0.48 + nMed * 0.36 + nChip * 0.16), 1.35) *
        0.78 *
        (1.0 - isNoseCone * 0.80);

      const rawWeather = Math.max(
        0,
        Math.min(1, lowerWash + collarWash + seamWash + midField + (nChip - 0.5) * 0.22 + (nPits - 0.5) * 0.10)
      );
      // Sharpened flaked-paint boundary: soft mineral transition on painted steel, crisp jagged edge into pitted rust!
      const rustMask = smoothstep(0.38, 0.56, rawWeather);
      const chipEdge = smoothstep(0.34, 0.46, rawWeather) * (1.0 - smoothstep(0.46, 0.58, rawWeather));
      const weatherT = Math.max(
        0,
        Math.min(1, rawWeather * (1 - rustMask) * 0.55 + (0.50 + rawWeather * 0.48 + (nPits - 0.5) * 0.26 + (nGrit - 0.5) * 0.14) * rustMask)
      );

      let [pR, pG, pB] = sampleWeatheringRamp(weatherT);

      // Dark oxidized undercut rim right along chipped paint edges (makes paint flakes look razor-sharp up close!)
      pR *= 1.0 - chipEdge * 0.18;
      pG *= 1.0 - chipEdge * 0.20;
      pB *= 1.0 - chipEdge * 0.22;

      // Dappled charcoal-slate rainwater patina across pale painted zones
      const rainGrime =
        (smoothstep(0.44, 0.82, nMed * 0.62 + nStreak * 0.38) * 0.28 +
          vSeamGrime * 0.14 +
          Math.exp(-Math.pow((v - 0.78) / 0.08, 2)) * smoothstep(0.46, 0.80, nMed) * 0.22) *
        (1.0 - rustMask * 0.85);
      const gAmt = Math.min(0.45, rainGrime);
      pR = pR * (1 - gAmt) + 78 * gAmt;
      pG = pG * (1 - gAmt) + 81 * gAmt;
      pB = pB * (1 - gAmt) + 81 * gAmt;

      // Subtle mottled olive-moss damp staining in sheltered crevices
      const mossHint =
        smoothstep(0.56, 0.86, nMacro * 0.52 + nMed * 0.48) *
        (1.0 - isNoseCone) *
        (1.0 - rustMask * 0.8) *
        0.24;
      pR = pR * (1 - mossHint) + 74 * mossHint;
      pG = pG * (1 - mossHint) + 90 * mossHint;
      pB = pB * (1 - mossHint) + 56 * mossHint;

      // Crisp micro-granular oxidation & paint speckling (stronger crisp grit inside pitted rust!)
      const pitVar = (nPits - 0.5) * (0.14 + rustMask * 0.24) + (nGrit - 0.5) * (0.07 + rustMask * 0.16);
      const microTone = 1.0 + pitVar;
      pR *= microTone;
      pG *= microTone;
      pB *= microTone;

      // Oxidized satin-pewter nose cone with crisp collar & tip pitting
      const noseCollarRust =
        Math.exp(-Math.pow((v - 0.842) / 0.048, 2)) * smoothstep(0.28, 0.72, tMed * 0.55 + tChip * 0.45) * 0.72;
      const noseTipRust =
        smoothstep(0.912, 0.995, v) * smoothstep(0.30, 0.74, tMed * 0.65 + tChip * 0.35) * 0.56;
      const noseRustRaw = Math.min(0.82, noseCollarRust + noseTipRust + (tPits - 0.5) * 0.12);
      const noseRust = smoothstep(0.26, 0.54, noseRustRaw);
      const [nrR, nrG, nrB] = sampleWeatheringRamp(0.56 + noseRustRaw * 0.36 + (tGrit - 0.5) * 0.14);
      const nBase = 0.84 + (tMacro - 0.5) * 0.20 + (tMed - 0.5) * 0.14 + (tPits - 0.5) * 0.10 + (tGrit - 0.5) * 0.06;
      const nR = 156 * nBase * (1 - noseRust) + nrR * noseRust;
      const nG = 154 * nBase * (1 - noseRust) + nrG * noseRust;
      const nB = 151 * nBase * (1 - noseRust) + nrB * noseRust;

      let r = pR * (1 - isNoseCone) + nR * isNoseCone;
      let g = pG * (1 - isNoseCone) + nG * isNoseCone;
      let b = pB * (1 - isNoseCone) + nB * isNoseCone;

      // Recessed plate seams
      const seamShade = Math.max(hSeam * 0.24, vSeam * 0.11);
      r *= 1.0 - seamShade;
      g *= 1.0 - seamShade;
      b *= 1.0 - seamShade;

      // Tactile heightfield for crisp Sobel normalMap: raised paint flakes + recessed pitted rust + micro-grit!
      // Near the tip the relief follows the nose rust and the pole-safe noise, so it does not pinch.
      const hRust = rustMask + (noseRust - rustMask) * poleT;
      const hVal =
        0.55 +
        (1.0 - hRust) * 0.12 +
        (tPits - 0.5) * (0.06 + hRust * 0.22) +
        (tGrit - 0.5) * (0.03 + hRust * 0.14) -
        Math.max(hSeam * 0.22, vSeam * 0.10) +
        rivet * 0.14;
      heights[(py - bandY0) * W + px] = Math.max(0, Math.min(1, hVal));
      if (!inBand) continue;

      // Roughness: nose cone satin pewter (0.50), painted enamel (0.74), pitted oxide rust (0.94)
      const effectiveRust = rustMask * (1 - isNoseCone) + noseRust * isNoseCone;
      const roughV =
        (0.74 * (1 - isNoseCone) + 0.50 * isNoseCone) * (1 - effectiveRust) +
        0.94 * effectiveRust +
        (tPits - 0.5) * 0.08;
      const metalV = (0.10 * (1 - isNoseCone) + 0.34 * isNoseCone) * (1 - effectiveRust) + 0.03 * effectiveRust;

      const idx = ((py - y0) * W + px) * 4;
      col.img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      col.img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      col.img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      col.img.data[idx + 3] = 255;

      const rByte = Math.max(0, Math.min(255, Math.round(roughV * 255)));
      rgh.img.data[idx] = rByte;
      rgh.img.data[idx + 1] = rByte;
      rgh.img.data[idx + 2] = rByte;
      rgh.img.data[idx + 3] = 255;

      const mByte = Math.max(0, Math.min(255, Math.round(metalV * 255)));
      mtl.img.data[idx] = mByte;
      mtl.img.data[idx + 1] = mByte;
      mtl.img.data[idx + 2] = mByte;
      mtl.img.data[idx + 3] = 255;
    }
  }

  col.ctx.putImageData(col.img, 0, 0);
  rgh.ctx.putImageData(rgh.img, 0, 0);
  mtl.ctx.putImageData(mtl.img, 0, 0);
  return [col.c, cylHeightBandToNormalCanvas(heights, bandY0, W, H, 1.85, y0, y1), rgh.c, mtl.c];
}

/**
 * Generates razor-sharp 512x1024 physical-meter ISOTROPIC PBR textures (albedo + Sobel normalMap + roughnessMap)
 * for the rocket tail fins (matches the 1.15m x 2.84m fin aspect ratio 1:1 -> ~2.5 mm/texel!).
 * Crisp chipped-enamel paint transitions + deeply pitted micro-granular chestnut-umber rust!
 */
export function paintRocketFins(): PaintCanvas[] {
  const W = 512;
  const H = 1024;
  const c = new PaintCanvas();
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(W, H);

  const rc = new PaintCanvas();
  rc.width = W;
  rc.height = H;
  const rctx = rc.getContext('2d')!;
  const rimg = rctx.createImageData(W, H);

  const heights = new Float32Array(W * H);
  const finW = 1.24; // meters covered by u in [0..1]
  const finH = 2.88; // meters covered by v in [0..1]

  for (let y = 0; y < H; y++) {
    // Canvas y=0 corresponds to UV v=1 (top fin shoulder) because CanvasTexture.flipY = true!
    const v = 1.0 - y / (H - 1);
    const ym = v * finH;
    for (let x = 0; x < W; x++) {
      const u = x / (W - 1); // 0 = inner hull root, 1 = outer fin leading edge!
      const xm = u * finW;

      // Isotropic physical-meter multi-octave domain-warped rust + crisp flaking & pitting!
      const wx = (fbm2D(xm * 1.8 + 1.4, ym * 1.8 + 3.1, 3, 271) - 0.5) * 0.22;
      const wy = (fbm2D(xm * 1.8 - 2.3, ym * 1.8 + 5.7, 3, 331) - 0.5) * 0.22;
      const nMacro = fbm2D((xm + wx) * 1.9 + 2.1, (ym + wy) * 1.9 + 1.3, 4, 419);
      const nMed = fbm2D((xm + wx * 0.5) * 5.8 + 3.7, (ym + wy * 0.5) * 5.8 - 1.1, 4, 613);
      const nChip = fbm2D(xm * 16.0 + 0.7, ym * 16.0 + 5.2, 3, 829);
      const nPits = fbm2D(xm * 42.0 + 4.3, ym * 42.0 - 2.7, 3, 1063);
      const nGrit = periodicValue2D(xm * 110.0, ym * 110.0, 256, 1451);

      // Center & upper fin face stay weathered chalky-grey paint;
      // outer leading edge (u -> 1) and lower foot (v -> 0) flake cleanly into deeply pitted iron-oxide rust!
      const footRust = Math.pow(1.0 - smoothstep(0.05, 0.44, v), 1.20) * 0.80;
      const edgeRust = Math.pow(smoothstep(0.56, 0.94, u), 1.25) * 0.62;
      const patchRust = Math.pow(smoothstep(0.42, 0.80, nMacro * 0.55 + nMed * 0.45), 1.35) * 0.50;
      const rawW = Math.max(0, Math.min(1, footRust + edgeRust + patchRust + (nChip - 0.5) * 0.24 + (nPits - 0.5) * 0.10));

      // Crisp jagged flaked-paint boundary instead of blurry airbrush smear!
      const rustMask = smoothstep(0.38, 0.54, rawW);
      const chipRim = smoothstep(0.34, 0.46, rawW) * (1.0 - smoothstep(0.46, 0.58, rawW));
      const wField = Math.max(
        0,
        Math.min(1, rawW * (1 - rustMask) * 0.52 + (0.50 + rawW * 0.48 + (nPits - 0.5) * 0.28 + (nGrit - 0.5) * 0.16) * rustMask)
      );

      let [r, g, b] = sampleWeatheringRamp(wField);
      // Dark oxidized undercut along flaked paint border
      r *= 1.0 - chipRim * 0.20;
      g *= 1.0 - chipRim * 0.22;
      b *= 1.0 - chipRim * 0.24;

      // Subtle cool-charcoal mineral grime mottling in painted upper-center areas
      const grime = smoothstep(0.45, 0.80, nMed) * (1.0 - rustMask * 0.85) * 0.24;
      const gritTone = 1.0 + (nPits - 0.5) * (0.14 + rustMask * 0.26) + (nGrit - 0.5) * (0.07 + rustMask * 0.18);
      r = (r * (1 - grime) + 74 * grime) * gritTone;
      g = (g * (1 - grime) + 78 * grime) * gritTone;
      b = (b * (1 - grime) + 79 * grime) * gritTone;

      const idx = (y * W + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      img.data[idx + 3] = 255;

      const roughV = 0.72 * (1 - rustMask) + 0.95 * rustMask + (nPits - 0.5) * 0.09;
      const rByte = Math.max(0, Math.min(255, Math.round(roughV * 255)));
      rimg.data[idx] = rByte;
      rimg.data[idx + 1] = rByte;
      rimg.data[idx + 2] = rByte;
      rimg.data[idx + 3] = 255;

      // Crisp paint-flake step + deep micro-pitted rust relief for Sobel normalMap
      heights[y * W + x] = Math.max(
        0,
        Math.min(1, 0.50 + (1 - rustMask) * 0.15 + (nPits - 0.5) * (0.06 + rustMask * 0.26) + (nGrit - 0.5) * (0.03 + rustMask * 0.16))
      );
    }
  }
  ctx.putImageData(img, 0, 0);
  rctx.putImageData(rimg, 0, 0);
  return [c, cylHeightToNormalCanvas(heights, W, H, 2.0), rc];
}

/**
 * Generates seamless tileable (RepeatWrapping) weathered painted aerospace-steel PBR maps
 * specifically for the rocket bulkhead airlock doors & nose service hatch lid
 * (fine brushed/rolled steel grain, soft mottled slate patina, subtle edge wear — ZERO clamp streaking!).
 */
export function paintHatchSteel(): PaintCanvas[] {
  const S = 512;
  const c = new PaintCanvas();
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);

  const rc = new PaintCanvas();
  rc.width = S;
  rc.height = S;
  const rctx = rc.getContext('2d')!;
  const rimg = rctx.createImageData(S, S);

  const heights = new Float32Array(S * S);

  for (let py = 0; py < S; py++) {
    const v = py / S;
    for (let px = 0; px < S; px++) {
      const u = px / S;
      // Seamless periodic multi-scale weathering + fine rolled-steel grain
      const nBroad = periodicFbm2D(u, v * 4.0, 4, 1.0, 3, 2111);
      const nMottle = periodicFbm2D(u, v * 10.0, 10, 1.0, 3, 2347);
      const nMicro = periodicFbm2D(u, v * 36.0, 36, 1.0, 2, 2689);
      // Subtle vertical brushed-metal micro-sheen (gentle, crisp, isotropic-balanced)
      const brush = periodicValue2D(u * 96, v * 16, 96, 2903) - 0.5;
      // Subtle rain-grime patina & light perimeter wear around door edges
      const edgeWear = Math.max(
        1.0 - smoothstep(0.0, 0.14, Math.min(u, 1.0 - u)),
        1.0 - smoothstep(0.0, 0.12, Math.min(v, 1.0 - v))
      );
      const wearMottle = edgeWear * smoothstep(0.38, 0.78, nMottle);

      // Aged painted naval/aerospace slate-grey steel base
      const tone = 0.88 + (nBroad - 0.5) * 0.18 + (nMottle - 0.5) * 0.14 + (nMicro - 0.5) * 0.08 + brush * 0.04;
      let r = 108 * tone;
      let g = 116 * tone;
      let b = 120 * tone;

      // Subtle warm weathered iron-dust patina tucked near perimeter edges & lower wear spots
      const patina = wearMottle * 0.36 + smoothstep(0.68, 0.90, nBroad * 0.6 + nMottle * 0.4) * 0.14;
      r = r * (1 - patina) + 92 * patina;
      g = g * (1 - patina) + 74 * patina;
      b = b * (1 - patina) + 60 * patina;

      const idx = (py * S + px) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      img.data[idx + 3] = 255;

      const rgh = Math.max(0.46, Math.min(0.92, 0.64 + (nMottle - 0.5) * 0.16 + patina * 0.24 - brush * 0.05));
      const rv = Math.round(rgh * 255);
      rimg.data[idx] = rv;
      rimg.data[idx + 1] = rv;
      rimg.data[idx + 2] = rv;
      rimg.data[idx + 3] = 255;

      heights[py * S + px] =
        (nBroad - 0.5) * 0.16 +
        (nMottle - 0.5) * 0.22 +
        (nMicro - 0.5) * 0.34 +
        brush * 0.14 -
        patina * 0.22;
    }
  }

  ctx.putImageData(img, 0, 0);
  rctx.putImageData(rimg, 0, 0);
  return [c, cylHeightToNormalCanvas(heights, S, S, 1.85), rc];
}
