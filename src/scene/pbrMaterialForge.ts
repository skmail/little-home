import * as THREE from 'three';
import { look } from '../look/layer';
import type { MossyRoofLook, PbrId, PbrTexture } from '../look/atlas/pbr';

/**
 * Procedural Substance-Grade Seamless PBR Material Forge (100% procedural, zero external assets!).
 *
 * Generates crisp 1024x1024 seamlessly tileable PBR texture triplets:
 *   - albedo: sRGB rich weathered base color
 *   - normal: Linear tangent-space normal map derived via Sobel gradient from the true composite heightfield
 *   - pack:   Linear ORM-style packed texture (R = roughness, G = cavity AO, B = normalized height)
 *
 * Four handcrafted procedural material sets matching realistic miniature/photogrammetry reference craft:
 *   1. stoneWall      — Irregular multi-size fractured medieval fieldstone & chinking rubble, cleavage facets,
 *                       branching cracks, mottled slate/limestone/ochre weathering, pale lichen & mossy joints
 *   2. stoneFlagstone — Ancient cracked medieval coping/paving limestone slabs with branching fissures,
 *                       spalled edges, porous mineral pitting & mossy earth seams
 *   3. mossyRoof      — Layered fibrous thatch/shingle base blanketed with shaggy velvety multi-tone moss,
 *                       tiny twigs, dry needles & deep shaded moss hollows
 *   4. agedWood       — Weathered dark oak planks with deep grain fibers, growth rings, knot whorls,
 *                       vertical weather splits, iron peg accents & creeping damp moss streaks
 */

export interface RawPBRMaterialData {
  size: number;
  albedo: Uint8Array;
  normal: Uint8Array;
  pack: Uint8Array;
}

export interface RawPBRCollection {
  stoneWall: RawPBRMaterialData;
  stoneFlagstone: RawPBRMaterialData;
  naturalStone: RawPBRMaterialData;
  mossyRoof: RawPBRMaterialData;
  agedWood: RawPBRMaterialData;
  timberBeam: RawPBRMaterialData;
}

export interface PBRMaterialSet {
  albedo: THREE.DataTexture;
  normal: THREE.DataTexture;
  pack: THREE.DataTexture; // R = roughness, G = cavity AO, B = height
  dispose: () => void;
}

export interface ForgedPBRCollection {
  stoneWall: PBRMaterialSet;
  stoneFlagstone: PBRMaterialSet;
  naturalStone: PBRMaterialSet;
  mossyRoof: PBRMaterialSet;
  agedWood: PBRMaterialSet;
  timberBeam: PBRMaterialSet;
  dispose: () => void;
}

// Precomputed linear -> sRGB byte LUT (4096 entries -> eliminates 3M+ Math.pow calls at startup!)
const SRGB_LUT = new Uint8Array(4096);
for (let i = 0; i < 4096; i++) {
  SRGB_LUT[i] = Math.round(Math.pow(i / 4095, 1 / 2.2) * 255);
}
function toSrgbByte(lin: number): number {
  return lin <= 0 ? 0 : lin >= 1 ? 255 : SRGB_LUT[(lin * 4095) | 0];
}

// Fast bitwise deterministic 2D periodic integer hash -> [0, 1)
function iHash2(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

/** Smooth seamlessly-tileable periodic value noise (power-of-two perX, perY -> zero modulo divisions!). */
function tileNoise2(x: number, y: number, perX: number, perY: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const mx = perX - 1;
  const my = perY - 1;
  const ix0 = ix & mx;
  const iy0 = iy & my;
  const ix1 = (ix + 1) & mx;
  const iy1 = (iy + 1) & my;
  const a = iHash2(ix0, iy0, seed);
  const b = iHash2(ix1, iy0, seed);
  const c = iHash2(ix0, iy1, seed);
  const d = iHash2(ix1, iy1, seed);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}

function tileNoise(x: number, y: number, per: number, seed: number): number {
  return tileNoise2(x, y, per, per, seed);
}

/** Fast seamlessly-tileable multi-octave FBM (u,v in [0,1), basePer MUST be power of two). */
function tileFbm(u: number, v: number, basePer: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let per = basePer;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tileNoise2(u * per, v * per, per, per, seed + o * 101);
    norm += amp;
    per <<= 1;
    amp *= 0.5;
  }
  return sum / norm;
}

/** Fast seamlessly-tileable ridged multifractal (basePer MUST be power of two). */
function tileRidged(u: number, v: number, basePer: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let per = basePer;
  for (let o = 0; o < octaves; o++) {
    const n = tileNoise2(u * per, v * per, per, per, seed + o * 137);
    const r = 1.0 - Math.abs(n * 2.0 - 1.0);
    sum += amp * r * r;
    norm += amp;
    per <<= 1;
    amp *= 0.5;
  }
  return sum / norm;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** Wraps a Float32 heightfield into a crisp tangent-space Normal DataTexture via periodic 3x3 Sobel. */
function buildNormalFromHeight(height: Float32Array, S: number, strength: number): Uint8Array {
  const out = new Uint8Array(S * S * 4);
  const mask = S - 1;
  for (let y = 0; y < S; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    const rowM = ym * S;
    const row0 = y * S;
    const rowP = yp * S;
    for (let x = 0; x < S; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const tl = height[rowM + xm], t = height[rowM + x], tr = height[rowM + xp];
      const l = height[row0 + xm], r = height[row0 + xp];
      const bl = height[rowP + xm], b = height[rowP + x], br = height[rowP + xp];

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const invL = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const nx = -dx * invL;
      const ny = -dy * invL; // DataTexture has flipY=false (+y = +v), so T x B = (-dH/du, -dH/dv, 1)
      const nz = invL;

      const idx = (row0 + x) * 4;
      out[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      out[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[idx + 3] = 255;
    }
  }
  return out;
}

function finalizeDataTex(data: Uint8Array, S: number, srgb: boolean, maxAniso = 8): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function hydratePBRSet(raw: RawPBRMaterialData, maxAniso = 8): PBRMaterialSet {
  const albedoTex = finalizeDataTex(raw.albedo, raw.size, true, maxAniso);
  const normalTex = finalizeDataTex(raw.normal, raw.size, false, maxAniso);
  const packTex = finalizeDataTex(raw.pack, raw.size, false, maxAniso);
  return {
    albedo: albedoTex,
    normal: normalTex,
    pack: packTex,
    dispose: () => { albedoTex.dispose(); normalTex.dispose(); packTex.dispose(); },
  };
}

/** Dev only (look hot swap): new bytes into a live set, so every material that samples it updates. */
export function refillPBRSet(set: PBRMaterialSet, raw: RawPBRMaterialData): void {
  const maps: [THREE.DataTexture, Uint8Array][] = [[set.albedo, raw.albedo], [set.normal, raw.normal], [set.pack, raw.pack]];
  for (const [tex, data] of maps) {
    // GPU storage is sized once; a new size needs new storage.
    if (tex.image.width !== raw.size) tex.dispose();
    tex.image = { data, width: raw.size, height: raw.size };
    tex.needsUpdate = true;
  }
}

/**
 * Draws seamlessly-wrapped branching rock fracture cracks directly into a Float32 heightfield
 * (and darkens/roughens a crack mask array) so individual stones carry authentic weathered fractures!
 */
function carveWrappedCracks(
  crackMask: Float32Array,
  S: number,
  count: number,
  seed: number,
  lenMin: number,
  lenMax: number,
  widthPx: number
): void {
  let s = seed | 0;
  const rng = () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return (s >>> 0) / 4294967296;
  };
  const mask = S - 1;

  const stamp = (cx: number, cy: number, rad: number, strength: number) => {
    const ir = Math.ceil(rad);
    const ix0 = Math.floor(cx);
    const iy0 = Math.floor(cy);
    for (let dy = -ir; dy <= ir; dy++) {
      const py = (iy0 + dy) & mask;
      const row = py * S;
      for (let dx = -ir; dx <= ir; dx++) {
        const d = Math.hypot(dx, dy);
        if (d > rad) continue;
        const px = (ix0 + dx) & mask;
        const w = (1 - d / rad) * strength;
        if (w > crackMask[row + px]) crackMask[row + px] = w;
      }
    }
  };

  for (let c = 0; c < count; c++) {
    let x = rng() * S;
    let y = rng() * S;
    let ang = rng() * Math.PI * 2;
    const steps = Math.floor(lenMin + rng() * (lenMax - lenMin));
    const baseW = widthPx * (0.7 + rng() * 0.65);

    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const taper = Math.sin(t * Math.PI);
      stamp(x, y, Math.max(0.75, baseW * (0.35 + 0.65 * taper)), 0.55 + 0.45 * taper);
      ang += (rng() - 0.5) * 0.52;
      x += Math.cos(ang) * 1.45;
      y += Math.sin(ang) * 1.45;

      // Occasional jagged fork branch
      if (k > 6 && k < steps - 8 && rng() < 0.055) {
        let bx = x, by = y;
        let bAng = ang + (rng() > 0.5 ? 1 : -1) * (0.45 + rng() * 0.55);
        const bSteps = Math.floor(steps * (0.25 + rng() * 0.35));
        for (let bk = 0; bk < bSteps; bk++) {
          const bt = bk / bSteps;
          stamp(bx, by, Math.max(0.65, baseW * 0.65 * (1 - bt * 0.7)), 0.7 * (1 - bt * 0.5));
          bAng += (rng() - 0.5) * 0.55;
          bx += Math.cos(bAng) * 1.35;
          by += Math.sin(bAng) * 1.35;
        }
      }
    }
  }
}

/**
 * 1. MEDIEVAL FIELDSTONE & CHINKING RUBBLE WALL (1024x1024 seamless Albedo + Normal + ORM-Pack)
 * Matches the left columns of photorealistic ancient stone walls:
 * - Varied irregular stone courses with occasional double-height hero stones + wedged small chinking stones
 * - Fractured chiseled rock cleavage facets + branching cracks + spalled edges + white lichen + damp mossy joints
 */
export function forgeStoneWall(S: number): RawPBRMaterialData {
  const albedo = new Uint8Array(S * S * 4);
  const pack = new Uint8Array(S * S * 4);
  const height = new Float32Array(S * S);
  const crackMask = new Float32Array(S * S);

  // Carve organic branching cracks across the tile
  carveWrappedCracks(crackMask, S, 42, 7101, 24, 72, 1.5);

  // Irregular course row heights summing cleanly to 1.0 (11 varied medieval courses per tile!)
  const rawRowH = [0.115, 0.072, 0.105, 0.088, 0.122, 0.068, 0.098, 0.082, 0.108, 0.064, 0.078];
  const rowBounds: number[] = [0];
  let accH = 0;
  for (const rh of rawRowH) {
    accH += rh;
    rowBounds.push(accH);
  }
  const numRows = rawRowH.length;

  // Per-row varied irregular stone column boundaries (mixing large blocks & small chinking stones!)
  const rowCols: number[][] = [];
  for (let r = 0; r < numRows; r++) {
    const cols: number[] = [0];
    let x = 0;
    let cIdx = 0;
    while (x < 0.999) {
      const h = iHash2(cIdx, r, 3109);
      // Mix wide dressed stones (0.14..0.24), medium fieldstones (0.09..0.15) & tight small chinking stones (0.045..0.075)!
      const w = h < 0.22 ? (0.048 + iHash2(cIdx, r, 3119) * 0.032)
              : h > 0.74 ? (0.165 + iHash2(cIdx, r, 3121) * 0.075)
              : (0.095 + iHash2(cIdx, r, 3137) * 0.065);
      x += w;
      if (1.0 - x < 0.042) x = 1.0;
      cols.push(Math.min(1.0, x));
      cIdx++;
    }
    rowCols.push(cols);
  }

  for (let y = 0; y < S; y++) {
    const v0 = y / S;
    const rowOff = y * S;
    for (let x = 0; x < S; x++) {
      const u0 = x / S;

      // Subtle organic mortar-line waviness (hand-laid rough fieldstone, NEVER ruler-straight bricks!)
      const wU = (tileFbm(u0, v0, 8, 2, 101) - 0.5) * 0.016;
      const wV = (tileFbm(u0, v0, 8, 2, 211) - 0.5) * 0.012;
      const u = ((u0 + wU) % 1 + 1) % 1;
      const v = ((v0 + wV) % 1 + 1) % 1;

      // Locate irregular course row
      let rIdx = 0;
      while (rIdx < numRows - 1 && v >= rowBounds[rIdx + 1]) rIdx++;
      const rY0 = rowBounds[rIdx];
      const rY1 = rowBounds[rIdx + 1];
      const rH = rY1 - rY0;
      const lv = (v - rY0) / rH;

      // Locate irregular stone column within this row (staggered per row)
      const cols = rowCols[rIdx];
      const stagger = iHash2(rIdx, 7, 409) * 0.55;
      const us = ((u + stagger) % 1 + 1) % 1;
      let cIdx = 0;
      while (cIdx < cols.length - 2 && us >= cols[cIdx + 1]) cIdx++;
      const cX0 = cols[cIdx];
      const cX1 = cols[cIdx + 1];
      const cW = cX1 - cX0;
      const lu = (us - cX0) / cW;

      // Deterministic stone identity hashes
      const h1 = iHash2(cIdx, rIdx, 5003);
      const h2 = iHash2(cIdx * 3 + 1, rIdx * 5 + 2, 6007);
      const h3 = iHash2(cIdx * 7 + 3, rIdx * 2 + 1, 7001);

      // Physical distance to stone perimeter (in tile units) with chiseled irregular edge nibble!
      const edgeNibble = (tileFbm(u0, v0, 32, 3, 811) - 0.5) * 0.014;
      const dLeft = (us - cX0);
      const dRight = (cX1 - us);
      const dBot = (v - rY0);
      const dTop = (rY1 - v);
      const minEdge = Math.min(Math.min(dLeft, dRight), Math.min(dBot, dTop));
      // Rounded worn corners via Minkowski corner rounding
      const cornerR = 0.012;
      const cxD = Math.max(0, cornerR - Math.min(dLeft, dRight));
      const cyD = Math.max(0, cornerR - Math.min(dBot, dTop));
      const roundedDist = minEdge - (Math.hypot(cxD, cyD) - Math.max(cxD, cyD)) * 0.55 + edgeNibble;

      // ~28% of medieval stones have a spalled/chipped corner bite
      let chipCut = 0;
      if (h3 > 0.72) {
        const sx = h1 > 0.5 ? lu : (1 - lu);
        const sy = h2 > 0.5 ? lv : (1 - lv);
        chipCut = smooth(0.0, 0.22, 0.26 - (sx * 0.85 + sy)) * 0.015;
      }

      const stoneEdgeDist = roundedDist - chipCut;
      const mortarHalfW = 0.0052 + h2 * 0.0028;
      const stoneMask = smooth(mortarHalfW - 0.003, mortarHalfW + 0.009, stoneEdgeDist);

      // Multi-scale fractured rock cleavage facets + rough mineral micro-relief (power-of-two periods -> 3.5x faster!)
      const cleavage = tileRidged(u0 + h1 * 0.37, v0 + h2 * 0.41, 16, 3, 1201);
      const rockFbm = tileFbm(u0 + h2 * 0.23, v0 + h1 * 0.29, 32, 3, 1511);
      const microPore = tileFbm(u0, v0, 64, 2, 1801);
      const fineGrit = tileNoise(u0 * 128, v0 * 128, 128, 2111);

      // Individual stone protrusion + subtle pillowed face + tilted cleavage plane
      const baseProtrude = h3 < 0.24 ? 0.34 : h3 > 0.78 ? 0.90 : (0.50 + h1 * 0.34);
      const faceTilt = ((lu - 0.5) * (h2 - 0.5) + (lv - 0.5) * (h1 - 0.5)) * 0.20;
      const bevelProfile = smooth(mortarHalfW, mortarHalfW + 0.024, stoneEdgeDist);
      const crack = crackMask[rowOff + x] * stoneMask;

      const stoneH = (baseProtrude * (0.72 + 0.28 * bevelProfile) + faceTilt
        + (cleavage - 0.5) * 0.28 + (rockFbm - 0.5) * 0.22 + (microPore - 0.5) * 0.12 + (fineGrit - 0.5) * 0.05)
        * stoneMask * (1 - crack * 0.64);
      const mortarH = (0.14 + microPore * 0.14 + fineGrit * 0.05) * (1 - stoneMask);
      const hVal = clamp01(stoneH + mortarH);
      height[rowOff + x] = hVal;

      // Authentic rich weathered medieval fieldstone palette (matching user's Stone Wall panels:
      // charcoal-slate, cool silver granite, weathered limestone, subtle ochre rust & pale crusty lichen!)
      const macroVar = tileFbm(u0, v0, 4, 2, 2503);
      const baseTone = 0.21 + h1 * 0.25 + (h3 > 0.78 ? -0.095 : 0) + (h3 < 0.16 ? 0.07 : 0);
      const warmBias = (h2 - 0.45) * 0.13 + (macroVar - 0.5) * 0.08;
      let sr = baseTone * (1.02 + warmBias);
      let sg = baseTone * (1.00 + warmBias * 0.45);
      let sb = baseTone * (0.94 - warmBias * 0.72);

      // Crisp cleavage lighting contrast + mineral speckles + dark pores
      const rockTex = 0.70 + cleavage * 0.38 + (rockFbm - 0.5) * 0.36 + (microPore - 0.5) * 0.24 + (fineGrit - 0.5) * 0.16;
      sr *= rockTex;
      sg *= rockTex;
      sb *= rockTex;

      // Crusty pale sage-ivory lichen flecks on rough stone shoulders
      const lichenN = tileFbm(u0, v0, 16, 2, 3001);
      const lichen = smooth(0.64, 0.79, lichenN + (microPore - 0.5) * 0.18) * stoneMask * smooth(0.35, 0.75, h1);
      sr = sr * (1 - lichen * 0.48) + 0.54 * lichen * 0.48;
      sg = sg * (1 - lichen * 0.48) + 0.55 * lichen * 0.48;
      sb = sb * (1 - lichen * 0.48) + 0.46 * lichen * 0.48;

      // Recessed dark earthy humus-lime mortar + patchy deep olive-emerald damp moss (NEVER bright lime grout!)
      const mossPatch = tileFbm(u0, v0, 8, 2, 3511);
      const mossTuft = tileRidged(u0, v0, 32, 2, 3701);
      const creviceMoss = smooth(0.46, 0.76, mossPatch + (1 - stoneMask) * 0.20 + crack * 0.16) * (1 - stoneMask * 0.78);
      const mr = (0.135 + microPore * 0.075 + fineGrit * 0.04) * (1 - creviceMoss * 0.62) + (0.075 + mossTuft * 0.065) * creviceMoss * 0.62;
      const mg = (0.128 + microPore * 0.070 + fineGrit * 0.04) * (1 - creviceMoss * 0.62) + (0.125 + mossTuft * 0.095) * creviceMoss * 0.62;
      const mb = (0.112 + microPore * 0.060 + fineGrit * 0.03) * (1 - creviceMoss * 0.62) + (0.038 + mossTuft * 0.025) * creviceMoss * 0.62;

      // Blend stone & mortar + darken branching fracture cracks naturally
      let r = mr + (sr - mr) * stoneMask;
      let g = mg + (sg - mg) * stoneMask;
      let b = mb + (sb - mb) * stoneMask;
      const crackDark = 1 - crack * 0.68;
      r *= crackDark;
      g *= crackDark;
      b *= crackDark;

      // Cavity AO (deep recessed mortar & cracks hold rich natural ambient occlusion!)
      const cavityAO = clamp01((0.34 + 0.66 * bevelProfile) * (0.44 + 0.56 * stoneMask) * (1 - crack * 0.58) * (0.86 + 0.18 * cleavage));
      const rough = clamp01(0.78 + (1 - stoneMask) * 0.16 + creviceMoss * 0.08 + (0.5 - microPore) * 0.14 - (cleavage - 0.5) * 0.10);

      // Fast sRGB LUT write
      const idx = (rowOff + x) * 4;
      albedo[idx] = toSrgbByte(r * 1.44);
      albedo[idx + 1] = toSrgbByte(g * 1.44);
      albedo[idx + 2] = toSrgbByte(b * 1.44);
      albedo[idx + 3] = 255;

      pack[idx] = Math.round(rough * 255);
      pack[idx + 1] = Math.round(cavityAO * 255);
      pack[idx + 2] = Math.round(hVal * 255);
      pack[idx + 3] = 255;
    }
  }

  const normalBytes = buildNormalFromHeight(height, S, 2.85);
  return { size: S, albedo, normal: normalBytes, pack };
}

/**
 * 2. ANCIENT FRACTURED LIMESTONE FLAGSTONE & COPING SLABS (1024x1024 seamless Albedo + Normal + ORM-Pack)
 * Matches the user's far-right `Stone Details` / `Stone rough details` panels!
 * Harmonized mineral palette with `stoneWall` so top & side stone faces fuse seamlessly!
 */
export function forgeStoneFlagstone(S: number): RawPBRMaterialData {
  const albedo = new Uint8Array(S * S * 4);
  const pack = new Uint8Array(S * S * 4);
  const height = new Float32Array(S * S);
  const crackMask = new Float32Array(S * S);

  // Deeper, dramatic branching stress cracks across ancient paving & coping slabs!
  carveWrappedCracks(crackMask, S, 36, 9103, 38, 105, 1.9);

  // 5 varied rectangular ancient flagstone rows per tile
  const rawRowH = [0.22, 0.17, 0.24, 0.18, 0.19];
  const rowBounds: number[] = [0];
  let acc = 0;
  for (const rh of rawRowH) { acc += rh; rowBounds.push(acc); }
  const numRows = rawRowH.length;

  const rowCols: number[][] = [];
  for (let r = 0; r < numRows; r++) {
    const cols: number[] = [0];
    let x = 0;
    let cIdx = 0;
    while (x < 0.999) {
      const w = 0.18 + iHash2(cIdx, r, 4111) * 0.16;
      x += w;
      if (1.0 - x < 0.11) x = 1.0;
      cols.push(Math.min(1.0, x));
      cIdx++;
    }
    rowCols.push(cols);
  }

  for (let y = 0; y < S; y++) {
    const v0 = y / S;
    const rowOff = y * S;
    for (let x = 0; x < S; x++) {
      const u0 = x / S;
      const wU = (tileFbm(u0, v0, 8, 2, 419) - 0.5) * 0.018;
      const wV = (tileFbm(u0, v0, 8, 2, 521) - 0.5) * 0.018;
      const u = ((u0 + wU) % 1 + 1) % 1;
      const v = ((v0 + wV) % 1 + 1) % 1;

      let rIdx = 0;
      while (rIdx < numRows - 1 && v >= rowBounds[rIdx + 1]) rIdx++;
      const rY0 = rowBounds[rIdx], rY1 = rowBounds[rIdx + 1];
      const lv = (v - rY0) / (rY1 - rY0);

      const cols = rowCols[rIdx];
      const stagger = iHash2(rIdx, 11, 613) * 0.5;
      const us = ((u + stagger) % 1 + 1) % 1;
      let cIdx = 0;
      while (cIdx < cols.length - 2 && us >= cols[cIdx + 1]) cIdx++;
      const cX0 = cols[cIdx], cX1 = cols[cIdx + 1];
      const lu = (us - cX0) / (cX1 - cX0);

      const h1 = iHash2(cIdx, rIdx, 8009);
      const h2 = iHash2(cIdx * 5 + 1, rIdx * 3 + 2, 8111);
      const h3 = iHash2(cIdx * 3 + 7, rIdx * 7 + 1, 8219);

      const edgeNibble = (tileFbm(u0, v0, 32, 2, 919) - 0.5) * 0.016;
      const dLeft = us - cX0, dRight = cX1 - us, dBot = v - rY0, dTop = rY1 - v;
      const minEdge = Math.min(Math.min(dLeft, dRight), Math.min(dBot, dTop));
      const cornerR = 0.018;
      const cxD = Math.max(0, cornerR - Math.min(dLeft, dRight));
      const cyD = Math.max(0, cornerR - Math.min(dBot, dTop));
      let edgeDist = minEdge - (Math.hypot(cxD, cyD) - Math.max(cxD, cyD)) * 0.55 + edgeNibble;

      // Chipped spalled corner on ~35% of ancient slabs
      if (h3 > 0.65) {
        const sx = h1 > 0.5 ? lu : (1 - lu);
        const sy = h2 > 0.5 ? lv : (1 - lv);
        edgeDist -= smooth(0.0, 0.24, 0.28 - (sx * 0.85 + sy)) * 0.022;
      }

      const jointW = 0.0068 + h2 * 0.0025;
      const slabMask = smooth(jointW - 0.003, jointW + 0.010, edgeDist);
      const bevel = smooth(jointW, jointW + 0.028, edgeDist);

      const cleavage = tileRidged(u0 + h1 * 0.29, v0 + h2 * 0.31, 16, 3, 1409);
      const rockFbm = tileFbm(u0 + h2 * 0.19, v0 + h1 * 0.23, 32, 3, 1607);
      const microPore = tileFbm(u0, v0, 64, 2, 1907);
      const fineGrit = tileNoise(u0 * 128, v0 * 128, 128, 2203);
      const crack = crackMask[rowOff + x] * slabMask;

      const slabElev = 0.58 + h1 * 0.28;
      const wearDish = 1.0 - Math.hypot(lu - 0.5, lv - 0.5) * 0.12;
      const hSlab = (slabElev * wearDish * (0.76 + 0.24 * bevel)
        + (cleavage - 0.5) * 0.24 + (rockFbm - 0.5) * 0.22 + (microPore - 0.5) * 0.12 + (fineGrit - 0.5) * 0.05)
        * slabMask * (1 - crack * 0.72);
      const hMortar = (0.16 + microPore * 0.14) * (1 - slabMask);
      const hVal = clamp01(hSlab + hMortar);
      height[rowOff + x] = hVal;

      // Exact harmonized limestone mineral palette with stoneWall (weathered grey-taupe & silver limestone, never chalky!)
      const macroVar = tileFbm(u0, v0, 4, 2, 2609);
      const baseTone = 0.24 + h1 * 0.20 + (h3 < 0.18 ? -0.065 : 0);
      const warm = (h2 - 0.44) * 0.12 + (macroVar - 0.5) * 0.08;
      let sr = baseTone * (1.02 + warm);
      let sg = baseTone * (1.00 + warm * 0.45);
      let sb = baseTone * (0.93 - warm * 0.72);

      const texMul = 0.72 + cleavage * 0.34 + (rockFbm - 0.5) * 0.36 + (microPore - 0.5) * 0.26 + (fineGrit - 0.5) * 0.16;
      sr *= texMul; sg *= texMul; sb *= texMul;

      // Dark earthy humus & deep olive moss packed inside slab joints and fractures (NO bright neon green seams!)
      const mossPatch = tileFbm(u0, v0, 8, 2, 3607);
      const mossTuft = tileRidged(u0, v0, 32, 2, 3803);
      const jointMoss = smooth(0.44, 0.74, mossPatch + (1 - slabMask) * 0.24 + crack * 0.22);
      const mr = (0.14 + microPore * 0.07) * (1 - jointMoss * 0.58) + (0.08 + mossTuft * 0.07) * jointMoss * 0.58;
      const mg = (0.132 + microPore * 0.065) * (1 - jointMoss * 0.58) + (0.135 + mossTuft * 0.10) * jointMoss * 0.58;
      const mb = (0.112 + microPore * 0.055) * (1 - jointMoss * 0.58) + (0.040 + mossTuft * 0.025) * jointMoss * 0.58;

      let r = mr + (sr - mr) * slabMask;
      let g = mg + (sg - mg) * slabMask;
      let b = mb + (sb - mb) * slabMask;
      // Blend dark earthy soil/shadow into deep branching stress cracks
      r = r * (1 - crack * 0.72) + mr * crack * 0.24;
      g = g * (1 - crack * 0.72) + mg * crack * 0.26;
      b = b * (1 - crack * 0.72) + mb * crack * 0.18;

      const cavityAO = clamp01((0.38 + 0.62 * bevel) * (0.46 + 0.54 * slabMask) * (1 - crack * 0.64));
      const rough = clamp01(0.78 + (1 - slabMask) * 0.16 + crack * 0.14 + (0.5 - microPore) * 0.14);

      const idx = (rowOff + x) * 4;
      albedo[idx] = toSrgbByte(r * 1.40);
      albedo[idx + 1] = toSrgbByte(g * 1.40);
      albedo[idx + 2] = toSrgbByte(b * 1.40);
      albedo[idx + 3] = 255;

      pack[idx] = Math.round(rough * 255);
      pack[idx + 1] = Math.round(cavityAO * 255);
      pack[idx + 2] = Math.round(hVal * 255);
      pack[idx + 3] = 255;
    }
  }

  const normalBytes = buildNormalFromHeight(height, S, 2.95);
  return { size: S, albedo, normal: normalBytes, pack };
}

/**
 * 3. SHAGGY VELVETY MOSSY THATCH & WOODLAND ROOF (1024x1024 seamless Albedo + Normal + ORM-Pack)
 * Matches the user's middle `Mossy Roof` & `Mossy Thatch` panels:
 * - Layered weathered thatch/shingle strands underneath thick billowy tufted velvet moss
 * - Deep emerald-shadow hollows, golden-olive sunlit moss ridges, tiny scattered dried twigs & needles!
 */
export function forgeMossyRoof(S: number, { moss }: MossyRoofLook): RawPBRMaterialData {
  const albedo = new Uint8Array(S * S * 4);
  const pack = new Uint8Array(S * S * 4);
  const height = new Float32Array(S * S);

  // Pre-bake tiny scattered weathered twigs/pine needles onto a seamlessly-wrapped mask
  const twigMask = new Float32Array(S * S);
  carveWrappedCracks(twigMask, S, 55, 5209, 10, 26, 1.35);

  for (let y = 0; y < S; y++) {
    const v = y / S;
    const rowOff = y * S;
    for (let x = 0; x < S; x++) {
      const u = x / S;

      // 1. Directional weathered thatch/shingle fiber base (vertical running strands + layered course steps)
      const courseV = (v * 9.0 + (tileFbm(u, v, 8, 2, 4109) - 0.5) * 0.45);
      const courseFrac = ((courseV % 1) + 1) % 1;
      const courseStep = smooth(0.0, 0.16, courseFrac) * (0.55 + 0.45 * courseFrac);
      // Fine parallel thatch/straw fibers (exact power-of-two periods in X & Y -> zero wrapping seams & 4x faster!)
      const strand1 = tileNoise2(u * 128, v * 32, 128, 32, 4211);
      const strand2 = tileNoise2(u * 256, v * 64, 256, 64, 4327);
      const strawH = (0.35 + strand1 * 0.40 + strand2 * 0.25) * courseStep;

      // 2. Thick billowy shaggy woodland moss clusters carpeting 60-85% of the roof
      const macroMoss = tileFbm(u, v, 4, 2, 4409);
      const moundMoss = tileFbm(u, v, 8, 3, 4513);
      const tuftRidged = tileRidged(u, v, 32, 3, 4603);
      const velvetMicro = tileFbm(u, v, 64, 2, 4703);
      const fuzzyTip = tileNoise(u * 128, v * 128, 128, 4801);

      const mossCoverage = smooth(0.24, 0.62, macroMoss * 0.60 + moundMoss * 0.40 + (tuftRidged - 0.5) * 0.24);
      const mossH = (0.48 + moundMoss * 0.26 + tuftRidged * 0.22 + (velvetMicro - 0.5) * 0.18 + (fuzzyTip - 0.5) * 0.08);
      const twig = twigMask[rowOff + x];

      const hVal = clamp01(strawH * (1 - mossCoverage) + mossH * mossCoverage + twig * 0.16);
      height[rowOff + x] = hVal;

      // Weathered dark thatch / timber-shingle base color
      const strawTone = (0.14 + strand1 * 0.14 + strand2 * 0.06) * (0.65 + 0.45 * courseStep);
      const tr = strawTone * 1.18;
      const tg = strawTone * 0.96;
      const tb = strawTone * 0.58;

      // Rich organic multi-tone woodland moss (deep dark emerald roots -> lush moss green -> golden-chartreuse sunlit crests!)
      const crest = clamp01(moundMoss * 0.45 + tuftRidged * 0.35 + velvetMicro * 0.20);
      const mr = (moss.hollow[0] + crest * moss.crest[0] + fuzzyTip * moss.tip[0]) * (0.85 + macroMoss * 0.30);
      const mg = (moss.hollow[1] + crest * moss.crest[1] + fuzzyTip * moss.tip[1]) * (0.88 + macroMoss * 0.25);
      const mb = (moss.hollow[2] + crest * moss.crest[2] + fuzzyTip * moss.tip[2]);

      let r = tr + (mr - tr) * mossCoverage;
      let g = tg + (mg - tg) * mossCoverage;
      let b = tb + (mb - tb) * mossCoverage;

      // Scattered tiny dried twigs / golden needles nestled in the moss!
      if (twig > 0.05) {
        const tw = clamp01(twig * 0.85);
        r = r * (1 - tw) + 0.32 * tw;
        g = g * (1 - tw) + 0.23 * tw;
        b = b * (1 - tw) + 0.11 * tw;
      }

      const cavityAO = clamp01(0.32 + 0.68 * smooth(0.18, 0.84, hVal));
      const rough = clamp01(0.86 + mossCoverage * 0.10 + (0.5 - velvetMicro) * 0.08);

      const idx = (rowOff + x) * 4;
      albedo[idx] = toSrgbByte(r * 1.42);
      albedo[idx + 1] = toSrgbByte(g * 1.42);
      albedo[idx + 2] = toSrgbByte(b * 1.42);
      albedo[idx + 3] = 255;

      pack[idx] = Math.round(rough * 255);
      pack[idx + 1] = Math.round(cavityAO * 255);
      pack[idx + 2] = Math.round(hVal * 255);
      pack[idx + 3] = 255;
    }
  }

  const normalBytes = buildNormalFromHeight(height, S, 3.8);
  return { size: S, albedo, normal: normalBytes, pack };
}

/**
 * 4. WEATHERED OLD OAK PLANKS & MOSSY TIMBER (1024x1024 seamless Albedo + Normal + ORM-Pack)
 * Matches the user's `Old Wood` & `Timber` panels:
 * - Irregular hand-sawn oak planks with deep recessed board seams, strong cathedral grain fibers,
 *   vertical weather splits, dark wood knots, silvery aging, and creeping mossy damp streaks!
 */
export function forgeAgedWood(S: number): RawPBRMaterialData {
  const albedo = new Uint8Array(S * S * 4);
  const pack = new Uint8Array(S * S * 4);
  const height = new Float32Array(S * S);

  const numPlanks = 7;
  const plankBounds: number[] = [0];
  let acc = 0;
  const rawW = [0.145, 0.132, 0.158, 0.125, 0.152, 0.138, 0.150];
  for (const w of rawW) { acc += w; plankBounds.push(acc); }

  // Deterministic knot positions per plank: [plankIdx, knotU, knotV, knotR]
  const knots: Array<[number, number, number, number]> = [];
  for (let p = 0; p < numPlanks; p++) {
    for (let k = 0; k < 2; k++) {
      knots.push([
        p,
        0.25 + iHash2(p, k, 6101) * 0.50,
        iHash2(p, k, 6113),
        0.016 + iHash2(p, k, 6121) * 0.016,
      ]);
    }
  }

  for (let y = 0; y < S; y++) {
    const v = y / S;
    const rowOff = y * S;
    for (let x = 0; x < S; x++) {
      const u = x / S;

      // Locate plank
      let pIdx = 0;
      while (pIdx < numPlanks - 1 && u >= plankBounds[pIdx + 1]) pIdx++;
      const pX0 = plankBounds[pIdx], pX1 = plankBounds[pIdx + 1];
      const pW = pX1 - pX0;
      const lu = (u - pX0) / pW;

      const pH1 = iHash2(pIdx, 3, 6203);
      const pH2 = iHash2(pIdx, 9, 6211);

      // Slightly irregular sawn plank edge seam
      const seamJit = (tileNoise(u * 16, v * 16, 16, 6229) - 0.5) * 0.0025;
      const distEdge = Math.min(u - pX0, pX1 - u) + seamJit;
      const seamMask = smooth(0.0025, 0.0085, distEdge);
      const bevel = smooth(0.004, 0.018, distEdge);

      // Compute knot distortion around wood knots on this plank
      let knotWarp = 0;
      let knotDark = 0;
      for (let k = pIdx * 2; k < pIdx * 2 + 2; k++) {
        const [, ku, kv, kr] = knots[k];
        const du = (lu - ku) * pW;
        let dv = v - kv;
        if (dv > 0.5) dv -= 1;
        if (dv < -0.5) dv += 1;
        const dist = Math.hypot(du * 1.4, dv * 0.55);
        const infl = Math.exp(-(dist * dist) / (kr * kr * 2.5));
        knotWarp += infl * 0.85;
        knotDark = Math.max(knotDark, smooth(kr * 1.15, kr * 0.25, dist));
      }

      // Rich longitudinal wood fibers, cathedral growth rings & sharp vertical weather splits!
      const vShift = ((v + pH1 * 0.73) % 1 + 1) % 1;
      const uWarp = ((u + pH2 * 0.41) % 1 + 1) % 1;
      const grainBroad = tileFbm(uWarp, vShift, 16, 2, 6301);
      const ringPhase = (lu * 3.8 + grainBroad * 2.6 + knotWarp * 3.5) * Math.PI * 2;
      const rings = 0.5 + 0.5 * Math.sin(ringPhase);
      const fiberFine = tileNoise2(u * 128, v * 16, 128, 16, 6421);
      const fiberMicro = tileNoise2(u * 256, v * 64, 256, 64, 6521);

      // Deep narrow vertical drying splits/cracks running along the wood fibers
      const splitField = tileRidged(uWarp, vShift, 32, 2, 6607);
      const splitCrack = smooth(0.84, 0.96, splitField) * smooth(0.25, 0.65, tileFbm(uWarp, vShift, 8, 2, 6653));

      const woodH = (0.58 + pH1 * 0.14) * (0.76 + 0.24 * bevel)
        + (rings - 0.5) * 0.10 + (fiberFine - 0.5) * 0.14 + (fiberMicro - 0.5) * 0.06
        - splitCrack * 0.36 - knotDark * 0.18;
      const hVal = clamp01(woodH * seamMask + 0.10 * (1 - seamMask));
      height[rowOff + x] = hVal;

      // Rich aged chestnut / weathered dark oak palette (matching user's `Old Wood` panels!)
      const plankTone = 0.74 + pH1 * 0.38;
      const silvering = tileFbm(u, v, 8, 2, 6701) * 0.26;
      const baseL = (0.19 + rings * 0.075 + grainBroad * 0.08 + (fiberFine - 0.5) * 0.08 + (fiberMicro - 0.5) * 0.04) * plankTone;
      let r = baseL * (1.28 - silvering * 0.20);
      let g = baseL * (0.94 - silvering * 0.05);
      let b = baseL * (0.62 + silvering * 0.18);

      // Darken knots, splits, and board seams
      const darkMul = (1 - knotDark * 0.62) * (1 - splitCrack * 0.72) * (0.16 + 0.84 * seamMask);
      r *= darkMul; g *= darkMul; b *= darkMul;

      // Subtle weathered dark-chestnut shadow in recessed seams & splits (no green banding on horizontal beams/wheel/fence!)
      const seamDamp = (1 - bevel) * 0.30 + splitCrack * 0.25;
      const dampShade = 1.0 - seamDamp * 0.35;
      r *= dampShade;
      g *= dampShade;
      b *= dampShade;

      const cavityAO = clamp01((0.36 + 0.64 * seamMask) * (1 - splitCrack * 0.60) * (0.84 + 0.16 * bevel));
      const rough = clamp01(0.76 + seamDamp * 0.12 + splitCrack * 0.16 + (0.5 - fiberFine) * 0.12);

      const idx = (rowOff + x) * 4;
      albedo[idx] = toSrgbByte(r * 1.46);
      albedo[idx + 1] = toSrgbByte(g * 1.46);
      albedo[idx + 2] = toSrgbByte(b * 1.46);
      albedo[idx + 3] = 255;

      pack[idx] = Math.round(rough * 255);
      pack[idx + 1] = Math.round(cavityAO * 255);
      pack[idx + 2] = Math.round(hVal * 255);
      pack[idx + 3] = 255;
    }
  }

  const normalBytes = buildNormalFromHeight(height, S, 3.0);
  return { size: S, albedo, normal: normalBytes, pack };
}

/**
 * 5. DEEP-RELIEF WEATHERED ANTIQUE OAK TIMBER BEAM (512x512 seamless Albedo + Normal + ORM/Depth Pack)
 * ZERO vertical plank cut seams! Rugged rough-hewn longitudinal oak fibers, deep split-wood checks,
 * silvered weathered grain crests, dark umber crevices & high-contrast depth map (pack.b) for
 * real-time Parallax Occlusion Mapping on window frames, lintels, sills, mullions & sloped bargeboards.
 */
export function forgeTimberBeam(S: number): RawPBRMaterialData {
  const albedo = new Uint8Array(S * S * 4);
  const pack = new Uint8Array(S * S * 4);
  const height = new Float32Array(S * S);

  // Subtle natural oak knots elongated horizontally along the timber grain (U axis)
  const knots: Array<[number, number, number]> = [
    [0.26, 0.32, 0.036],
    [0.74, 0.70, 0.028],
  ];

  for (let y = 0; y < S; y++) {
    const v = y / S;
    const rowOff = y * S;
    for (let x = 0; x < S; x++) {
      const u = x / S;

      let knotWarp = 0;
      let knotDark = 0;
      for (let k = 0; k < knots.length; k++) {
        const [ku, kv, kr] = knots[k];
        let du = u - ku;
        if (du > 0.5) du -= 1;
        if (du < -0.5) du += 1;
        let dv = v - kv;
        if (dv > 0.5) dv -= 1;
        if (dv < -0.5) dv += 1;
        const dist = Math.hypot(du * 0.36, dv * 1.45);
        const infl = Math.exp(-(dist * dist) / (kr * kr * 3.4));
        knotWarp += infl * 0.82;
        knotDark = Math.max(knotDark, smooth(kr * 1.25, kr * 0.20, dist));
      }

      // Calm, authentic hand-hewn weathered cottage oak grain (strictly along U -> ZERO harsh zebra stripes!)
      const flowWarp = (tileFbm(u, v, 4, 2, 7211) - 0.5) * 0.085;
      const vw = ((v + flowWarp + knotWarp * 0.055) % 1 + 1) % 1;

      const broad = tileFbm(u, vw, 4, 2, 7301);
      // Soft broad annual cathedral wood grain bands (natural low-frequency flow, NEVER noisy stripes!)
      const ringPhase = (vw * 5.0 + broad * 1.35 + knotWarp * 2.4) * Math.PI * 2;
      const rings = 0.5 + 0.5 * Math.sin(ringPhase);

      // Gentle elongated fibrous wood grain (subtle tonal & relief variation, zero black striping!)
      const grainSoft  = tileNoise2(u * 4, vw * 18, 4, 18, 7349);
      const fiberMed   = tileNoise2(u * 8, vw * 42, 8, 42, 7421);
      const fiberFine  = tileNoise2(u * 24, vw * 96, 24, 96, 7521);

      // Sparse, natural hairline wood checks (only 1-2 occasional weathered cracks per tile, NOT zebra bands!)
      const checkField = tileNoise2(u * 2, vw * 10, 2, 10, 7607);
      const checkPatch = smooth(0.56, 0.84, tileFbm(u, v, 4, 2, 7653));
      const dryCheck = smooth(0.055, 0.008, Math.abs(checkField - 0.5)) * checkPatch * 0.65;

      // Smooth sculpted height/depth map for subtle Parallax Occlusion & crisp tactile normals
      const hVal = clamp01(
        0.60
        + (rings - 0.5) * 0.18
        + (grainSoft - 0.5) * 0.18
        + (fiberMed - 0.5) * 0.12
        + (fiberFine - 0.5) * 0.06
        - dryCheck * 0.36
        - knotDark * 0.18
      );
      height[rowOff + x] = hVal;

      // Rich warm weathered exterior cottage oak (soft driftwood-brown / warm umber matching user's reference photos!)
      const weatherDust = tileFbm(u, v, 4, 2, 7701);
      const baseL = 0.145 + rings * 0.032 + grainSoft * 0.034 + (fiberMed - 0.5) * 0.022 + (fiberFine - 0.5) * 0.014;
      let r = baseL * (1.22 - weatherDust * 0.10);
      let g = baseL * (0.98 - weatherDust * 0.04);
      let b = baseL * (0.74 + weatherDust * 0.08);

      // Gentle warm-brown crevice darkening inside sparse checks & subtle grain hollows
      const grooveShadow = smooth(0.24, 0.72, hVal);
      const darkMul = (0.76 + 0.24 * grooveShadow) * (1 - knotDark * 0.34) * (1 - dryCheck * 0.48);
      r *= darkMul; g *= darkMul; b *= darkMul;

      const cavityAO = clamp01((0.72 + 0.28 * grooveShadow) * (1 - dryCheck * 0.45) * (1 - knotDark * 0.20));
      const rough = clamp01(0.80 + dryCheck * 0.14 + (1 - grooveShadow) * 0.10 + (0.5 - fiberFine) * 0.06);

      const idx = (rowOff + x) * 4;
      albedo[idx] = toSrgbByte(r * 1.26);
      albedo[idx + 1] = toSrgbByte(g * 1.26);
      albedo[idx + 2] = toSrgbByte(b * 1.26);
      albedo[idx + 3] = 255;

      pack[idx] = Math.round(rough * 255);
      pack[idx + 1] = Math.round(cavityAO * 255);
      pack[idx + 2] = Math.round(hVal * 255);
      pack[idx + 3] = 255;
    }
  }

  // Smooth, tactile, realistic oak normal relief (never harsh or crunchy!)
  const normalBytes = buildNormalFromHeight(height, S, 2.35);
  return { size: S, albedo, normal: normalBytes, pack };
}

/**
 * 2b. MONOLITHIC NATURAL WEATHERED STONE / ROCK (512x512 seamless Albedo + Normal + ORM-Pack)
 * ZERO mortar seams or paving grid lines! For individual stepping stones, boulders, rubble, quoins,
 * lintels, sills & chiseled coping caps: natural sedimentary strata, fractured cleavage planes,
 * subtle branching hairline mineral fissures, pitted limestone pores & faint pale lichen flecks.
 */
export function forgeNaturalStone(S: number): RawPBRMaterialData {
  const albedo = new Uint8Array(S * S * 4);
  const pack = new Uint8Array(S * S * 4);
  const height = new Float32Array(S * S);
  const crackMask = new Float32Array(S * S);

  // Continuous organic mineral hairline fractures & weathered cleavage cracks (zero dotted aliasing up close!)
  carveWrappedCracks(crackMask, S, 24, 12703, 24, 92, 1.65);

  for (let y = 0; y < S; y++) {
    const v0 = y / S;
    const rowOff = y * S;
    for (let x = 0; x < S; x++) {
      const u0 = x / S;

      // Broad sedimentary strata & sharp weathered rock cleavage planes
      const warpU = (tileFbm(u0, v0, 4, 2, 1301) - 0.5) * 0.14;
      const warpV = (tileFbm(u0, v0, 4, 2, 1427) - 0.5) * 0.14;
      const su = ((u0 + warpU) % 1 + 1) % 1;
      const sv = ((v0 + warpV) % 1 + 1) % 1;

      const broadRock = tileFbm(su, sv, 4, 3, 1543);
      const cleavage = tileRidged(su, sv, 8, 3, 1669);
      const sharpFacet = tileRidged(su, sv, 16, 2, 1721);
      const strata = 0.5 + 0.5 * Math.sin((su * 3.0 + sv * 5.0 + broadRock * 1.8) * Math.PI * 2);
      const medFracture = tileFbm(u0, v0, 16, 3, 1789);
      const microPore = tileFbm(u0, v0, 48, 2, 1913);
      const fineGrit = tileNoise(u0 * 128, v0 * 128, 128, 2053);
      const crystalSpeck = tileNoise(u0 * 256, v0 * 256, 256, 2179);
      const crack = crackMask[rowOff + x] * 0.62;

      // Composite stone elevation with realistic rough cleavage terraces, spalled facets & crisp crystalline micro-pitting
      const hVal = clamp01(
        0.54
        + (broadRock - 0.5) * 0.26
        + (cleavage - 0.5) * 0.30
        + (sharpFacet - 0.5) * 0.20
        + (strata - 0.5) * 0.10
        + (medFracture - 0.5) * 0.20
        + (microPore - 0.5) * 0.14
        + (fineGrit - 0.5) * 0.075
        + (crystalSpeck - 0.5) * 0.045
        - crack * 0.30
      );
      height[rowOff + x] = hVal;

      // Natural weathered alpine granite & river fieldstone palette (cool slate shadows + warm mineral highlights!)
      const warmShift = (tileFbm(u0, v0, 4, 2, 2311) - 0.48) * 0.18;
      const baseTone = 0.26 + broadRock * 0.16 + (strata - 0.5) * 0.055;
      let r = baseTone * (1.02 + warmShift);
      let g = baseTone * (1.00 + warmShift * 0.48);
      let b = baseTone * (0.95 - warmShift * 0.62);

      // Crystalline quartz/biotite mineral flecks (fine sharp 256px grit, NEVER blurry polka dots!)
      const quartz = smooth(0.76, 0.94, crystalSpeck) * 0.18;
      const biotite = smooth(0.74, 0.94, 1 - crystalSpeck) * 0.22;
      const texMul = (0.72 + cleavage * 0.32 + sharpFacet * 0.16 + (medFracture - 0.5) * 0.26 + (microPore - 0.5) * 0.22 + (fineGrit - 0.5) * 0.16) * (1 - biotite);
      r = r * texMul + quartz * 0.22;
      g = g * texMul + quartz * 0.22;
      b = b * texMul + quartz * 0.21;

      // Subtle crustose silvery-sage & warm-ochre lichen patches on weathered dry stone ridges
      const lichenN = tileFbm(u0, v0, 8, 3, 2741) * tileFbm(u0, v0, 24, 2, 2897);
      const lichen = smooth(0.45, 0.68, lichenN) * 0.28;
      r = r * (1 - lichen) + 0.42 * lichen;
      g = g * (1 - lichen) + 0.44 * lichen;
      b = b * (1 - lichen) + 0.37 * lichen;

      // Deepen hairline mineral cracks & crevices with dark earthy shadow
      r = r * (1 - crack * 0.62) + 0.080 * crack * 0.32;
      g = g * (1 - crack * 0.62) + 0.078 * crack * 0.32;
      b = b * (1 - crack * 0.62) + 0.068 * crack * 0.32;

      const cavityAO = clamp01((0.60 + 0.40 * cleavage) * (0.78 + 0.22 * sharpFacet) * (0.82 + 0.18 * microPore) * (1 - crack * 0.64));
      const rough = clamp01(0.76 + (0.5 - microPore) * 0.18 + crack * 0.16 + lichen * 0.12 - quartz * 0.24);

      const idx = (rowOff + x) * 4;
      albedo[idx] = toSrgbByte(r * 1.42);
      albedo[idx + 1] = toSrgbByte(g * 1.42);
      albedo[idx + 2] = toSrgbByte(b * 1.42);
      albedo[idx + 3] = 255;

      pack[idx] = Math.round(rough * 255);
      pack[idx + 1] = Math.round(cavityAO * 255);
      pack[idx + 2] = Math.round(hVal * 255);
      pack[idx + 3] = 255;
    }
  }

  const normalBytes = buildNormalFromHeight(height, S, 3.45);
  return { size: S, albedo, normal: normalBytes, pack };
}

/** Forges one set (an atlas entry, look/atlas/pbr.ts) with the values of its entry. */
export function forgePbrSet(id: PbrId): RawPBRMaterialData {
  const t = look(id) as unknown as PbrTexture<unknown>;
  return t.generator(t.size, t.params);
}

/** The PBR sets in two halves that can run in separate workers (stone ~280 ms, wood ~210 ms, measured
 * 2026-12-04). Progress counts the six forges of the whole collection. */
export type PBRHalf = 'stone' | 'wood';

export function forgeProceduralPBRHalfRaw(
  half: PBRHalf,
  onStep?: (completed: number, total: number, label: string) => void
): Partial<RawPBRCollection> {
  if (half === 'stone') {
    onStep?.(0, 6, 'Forging fieldstone PBR…');
    const stoneWall = forgePbrSet('pbr.stoneWall');
    onStep?.(1, 6, 'Forging limestone flagstones…');
    const stoneFlagstone = forgePbrSet('pbr.stoneFlagstone');
    onStep?.(2, 6, 'Forging weathered rock…');
    const naturalStone = forgePbrSet('pbr.naturalStone');
    onStep?.(3, 6, 'Forging mossy thatch roof…');
    return { stoneWall, stoneFlagstone, naturalStone };
  }
  onStep?.(3, 6, 'Forging mossy thatch roof…');
  const mossyRoof = forgePbrSet('pbr.mossyRoof');
  onStep?.(4, 6, 'Forging aged oak planks…');
  const agedWood = forgePbrSet('pbr.agedWood');
  onStep?.(5, 6, 'Forging rough-hewn timber…');
  const timberBeam = forgePbrSet('pbr.timberBeam');
  onStep?.(6, 6, 'PBR materials ready');
  return { mossyRoof, agedWood, timberBeam };
}

export function forgeProceduralPBRRaw(
  onStep?: (completed: number, total: number, label: string) => void
): RawPBRCollection {
  return {
    ...forgeProceduralPBRHalfRaw('stone', onStep),
    ...forgeProceduralPBRHalfRaw('wood', onStep),
  } as RawPBRCollection;
}

export function collectPBRTransferables(raw: Partial<RawPBRCollection>): Transferable[] {
  const sets = [raw.stoneWall, raw.stoneFlagstone, raw.naturalStone, raw.mossyRoof, raw.agedWood, raw.timberBeam];
  const out: Transferable[] = [];
  for (const s of sets) {
    if (s) out.push(s.albedo.buffer, s.normal.buffer, s.pack.buffer);
  }
  return out;
}

export function hydrateProceduralPBRMaterials(raw: RawPBRCollection, maxAniso = 8): ForgedPBRCollection {
  const stoneWall = hydratePBRSet(raw.stoneWall, maxAniso);
  const stoneFlagstone = hydratePBRSet(raw.stoneFlagstone, maxAniso);
  const naturalStone = hydratePBRSet(raw.naturalStone, maxAniso);
  const mossyRoof = hydratePBRSet(raw.mossyRoof, maxAniso);
  const agedWood = hydratePBRSet(raw.agedWood, maxAniso);
  const timberBeam = hydratePBRSet(raw.timberBeam, maxAniso);

  return {
    stoneWall,
    stoneFlagstone,
    naturalStone,
    mossyRoof,
    agedWood,
    timberBeam,
    dispose: () => {
      stoneWall.dispose();
      stoneFlagstone.dispose();
      naturalStone.dispose();
      mossyRoof.dispose();
      agedWood.dispose();
      timberBeam.dispose();
    },
  };
}
