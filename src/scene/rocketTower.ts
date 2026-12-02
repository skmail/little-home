import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LAYOUT } from './layout';
import { fbm2D, mulberry32, smoothstep } from './noise';
import { getTerrainHeight } from './terrain';
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';
import type { ProceduralTextureSet } from './textures';
import { createBotanicalIvyLeafMaterial, createBotanicalIvySprigGeo } from './botanicalIvy';

export interface RocketTowerHandle {
  group: THREE.Group;
  chimneyTopWorld: THREE.Vector3;
  /** On the viewing balcony deck, right of the hatch door: origin on the deck, +Z is where a seated figure looks. */
  balconySeat: THREE.Object3D;
  rocketRadiusAtY: (y: number) => number;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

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
function cylHeightToNormalCanvas(heights: Float32Array, W: number, H: number, strength: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  const at = (x: number, y: number) => heights[Math.max(0, Math.min(H - 1, y)) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const tl = at(x - 1, y - 1), tc = at(x, y - 1), tr = at(x + 1, y - 1);
      const ml = at(x - 1, y),                        mr = at(x + 1, y);
      const bl = at(x - 1, y + 1), bc = at(x, y + 1), br = at(x + 1, y + 1);
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const dz = 1.0;
      const inv = 1.0 / Math.hypot(dx, dy, dz);
      const idx = (y * W + x) * 4;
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
function createRocketHullTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
} {
  const W = 1024;
  const H = 1024;
  const makeC = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    return { c, ctx, img: ctx.createImageData(W, H) };
  };
  const col = makeC();
  const rgh = makeC();
  const mtl = makeC();
  const heights = new Float32Array(W * H);

  const ringVs = [0.18, 0.42, 0.65, 0.842];
  const strakeCount = 8;
  const circM = Math.PI * 2 * 1.12; // ~7.04 m circumference
  const heightM = ROCKET_TOTAL_HEIGHT; // 5.95 m height

  for (let py = 0; py < H; py++) {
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
      heights[py * W + px] = Math.max(0, Math.min(1, hVal));

      // Roughness: nose cone satin pewter (0.50), painted enamel (0.74), pitted oxide rust (0.94)
      const effectiveRust = rustMask * (1 - isNoseCone) + noseRust * isNoseCone;
      const roughV =
        (0.74 * (1 - isNoseCone) + 0.50 * isNoseCone) * (1 - effectiveRust) +
        0.94 * effectiveRust +
        (tPits - 0.5) * 0.08;
      const metalV = (0.10 * (1 - isNoseCone) + 0.34 * isNoseCone) * (1 - effectiveRust) + 0.03 * effectiveRust;

      const idx = (py * W + px) * 4;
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
  const normCanvas = cylHeightToNormalCanvas(heights, W, H, 1.85);

  const prep = (c: HTMLCanvasElement, srgb: boolean) => {
    const t = track(new THREE.CanvasTexture(c));
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };

  return {
    map: prep(col.c, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rgh.c, false),
    metalnessMap: prep(mtl.c, false),
  };
}

/**
 * Generates razor-sharp 512x1024 physical-meter ISOTROPIC PBR textures (albedo + Sobel normalMap + roughnessMap)
 * for the rocket tail fins (matches the 1.15m x 2.84m fin aspect ratio 1:1 -> ~2.5 mm/texel!).
 * Crisp chipped-enamel paint transitions + deeply pitted micro-granular chestnut-umber rust!
 */
function createWeatheredFinTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const W = 512;
  const H = 1024;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(W, H);

  const rc = document.createElement('canvas');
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
  const normC = cylHeightToNormalCanvas(heights, W, H, 2.0);

  const map = track(new THREE.CanvasTexture(c));
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = track(new THREE.CanvasTexture(normC));
  normalMap.wrapS = normalMap.wrapT = THREE.ClampToEdgeWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  const roughnessMap = track(new THREE.CanvasTexture(rc));
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.anisotropy = 8;
  roughnessMap.needsUpdate = true;

  return { map, normalMap, roughnessMap };
}

/**
 * Generates seamless tileable (RepeatWrapping) weathered painted aerospace-steel PBR maps
 * specifically for the rocket bulkhead airlock doors & nose service hatch lid
 * (fine brushed/rolled steel grain, soft mottled slate patina, subtle edge wear — ZERO clamp streaking!).
 */
function createHatchSteelTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);

  const rc = document.createElement('canvas');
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
  const normC = cylHeightToNormalCanvas(heights, S, S, 1.85);

  const map = track(new THREE.CanvasTexture(c));
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = track(new THREE.CanvasTexture(normC));
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  const roughnessMap = track(new THREE.CanvasTexture(rc));
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = 8;
  roughnessMap.needsUpdate = true;

  return { map, normalMap, roughnessMap };
}

/**
 * Procedural warm cozy cabin window glass texture with realistic amber interior depth gradient
 * (luminous golden hearth core, rich amber-brown corners so window mullions pop cleanly in daylight!).
 */
function createRocketWindowGlowTexture(
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    const v = 1.0 - y / (S - 1); // 0 bottom .. 1 top
    for (let x = 0; x < S; x++) {
      const u = x / (S - 1);
      const dx = (u - 0.5) * 2.0;
      const dy = (v - 0.44) * 2.0;
      const rad = Math.hypot(dx * 0.88, dy);
      const core = Math.exp(-rad * rad * 1.65);
      // Warm amber hearth core fading smoothly into deep cozy honey-brown corners (matches REF 185,131,70)
      const warm = 0.36 + 0.64 * core + (fbm2D(u * 5.0, v * 5.0, 2, 811) - 0.5) * 0.07;
      const idx = (y * S + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round((0.52 + warm * 0.48) * 255)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round((0.28 + warm * 0.56) * 255)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round((0.08 + core * 0.44) * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function mergeStaticRocketMeshes(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude?: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const buckets = new Map<
    string,
    { mat: THREE.Material; castShadow: boolean; receiveShadow: boolean; meshes: THREE.Mesh[] }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude?.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextId++;
          matIds.set(mat, mid);
        }
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${geo.attributes.uv ? 1 : 0}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, meshes: [] };
          buckets.set(key, b);
        }
        b.meshes.push(obj);
      }
      return;
    }
    for (const c of obj.children) walk(c);
  };
  walk(root);

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    for (const m of b.meshes) {
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      relMat.multiplyMatrices(invRoot, m.matrixWorld);
      g.applyMatrix4(relMat);
      if (!g.attributes.normal) g.computeVertexNormals();
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          g.deleteAttribute(attrName);
        }
      }
      geos.push(g);
    }
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    track(merged);
    const mergedMesh = new THREE.Mesh(merged, b.mat);
    mergedMesh.castShadow = b.castShadow;
    mergedMesh.receiveShadow = b.receiveShadow;
    root.add(mergedMesh);
    for (const m of b.meshes) m.parent?.remove(m);
  }
}

/**
 * Builds the weathered retro-sci-fi rocket tower converted into a cozy hillside home (`?scene=modern`).
 */
export function buildRocketTower(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): RocketTowerHandle {
  const group = new THREE.Group();
  group.name = 'rocketTower';

  const rx = LAYOUT.rocket.x;
  const rz = LAYOUT.rocket.z;
  const baseY = LAYOUT.rocket.baseY;
  group.position.set(rx, baseY, rz);
  group.rotation.order = 'ZYX';
  group.rotation.z = -0.036;
  group.rotation.y = LAYOUT.rocket.rotY;

  // =========================================================================
  // 1. PROCEDURAL WEATHERED METAL, RUST & INTERIOR GLOW PBR MATERIALS
  // =========================================================================
  /**
   * Injects infinite-resolution 3D object-space procedural chipped-paint boundaries,
   * multi-tone pitted iron-oxide rust crust, brushed weathered enamel grain, and
   * Mikkelsen unparametrized surface-gradient bump relief directly into the fragment shader!
   * Strictly fwidth-filtered so orbit distance views stay cohesive and shimmer-free while
   * close-up first-person inspection (even at 0.3m!) looks crisp and photorealistic.
   */
  const applyMicroRustDetail = (mat: THREE.MeshStandardMaterial, cacheKey: string) => {
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRocketObjPos;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vRocketObjPos = position;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRocketObjPos;
          float rHash3(vec3 p) {
            p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.23));
            p *= 17.0;
            return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
          }
          float rNoise3(vec3 x) {
            vec3 i = floor(x);
            vec3 f = fract(x);
            vec3 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(mix(rHash3(i + vec3(0,0,0)), rHash3(i + vec3(1,0,0)), u.x),
                  mix(rHash3(i + vec3(0,1,0)), rHash3(i + vec3(1,1,0)), u.x), u.y),
              mix(mix(rHash3(i + vec3(0,0,1)), rHash3(i + vec3(1,0,1)), u.x),
                  mix(rHash3(i + vec3(0,1,1)), rHash3(i + vec3(1,1,1)), u.x), u.y),
              u.z
            );
          }
          // Band-limited 3D FBM octave weight from object-space pixel footprint
          float rBand(float freq, float pxScale) {
            return 1.0 - smoothstep(0.16 / freq, 0.48 / freq, pxScale);
          }`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          float rPxScale = max(length(fwidth(vRocketObjPos)), 1e-5);
          float rClose = 1.0 - smoothstep(0.0055, 0.022, rPxScale);
          float rSharpRust = 0.0;
          float rPitField = 0.5;
          float rPaintGrain = 0.0;
          float rStainHalo = 0.0;
          float rTotalH = 0.0;

          if (rClose > 0.005) {
            // Multi-scale isotropic 3D object-space noise (30mm flaking chips -> 1.1mm fine oxide grit!)
            float rb1 = rBand(28.0, rPxScale);
            float rb2 = rBand(78.0, rPxScale);
            float rb3 = rBand(210.0, rPxScale);
            float rb4 = rBand(520.0, rPxScale);
            float rn1 = rNoise3(vRocketObjPos * 28.0);
            float rn2 = rNoise3(vRocketObjPos * 78.0 + vec3(13.7, 5.2, 9.1));
            float rn3 = rNoise3(vRocketObjPos * 210.0 + vec3(4.3, 19.4, 2.8));
            float rn4 = rNoise3(vRocketObjPos * 520.0 + vec3(8.1, 3.6, 17.9));
            // Domain-warped jagged brittle-paint fracture noise (sharp angular flakes, zero blobby puddles!)
            float rnWarp = rNoise3(vRocketObjPos * 145.0 + vec3(rn2 * 1.9, rn3 * 1.9, rn1 * 1.4));
            float rFbmEdge =
              (rn1 - 0.5) * 0.34 * rb1 +
              (rn2 - 0.5) * 0.32 * rb2 +
              (rnWarp - 0.5) * 0.28 * rb3 +
              (rn4 - 0.5) * 0.16 * rb4;
            float rMicroCrust =
              (rn2 - 0.5) * 0.36 * rb2 +
              (rn3 - 0.5) * 0.38 * rb3 +
              (rn4 - 0.5) * 0.32 * rb4;

            // Accurate linear-space rust detector (works cleanly even in deep dark iron-oxide cores!)
            float rLuma = max(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)), 0.002);
            float rChroma = (diffuseColor.r - diffuseColor.b) / (rLuma + 0.028);
            float rDarkRust = smoothstep(0.14, 0.035, rLuma) * smoothstep(0.10, 0.34, rChroma);
            float rBaseRust = clamp(max(smoothstep(0.14, 0.68, rChroma), rDarkRust), 0.0, 1.0);

            // Crisp brittle chipped-paint boundary + scattered micro-blister rust specks near rust zones
            float rEdgeSignal = rBaseRust + rFbmEdge * 0.88 * rClose;
            rSharpRust = mix(rBaseRust, smoothstep(0.41, 0.51, rEdgeSignal), rClose * 0.96);

            // Organic dusty rust-stain halo bleeding slightly onto adjacent flaking paint (prevents sticker look!)
            rStainHalo = smoothstep(0.16, 0.44, rEdgeSignal) * (1.0 - rSharpRust) * rClose;
            // Crisp lifted chipped-paint rim + deep dark shadow undercut right under the peeling enamel edge
            float rPeelLip = smoothstep(0.32, 0.41, rEdgeSignal) * (1.0 - smoothstep(0.41, 0.46, rEdgeSignal)) * rClose;
            float rUndercut = smoothstep(0.45, 0.51, rEdgeSignal) * (1.0 - smoothstep(0.53, 0.68, rEdgeSignal)) * rClose;

            // Rich multi-tone pitted iron-oxide palette (magnetite dark pits + warm chestnut + flaky ochre crust!)
            rPitField = clamp(0.5 + rMicroCrust * 1.75 + (rnWarp - 0.5) * 0.42 * rb3, 0.0, 1.0);
            vec3 rDeepOxide = vec3(0.024, 0.010, 0.006);
            vec3 rMidRust   = vec3(0.135, 0.048, 0.018);
            vec3 rOchreRust = vec3(0.275, 0.112, 0.036);
            vec3 rProcRust = mix(rDeepOxide, rMidRust, smoothstep(0.16, 0.56, rPitField));
            rProcRust = mix(rProcRust, rOchreRust, smoothstep(0.60, 0.90, rPitField) * 0.85);
            // Blend procedural close-up rust cleanly with base texture's macro seam/rivet shading
            float rMacroShade = clamp(rLuma / 0.075, 0.48, 1.38);
            vec3 rDetailedRust = mix(diffuseColor.rgb, rProcRust * mix(0.78, 1.18, rMacroShade * 0.62), rClose * 0.88);

            // Crisp tactile weathered-enamel grain & fine mineral speckle on painted steel (replaces soft blur!)
            rPaintGrain =
              (rn2 - 0.5) * 0.11 * rb2 +
              (rn3 - 0.5) * 0.13 * rb3 +
              (rn4 - 0.5) * 0.11 * rb4;
            vec3 rPaintCol = diffuseColor.rgb;
            float rReclaimedPaint = clamp(rBaseRust - rSharpRust, 0.0, 1.0) * rClose;
            vec3 rCleanEnamel = vec3(0.24, 0.255, 0.255) * clamp(0.75 + rLuma * 2.1, 0.65, 1.25);
            rPaintCol = mix(rPaintCol, rCleanEnamel, rReclaimedPaint * 0.82);
            rPaintCol *= clamp(1.0 + rPaintGrain, 0.78, 1.22);
            // Subtle warm iron-stain bleed + slightly lifted chalky primer lip along flaking edge
            rPaintCol = mix(rPaintCol, vec3(0.16, 0.095, 0.055), rStainHalo * 0.34);
            rPaintCol *= 1.0 + rPeelLip * 0.16;

            diffuseColor.rgb = mix(rPaintCol, rDetailedRust, rSharpRust);
            // Deepen shadowed crevice right underneath the flaking enamel rim
            diffuseColor.rgb *= 1.0 - rUndercut * 0.45;

            // Unified surface heightfield: raised flaking enamel coat > deeply pitted corroded steel!
            float rPaintThickness = (1.0 - rSharpRust) * 0.72 + rPeelLip * 0.20;
            float rRustRelief = (rMicroCrust * 0.85 - smoothstep(0.36, 0.08, rPitField) * 0.48) * rSharpRust;
            float rPaintMicro = rPaintGrain * 0.48 * (1.0 - rSharpRust);
            rTotalH = rPaintThickness + rRustRelief + rPaintMicro;
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          if (rClose > 0.005) {
            float rRustRough = clamp(0.84 + (0.5 - rPitField) * 0.22, 0.68, 0.99);
            float rPaintRough = clamp(roughnessFactor - rPaintGrain * 0.45 + rStainHalo * 0.18, 0.32, 0.92);
            roughnessFactor = mix(roughnessFactor, mix(rPaintRough, rRustRough, rSharpRust), rClose * 0.90);
          }`
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
          if (rClose > 0.005) {
            metalnessFactor = mix(metalnessFactor, mix(metalnessFactor, 0.04, rSharpRust), rClose * 0.85);
          }`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          // Exact Mikkelsen unparametrized surface-gradient bump relief (view-angle & scale invariant!)
          if (rClose > 0.005) {
            vec3 rSurfPos = -vViewPosition;
            vec3 rSigmaX = dFdx(rSurfPos);
            vec3 rSigmaY = dFdy(rSurfPos);
            vec3 rR1 = cross(rSigmaY, normal);
            vec3 rR2 = cross(normal, rSigmaX);
            float rDet = dot(rSigmaX, rR1);
            float rSign = rDet < 0.0 ? -1.0 : 1.0;
            vec3 rSurfGrad = rSign * (dFdx(rTotalH) * rR1 + dFdy(rTotalH) * rR2) / max(abs(rDet), 1e-5);
            float rBumpStrength = 0.0052 * rClose;
            vec3 rPerturb = rSurfGrad * rBumpStrength;
            float rPLen = length(rPerturb);
            if (rPLen > 0.85) rPerturb *= 0.85 / rPLen;
            normal = normalize(normal - rPerturb);
          }`
        );
    };
    mat.customProgramCacheKey = () => cacheKey;
  };

  const hullTex = createRocketHullTextures(track);
  const hullMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: hullTex.map,
      normalMap: hullTex.normalMap,
      normalScale: new THREE.Vector2(0.56, 0.56),
      roughnessMap: hullTex.roughnessMap,
      roughness: 1.0,
      metalnessMap: hullTex.metalnessMap,
      metalness: 1.0,
      envMapIntensity: 0.56,
    })
  );
  applyMicroRustDetail(hullMat, 'rocket_hull_micro_rust_v3');

  const finTex = createWeatheredFinTextures(track);
  const rustFinMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: finTex.map,
      normalMap: finTex.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: finTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.14,
      envMapIntensity: 0.50,
    })
  );
  applyMicroRustDetail(rustFinMat, 'rocket_fin_micro_rust_v3');

  // Warm aged charcoal-bronze iron for spiral stairs, delicate handrails, window mullions & balcony struts
  const weatheredSteelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x62584e,
      roughness: 0.62,
      metalness: 0.44,
      envMapIntensity: 0.54,
    })
  );

  // Smoky desaturated rusted sheet-iron for balcony decking, thruster skirt, exhaust stack & rain canopy visor
  const deckRustMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x7a543c,
      map: finTex.map,
      normalMap: finTex.normalMap,
      normalScale: new THREE.Vector2(0.38, 0.38),
      roughness: 0.86,
      metalness: 0.22,
      envMapIntensity: 0.44,
    })
  );

  // Warm aged brushed-bronze/brass hardware for machined porthole bezels, lever handles, rivets & hatch wheel
  const hardwareMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x867054,
      roughness: 0.44,
      metalness: 0.66,
      envMapIntensity: 0.72,
    })
  );

  // Dedicated seamless weathered aerospace-steel PBR material for curved airlock hatch plates & nose service lid
  const hatchTex = createHatchSteelTextures(track);
  const hatchSteelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: hatchTex.map,
      normalMap: hatchTex.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: hatchTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.36,
      envMapIntensity: 0.54,
    })
  );

  // Warm cozy amber-honey cabin window glass (matches REF 185,131,70 with crisp dark mullions!)
  const winGlowTex = createRocketWindowGlowTexture(track);
  const windowGlowMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffd696,
      map: winGlowTex,
      emissive: new THREE.Color(0xee9638),
      emissiveMap: winGlowTex,
      emissiveIntensity: 1.12,
      roughness: 0.24,
      metalness: 0.05,
    })
  );

  // Warm-balanced fractured charcoal-olive granite crag boulders
  const cragRockMat = applyTriplanarPBR(
    track(
      new THREE.MeshStandardMaterial({
        color: 0x848982,
        roughness: 0.88,
        metalness: 0.03,
        envMapIntensity: 0.38,
      })
    ),
    {
      procMode: 'rock',
      scale: 2.25,
      bumpStrength: 1.08,
      pbrNormalScale: 1.08,
      pbrGain: 1.14,
      topMoss: 0.22,
      mossSlope: 0.70,
      microGrain: 0.42,
      groundBlend: 0.46,
      groundBlendHeight: 0.12,
      pbrSet: textures.pbr.naturalStone,
    }
  );

  // =========================================================================
  // 2. RETRO OGIVE FUSELAGE + SUBTLE NOSE COLLAR + RIBBED THRUSTER BELL
  // =========================================================================
  const profilePts: THREE.Vector2[] = [];
  const profileSteps = 48;
  profilePts.push(new THREE.Vector2(0.01, -0.04));
  profilePts.push(new THREE.Vector2(0.76, -0.04));
  // The dome turns faster than the hull. With uniform steps its last 0.37 units were three straight
  // segments, and the tip read as a cone cap. Above tipFromY the rings are spaced evenly in radius.
  const tipFromStep = profileSteps - 4;
  for (let i = 0; i <= tipFromStep; i++) {
    const y = (i / profileSteps) * ROCKET_TOTAL_HEIGHT;
    profilePts.push(new THREE.Vector2(rocketRadiusAtY(y), y));
  }
  const tipFromY = (tipFromStep / profileSteps) * ROCKET_TOTAL_HEIGHT;
  const tipRings = 14;
  for (let j = 1; j <= tipRings; j++) {
    const y = ROCKET_TOTAL_HEIGHT - (ROCKET_TOTAL_HEIGHT - tipFromY) * Math.pow(1 - j / tipRings, 1.8);
    // The last ring closes on the axis: rocketRadiusAtY stops at 0.008, which left a hole in the tip.
    profilePts.push(new THREE.Vector2(j === tipRings ? 0 : rocketRadiusAtY(y), y));
  }
  const hullGeo = track(new THREE.LatheGeometry(profilePts, 44));
  {
    const pos = hullGeo.attributes.position;
    const uv = hullGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      uv.setY(i, Math.max(0, Math.min(1, pos.getY(i) / ROCKET_TOTAL_HEIGHT)));
    }
    uv.needsUpdate = true;
  }
  const hullMesh = new THREE.Mesh(hullGeo, hullMat);
  hullMesh.name = 'rocketFuselage';
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  group.add(hullMesh);

  // Whisper-thin weathered seam collar at the nose-cone transition (blends seamlessly into the painterly patina!)
  const noseCollarY = ROCKET_TOTAL_HEIGHT * 0.842;
  const noseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(noseCollarY) + 0.001, 0.008, 6, 40)),
    deckRustMat
  );
  noseCollar.rotation.x = Math.PI / 2;
  noseCollar.position.y = noseCollarY;
  group.add(noseCollar);

  // Subtle lower engine collar flange ring at y = 0.56
  const baseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(0.56) + 0.003, 0.016, 6, 40)),
    deckRustMat
  );
  baseCollar.rotation.x = Math.PI / 2;
  baseCollar.position.y = 0.56;
  group.add(baseCollar);

  // Ribbed rusty thruster engine nozzle skirt at base (y = -0.06..0.54)
  const ribCount = 20;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / ribCount) * Math.PI * 2;
    const rMid = 0.86;
    const rib = new THREE.Mesh(track(new THREE.BoxGeometry(0.052, 0.58, 0.095)), deckRustMat);
    rib.position.set(Math.sin(a) * rMid, 0.24, Math.cos(a) * rMid);
    rib.rotation.y = a;
    rib.rotation.x = -0.14;
    rib.castShadow = true;
    rib.receiveShadow = true;
    group.add(rib);
  }

  // =========================================================================
  // 3. THREE SCULPTED RETRO TAIL FINS (PAINTED + RUSTED) + STOVE EXHAUST STACK
  // =========================================================================
  // Fuller, gracefully curved retro rocket fin with smooth C1-continuous aerodynamic leading edge
  const finShape = new THREE.Shape();
  finShape.moveTo(0.86, 2.38);
  finShape.bezierCurveTo(1.24, 2.02, 1.56, 1.48, 1.65, 0.62);
  finShape.quadraticCurveTo(1.665, 0.12, 1.66, -0.46);
  finShape.lineTo(1.26, -0.46);
  finShape.quadraticCurveTo(1.20, 0.24, 0.88, 0.54);
  finShape.lineTo(0.72, 0.54);
  finShape.closePath();

  const finGeo = track(
    new THREE.ExtrudeGeometry(finShape, {
      depth: 0.16,
      curveSegments: 28,
      bevelEnabled: true,
      bevelSegments: 5,
      steps: 1,
      bevelSize: 0.036,
      bevelThickness: 0.044,
    })
  );
  finGeo.translate(0, 0, -0.08);
  // Sculpt true aerodynamic rocket-fin taper matching reference_modern.jpg:
  // sturdy base (~0.21m) tapering smoothly to a knife-sleek dorsal blade (~0.036m) at top & along outer edge!
  const finHalfZAt = (px: number, py: number): number => {
    const ty = Math.max(0, Math.min(1, (py + 0.46) / 2.84));
    const tx = Math.max(0, Math.min(1, (px - 0.72) / 0.96));
    const heightScale = 0.92 - 0.76 * Math.pow(ty, 0.78); // 0.92x at base -> 0.16x razor-sleek at top!
    const chordScale = 1.06 - 0.36 * Math.pow(tx, 1.25) * (0.35 + 0.65 * ty);
    return 0.124 * heightScale * chordScale;
  };
  {
    const fPos = finGeo.attributes.position;
    for (let i = 0; i < fPos.count; i++) {
      const px = fPos.getX(i);
      const py = fPos.getY(i);
      const pz = fPos.getZ(i);
      const scaleZ = finHalfZAt(px, py) / 0.124;
      fPos.setZ(i, pz * scaleZ);
    }
    fPos.needsUpdate = true;
  }
  finGeo.computeVertexNormals();
  // Exact 1:1 physical-meter UV projection on BOTH tapered side faces AND curved leading-edge bevels (ZERO stretching!)
  {
    const fPos = finGeo.attributes.position;
    const fUv = finGeo.attributes.uv;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const fn = new THREE.Vector3();
    for (let i = 0; i < fPos.count; i += 3) {
      a.fromBufferAttribute(fPos, i);
      b.fromBufferAttribute(fPos, i + 1);
      c.fromBufferAttribute(fPos, i + 2);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      fn.crossVectors(ab, ac).normalize();
      const isEdgeFace = Math.abs(fn.z) < 0.38;
      for (let k = 0; k < 3; k++) {
        const vi = i + k;
        const px = fPos.getX(vi);
        const py = fPos.getY(vi);
        const pz = fPos.getZ(vi);
        const halfZ = Math.max(0.025, finHalfZAt(px, py));
        const v = Math.max(0, Math.min(1, (py + 0.496) / 2.88));
        let u: number;
        if (isEdgeFace) {
          // Leading/trailing/bottom edge: span u proportionally across local tapered physical Z width!
          const uSpan = Math.min(0.24, (halfZ * 2) / 1.24);
          u = Math.max(0, Math.min(1, 0.99 - uSpan * 0.5 + (pz / halfZ) * (uSpan * 0.5)));
        } else {
          // Side face & smooth bevel shoulder: advance u continuously around local bevel thickness!
          const bevelArc = Math.max(0, halfZ - Math.abs(pz));
          u = Math.max(0, Math.min(1, (px - 0.72 + bevelArc * 1.15) / 1.24));
        }
        fUv.setXY(vi, u, v);
      }
    }
    fUv.needsUpdate = true;
  }

  // Front-left (-2.76), Front-right (-1.06), Rear-right (+1.04) matching crop_rocket.png
  const finAngles = [-2.76, -1.06, 1.04];
  for (const ang of finAngles) {
    const fin = new THREE.Mesh(finGeo, rustFinMat);
    fin.rotation.y = ang;
    fin.castShadow = true;
    fin.receiveShadow = true;
    group.add(fin);
  }

  // Cast-iron cabin stove exhaust chimney standing cleanly CLEAR of the front-right fin,
  // plumbed horizontally into the rocket fuselage with a bolted hull flange, T-junction collar,
  // deep soot-black hollow flue bore, and conical iron rain-cap hood!
  const frontRightAng = finAngles[1];
  const stackAng = frontRightAng + 0.25; // +0.25 rad clockwise clear of front-right fin (zero fin overlap!)
  const stackDirX = Math.cos(stackAng);
  const stackDirZ = -Math.sin(stackAng);
  const stackR = 1.56;
  const stackX = stackDirX * stackR;
  const stackZ = stackDirZ * stackR;
  const stackBaseY = -0.58;
  const stackH = 1.48;
  const stackTopY = stackBaseY + stackH;

  const sootBoreMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x0c0b0a,
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.04,
    })
  );

  // Tapered open-ended cast-iron vertical chimney stack + bolted base flange
  const stackMesh = new THREE.Mesh(track(new THREE.CylinderGeometry(0.088, 0.106, stackH, 16, 1, true)), deckRustMat);
  stackMesh.position.set(stackX, stackBaseY + stackH * 0.5, stackZ);
  stackMesh.castShadow = true;
  stackMesh.receiveShadow = true;
  group.add(stackMesh);

  const stackBaseCollar = new THREE.Mesh(track(new THREE.CylinderGeometry(0.132, 0.148, 0.14, 16)), weatheredSteelMat);
  stackBaseCollar.position.set(stackX, stackBaseY + 0.22, stackZ);
  stackBaseCollar.castShadow = true;
  stackBaseCollar.receiveShadow = true;
  group.add(stackBaseCollar);

  // Horizontal stove-pipe flue connecting cleanly from rocket cabin wall out into the vertical stack
  const flueY = 0.52;
  const hullRAtFlue = rocketRadiusAtY(flueY);
  const flueStartR = hullRAtFlue - 0.06;
  const flueLen = stackR - flueStartR;
  const flueMidR = (flueStartR + stackR) * 0.5;
  const fluePipe = new THREE.Mesh(track(new THREE.CylinderGeometry(0.066, 0.066, flueLen, 14)), deckRustMat);
  fluePipe.position.set(stackDirX * flueMidR, flueY, stackDirZ * flueMidR);
  fluePipe.rotation.set(0, stackAng, Math.PI / 2);
  fluePipe.castShadow = true;
  fluePipe.receiveShadow = true;
  group.add(fluePipe);

  // Bolted circular hull escutcheon collar where the flue exits the fuselage
  const hullFlueCollar = new THREE.Mesh(track(new THREE.CylinderGeometry(0.098, 0.108, 0.055, 14)), weatheredSteelMat);
  hullFlueCollar.position.set(stackDirX * (hullRAtFlue + 0.008), flueY, stackDirZ * (hullRAtFlue + 0.008));
  hullFlueCollar.rotation.set(0, stackAng, Math.PI / 2);
  hullFlueCollar.castShadow = true;
  group.add(hullFlueCollar);

  // Cast-iron T-junction coupling band around the vertical stack at the flue entry
  const stackTeeBand = new THREE.Mesh(track(new THREE.CylinderGeometry(0.108, 0.108, 0.165, 16)), weatheredSteelMat);
  stackTeeBand.position.set(stackX, flueY, stackZ);
  stackTeeBand.castShadow = true;
  group.add(stackTeeBand);

  // Rolled top rim + deep soot-black hollow interior bore (no flat light cap!)
  const stackRim = new THREE.Mesh(track(new THREE.TorusGeometry(0.092, 0.018, 8, 16)), weatheredSteelMat);
  stackRim.rotation.x = Math.PI / 2;
  stackRim.position.set(stackX, stackTopY, stackZ);
  stackRim.castShadow = true;
  group.add(stackRim);

  const stackThroat = new THREE.Mesh(track(new THREE.CylinderGeometry(0.082, 0.082, 0.03, 14)), sootBoreMat);
  stackThroat.position.set(stackX, stackTopY - 0.025, stackZ);
  group.add(stackThroat);

  // Pitched conical cast-iron rain cap suspended on 3 wrought-iron struts
  const capLift = 0.115;
  for (let si = 0; si < 3; si++) {
    const sa = (si / 3) * Math.PI * 2 + 0.4;
    const strut = new THREE.Mesh(track(new THREE.CylinderGeometry(0.007, 0.008, capLift + 0.02, 6)), weatheredSteelMat);
    strut.position.set(stackX + Math.cos(sa) * 0.082, stackTopY + capLift * 0.5, stackZ + Math.sin(sa) * 0.082);
    group.add(strut);
  }
  const stackCap = new THREE.Mesh(track(new THREE.ConeGeometry(0.155, 0.068, 16)), weatheredSteelMat);
  stackCap.position.set(stackX, stackTopY + capLift + 0.028, stackZ);
  stackCap.castShadow = true;
  stackCap.receiveShadow = true;
  group.add(stackCap);

  // =========================================================================
  // 4. HULL-CONFORMING AEROSPACE WINDOWS & RIVETED BULKHEAD AIRLOCK DOORS
  // =========================================================================
  /**
   * Conforms any BufferGeometry authored in local tangent-space (lx = arc width, ly = height, lz = radial offset)
   * directly onto the exact curved, tapered rocket ogive surface so zero square corners ever protrude!
   */
  const conformGeoToRocketHull = (
    geo: THREE.BufferGeometry,
    yCenter: number,
    thetaCenter: number
  ): THREE.BufferGeometry => {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const ly = pos.getY(i);
      const lz = pos.getZ(i);
      const y = yCenter + ly;
      const rHull = Math.max(0.18, rocketRadiusAtY(y));
      const th = thetaCenter + lx / rHull;
      const r = rHull + lz;
      pos.setXYZ(i, Math.sin(th) * r, y, Math.cos(th) * r);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    return geo;
  };

  /**
   * Generates a densely-sampled rounded-rectangle 2D contour (CCW for outer Shape, CW for inner Path hole)
   * so ExtrudeGeometry bends smoothly around the curved rocket fuselage without flat-edge faceting.
   */
  const roundedRectPoints = (
    w: number,
    h: number,
    rad: number,
    cw = false,
    edgeSubs = 6,
    cornerSubs = 6
  ): THREE.Vector2[] => {
    const hw = w * 0.5;
    const hh = h * 0.5;
    const r = Math.min(rad, hw * 0.92, hh * 0.92);
    const pts: THREE.Vector2[] = [];
    const pushArc = (cx: number, cy: number, a0: number, a1: number) => {
      for (let i = 0; i <= cornerSubs; i++) {
        const a = a0 + (a1 - a0) * (i / cornerSubs);
        pts.push(new THREE.Vector2(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
      }
    };
    const pushSeg = (x0: number, y0: number, x1: number, y1: number) => {
      for (let i = 1; i < edgeSubs; i++) {
        const t = i / edgeSubs;
        pts.push(new THREE.Vector2(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t));
      }
    };
    // CCW: bottom-right -> top-right -> top-left -> bottom-left
    pushArc(hw - r, -hh + r, -Math.PI * 0.5, 0);
    pushSeg(hw, -hh + r, hw, hh - r);
    pushArc(hw - r, hh - r, 0, Math.PI * 0.5);
    pushSeg(hw - r, hh, -hw + r, hh);
    pushArc(-hw + r, hh - r, Math.PI * 0.5, Math.PI);
    pushSeg(-hw, hh - r, -hw, -hh + r);
    pushArc(-hw + r, -hh + r, Math.PI, Math.PI * 1.5);
    pushSeg(-hw + r, -hh, hw - r, -hh);
    if (cw) pts.reverse();
    return pts;
  };

  /** Places a small conformed mesh/part on the curved hull at local (lx, ly, lz). */
  const addHullLocalMesh = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    yCenter: number,
    thetaCenter: number,
    lx: number,
    ly: number,
    lz: number,
    castShadow = false
  ) => {
    geo.translate(lx, ly, lz);
    conformGeoToRocketHull(geo, yCenter, thetaCenter);
    const m = new THREE.Mesh(track(geo), mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    group.add(m);
  };

  /** Adds perimeter domed aerospace rivets along a rounded-rectangle flange on the hull. */
  const addHullRivetRing = (
    yCenter: number,
    thetaCenter: number,
    w: number,
    h: number,
    rad: number,
    lz: number,
    count: number,
    rivetR = 0.0085
  ) => {
    const pts = roundedRectPoints(w, h, rad, false, 4, 4);
    for (let i = 0; i < count; i++) {
      const idx = Math.floor((i / count) * pts.length) % pts.length;
      const p = pts[idx];
      const rg = new THREE.SphereGeometry(rivetR, 6, 5);
      rg.scale(1, 1, 0.58);
      addHullLocalMesh(rg, hardwareMat, yCenter, thetaCenter, p.x, p.y, lz, false);
    }
  };

  /**
   * Builds a curved, beveled, riveted retro-aerospace cabin window molded seamlessly onto the tapered rocket hull!
   */
  const addRocketWindow = (y: number, theta: number, w: number, h: number) => {
    const cr = Math.min(w, h) * 0.24;

    // 1) Riveted outer mounting flange collar hugging the curved rocket skin (cleanly behind bezel — zero coplanar overlap!)
    const flangeShape = new THREE.Shape(roundedRectPoints(w + 0.125, h + 0.125, cr + 0.045, false, 6, 6));
    flangeShape.holes.push(new THREE.Path(roundedRectPoints(w + 0.036, h + 0.036, Math.max(0.02, cr + 0.012), true, 6, 6)));
    const flangeGeo = new THREE.ExtrudeGeometry(flangeShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelSize: 0.005,
      bevelThickness: 0.005,
      bevelSegments: 2,
    });
    flangeGeo.translate(0, 0, -0.006);
    conformGeoToRocketHull(flangeGeo, y, theta);
    const flangeMesh = new THREE.Mesh(track(flangeGeo), weatheredSteelMat);
    flangeMesh.castShadow = true;
    flangeMesh.receiveShadow = true;
    group.add(flangeMesh);

    // 2) Chamfered heavy aerospace viewport housing bezel protruding smoothly from the flange
    const bezelShape = new THREE.Shape(roundedRectPoints(w + 0.068, h + 0.068, cr + 0.026, false, 6, 6));
    bezelShape.holes.push(new THREE.Path(roundedRectPoints(w, h, cr, true, 6, 6)));
    const bezelGeo = new THREE.ExtrudeGeometry(bezelShape, {
      depth: 0.042,
      bevelEnabled: true,
      bevelSize: 0.010,
      bevelThickness: 0.010,
      bevelSegments: 3,
    });
    bezelGeo.translate(0, 0, 0.016);
    conformGeoToRocketHull(bezelGeo, y, theta);
    const bezelMesh = new THREE.Mesh(track(bezelGeo), weatheredSteelMat);
    bezelMesh.castShadow = true;
    bezelMesh.receiveShadow = true;
    group.add(bezelMesh);

    // 3) 12 tiny perimeter dome rivets around the mounting flange
    addHullRivetRing(y, theta, w + 0.098, h + 0.098, cr + 0.036, 0.022, 12, 0.0082);

    // 4) Curved recessed warm amber glowing glass pane nestled INSIDE the chamfered viewport reveal
    const glassGeo = new THREE.PlaneGeometry(w + 0.014, h + 0.014, 10, 8);
    glassGeo.translate(0, 0, 0.020);
    conformGeoToRocketHull(glassGeo, y, theta);
    const glassMesh = new THREE.Mesh(track(glassGeo), windowGlowMat);
    group.add(glassMesh);

    // 5) Slim recessed curved structural cross-mullions tucked inside the viewport + central cast boss
    const vMulGeo = new THREE.BoxGeometry(0.020, h + 0.01, 0.018, 2, 8, 1);
    addHullLocalMesh(vMulGeo, weatheredSteelMat, y, theta, 0, 0, 0.030, false);
    const hMulGeo = new THREE.BoxGeometry(w + 0.01, 0.020, 0.018, 8, 2, 1);
    addHullLocalMesh(hMulGeo, weatheredSteelMat, y, theta, 0, 0, 0.030, false);
    const bossGeo = new THREE.SphereGeometry(0.018, 8, 6);
    bossGeo.scale(1, 1, 0.55);
    addHullLocalMesh(bossGeo, hardwareMat, y, theta, 0, 0, 0.038, false);
  };

  // Upper & Middle glowing curved aerospace cabin windows
  addRocketWindow(4.46, -0.05, 0.34, 0.34);
  addRocketWindow(3.58, -0.16, 0.38, 0.38);

  /**
   * Builds a smooth, high-segment machined brass/iron circular spacecraft porthole with 8 mounting bolts
   * and convex glowing curved glass lens, conformed cleanly onto a door leaf or hull surface.
   */
  const addMachinedPorthole = (
    yCenter: number,
    thetaCenter: number,
    lx: number,
    ly: number,
    lzBase: number,
    innerR: number
  ) => {
    const outerR = innerR + 0.026;
    const pShape = new THREE.Shape();
    pShape.absarc(0, 0, outerR, 0, Math.PI * 2, false);
    const pHole = new THREE.Path();
    pHole.absarc(0, 0, innerR, 0, Math.PI * 2, true);
    pShape.holes.push(pHole);
    const ringGeo = new THREE.ExtrudeGeometry(pShape, {
      depth: 0.022,
      curveSegments: 28,
      bevelEnabled: true,
      bevelSize: 0.006,
      bevelThickness: 0.007,
      bevelSegments: 3,
    });
    addHullLocalMesh(ringGeo, hardwareMat, yCenter, thetaCenter, lx, ly, lzBase, true);

    // 8 machined perimeter bolts on the porthole ring
    const boltR = (innerR + outerR) * 0.5;
    for (let b = 0; b < 8; b++) {
      const a = (b / 8) * Math.PI * 2 + Math.PI / 8;
      const bGeo = new THREE.SphereGeometry(0.0055, 6, 5);
      bGeo.scale(1, 1, 0.65);
      addHullLocalMesh(
        bGeo,
        weatheredSteelMat,
        yCenter,
        thetaCenter,
        lx + Math.cos(a) * boltR,
        ly + Math.sin(a) * boltR,
        lzBase + 0.028,
        false
      );
    }

    // Smooth curved glowing convex lens seated inside the machined bezel
    const lensGeo = new THREE.SphereGeometry(innerR * 1.04, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.38);
    lensGeo.rotateX(Math.PI * 0.5);
    lensGeo.scale(1, 1, 0.36);
    addHullLocalMesh(lensGeo, windowGlowMat, yCenter, thetaCenter, lx, ly, lzBase + 0.004, false);
  };

  /**
   * Builds a true retro-rocket rounded-corner bulkhead airlock hatch door conformed seamlessly to the hull:
   *   - Riveted outer flange collar + beveled rounded-corner bulkhead coaming frame
   *   - Curved recessed steel hatch plate with stamped upper/lower bulkhead ribs
   *   - Heavy cylindrical barrel hinges (left) + machined dogging lever handle with escutcheon (right)
   *   - Optional machined bolted porthole, rounded transom viewport, and curved rolled-sheet rain visor hood!
   */
  const addHatchDoor = (
    y: number,
    theta: number,
    w: number,
    h: number,
    opts: { transomGlow?: boolean; portholeGlow?: boolean; awning?: boolean } = {}
  ) => {
    const cr = Math.min(w * 0.24, 0.095);

    // 1) Riveted bulkhead mounting flange wrapping cleanly around the curved hull (non-overlapping inner cutout!)
    const flShape = new THREE.Shape(roundedRectPoints(w + 0.13, h + 0.13, cr + 0.05, false, 6, 6));
    flShape.holes.push(new THREE.Path(roundedRectPoints(w + 0.040, h + 0.040, Math.max(0.02, cr + 0.014), true, 6, 6)));
    const flGeo = new THREE.ExtrudeGeometry(flShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelSize: 0.005,
      bevelThickness: 0.005,
      bevelSegments: 2,
    });
    flGeo.translate(0, 0, -0.006);
    conformGeoToRocketHull(flGeo, y, theta);
    const flMesh = new THREE.Mesh(track(flGeo), weatheredSteelMat);
    flMesh.castShadow = true;
    flMesh.receiveShadow = true;
    group.add(flMesh);

    // 2) Heavy chamfered rounded-corner bulkhead coaming frame (zero boxy sticks, zero coplanar overlap with flange!)
    const frShape = new THREE.Shape(roundedRectPoints(w + 0.072, h + 0.072, cr + 0.028, false, 6, 6));
    frShape.holes.push(new THREE.Path(roundedRectPoints(w, h, cr, true, 6, 6)));
    const frGeo = new THREE.ExtrudeGeometry(frShape, {
      depth: 0.048,
      bevelEnabled: true,
      bevelSize: 0.010,
      bevelThickness: 0.010,
      bevelSegments: 3,
    });
    frGeo.translate(0, 0, 0.016);
    conformGeoToRocketHull(frGeo, y, theta);
    const frMesh = new THREE.Mesh(track(frGeo), weatheredSteelMat);
    frMesh.castShadow = true;
    frMesh.receiveShadow = true;
    group.add(frMesh);

    // 3) 14 perimeter rivets around the mounting flange
    addHullRivetRing(y, theta, w + 0.102, h + 0.102, cr + 0.04, 0.020, 14, 0.0078);

    // 4) Curved recessed steel hatch plate (subdivided rounded-corner leaf conformed to the hull)
    const leafShape = new THREE.Shape(roundedRectPoints(w - 0.006, h - 0.006, Math.max(0.02, cr - 0.004), false, 6, 6));
    const leafGeo = new THREE.ExtrudeGeometry(leafShape, {
      depth: 0.024,
      bevelEnabled: true,
      bevelSize: 0.006,
      bevelThickness: 0.006,
      bevelSegments: 2,
    });
    // Normalize ExtrudeGeometry UVs cleanly into [0, 1] across the door face (eliminates negative-UV clamp streaking!)
    {
      const lPos = leafGeo.attributes.position;
      const lUv = leafGeo.attributes.uv;
      for (let i = 0; i < lPos.count; i++) {
        const px = lPos.getX(i);
        const py = lPos.getY(i);
        lUv.setXY(i, (px + w * 0.5) / w, (py + h * 0.5) / h);
      }
      lUv.needsUpdate = true;
    }
    leafGeo.translate(0, 0, 0.008);
    conformGeoToRocketHull(leafGeo, y, theta);
    const leafMesh = new THREE.Mesh(track(leafGeo), hatchSteelMat);
    leafMesh.castShadow = true;
    leafMesh.receiveShadow = true;
    group.add(leafMesh);

    // 5) Stamped recessed lower bulkhead stiffening panel (cleanly clear of the lever handle!)
    const panW = w * 0.60;
    const panH = h * 0.26;
    const panY = -h * 0.255;
    const panShape = new THREE.Shape(roundedRectPoints(panW, panH, 0.026, false, 8, 5));
    panShape.holes.push(new THREE.Path(roundedRectPoints(panW - 0.032, panH - 0.032, 0.012, true, 8, 5)));
    const panGeo = new THREE.ExtrudeGeometry(panShape, {
      depth: 0.010,
      bevelEnabled: true,
      bevelSize: 0.003,
      bevelThickness: 0.003,
      bevelSegments: 2,
    });
    addHullLocalMesh(panGeo, weatheredSteelMat, y, theta, 0, panY, 0.034, false);

    // 6) Two heavy cylindrical barrel hinges on the left bulkhead edge with mounting straps
    for (const hy of [-h * 0.27, h * 0.27]) {
      const barrel = new THREE.CylinderGeometry(0.015, 0.015, 0.082, 10);
      addHullLocalMesh(barrel, hardwareMat, y, theta, -w * 0.50, hy, 0.054, true);
      const strap = new THREE.BoxGeometry(0.068, 0.028, 0.012, 3, 1, 1);
      addHullLocalMesh(strap, weatheredSteelMat, y, theta, -w * 0.45, hy, 0.044, false);
    }

    // 7) Real machined spacecraft bulkhead lever handle (bolted escutcheon + rosette boss + horizontal ergonomic lever + rounded end caps!)
    const hx = w * 0.34;
    const hy = -h * 0.01;
    const escShape = new THREE.Shape(roundedRectPoints(0.040, 0.092, 0.016, false, 4, 6));
    const escGeo = new THREE.ExtrudeGeometry(escShape, {
      depth: 0.010,
      bevelEnabled: true,
      bevelSize: 0.003,
      bevelThickness: 0.003,
      bevelSegments: 2,
    });
    addHullLocalMesh(escGeo, weatheredSteelMat, y, theta, hx, hy, 0.036, false);

    // Top & bottom brass mounting screws on the escutcheon backplate
    for (const sy of [-0.032, 0.032]) {
      const screw = new THREE.SphereGeometry(0.0042, 8, 6);
      screw.scale(1, 1, 0.55);
      addHullLocalMesh(screw, hardwareMat, y, theta, hx, hy + sy, 0.049, false);
    }

    // Machined bronze collar rosette + solid spindle shaft
    const rosette = new THREE.CylinderGeometry(0.0145, 0.0165, 0.009, 14);
    rosette.rotateX(Math.PI * 0.5);
    addHullLocalMesh(rosette, hardwareMat, y, theta, hx, hy, 0.049, false);

    const spindle = new THREE.CylinderGeometry(0.0095, 0.0105, 0.026, 12);
    spindle.rotateX(Math.PI * 0.5);
    addHullLocalMesh(spindle, hardwareMat, y, theta, hx, hy, 0.060, false);

    // Smooth knuckle joint sphere seamlessly uniting spindle & lever (zero sharp open-tube cut!)
    const knuckle = new THREE.SphereGeometry(0.0112, 12, 10);
    addHullLocalMesh(knuckle, hardwareMat, y, theta, hx, hy, 0.072, true);

    // Ergonomic horizontal brushed-bronze door lever sweeping cleanly inward toward door center
    const leverCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.0, 0.0, 0.0),
      new THREE.Vector3(-0.028, 0.002, 0.005),
      new THREE.Vector3(-0.062, 0.001, 0.004),
      new THREE.Vector3(-0.082, -0.003, -0.004),
    ]);
    const leverGeo = new THREE.TubeGeometry(leverCurve, 14, 0.0085, 12, false);
    addHullLocalMesh(leverGeo, hardwareMat, y, theta, hx, hy, 0.072, true);

    // Machined rounded end cap closing the lever tip cleanly (no open hollow tube!)
    const tipCap = new THREE.SphereGeometry(0.0086, 10, 8);
    addHullLocalMesh(tipCap, hardwareMat, y, theta, hx - 0.082, hy - 0.003, 0.068, true);

    // 8) Optional rounded-corner bolted transom viewport (lower front entry door)
    if (opts.transomGlow) {
      const tw = w * 0.44;
      const th = h * 0.16;
      const ty = h * 0.22;
      const tCr = th * 0.34;
      const tShape = new THREE.Shape(roundedRectPoints(tw + 0.042, th + 0.042, tCr + 0.016, false, 8, 6));
      tShape.holes.push(new THREE.Path(roundedRectPoints(tw, th, tCr, true, 8, 6)));
      const tGeo = new THREE.ExtrudeGeometry(tShape, {
        depth: 0.022,
        bevelEnabled: true,
        bevelSize: 0.005,
        bevelThickness: 0.005,
        bevelSegments: 2,
      });
      addHullLocalMesh(tGeo, hardwareMat, y, theta, 0, ty, 0.036, true);
      const tGlass = new THREE.PlaneGeometry(tw + 0.008, th + 0.008, 6, 4);
      addHullLocalMesh(tGlass, windowGlowMat, y, theta, 0, ty, 0.044, false);
      addHullRivetRing(y + ty, theta, tw + 0.026, th + 0.026, tCr + 0.009, 0.062, 6, 0.005);
    }

    // 9) Optional smooth machined bolted circular porthole (upper-right door & balcony door!)
    if (opts.portholeGlow) {
      addMachinedPorthole(y, theta, 0, h * 0.19, 0.036, Math.min(w * 0.20, 0.068));
    }

    // 10) Optional curved rolled-steel rain visor hood with clean underside gusset brackets (ZERO pokethrough!)
    if (opts.awning) {
      const hoodW = w + 0.18;
      // Arched sheet-metal cross-section in (z = outward projection, y = vertical curve)
      const hoodProfile = new THREE.Shape();
      hoodProfile.moveTo(0.0, 0.055);
      hoodProfile.quadraticCurveTo(0.18, 0.048, 0.35, -0.028);
      hoodProfile.lineTo(0.365, -0.048); // rolled rain drip lip!
      hoodProfile.lineTo(0.345, -0.056);
      hoodProfile.lineTo(0.330, -0.038);
      hoodProfile.quadraticCurveTo(0.17, 0.028, 0.0, 0.035);
      hoodProfile.closePath();
      const hoodGeo = new THREE.ExtrudeGeometry(hoodProfile, {
        depth: hoodW,
        curveSegments: 14,
        bevelEnabled: true,
        bevelSize: 0.004,
        bevelThickness: 0.004,
        bevelSegments: 2,
      });
      // Rotate so profile X -> +Z (outward), profile Y -> +Y (up), extrude Z -> X (width centered at 0)
      hoodGeo.translate(0, 0, -hoodW * 0.5);
      hoodGeo.rotateY(-Math.PI * 0.5);
      // Normalize visor hood UVs into [0, 1] so curved sheet-iron rust never clamp-streaks!
      {
        const hPos = hoodGeo.attributes.position;
        const hUv = hoodGeo.attributes.uv;
        for (let i = 0; i < hPos.count; i++) {
          hUv.setXY(
            i,
            Math.max(0, Math.min(1, (hPos.getX(i) + hoodW * 0.5) / hoodW)),
            Math.max(0, Math.min(1, hPos.getZ(i) / 0.38))
          );
        }
        hUv.needsUpdate = true;
      }
      addHullLocalMesh(hoodGeo, deckRustMat, y, theta, 0, h * 0.54, 0.005, true);

      // Two clean triangular welded steel gusset brackets tucked strictly UNDERNEATH the visor hood!
      const gusShape = new THREE.Shape();
      gusShape.moveTo(0.02, 0.030);
      gusShape.lineTo(0.24, -0.008);
      gusShape.lineTo(0.02, -0.145);
      gusShape.closePath();
      const gusGeoBase = new THREE.ExtrudeGeometry(gusShape, {
        depth: 0.014,
        bevelEnabled: true,
        bevelSize: 0.002,
        bevelThickness: 0.002,
        bevelSegments: 1,
      });
      gusGeoBase.translate(0, 0, -0.007);
      gusGeoBase.rotateY(-Math.PI * 0.5);
      for (const bx of [-w * 0.44, w * 0.44]) {
        addHullLocalMesh(gusGeoBase.clone(), weatheredSteelMat, y, theta, bx, h * 0.54, 0.005, true);
      }
      gusGeoBase.dispose();
    }
  };

  // Lower front entry bulkhead hatch door seated cleanly RIGHT ABOVE the threshold stoop (y = 1.00, flange clears stoop top 0.57!)
  addHatchDoor(1.00, -0.18, 0.46, 0.72, { transomGlow: true });
  // Mid-right weathered bulkhead hatch door opening onto curved mid-right landing (theta = 0.42)
  addHatchDoor(2.42, 0.42, 0.46, 0.68);
  // Upper-right bulkhead hatch door with machined porthole & curved sheet-metal rain visor (theta = 1.18)
  addHatchDoor(4.36, 1.18, 0.38, 0.62, { portholeGlow: true, awning: true });
  // Upper-left viewing balcony bulkhead door with glowing machined porthole (theta = -1.46, flange clears deck cleanly!)
  addHatchDoor(4.40, -1.46, 0.38, 0.60, { portholeGlow: true });

  // Caged marine brass bulkhead porch sconce lamps beside the lower entry & mid-right stairwell doors!
  const addBulkheadSconce = (y: number, theta: number) => {
    const base = new THREE.CylinderGeometry(0.036, 0.042, 0.024, 12);
    base.rotateX(Math.PI * 0.5);
    addHullLocalMesh(base, hardwareMat, y, theta, 0, 0, 0.010, false);
    const bulb = new THREE.SphereGeometry(0.024, 10, 8);
    bulb.scale(1, 1.15, 0.85);
    addHullLocalMesh(bulb, windowGlowMat, y, theta, 0, 0, 0.032, false);
    const cageRing = new THREE.TorusGeometry(0.028, 0.004, 6, 12);
    addHullLocalMesh(cageRing, hardwareMat, y, theta, 0, 0, 0.036, false);
    const hood = new THREE.SphereGeometry(0.034, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.45);
    hood.rotateX(-Math.PI * 0.15);
    addHullLocalMesh(hood, weatheredSteelMat, y, theta, 0, 0.014, 0.028, false);
  };
  addBulkheadSconce(1.18, 0.16);  // beside lowered front entry door
  addBulkheadSconce(2.60, 0.12);  // beside mid-right stairwell door

  // =========================================================================
  // 5. UPPER-LEFT VIEWING BALCONY + BOLTED NOSE SERVICE HATCH + REAL CURVED LADDER
  // =========================================================================
  const balconySeat = new THREE.Group();
  balconySeat.name = 'rocketBalconySeat';
  {
    const balcY = 4.02;
    const balcAng = -1.46;
    const bg = new THREE.Group();
    bg.position.set(0, balcY, 0);
    bg.rotation.y = balcAng;

    const rHull = rocketRadiusAtY(balcY);
    const deckOuter = rHull + 0.66;
    const deckW = 0.92;
    const hw = deckW * 0.5;

    // The +X half of the deck is free: the vent and the ladder are on -X, the door is at X = 0.
    // 0.034 is the top of the deck plate. The seat looks out over the rail, turned a little to the door side.
    balconySeat.position.set(0.24, 0.034, rHull + 0.36);
    balconySeat.rotation.y = -0.3;
    bg.add(balconySeat);

    // 1) Hull-conforming extruded balcony deck plate (inner edge follows exact circle r = rHull - 0.05!)
    const deckShape = new THREE.Shape();
    deckShape.moveTo(-hw, deckOuter);
    deckShape.lineTo(hw, deckOuter);
    const innerSteps = 12;
    for (let i = 0; i <= innerSteps; i++) {
      const x = hw - (i / innerSteps) * deckW;
      const zCurve = Math.sqrt(Math.max(0.04, rHull * rHull - x * x)) - 0.045;
      deckShape.lineTo(x, zCurve);
    }
    deckShape.closePath();

    const deckGeo = track(
      new THREE.ExtrudeGeometry(deckShape, {
        depth: 0.052,
        bevelEnabled: true,
        bevelSize: 0.008,
        bevelThickness: 0.008,
        bevelSegments: 2,
      })
    );
    deckGeo.rotateX(Math.PI * 0.5);
    deckGeo.translate(0, 0.026, 0);
    const deckMesh = new THREE.Mesh(deckGeo, deckRustMat);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    bg.add(deckMesh);

    // 2) Proud perimeter dark-steel C-channel edge trim (cleanly taller than deck ±0.034 & non-overlapping corners!)
    const frontTrim = new THREE.Mesh(track(new THREE.BoxGeometry(deckW + 0.048, 0.080, 0.024)), weatheredSteelMat);
    frontTrim.position.set(0, 0.0, deckOuter + 0.018);
    bg.add(frontTrim);
    for (const sx of [-hw - 0.014, hw + 0.014]) {
      const zIn = Math.sqrt(Math.max(0.04, rHull * rHull - hw * hw)) - 0.02;
      const sideLen = Math.max(0.05, deckOuter + 0.004 - zIn);
      const sideTrim = new THREE.Mesh(track(new THREE.BoxGeometry(0.024, 0.080, sideLen)), weatheredSteelMat);
      sideTrim.position.set(sx, 0.0, zIn + sideLen * 0.5);
      bg.add(sideTrim);
    }
    for (const sx of [-0.28, 0.28]) {
      const topP = new THREE.Vector3(sx, -0.02, deckOuter - 0.10);
      const botY = -0.58;
      const botR = rocketRadiusAtY(balcY + botY);
      const botZ = Math.sqrt(Math.max(0.04, botR * botR - sx * sx)) - 0.02;
      const botP = new THREE.Vector3(sx, botY, botZ);
      const dir = new THREE.Vector3().subVectors(topP, botP);
      const brace = new THREE.Mesh(track(new THREE.CylinderGeometry(0.018, 0.018, dir.length(), 8)), weatheredSteelMat);
      brace.position.copy(botP).addScaledVector(dir, 0.5);
      brace.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      brace.castShadow = true;
      bg.add(brace);
      // Welded mounting flange pad on hull at foot of knee brace
      const pad = new THREE.Mesh(track(new THREE.CylinderGeometry(0.044, 0.048, 0.020, 10)), hardwareMat);
      pad.position.copy(botP).add(new THREE.Vector3(0, 0, 0.015));
      pad.rotation.x = Math.PI * 0.5;
      bg.add(pad);
    }

    // 3) Continuous welded tubular steel railing returning cleanly into the rocket hull wall on both sides!
    const railH = 0.30;
    const zSideIn = Math.sqrt(Math.max(0.04, rHull * rHull - (hw - 0.03) * (hw - 0.03))) - 0.02;
    const railPath: THREE.Vector3[] = [
      new THREE.Vector3(-hw + 0.03, railH, zSideIn),
      new THREE.Vector3(-hw + 0.03, railH, deckOuter - 0.03),
      new THREE.Vector3(0, railH, deckOuter - 0.03),
      new THREE.Vector3(hw - 0.03, railH, deckOuter - 0.03),
      new THREE.Vector3(hw - 0.03, railH, zSideIn),
    ];
    for (const [rh, rad] of [[railH, 0.0072], [railH * 0.5, 0.0046]] as Array<[number, number]>) {
      for (let i = 0; i < railPath.length - 1; i++) {
        const p0 = railPath[i].clone().setY(rh);
        const p1 = railPath[i + 1].clone().setY(rh);
        const seg = new THREE.Vector3().subVectors(p1, p0);
        const tube = new THREE.Mesh(track(new THREE.CylinderGeometry(rad, rad, seg.length(), 8)), weatheredSteelMat);
        tube.position.copy(p0).addScaledVector(seg, 0.5);
        tube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), seg.clone().normalize());
        bg.add(tube);
      }
    }
    const stanchionPts: Array<[number, number]> = [
      [-hw + 0.03, zSideIn + 0.10],
      [-hw + 0.03, deckOuter - 0.03],
      [0, deckOuter - 0.03],
      [hw - 0.03, deckOuter - 0.03],
      [hw - 0.03, zSideIn + 0.10],
    ];
    for (const [px, pz] of stanchionPts) {
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0062, 0.0062, railH, 8)), weatheredSteelMat);
      post.position.set(px, railH * 0.5 + 0.02, pz);
      bg.add(post);
      const basePlate = new THREE.Mesh(track(new THREE.CylinderGeometry(0.022, 0.024, 0.012, 8)), hardwareMat);
      basePlate.position.set(px, 0.032, pz);
      bg.add(basePlate);
    }

    // 4) Miniature riveted cast-iron deck ventilation chimney with base collar & conical rain cap
    const vx = -hw + 0.18;
    const vz = deckOuter - 0.16;
    const ventBase = new THREE.Mesh(track(new THREE.CylinderGeometry(0.068, 0.078, 0.026, 14)), hardwareMat);
    ventBase.position.set(vx, 0.04, vz);
    const ventPipe = new THREE.Mesh(track(new THREE.CylinderGeometry(0.048, 0.054, 0.21, 14)), weatheredSteelMat);
    ventPipe.position.set(vx, 0.15, vz);
    ventPipe.castShadow = true;
    const ventCap = new THREE.Mesh(track(new THREE.ConeGeometry(0.082, 0.052, 14)), deckRustMat);
    ventCap.position.set(vx, 0.285, vz);
    ventCap.castShadow = true;
    for (let s = 0; s < 3; s++) {
      const a = (s / 3) * Math.PI * 2;
      const strut = new THREE.Mesh(track(new THREE.CylinderGeometry(0.005, 0.005, 0.042, 5)), hardwareMat);
      strut.position.set(vx + Math.cos(a) * 0.036, 0.26, vz + Math.sin(a) * 0.036);
      bg.add(strut);
    }
    bg.add(ventBase, ventPipe, ventCap);

    group.add(bg);

    // 5) REAL CIRCULAR BOLTED NOSE-CONE SERVICE HATCH (y = 5.14, theta = -1.80) + REAL CURVED ACCESS LADDER!
    //    Ladder rises squarely from inside the balcony deck (between railing & door) cleanly up to the bolted inspection hatch!
    const hatchY = 5.14;
    const hatchTh = -1.80;
    {
      // Heavy circular bolted inspection hatch housing conformed directly to the upper ogive cone
      const hOuter = 0.195;
      const hInner = 0.145;
      const hRing = new THREE.Shape();
      hRing.absarc(0, 0, hOuter, 0, Math.PI * 2, false);
      const hHole = new THREE.Path();
      hHole.absarc(0, 0, hInner, 0, Math.PI * 2, true);
      hRing.holes.push(hHole);
      const hCollarGeo = new THREE.ExtrudeGeometry(hRing, {
        depth: 0.036,
        curveSegments: 24,
        bevelEnabled: true,
        bevelSize: 0.007,
        bevelThickness: 0.007,
        bevelSegments: 2,
      });
      addHullLocalMesh(hCollarGeo, weatheredSteelMat, hatchY, hatchTh, 0, 0, -0.004, true);

      // Domed steel hatch cover lid
      const lidGeo = new THREE.SphereGeometry(hInner * 1.04, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.35);
      lidGeo.rotateX(Math.PI * 0.5);
      lidGeo.scale(1, 1, 0.42);
      addHullLocalMesh(lidGeo, hatchSteelMat, hatchY, hatchTh, 0, 0, 0.010, true);

      // 10 perimeter mounting bolts around the collar
      for (let b = 0; b < 10; b++) {
        const a = (b / 10) * Math.PI * 2;
        const bGeo = new THREE.SphereGeometry(0.007, 6, 5);
        bGeo.scale(1, 1, 0.6);
        addHullLocalMesh(
          bGeo,
          hardwareMat,
          hatchY,
          hatchTh,
          Math.cos(a) * 0.172,
          Math.sin(a) * 0.172,
          0.034,
          false
        );
      }

      // Central bronze spoked dogging handwheel on the inspection hatch
      const wheelRing = new THREE.TorusGeometry(0.062, 0.009, 8, 20);
      addHullLocalMesh(wheelRing, hardwareMat, hatchY, hatchTh, 0, 0, 0.062, true);
      const wheelHub = new THREE.CylinderGeometry(0.015, 0.015, 0.030, 8);
      wheelHub.rotateX(Math.PI * 0.5);
      addHullLocalMesh(wheelHub, hardwareMat, hatchY, hatchTh, 0, 0, 0.050, false);
      for (let sp = 0; sp < 4; sp++) {
        const spoke = new THREE.CylinderGeometry(0.0055, 0.0055, 0.116, 6);
        spoke.rotateZ((sp * Math.PI) / 4);
        addHullLocalMesh(spoke, hardwareMat, hatchY, hatchTh, 0, 0, 0.062, false);
      }
      // Side barrel hinge on the circular hatch
      const hHinge = new THREE.CylinderGeometry(0.014, 0.014, 0.064, 8);
      addHullLocalMesh(hHinge, hardwareMat, hatchY, hatchTh, -hOuter * 0.95, 0, 0.032, false);
    }

    // Real hull-hugging curved tubular access ladder rising squarely off the balcony deck up to the service hatch!
    {
      const ladderTh = hatchTh; // aligned directly underneath the bolted inspection hatch, cleanly inside the balcony rail!
      const halfSpanArc = 0.105; // 21 cm clear rung width
      const standoff = 0.068;
      const yBot = balcY + 0.03;
      const yTop = hatchY - 0.16;
      const sampleStile = (side: -1 | 1): THREE.Vector3[] => {
        const pts: THREE.Vector3[] = [];
        const steps = 12;
        for (let i = 0; i <= steps; i++) {
          const f = i / steps;
          const y = yBot + (yTop - yBot) * f;
          const rHullY = rocketRadiusAtY(y);
          const th = ladderTh + (side * halfSpanArc) / Math.max(0.3, rHullY);
          const r = rHullY + standoff;
          pts.push(new THREE.Vector3(Math.sin(th) * r, y, Math.cos(th) * r));
        }
        // Top ergonomic grab-loop curving cleanly back into the rocket hull beside the hatch!
        const rTop = rocketRadiusAtY(yTop + 0.05);
        const thTop = ladderTh + (side * halfSpanArc) / Math.max(0.3, rTop);
        pts.push(new THREE.Vector3(Math.sin(thTop) * (rTop + standoff * 0.75), yTop + 0.06, Math.cos(thTop) * (rTop + standoff * 0.75)));
        pts.push(new THREE.Vector3(Math.sin(thTop) * (rTop - 0.01), yTop + 0.07, Math.cos(thTop) * (rTop - 0.01)));
        return pts;
      };

      for (const side of [-1, 1] as const) {
        const pts = sampleStile(side);
        const stileGeo = track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 22, 0.010, 8, false));
        const stileMesh = new THREE.Mesh(stileGeo, weatheredSteelMat);
        stileMesh.castShadow = true;
        group.add(stileMesh);

        // Structural standoff mounting brackets bolting the stile cleanly into the hull at 3 heights
        for (const frac of [0.12, 0.50, 0.88]) {
          const y = yBot + (yTop - yBot) * frac;
          const rHullY = rocketRadiusAtY(y);
          const th = ladderTh + (side * halfSpanArc) / Math.max(0.3, rHullY);
          const pIn = new THREE.Vector3(Math.sin(th) * (rHullY - 0.008), y, Math.cos(th) * (rHullY - 0.008));
          const pOut = new THREE.Vector3(Math.sin(th) * (rHullY + standoff), y, Math.cos(th) * (rHullY + standoff));
          const dv = new THREE.Vector3().subVectors(pOut, pIn);
          const brk = new THREE.Mesh(track(new THREE.CylinderGeometry(0.007, 0.007, dv.length(), 6)), hardwareMat);
          brk.position.copy(pIn).addScaledVector(dv, 0.5);
          brk.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
          group.add(brk);
          const pad = new THREE.Mesh(track(new THREE.CylinderGeometry(0.018, 0.018, 0.008, 8)), hardwareMat);
          pad.position.set(Math.sin(th) * (rHullY + 0.002), y, Math.cos(th) * (rHullY + 0.002));
          pad.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
          group.add(pad);
        }
      }

      // 7 crisp cylindrical steel rungs cleanly spanning stile-to-stile
      const rungCount = 7;
      for (let i = 0; i < rungCount; i++) {
        const f = (i + 0.6) / (rungCount + 0.4);
        const y = yBot + (yTop - yBot) * f;
        const rHullY = rocketRadiusAtY(y);
        const r = rHullY + standoff;
        const thL = ladderTh - halfSpanArc / Math.max(0.3, rHullY);
        const thR = ladderTh + halfSpanArc / Math.max(0.3, rHullY);
        const pL = new THREE.Vector3(Math.sin(thL) * r, y, Math.cos(thL) * r);
        const pR = new THREE.Vector3(Math.sin(thR) * r, y, Math.cos(thR) * r);
        const dv = new THREE.Vector3().subVectors(pR, pL);
        const rung = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0075, 0.0075, dv.length(), 8)), weatheredSteelMat);
        rung.position.copy(pL).addScaledVector(dv, 0.5);
        rung.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
        rung.castShadow = true;
        group.add(rung);
      }
    }
  }

  // =========================================================================
  // 6. ZERO-OVERLAP CONTINUOUS 3D HELICAL SPIRAL STAIRCASE & SEAMLESS ARC LANDINGS
  // =========================================================================
  {
    const railH = 0.265;

    // Smoothly flared tread width: snug on left/rear flank (0.22m), wide & sculptural on right flank (0.48m)
    const treadWidthAt = (th: number) => {
      const rightness = Math.max(0, Math.sin(th));
      return 0.22 + 0.26 * Math.pow(rightness, 0.72);
    };

    /**
     * Builds ONE monolithic, watertight curved ring-sector landing deck (ZERO overlapping boxes, ZERO z-fighting!)
     * spanning strictly [thStart .. thEnd] at elevation yDeck, plus knee braces underneath.
     */
    const buildSeamlessArcLanding = (yDeck: number, thStart: number, thEnd: number, segs: number) => {
      const rHull = rocketRadiusAtY(yDeck);
      const rIn = rHull - 0.05;
      const shape = new THREE.Shape();
      // ExtrudeGeometry rotated +PI/2 around X maps shape (x, y) -> world (x, z),
      // so shapeX = sin(th)*r, shapeY = cos(th)*r!
      for (let i = 0; i <= segs; i++) {
        const th = thStart + (thEnd - thStart) * (i / segs);
        const rOut = rHull + 0.012 + treadWidthAt(th);
        const sx = Math.sin(th) * rOut;
        const sy = Math.cos(th) * rOut;
        if (i === 0) shape.moveTo(sx, sy);
        else shape.lineTo(sx, sy);
      }
      for (let i = segs; i >= 0; i--) {
        const th = thStart + (thEnd - thStart) * (i / segs);
        shape.lineTo(Math.sin(th) * rIn, Math.cos(th) * rIn);
      }
      shape.closePath();

      const deckGeo = track(
        new THREE.ExtrudeGeometry(shape, {
          depth: 0.044,
          bevelEnabled: true,
          bevelSize: 0.005,
          bevelThickness: 0.005,
          bevelSegments: 2,
        })
      );
      deckGeo.rotateX(Math.PI * 0.5);
      deckGeo.translate(0, yDeck + 0.022, 0);
      // Clean world-meter UVs so weathered plank/iron grain flows smoothly with zero stretching
      {
        const p = deckGeo.attributes.position;
        const u = deckGeo.attributes.uv;
        for (let i = 0; i < p.count; i++) {
          u.setXY(i, p.getX(i) * 0.55 + 0.5, p.getZ(i) * 0.55 + 0.5);
        }
        u.needsUpdate = true;
      }
      const deckMesh = new THREE.Mesh(deckGeo, deckRustMat);
      deckMesh.castShadow = true;
      deckMesh.receiveShadow = true;
      group.add(deckMesh);

      // Clean diagonal steel knee-brace struts anchored into the hull beneath the landing
      for (const frac of [0.22, 0.78]) {
        const th = thStart + (thEnd - thStart) * frac;
        const tw = treadWidthAt(th);
        const rTop = rHull + tw * 0.76;
        const botY = yDeck - 0.36;
        const rBot = rocketRadiusAtY(botY) - 0.015;
        const pTop = new THREE.Vector3(Math.sin(th) * rTop, yDeck - 0.02, Math.cos(th) * rTop);
        const pBot = new THREE.Vector3(Math.sin(th) * rBot, botY, Math.cos(th) * rBot);
        const dv = new THREE.Vector3().subVectors(pTop, pBot);
        const brace = new THREE.Mesh(track(new THREE.CylinderGeometry(0.015, 0.015, dv.length(), 7)), weatheredSteelMat);
        brace.position.copy(pBot).addScaledVector(dv, 0.5);
        brace.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
        brace.castShadow = true;
        group.add(brace);
      }
    };

    /**
     * Builds a single trapezoidal radial wedge tread matching exact local inner/outer arc widths!
     */
    const addWedgeTread = (sy: number, th0: number, th1: number, rIn: number, rOut: number) => {
      const sh = new THREE.Shape();
      sh.moveTo(Math.sin(th0) * rIn, Math.cos(th0) * rIn);
      sh.lineTo(Math.sin(th0) * rOut, Math.cos(th0) * rOut);
      sh.lineTo(Math.sin(th1) * rOut, Math.cos(th1) * rOut);
      sh.lineTo(Math.sin(th1) * rIn, Math.cos(th1) * rIn);
      sh.closePath();
      const g = track(
        new THREE.ExtrudeGeometry(sh, {
          depth: 0.026,
          bevelEnabled: true,
          bevelSize: 0.003,
          bevelThickness: 0.003,
          bevelSegments: 1,
        })
      );
      g.rotateX(Math.PI * 0.5);
      g.translate(0, sy + 0.013, 0);
      const m = new THREE.Mesh(g, deckRustMat);
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    };

    // STRICTLY DISJOINT ANGULAR DOMAINS — ZERO OVERLAP BETWEEN LANDINGS AND STAIRS!
    //   1) Lower-mid landing : theta in [0.14 .. 0.70] at y = 2.02 (outside mid-right door at theta = 0.42)
    //   2) Spiral staircase  : theta in [0.70 .. 2*PI + 0.94] rising monotonically y = 2.02 -> 4.00
    //   3) Upper-right deck  : theta in [0.94 .. 1.54] at y = 4.00 (outside upper-right awning door at theta = 1.18)
    const lowTh0 = 0.14;
    const lowTh1 = 0.70;
    const lowY = 2.02;

    const upTh0 = 0.94;
    const upTh1 = 1.54;
    const upY = 4.00;

    buildSeamlessArcLanding(lowY, lowTh0, lowTh1, 10);
    buildSeamlessArcLanding(upY, upTh0, upTh1, 10);

    const totalSteps = 86;
    const thStart = lowTh1;
    const thEnd = Math.PI * 2 + upTh0; // strictly monotonic +6.523 rad (+374°) — NEVER overlaps either landing!

    const stairTheta = (s: number) => thStart + s * (thEnd - thStart);
    const stairY = (s: number) => {
      // Strictly non-decreasing elevation profile:
      //   s = 0.00 (theta = +0.70): 2.02 (FLUSH with right edge of mid-right landing!)
      //   s = 0.22 (theta = +2.14): 2.30 (lower-right curved flight climbing cleanly around right flank)
      //   s = 0.54 (theta = -2.05): 2.34 (level rear walkway behind hull)
      //   s = 0.83 (theta = -0.16): 2.86 (crisp diagonal climb across front, 100% CLEAR below middle window at 3.58!)
      //   s = 0.92 (theta = +0.42): 3.38 (0.64m CLEAR above mid-right door top frame at 2.74!)
      //   s = 1.00 (theta = +0.94): 4.00 (FLUSH with front-left edge of upper-right landing!)
      if (s <= 0.22) {
        const u = s / 0.22;
        return lowY + 0.28 * (0.65 * u + 0.35 * smoothstep(0, 1, u));
      }
      if (s <= 0.54) {
        const u = (s - 0.22) / 0.32;
        return lowY + 0.28 + 0.04 * u;
      }
      const u = (s - 0.54) / 0.46;
      return lowY + 0.32 + (upY - (lowY + 0.32)) * (0.24 * u + 0.76 * Math.pow(u, 2.05));
    };

    // Build ONE unified unbroken outer railing, mid-rail & structural outer stringer across:
    //   [lower landing outer rim] -> [entire spiral staircase] -> [upper landing outer rim]!
    const outerRailPts: THREE.Vector3[] = [];
    const midRailPts: THREE.Vector3[] = [];
    const stringerPts: THREE.Vector3[] = [];

    const pushPost = (th: number, rOut: number, yBase: number) => {
      const post = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.0052, 0.0052, railH + 0.016, 6)),
        weatheredSteelMat
      );
      post.position.set(Math.sin(th) * rOut, yBase + railH * 0.5, Math.cos(th) * rOut);
      group.add(post);
    };

    // Helper: delicate horizontal return bars anchoring the two outer rail ends cleanly into the hull wall
    const addRailWallReturn = (th: number, yBase: number) => {
      const rIn = rocketRadiusAtY(yBase) - 0.02;
      const rOut = rocketRadiusAtY(yBase) + 0.012 + treadWidthAt(th);
      const len = rOut - rIn;
      const rMid = (rIn + rOut) * 0.5;
      for (const [rh, rad] of [[railH, 0.0072], [railH * 0.5, 0.0046]] as Array<[number, number]>) {
        const bar = new THREE.Mesh(track(new THREE.CylinderGeometry(rad, rad, len, 6)), weatheredSteelMat);
        bar.position.set(Math.sin(th) * rMid, yBase + rh, Math.cos(th) * rMid);
        bar.rotation.order = 'YXZ';
        bar.rotation.y = th;
        bar.rotation.x = Math.PI * 0.5;
        group.add(bar);
      }
    };

    // A) Mid-right landing rim points (lowTh0 .. lowTh1)
    addRailWallReturn(lowTh0, lowY);
    const lowRailSegs = 6;
    for (let i = 0; i < lowRailSegs; i++) {
      const th = lowTh0 + (lowTh1 - lowTh0) * (i / lowRailSegs);
      const rOut = rocketRadiusAtY(lowY) + 0.018 + treadWidthAt(th);
      outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, lowY + railH, Math.cos(th) * rOut));
      midRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, lowY + railH * 0.5, Math.cos(th) * rOut));
      stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, lowY - 0.022, Math.cos(th) * rOut));
      if (i % 2 === 0) pushPost(th, rOut, lowY);
    }

    // B) All 86 trapezoidal spiral treads + continuous outer rail & stringer points (thStart .. thEnd)
    const dThStep = (thEnd - thStart) / totalSteps;
    for (let i = 0; i <= totalSteps; i++) {
      const s = i / totalSteps;
      const th = stairTheta(s);
      const sy = stairY(s);
      const tw = treadWidthAt(th);
      const rIn = rocketRadiusAtY(sy) + 0.004;
      const rOut = rIn + tw;

      outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy + railH, Math.cos(th) * rOut));
      midRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy + railH * 0.5, Math.cos(th) * rOut));
      stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy - 0.014, Math.cos(th) * rOut));

      if (i < totalSteps) {
        const sNext = (i + 1) / totalSteps;
        const yTread = (sy + stairY(sNext)) * 0.5;
        const thMid = th + dThStep * 0.5;
        const twMid = treadWidthAt(thMid);
        const rInMid = rocketRadiusAtY(yTread) - 0.015;
        const rOutMid = rocketRadiusAtY(yTread) + 0.008 + twMid;
        // Clean trapezoidal wedge tread with tiny crisp open-riser gap (0.94 of angular step)
        addWedgeTread(yTread, th + dThStep * 0.03, th + dThStep * 0.97, rInMid, rOutMid);

        if (i % 3 === 0) pushPost(th, rOut, sy);
        if (i % 5 === 0) {
          const brkLen = twMid * 0.85;
          const rBrk = rIn + twMid * 0.40;
          const brk = new THREE.Mesh(track(new THREE.BoxGeometry(0.020, 0.020, brkLen)), weatheredSteelMat);
          brk.position.set(Math.sin(thMid) * rBrk, yTread - 0.026, Math.cos(thMid) * rBrk);
          brk.rotation.y = thMid;
          group.add(brk);
        }
      }
    }

    // C) Upper-right landing rim points (upTh0 .. upTh1) — continuous extension of the SAME curve!
    const upRailSegs = 6;
    for (let i = 1; i <= upRailSegs; i++) {
      const th = upTh0 + (upTh1 - upTh0) * (i / upRailSegs);
      const rOut = rocketRadiusAtY(upY) + 0.012 + treadWidthAt(th);
      outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, upY + railH, Math.cos(th) * rOut));
      midRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, upY + railH * 0.5, Math.cos(th) * rOut));
      stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, upY - 0.014, Math.cos(th) * rOut));
      if (i % 2 === 0 || i === upRailSegs) pushPost(th, rOut, upY);
    }
    addRailWallReturn(upTh1, upY);

    // Emit ONE unbroken delicate continuous top rail, mid rail, and slim outer steel stringer!
    const railTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(outerRailPts), 120, 0.0072, 7, false)),
      weatheredSteelMat
    );
    railTube.castShadow = true;
    group.add(railTube);

    const midRailTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(midRailPts), 108, 0.0046, 6, false)),
      weatheredSteelMat
    );
    group.add(midRailTube);

    const strTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stringerPts), 120, 0.0105, 7, false)),
      weatheredSteelMat
    );
    strTube.castShadow = true;
    group.add(strTube);
  }

  // =========================================================================
  // 7. MULTI-SCALE ANGULAR CRAG BOULDERS & WORN CURVED FLAGSTONE ENTRY STEPS
  // =========================================================================
  scene.add(group);
  group.updateMatrixWorld(true);

  const cragGroup = new THREE.Group();
  cragGroup.name = 'rocketCragAndSteps';
  const rng = mulberry32(77319);

  // Tightly clustered multi-scale jagged granite crag boulders hugging the rocket base & fins
  const boulderSpecs: Array<[number, number, number, number, number, number]> = [
    // Prominent rocky bluff flanking left side of rocket base & left fin
    [5.18,  0.32, 0.68, 0.96, 0.62, 0.16],
    [5.40, -0.52, 0.72, 1.08, 0.68, 0.14],
    [4.88,  0.96, 0.48, 0.56, 0.46, 0.14],
    [5.42,  1.22, 0.34, 0.34, 0.32, 0.10],
    // Crag outcrops on front-right & right flank (under smoke drift, framing stove chimney cleanly!)
    [7.52,  0.92, 0.72, 0.86, 0.64, 0.14],
    [7.52,  1.86, 0.50, 0.56, 0.48, 0.12],
    [7.78,  0.08, 0.74, 0.94, 0.64, 0.12],
    [7.88,  1.45, 0.46, 0.52, 0.44, 0.10],
    [6.94, -1.16, 0.78, 0.96, 0.70, 0.12],
    [5.86, -1.24, 0.66, 0.84, 0.62, 0.14],
    // Smaller tumbled crag stones flanking BOTH sides of the stone stairway (strictly clear of the steps!)
    [5.22,  1.62, 0.30, 0.28, 0.28, 0.08],
    [7.46,  2.16, 0.36, 0.34, 0.34, 0.08],
    [6.82,  2.05, 0.28, 0.24, 0.26, 0.08],
    [5.08,  2.18, 0.28, 0.24, 0.26, 0.08],
  ];
  boulderSpecs.forEach(([bx, bz, sx, sy, sz, sink], i) => {
    const bGeo = track(createFracturedRockGeo(1.0, 9100 + i * 37, 3, 0.64));
    const bMesh = new THREE.Mesh(bGeo, cragRockMat);
    const by = getTerrainHeight(bx, bz) - sink;
    bMesh.position.set(bx, by + sy * 0.34, bz);
    bMesh.scale.set(sx, sy, sz);
    bMesh.rotation.set((rng() - 0.5) * 0.32, rng() * Math.PI * 2, (rng() - 0.5) * 0.32);
    bMesh.castShadow = true;
    bMesh.receiveShadow = true;
    cragGroup.add(bMesh);
  });

  // 8 weathered mossy fieldstone steps curving organically down from rocket engine base to meadow path!
  const stepMat = applyTriplanarPBR(
    track(
      new THREE.MeshStandardMaterial({
        color: 0xa69d8b,
        roughness: 0.91,
        metalness: 0.02,
        envMapIntensity: 0.32,
      })
    ),
    {
      procMode: 'rock',
      scale: 2.0,
      bumpStrength: 0.92,
      pbrNormalScale: 0.94,
      pbrGain: 1.08,
      topMoss: 0.22,
      mossSlope: 0.68,
      microGrain: 0.34,
      groundBlend: 0.58,
      groundBlendHeight: 0.06,
      pbrSet: textures.pbr.naturalStone,
    }
  );
  // 7 worn, rounded, hand-hewn mossy fieldstone steps (some naturally cracked/split into two fitted stones!)
  // bedded organically into a mossy rocky hillside bank right up to the lowered rocket entry door!
  const makeWornStepStoneGeo = (w: number, d: number, thick: number, seed: number): THREE.BufferGeometry => {
    const hw = w * 0.5;
    const hd = d * 0.5;
    const pts: THREE.Vector2[] = [];
    const nPts = 28;
    for (let i = 0; i < nPts; i++) {
      const a = (i / nPts) * Math.PI * 2;
      // Softly rounded superellipse contour (n = 3.2 -> worn rounded stone pillow, ZERO sharp 90° corners!)
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 0.62) * hw;
      const sz = Math.sign(sa) * Math.pow(Math.abs(sa), 0.62) * hd;
      const wob =
        1.0 +
        Math.sin(a * 3.0 + seed) * 0.045 +
        Math.cos(a * 5.0 - seed * 1.3) * 0.028 +
        Math.sin(a * 7.0 + seed * 2.1) * 0.016;
      pts.push(new THREE.Vector2(sx * wob, sz * wob));
    }
    const sh = new THREE.Shape(pts);
    const geo = new THREE.ExtrudeGeometry(sh, {
      depth: thick,
      curveSegments: 6,
      bevelEnabled: true,
      bevelSize: 0.036,
      bevelThickness: 0.034,
      bevelSegments: 4,
    });
    geo.rotateX(Math.PI * 0.5);
    geo.translate(0, thick * 0.5, 0);
    // Gentle organic hand-hewn surface undulation & slight foot-worn concavity across top tread
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      const n = (fbm2D(px * 4.5 + seed, pz * 4.5 - seed * 0.7, 3, 409) - 0.5) * 0.022;
      // Subtle center foot-wear dip on top face
      const centerWear = py > 0 ? -Math.exp(-((px / Math.max(0.15, hw)) ** 2) * 2.4) * 0.010 : 0;
      pos.setY(i, py + n + centerWear);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    return geo;
  };

  const stepCount = 7;
  const topStepY = baseY + 0.565; // meets the bottom of the lower front bulkhead door frame flush!
  const botStepY = getTerrainHeight(5.46, 2.86) + 0.035;
  // Split steps: index 2, 3, 5 are naturally cracked/split into two uneven fitted weathered stone halves!
  const splitRatios: Record<number, number> = { 2: 0.58, 3: 0.42, 5: 0.54 };

  for (let s = 0; s < stepCount; s++) {
    const f = s / (stepCount - 1);
    const sx = 6.02 - f * 0.56 + Math.sin(f * Math.PI) * 0.08;
    const sz = 1.28 + f * 1.58;
    const terrainY = getTerrainHeight(sx, sz);
    const syTop = Math.max(terrainY + 0.045, topStepY + (botStepY - topStepY) * f);
    const sw = 0.78 + f * 0.24 + (rng() - 0.5) * 0.05;
    const sd = 0.24 + (rng() - 0.5) * 0.03;
    const yaw = -0.42 + f * 0.16 + (rng() - 0.5) * 0.05;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // Bedded mossy crag-stone rubble pillow tucked organically underneath each step (eliminates boxy stair sides!)
    const riseGap = syTop - terrainY;
    if (riseGap > 0.06) {
      for (const sideOff of [-sw * 0.28, 0, sw * 0.28]) {
        const bx = sx + cosY * sideOff;
        const bz = sz - sinY * sideOff;
        const subGeo = track(createFracturedRockGeo(1.0, 7400 + s * 31 + Math.round(sideOff * 20), 3, 0.52));
        const subMesh = new THREE.Mesh(subGeo, cragRockMat);
        const subH = Math.max(0.14, riseGap * 0.82);
        subMesh.position.set(bx, syTop - 0.08 - subH * 0.34, bz);
        subMesh.scale.set(sw * 0.34, subH * 0.72, sd * 0.84);
        subMesh.rotation.set(0.06 * (rng() - 0.5), yaw + (rng() - 0.5) * 0.5, 0.06 * (rng() - 0.5));
        subMesh.castShadow = true;
        subMesh.receiveShadow = true;
        cragGroup.add(subMesh);
      }
    }

    const slabThick = 0.072; // total visual thickness ~0.14m with 0.034m smooth top & bottom bevels!
    const split = splitRatios[s];
    if (split !== undefined) {
      // Naturally cracked/broken step: two organically fitted worn fieldstone pieces with a narrow mossy crack!
      const crackGap = 0.042;
      const leftW = sw * split - crackGap * 0.5;
      const rightW = sw * (1 - split) - crackGap * 0.5;
      const leftOff = -sw * 0.5 + leftW * 0.5;
      const rightOff = sw * 0.5 - rightW * 0.5;
      const pieces: Array<[number, number, number, number]> = [
        [leftOff, leftW, 0.008, -0.025],
        [rightOff, rightW, -0.010, 0.032],
      ];
      pieces.forEach(([latOff, pw, zShift, tiltZ], pi) => {
        const pGeo = track(makeWornStepStoneGeo(pw, sd * (0.94 + pi * 0.08), slabThick, 12.7 + s * 6.3 + pi * 3.9));
        const pMesh = new THREE.Mesh(pGeo, stepMat);
        const px = sx + cosY * latOff + sinY * zShift;
        const pz = sz - sinY * latOff + cosY * zShift;
        pMesh.position.set(px, syTop - slabThick * 0.5 - 0.022 + (pi === 0 ? 0.006 : -0.004), pz);
        pMesh.rotation.order = 'YXZ';
        pMesh.rotation.set((rng() - 0.5) * 0.035, yaw + (pi === 0 ? -0.03 : 0.04), tiltZ);
        pMesh.castShadow = true;
        pMesh.receiveShadow = true;
        cragGroup.add(pMesh);
      });
    } else {
      // Single wide worn, rounded weathered fieldstone step slab
      const stGeo = track(makeWornStepStoneGeo(sw, sd, slabThick, 5.1 + s * 7.4));
      const stMesh = new THREE.Mesh(stGeo, stepMat);
      stMesh.position.set(sx, syTop - slabThick * 0.5 - 0.022, sz);
      stMesh.rotation.order = 'YXZ';
      stMesh.rotation.set((rng() - 0.5) * 0.03, yaw, (rng() - 0.5) * 0.035);
      stMesh.castShadow = true;
      stMesh.receiveShadow = true;
      cragGroup.add(stMesh);
    }

    // Tuck subtle mossy flanking stones along the exposed right bank of the upper steps
    if (s >= 1 && s <= 5 && s % 2 === 1) {
      const fx = sx + cosY * (sw * 0.52 + 0.10);
      const fz = sz - sinY * (sw * 0.52 + 0.10);
      const fGeo = track(createFracturedRockGeo(1.0, 8810 + s * 43, 3, 0.56));
      const fMesh = new THREE.Mesh(fGeo, cragRockMat);
      const fy = getTerrainHeight(fx, fz);
      const fH = Math.max(0.14, (syTop - fy) * 0.72);
      fMesh.position.set(fx, fy + fH * 0.34, fz);
      fMesh.scale.set(0.24, fH, 0.24);
      fMesh.rotation.set(0.1, rng() * Math.PI * 2, 0.1);
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      cragGroup.add(fMesh);
    }
  }
  scene.add(cragGroup);

  // =========================================================================
  // 8. REAL 3D SCULPTED VEINED BOTANICAL IVY OVERGROWTH (2 draw calls: stems + 3-lobed veined sprigs!)
  // =========================================================================
  {
    const ivyRng = mulberry32(61423);
    const stemMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x3b3324,
        roughness: 0.92,
        metalness: 0.0,
      })
    );
    const ivySprigGeo = track(createBotanicalIvySprigGeo());
    const ivyLeafMat = createBotanicalIvyLeafMaterial(track);

    const ivyMats: THREE.Matrix4[] = [];
    const ivyCols: THREE.Color[] = [];
    const stemGeos: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const outN = new THREE.Vector3();
    const tmpQ = new THREE.Quaternion();
    const jitE = new THREE.Euler();
    const jitQ = new THREE.Quaternion();

    // Keep glowing window panes, bulkhead doors & bolted nose hatch cleanly unobstructed by ivy!
    const nearWindow = (y: number, th: number): boolean => {
      const wrapD = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
      if (Math.abs(y - 4.46) < 0.30 && wrapD(th, -0.05) < 0.38) return true; // upper glowing window
      if (Math.abs(y - 3.58) < 0.32 && wrapD(th, -0.16) < 0.36) return true; // mid glowing window
      if (Math.abs(y - 0.94) < 0.46 && wrapD(th, -0.18) < 0.34) return true; // lowered front door
      if (Math.abs(y - 4.32) < 0.44 && wrapD(th, 1.18) < 0.40) return true;  // upper-right awning door
      if (Math.abs(y - 2.40) < 0.44 && wrapD(th, 0.42) < 0.36) return true;  // mid-right hatch door
      if (Math.abs(y - 4.34) < 0.44 && wrapD(th, -1.46) < 0.42) return true; // upper-left balcony door
      if (Math.abs(y - 5.14) < 0.28 && wrapD(th, -1.80) < 0.36) return true; // nose service hatch
      return false;
    };

    interface IvyZone {
      yTop: number;
      yBot: number;
      thMin: number;
      thMax: number;
      stems: number;
      hanging?: boolean;
      outOffset?: number;
      sprigsPerStep?: number;
    }

    // Five natural English ivy overgrowth curtains tuned tightly to crop_rocket.png:
    const zones: IvyZone[] = [
      // Zone A: Delicate thin ivy runner climbing along the far-left edge of the nose cone
      { yTop: 5.56, yBot: 4.66, thMin: -1.32, thMax: -0.78, stems: 3, sprigsPerStep: 2 },
      // Zone B: Lush emerald cascade draping between upper window & upper-right door down over spiral stairs
      { yTop: 4.24, yBot: 2.94, thMin: 0.14, thMax: 0.72, stems: 10, sprigsPerStep: 3 },
      // Zone C: Restrained left-flank tendrils creeping down below the viewing balcony onto the left fin
      { yTop: 3.62, yBot: 1.40, thMin: -1.26, thMax: -0.58, stems: 6, sprigsPerStep: 2 },
      // Zone D: Dense hanging ivy curtain spilling below mid-right landing behind the front-right fin
      { yTop: 2.04, yBot: 0.50, thMin: 0.24, thMax: 0.90, stems: 9, hanging: true, outOffset: 0.08, sprigsPerStep: 3 },
      // Zone E: Rear-flank climbing vines for 360° visual richness
      { yTop: 4.35, yBot: 1.55, thMin: 2.10, thMax: 3.40, stems: 5, sprigsPerStep: 2 },
    ];

    for (const z of zones) {
      for (let s = 0; s < z.stems; s++) {
        const frac = z.stems === 1 ? 0.5 : s / (z.stems - 1);
        const thBase = z.thMin + (z.thMax - z.thMin) * frac + (ivyRng() - 0.5) * 0.08;
        const y0 = z.yTop - ivyRng() * 0.18;
        const y1 = z.yBot + ivyRng() * 0.28;
        const pts: THREE.Vector3[] = [];
        const segs = 13;
        const swayPhase = ivyRng() * Math.PI * 2;
        const perStep = z.sprigsPerStep ?? 3;

        for (let k = 0; k <= segs; k++) {
          const t = k / segs;
          const y = y0 + (y1 - y0) * t;
          const th = thBase + Math.sin(t * 5.0 + swayPhase) * 0.10;
          const rHull = rocketRadiusAtY(y);
          const rOut = z.hanging
            ? rHull + (z.outOffset ?? 0.05) + Math.sin(t * Math.PI) * 0.12
            : rHull + 0.024 + (ivyRng() - 0.5) * 0.012;
          pts.push(new THREE.Vector3(Math.sin(th) * rOut, y, Math.cos(th) * rOut));

          if (!nearWindow(y, th)) {
            for (let c = 0; c < perStep; c++) {
              const jTh = th + (ivyRng() - 0.5) * 0.11;
              const jY = y + (ivyRng() - 0.5) * 0.09;
              const jR = rOut + 0.015 + ivyRng() * 0.038;
              outN.set(Math.sin(jTh), 0.12, Math.cos(jTh)).normalize();
              tmpQ.setFromUnitVectors(zAxis, outN);
              jitE.set((ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 1.1);
              jitQ.setFromEuler(jitE);
              tmpQ.multiply(jitQ);

              dummy.position.set(Math.sin(jTh) * jR, jY, Math.cos(jTh) * jR);
              dummy.quaternion.copy(tmpQ);
              const sc = (0.95 + ivyRng() * 0.58) * (1.0 - t * 0.18);
              dummy.scale.set(sc, sc * (0.95 + ivyRng() * 0.25), sc);
              dummy.updateMatrix();
              ivyMats.push(dummy.matrix.clone());
              // Restrained dark English-ivy forest-olive tones matching crop_rocket.png
              ivyCols.push(
                new THREE.Color().setHSL(
                  0.235 + ivyRng() * 0.042,
                  0.42 + ivyRng() * 0.14,
                  0.15 + (1 - t) * 0.08 + ivyRng() * 0.05
                )
              );
            }
          }
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        stemGeos.push(new THREE.TubeGeometry(curve, 14, 0.012, 4, false));
      }
    }

    if (stemGeos.length > 0) {
      const mergedStems = mergeGeometries(stemGeos, false);
      for (const g of stemGeos) g.dispose();
      if (mergedStems) {
        track(mergedStems);
        const stemMesh = new THREE.Mesh(mergedStems, stemMat);
        stemMesh.name = 'rocketIvyStems';
        group.add(stemMesh);
      }
    }

    const ivyInst = new THREE.InstancedMesh(ivySprigGeo, ivyLeafMat, ivyMats.length);
    ivyInst.name = 'rocketIvySculptedLeaves';
    ivyInst.castShadow = false;
    ivyInst.receiveShadow = true;
    for (let i = 0; i < ivyMats.length; i++) {
      ivyInst.setMatrixAt(i, ivyMats[i]);
      ivyInst.setColorAt(i, ivyCols[i]);
    }
    ivyInst.instanceMatrix.needsUpdate = true;
    if (ivyInst.instanceColor) ivyInst.instanceColor.needsUpdate = true;
    group.add(ivyInst);
  }

  // =========================================================================
  // 9. WARM MODERN GARDEN PATH BOLLARD LIGHTS
  // =========================================================================
  const bollardLampMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffe4aa,
      emissive: new THREE.Color(0xffb44a),
      emissiveIntensity: 2.2,
      roughness: 0.22,
    })
  );
  const bollardBodyMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x453528,
      roughness: 0.72,
      metalness: 0.35,
    })
  );
  const bollardSpots: Array<[number, number]> = [
    [4.65, 2.38],
    [5.35, 3.68],
    [7.25, 4.92],
    [-0.52, 2.15],
  ];
  const bollardLights: THREE.PointLight[] = [];
  const bollardGroup = new THREE.Group();
  bollardGroup.name = 'modernPathBollards';
  for (let i = 0; i < bollardSpots.length; i++) {
    const [bx, bz] = bollardSpots[i];
    const by = getTerrainHeight(bx, bz);
    const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.040, 0.046, 0.34, 8)), bollardBodyMat);
    post.position.set(bx, by + 0.14, bz);
    post.castShadow = true;
    bollardGroup.add(post);
    const glow = new THREE.Mesh(track(new THREE.CylinderGeometry(0.042, 0.042, 0.092, 8)), bollardLampMat);
    glow.position.set(bx, by + 0.33, bz);
    bollardGroup.add(glow);
    const cap = new THREE.Mesh(track(new THREE.CylinderGeometry(0.050, 0.050, 0.026, 8)), bollardBodyMat);
    cap.position.set(bx, by + 0.39, bz);
    bollardGroup.add(cap);
    if (i === 0 || i === 1) {
      const pt = new THREE.PointLight(0xffa642, 0.22, 2.2, 2.0);
      pt.position.set(bx, by + 0.42, bz);
      bollardGroup.add(pt);
      bollardLights.push(pt);
    }
  }
  scene.add(bollardGroup);
  mergeStaticRocketMeshes(bollardGroup, track);

  const chimneyTopWorld = new THREE.Vector3(stackX, stackTopY + 0.09, stackZ).applyMatrix4(
    group.matrixWorld
  );

  // Physically anchored night-only marine bulkhead sconce lights (placed right at the two glowing sconces,
  // with gentle intensity so they illuminate doors & steps warmly without blowing out the metal hull!)
  const midSconceR = rocketRadiusAtY(2.60) + 0.14;
  const midSconceLight = new THREE.PointLight(0xffa448, 0.0, 2.8, 1.8);
  midSconceLight.position.set(Math.sin(0.12) * midSconceR, 2.60, Math.cos(0.12) * midSconceR);
  group.add(midSconceLight);

  const lowSconceR = rocketRadiusAtY(1.18) + 0.14;
  const lowSconceLight = new THREE.PointLight(0xffa448, 0.0, 2.6, 1.8);
  lowSconceLight.position.set(Math.sin(0.16) * lowSconceR, 1.18, Math.cos(0.16) * lowSconceR);
  group.add(lowSconceLight);

  mergeStaticRocketMeshes(group, track);
  mergeStaticRocketMeshes(cragGroup, track);

  let nightAmt = 0;

  return {
    group,
    chimneyTopWorld,
    balconySeat,
    rocketRadiusAtY,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      windowGlowMat.emissiveIntensity = 1.12 + nightE * 2.8;
      bollardLampMat.emissiveIntensity = 2.2 + nightE * 3.8;
      midSconceLight.intensity = nightE * 0.62;
      lowSconceLight.intensity = nightE * 0.54;
      for (const bl of bollardLights) {
        bl.intensity = 0.22 + nightE * 2.4;
        bl.distance = 2.2 + nightE * 2.2;
      }
    },
    update: (time: number, _dt: number) => {
      const flicker = 1.0 + Math.sin(time * 2.4) * 0.025 + Math.cos(time * 4.1) * 0.012;
      midSconceLight.intensity = nightAmt * 0.62 * flicker;
      lowSconceLight.intensity = nightAmt * 0.54 * flicker;
    },
  };
}
