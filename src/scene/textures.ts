import * as THREE from 'three';
import { fbm2D, mulberry32, ridged2D } from './noise';
import {
  collectPBRTransferables,
  forgeProceduralPBRRaw,
  hydrateProceduralPBRMaterials,
  type ForgedPBRCollection,
  type RawPBRCollection,
} from './pbrMaterialForge';

export interface ProceduralTextureSet {
  pbr: ForgedPBRCollection;
  plateColor: THREE.Texture;
  stoneColor: THREE.Texture;
  stoneBump: THREE.Texture;
  castleStoneColor: THREE.Texture;
  castleStoneBump: THREE.Texture;
  roofColor: THREE.Texture;
  roofBump: THREE.Texture;
  woodColor: THREE.Texture;
  woodBump: THREE.Texture;
  beamWoodColor: THREE.Texture;
  beamWoodBump: THREE.Texture;
  limestoneBlockColor: THREE.Texture;
  limestoneBlockBump: THREE.Texture;
  soilColor: THREE.Texture;
  soilBump: THREE.Texture;
  terrainDetail: THREE.Texture;
  rockColor: THREE.Texture;
  rockBump: THREE.Texture;
  leafCluster: THREE.Texture;
  pineBough: THREE.Texture;
  spruceWhorl: THREE.Texture;
  fernFrond: THREE.Texture;
  smokeSprite: THREE.Texture;
  dispose: () => void;
}

export interface RawTextureData {
  width: number;
  height: number;
  data: Uint8Array;
  repeat: [number, number];
  srgb: boolean;
  clamp: boolean;
}

export interface RawProceduralTextureBundle {
  pbr: RawPBRCollection;
  plateColor: RawTextureData;
  stoneColor: RawTextureData;
  stoneBump: RawTextureData;
  castleStoneColor: RawTextureData;
  castleStoneBump: RawTextureData;
  roofColor: RawTextureData;
  roofBump: RawTextureData;
  woodColor: RawTextureData;
  woodBump: RawTextureData;
  beamWoodColor: RawTextureData;
  beamWoodBump: RawTextureData;
  limestoneBlockColor: RawTextureData;
  limestoneBlockBump: RawTextureData;
  soilColor: RawTextureData;
  soilBump: RawTextureData;
  terrainDetail: RawTextureData;
  rockColor: RawTextureData;
  rockBump: RawTextureData;
  leafCluster: RawTextureData;
  pineBough: RawTextureData;
  spruceWhorl: RawTextureData;
  fernFrond: RawTextureData;
  smokeSprite: RawTextureData;
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type AnyCtx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function makeCanvas(w: number, h: number): [AnyCanvas, AnyCtx2D] {
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d');
    if (ctx) return [c, ctx];
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

/**
 * Dilates RGB from opaque texels into adjacent transparent (alpha=0) texels so GPU mipmaps
 * and bilinear filtering never bleed black (0,0,0) fringes into alpha-cutout foliage edges.
 */
function bleedTransparentRGB(canvas: AnyCanvas, passes = 4): void {
  const ctx = canvas.getContext('2d') as AnyCtx2D | null;
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const alphaMask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) alphaMask[i] = d[i * 4 + 3] > 8 ? 1 : 0;

  const nextMask = new Uint8Array(alphaMask);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (alphaMask[idx]) continue;
        let r = 0, g = 0, b = 0, cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            const nIdx = ny * w + nx;
            if (alphaMask[nIdx]) {
              const o = nIdx * 4;
              r += d[o];
              g += d[o + 1];
              b += d[o + 2];
              cnt++;
            }
          }
        }
        if (cnt > 0) {
          const o = idx * 4;
          d[o] = Math.round(r / cnt);
          d[o + 1] = Math.round(g / cnt);
          d[o + 2] = Math.round(b / cnt);
          nextMask[idx] = 1;
        }
      }
    }
    alphaMask.set(nextMask);
  }
  ctx.putImageData(img, 0, 0);
}

function packCanvasRaw(
  canvas: AnyCanvas,
  { repeat = [1, 1], srgb = true, clamp = false }: { repeat?: [number, number]; srgb?: boolean; clamp?: boolean } = {}
): RawTextureData {
  const ctx = canvas.getContext('2d') as AnyCtx2D;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  return {
    width: canvas.width,
    height: canvas.height,
    data,
    repeat,
    srgb,
    clamp,
  };
}

function hydrateRawTexture(raw: RawTextureData, maxAniso = 8): THREE.DataTexture {
  const tex = new THREE.DataTexture(raw.data, raw.width, raw.height, THREE.RGBAFormat);
  // Match CanvasTexture orientation (flipY = true) identically across Chrome, Firefox, macOS & iPadOS Safari!
  tex.flipY = true;
  tex.wrapS = raw.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = raw.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(raw.repeat[0], raw.repeat[1]);
  tex.colorSpace = raw.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

export function generateProceduralTexturesRaw(
  onProgress?: (pct: number, label: string) => void
): RawProceduralTextureBundle {
  onProgress?.(0.02, 'Glazing stoneware plate…');

  // 1. Ceramic stoneware plate: off-white glaze with grey kiln smudges, fine veins and specks.
  // No shading is baked in; the light rig shades the rim.
  const [plateC, plateCtx] = makeCanvas(512, 512);
  {
    const img = plateCtx.createImageData(512, 512);
    for (let y = 0; y < 512; y++) {
      for (let x = 0; x < 512; x++) {
        const u = x / 512;
        const v = y / 512;
        const ang = u * Math.PI * 2;
        // Sample noise on a circle so the texture wraps without a seam at u = 0.
        const nx = Math.cos(ang) * 2.5;
        const ny = Math.sin(ang) * 2.5;

        const swirl = fbm2D(nx + v * 3.0, ny + v * 3.0, 4, 101);
        const smudge = Math.max(0, fbm2D(nx * 2.8 + 4, ny * 2.8 - 2 + v * 2.0, 3, 211) - 0.46) * 2.55;
        const vein = Math.pow(ridged2D(nx * 3.4 - 1, ny * 3.4 + v * 5.0, 3, 173), 7.5) * 0.65;
        const speck = fbm2D(nx * 18, ny * 18 + v * 16, 2, 307);
        const dot = speck > 0.72 ? (speck - 0.72) * 2.1 : 0;
        const wear = Math.min(1, smudge * 0.50 + vein * 0.55 + dot * 0.90);

        // Warm-taupe ceramic kiln glaze patina (matches handcrafted stoneware rim in reference!)
        const idx = (y * 512 + x) * 4;
        img.data[idx] = Math.max(0, Math.min(255, 236 - wear * 102 + (swirl - 0.5) * 18));
        img.data[idx + 1] = Math.max(0, Math.min(255, 236 - wear * 108 + (swirl - 0.5) * 16));
        img.data[idx + 2] = Math.max(0, Math.min(255, 237 - wear * 116 + (swirl - 0.5) * 15));
        img.data[idx + 3] = 255;
      }
    }
    plateCtx.putImageData(img, 0, 0);
  }
  const plateColor = packCanvasRaw(plateC, { srgb: true });
  onProgress?.(0.08, 'Carving fieldstone masonry…');

  // 2. Organic Hand-Laid Fieldstone & Medieval Rubble Masonry (proportional bevels, Voronoi-irregular stones, natural limestone palette — ZERO wedgy zebra artifacts!)
  function buildRubbleStone(seed: number, baseBright: number, warmShift: number, rows: number, mortarLuma = 84): [AnyCanvas, AnyCanvas] {
    const S = 512;
    const [c, ctx] = makeCanvas(S, S);
    const [bc, bctx] = makeCanvas(S, S);
    const img = ctx.createImageData(S, S);
    const bImg = bctx.createImageData(S, S);

    // Pre-generate seamless irregular coursed cobble/fieldstone grid (variable stone widths & heights!)
    const rng = mulberry32(seed);
    interface StoneRow { cuts: number[]; tones: number[]; warms: number[]; heights: number[]; mossFlags: number[]; yJitters: number[]; }
    const courseData: StoneRow[] = [];
    for (let r = 0; r < rows; r++) {
      const cuts: number[] = [0];
      const tones: number[] = [];
      const warms: number[] = [];
      const heights: number[] = [];
      const mossFlags: number[] = [];
      const yJitters: number[] = [];
      let x = 0;
      const startOff = rng() * 0.35;
      while (x < 0.90) {
        // Organic mix of squarish cobbles & slightly longer dressed stones (matches reference cottage & chimney rubble!)
        const w = (0.72 + rng() * 0.98) / rows * 1.18;
        x = Math.min(1.0, x + w);
        cuts.push(x);
        // Natural European limestone: bright warm cream-ivory mixed with medium gray-taupe & occasional dark ironstone!
        const isDarkAccent = rng() < 0.13;
        const tone = isDarkAccent ? (baseBright - 58 + rng() * 24) : (baseBright + (rng() - 0.36) * 54);
        tones.push(tone);
        warms.push((rng() - 0.38) * 18 + warmShift);
        heights.push(172 + (rng() - 0.45) * 60);
        mossFlags.push(rng() < 0.14 ? 0.45 + rng() * 0.45 : 0);
        yJitters.push((rng() - 0.5) * 0.14);
      }
      courseData.push({ cuts: cuts.map(v => (v + startOff) % 1), tones, warms, heights, mossFlags, yJitters });
    }

    const rowUnit = 1.0 / rows;

    for (let py = 0; py < S; py++) {
      const v0 = py / S;
      for (let px = 0; px < S; px++) {
        const u0 = px / S;
        // Subtle organic rock-edge perturbation proportional to stone size (never distorts into wedges!)
        const angU = u0 * Math.PI * 2;
        const angV = v0 * Math.PI * 2;
        const wx = Math.cos(angU) * 1.8, wy = Math.sin(angU) * 1.8;
        const wz = Math.cos(angV) * 1.8, ww = Math.sin(angV) * 1.8;
        const warpU = (fbm2D(wx * 3.0 + 4.1, wz * 3.0 + wy * 2.0, 3, seed + 11) - 0.5) * rowUnit * 0.18;
        const warpV = (fbm2D(wy * 3.0 - 2.3, ww * 3.0 + wx * 2.0, 3, seed + 23) - 0.5) * rowUnit * 0.20;

        const u = ((u0 + warpU) % 1 + 1) % 1;
        const v = ((v0 + warpV) % 1 + 1) % 1;

        const rowF = v * rows;
        const rowIdx = Math.floor(rowF) % rows;
        const rowLocal = rowF - Math.floor(rowF);
        const row = courseData[rowIdx];

        let bestIdx = 0;
        let distToJointU = 1.0;
        let spanU = 0.1;
        let relU = 0.5;
        const nStones = row.tones.length;
        for (let k = 0; k < nStones; k++) {
          const a = row.cuts[k];
          const b = row.cuts[(k + 1) % nStones];
          const span = ((b - a) % 1 + 1) % 1;
          const rel = ((u - a) % 1 + 1) % 1;
          if (rel <= span + 1e-6) {
            bestIdx = k;
            spanU = Math.max(0.01, span);
            relU = rel / spanU;
            distToJointU = Math.min(rel, span - rel);
            break;
          }
        }

        // Convert both horizontal & vertical edge distances into stone-height units (0..0.5)!
        const du = distToJointU / rowUnit;
        const dv = Math.min(rowLocal, 1.0 - rowLocal);
        // Smooth rounded-corner cobble SDF (eliminates razor-sharp wedgy corners!)
        const cornerR = 0.18;
        const qx = Math.max(0, cornerR - du);
        const qy = Math.max(0, cornerR - dv);
        const edgeDist = Math.min(du, dv) - Math.max(0, Math.hypot(qx, qy) - cornerR) * 0.55;

        // Crisp proportional mortar joint (8% of stone height) + smooth domed cobble bevel (18%)!
        const mortarW = 0.075;
        const bevelW = 0.19;
        const stoneMask = Math.max(0, Math.min(1, (edgeDist - mortarW) / bevelW));
        const bevel = stoneMask * stoneMask * (3 - 2 * stoneMask);
        const dome = Math.sin(Math.PI * Math.max(0, Math.min(1, relU))) * Math.sin(Math.PI * rowLocal);

        // Fine porous limestone grain & subtle weathering
        const micro = fbm2D(u0 * 44.0 + bestIdx * 3.1, v0 * 44.0 + rowIdx * 2.7, 3, seed + 71);
        const pit = ridged2D(u0 * 78.0, v0 * 78.0, 2, seed + 89);
        const chiselShade = (0.5 - rowLocal) * 16 + dome * 22 + (micro - 0.5) * 32 + (pit - 0.5) * 16;

        // Soft recessed sandy-gray lime mortar (authentic depth without harsh black zebra bars!)
        const mortarGrain = (pit - 0.5) * 16;
        const mR = mortarLuma + 6 + mortarGrain;
        const mG = mortarLuma + 4 + mortarGrain;
        const mB = mortarLuma - 3 + mortarGrain;

        const tone = row.tones[bestIdx];
        const warm = row.warms[bestIdx];
        const mossPatch = Math.max(0, fbm2D(u0 * 6.5 + 2.1, v0 * 6.5 - 1.3, 3, seed + 173) - 0.62) * 2.0 + row.mossFlags[bestIdx] * 0.18;
        const mossK = Math.min(0.45, mossPatch * 0.42);

        let sR = tone + warm + chiselShade;
        let sG = tone + warm * 0.55 + chiselShade;
        let sB = tone - warm * 0.45 + chiselShade * 0.92;

        // Subtle dusty olive lichen clinging to occasional weathered stones
        sR = sR * (1 - mossK * 0.42) + 74 * mossK * 0.42;
        sG = sG * (1 - mossK * 0.26) + 88 * mossK * 0.26;
        sB = sB * (1 - mossK * 0.54) + 38 * mossK * 0.54;

        const r = mR * (1 - bevel) + sR * bevel;
        const g = mG * (1 - bevel) + sG * bevel;
        const b = mB * (1 - bevel) + sB * bevel;

        const idx = (py * S + px) * 4;
        img.data[idx] = Math.max(18, Math.min(248, r));
        img.data[idx + 1] = Math.max(18, Math.min(246, g));
        img.data[idx + 2] = Math.max(16, Math.min(238, b));
        img.data[idx + 3] = 255;

        const hVal = 22 + bevel * (row.heights[bestIdx] + dome * 42 + (micro - 0.5) * 44 + (pit - 0.5) * 24);
        const bh = Math.max(0, Math.min(255, hVal));
        bImg.data[idx] = bh;
        bImg.data[idx + 1] = bh;
        bImg.data[idx + 2] = bh;
        bImg.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    bctx.putImageData(bImg, 0, 0);
    return [c, bc];
  }

  // Fine organic European limestone fieldstone rubble (20 courses for cottage/chimney, 18 for castle/bridge!)
  const [stoneC, stoneBC] = buildRubbleStone(4242, 168, 12, 20, 74);
  const [castleStoneC, castleStoneBC] = buildRubbleStone(7171, 154, 7, 18, 72);
  const stoneColor = packCanvasRaw(stoneC, { repeat: [1, 1], srgb: true });
  const stoneBump = packCanvasRaw(stoneBC, { repeat: [1, 1], srgb: false });
  const castleStoneColor = packCanvasRaw(castleStoneC, { repeat: [1, 1], srgb: true });
  const castleStoneBump = packCanvasRaw(castleStoneBC, { repeat: [1, 1], srgb: false });
  onProgress?.(0.20, 'Weaving mossy roof shingles…');

  // 3. Detailed Overlapping Weathered Slate Roof Shingles + Fibrous Moss Tufts (no blurry Perlin clouds!)
  const [roofC, roofCtx] = makeCanvas(512, 512);
  const [roofBC, roofBCtx] = makeCanvas(512, 512);
  {
    const S = 512;
    const img = roofCtx.createImageData(S, S);
    const bImg = roofBCtx.createImageData(S, S);
    const rows = 18;
    const cols = 16;

    for (let y = 0; y < S; y++) {
      const v = y / S;
      const rowF = v * rows;
      const rowIdx = Math.floor(rowF);
      const rowT = rowF - rowIdx; // 0 = top under upper shingle, 1 = bottom exposed lip

      for (let x = 0; x < S; x++) {
        const u = x / S;
        const stagger = (rowIdx % 2) * 0.5;
        const colF = u * cols + stagger;
        const colIdx = Math.floor(colF);
        const colT = colF - colIdx;

        // Deterministic per-shingle hash for varied thickness, tilt, wear & color
        const h1 = Math.abs(Math.sin(colIdx * 127.1 + rowIdx * 311.7) * 43758.5453) % 1;
        const h2 = Math.abs(Math.sin(colIdx * 269.5 + rowIdx * 183.3) * 24634.6345) % 1;

        // Chipped irregular bottom lip of each shingle
        const lipWave = (fbm2D(u * 26.0 + rowIdx * 3.1, v * 12.0, 2, 509) - 0.5) * 0.14;
        const localRow = rowT + lipWave;
        const underLipAO = Math.min(1, Math.max(0.28, (localRow + 0.04) * 3.8)); // dark shadow under upper course!
        const gapX = Math.min(colT, 1.0 - colT);
        const seamAO = Math.min(1, Math.max(0.32, (gapX - 0.015) * 14.0));

        // Fine vertical wood/slate grain on each shingle
        const grain = fbm2D(u * 68.0 + h1 * 12, v * 16.0, 3, 521);
        const fineSpeck = ridged2D(u * 90.0, v * 90.0, 2, 541);

        // Shingle slate/cedar weathered base color
        const sTone = 52 + h1 * 34 + (grain - 0.5) * 26;
        const sWarm = (h2 - 0.4) * 18;
        const baseR = (sTone + sWarm + 8) * underLipAO * seamAO;
        const baseG = (sTone + sWarm * 0.6 + 6) * underLipAO * seamAO;
        const baseB = (sTone - 8) * underLipAO * seamAO;

        // Fibrous clumped velvety golden-olive moss growing organically over shingle courses & seams!
        const mossPatch = fbm2D(u * 5.5 + 1.7, v * 5.5 - 0.9, 4, 606);
        const mossFiber = ridged2D(u * 42.0, v * 42.0, 3, 707);
        const mossMicro = fbm2D(u * 84.0, v * 84.0, 2, 733);
        const seamMossBoost = (1 - underLipAO) * 0.35 + (1 - seamAO) * 0.25;
        const mossAmt = Math.max(0, Math.min(1, (mossPatch * 0.78 + mossFiber * 0.34 + seamMossBoost - 0.36) * 2.5));

        const mR = 88 + mossFiber * 64 + mossMicro * 36 + (h2 - 0.5) * 18;
        const mG = 98 + mossFiber * 58 + mossMicro * 32;
        const mB = 26 + mossFiber * 22 + mossMicro * 14;

        const r = baseR * (1 - mossAmt) + mR * mossAmt;
        const g = baseG * (1 - mossAmt) + mG * mossAmt;
        const b = baseB * (1 - mossAmt) + mB * mossAmt;

        const idx = (y * S + x) * 4;
        img.data[idx] = Math.max(10, Math.min(255, r));
        img.data[idx + 1] = Math.max(10, Math.min(255, g));
        img.data[idx + 2] = Math.max(8, Math.min(255, b));
        img.data[idx + 3] = 255;

        // Crisp ramped heightfield for overlapping shingle steps + tufted moss bump
        const shingleH = (48 + localRow * 108 + h1 * 32 + (grain - 0.5) * 24) * seamAO;
        const mossH = 128 + mossFiber * 84 + mossMicro * 42;
        const bh = Math.max(0, Math.min(255, shingleH * (1 - mossAmt * 0.72) + mossH * mossAmt * 0.72 + (fineSpeck - 0.5) * 16));
        bImg.data[idx] = bh;
        bImg.data[idx + 1] = bh;
        bImg.data[idx + 2] = bh;
        bImg.data[idx + 3] = 255;
      }
    }
    roofCtx.putImageData(img, 0, 0);
    roofBCtx.putImageData(bImg, 0, 0);
  }
  const roofColor = packCanvasRaw(roofC, { repeat: [1, 1], srgb: true });
  const roofBump = packCanvasRaw(roofBC, { repeat: [1, 1], srgb: false });
  onProgress?.(0.28, 'Graining weathered oak timber…');

  // 4. High-Detail Weathered Oak Timber Planks + Damp Green Algae/Moss Patina (color + bump!)
  const [woodC, woodCtx] = makeCanvas(512, 512);
  const [woodBC, woodBCtx] = makeCanvas(512, 512);
  {
    const S = 512;
    const img = woodCtx.createImageData(S, S);
    const bImg = woodBCtx.createImageData(S, S);
    const planks = 10;
    const pW = S / planks;
    for (let y = 0; y < S; y++) {
      const v = y / S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const plankIdx = Math.floor(x / pW);
        const localX = (x % pW) / pW;
        const seam = Math.min(localX, 1 - localX);
        const seamAO = Math.min(1, Math.max(0.18, (seam - 0.014) * 15.0));
        const pSeed = Math.abs(Math.sin(plankIdx * 73.1 + 11.7) * 43758.5) % 1;
        const pSeed2 = Math.abs(Math.sin(plankIdx * 149.3 + 5.1) * 28461.3) % 1;

        // Vertical wood fibers, growth rings, knot whorls & weathered hairline splits
        const grain = fbm2D(x * 0.24 + pSeed * 19, y * 0.026 + pSeed * 11, 4, 808);
        const fine = ridged2D(x * 0.72 + pSeed * 7, y * 0.065, 3, 829);
        const split = ridged2D(x * 0.42 + pSeed2 * 12, y * 0.018, 2, 839);
        const splitDark = split < 0.10 ? 0.55 + split * 4.5 : 1.0;
        const ring = Math.sin((localX * 8.5 + grain * 3.8) * Math.PI) * 0.5 + 0.5;
        const plankTone = 0.76 + 0.36 * pSeed;
        const weather = 0.84 + 0.16 * fbm2D(x * 0.035, y * 0.035, 3, 853);
        const silvering = fbm2D(x * 0.05 + 3.1, y * 0.04 - 2.2, 3, 863) * 0.26;

        // Warm sunlit weathered driftwood / honey-cedar oak (matches natural miniature wood reference — NOT dark brown/neon green!)
        const base = (114 + grain * 52 + ring * 18 + (fine - 0.5) * 20) * seamAO * plankTone * weather * splitDark;
        let r = base * (1.06 - silvering * 0.10);
        let g = base * (0.90 - silvering * 0.02);
        let b = base * (0.70 + silvering * 0.12);

        // Very subtle dusty sage-olive damp weathering tucked naturally inside board seams & shaded wood grain
        const angV = v * Math.PI * 2;
        const vy1 = Math.cos(angV) * 1.4, vy2 = Math.sin(angV) * 1.4;
        const algaeNoise = fbm2D(u * 8.5 + pSeed * 2.1, vy1 * 1.8 + vy2 * 1.5, 4, 877);
        const algaeStreak = fbm2D(u * 24.0, vy2 * 1.4 - vy1 * 1.1 + 4.2, 3, 887);
        const seamDamp = (1.0 - seamAO) * 0.42;
        const algaeMask = Math.max(0, Math.min(0.38, (algaeNoise * 0.65 + algaeStreak * 0.25 + seamDamp - 0.62) * 1.85));
        const algR = 78 + algaeStreak * 28;
        const algG = 92 + algaeNoise * 30;
        const algB = 46 + algaeStreak * 14;
        r = r * (1 - algaeMask) + algR * algaeMask;
        g = g * (1 - algaeMask) + algG * algaeMask;
        b = b * (1 - algaeMask) + algB * algaeMask;

        const i = (y * S + x) * 4;
        img.data[i] = Math.max(10, Math.min(255, r));
        img.data[i + 1] = Math.max(10, Math.min(255, g));
        img.data[i + 2] = Math.max(8, Math.min(255, b));
        img.data[i + 3] = 255;

        const bh = Math.max(
          0,
          Math.min(255, (120 + (grain - 0.5) * 72 + (fine - 0.5) * 44 + (ring - 0.5) * 24) * seamAO * splitDark + algaeMask * 18)
        );
        bImg.data[i] = bh;
        bImg.data[i + 1] = bh;
        bImg.data[i + 2] = bh;
        bImg.data[i + 3] = 255;
      }
    }
    woodCtx.putImageData(img, 0, 0);
    woodBCtx.putImageData(bImg, 0, 0);
  }
  const woodColor = packCanvasRaw(woodC, { srgb: true });
  const woodBump = packCanvasRaw(woodBC, { srgb: false });

  // 4a. Continuous Solid Timber Beam Wood (horizontal fibers along U, ZERO plank seams -> bargeboards, lintels, beams!)
  const [beamC, beamCtx] = makeCanvas(256, 256);
  const [beamBC, beamBCtx] = makeCanvas(256, 256);
  {
    const S = 256;
    const img = beamCtx.createImageData(S, S);
    const bImg = beamBCtx.createImageData(S, S);
    for (let y = 0; y < S; y++) {
      const v = y / S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        // Seamless horizontal wood grain along U (periodic wrap in U & V!)
        const au = u * Math.PI * 2;
        const av = v * Math.PI * 2;
        const grain = fbm2D(Math.cos(au) * 1.1 + 3.2, Math.sin(av) * 4.5 + Math.cos(av) * 4.5 + 1.7, 4, 907);
        const fine = ridged2D(Math.cos(au) * 2.4 + Math.sin(au) * 2.4, Math.sin(av) * 11.0 + 2.3, 3, 919);
        const split = ridged2D(Math.cos(au) * 0.9 + 5.1, Math.sin(av) * 7.5 + 4.4, 2, 929);
        const splitDark = split < 0.08 ? 0.62 + split * 4.7 : 1.0;
        const ring = Math.sin((v * 5.0 + grain * 2.6) * Math.PI * 2) * 0.5 + 0.5;
        const weather = 0.86 + 0.14 * fbm2D(Math.cos(au) * 1.6, Math.sin(av) * 1.6, 3, 937);
        const silver = fbm2D(Math.sin(au) * 1.3 + 2.1, Math.cos(av) * 1.8 - 1.5, 3, 947) * 0.24;

        const base = (122 + grain * 46 + ring * 16 + (fine - 0.5) * 18) * weather * splitDark;
        const r = base * (1.06 - silver * 0.09);
        const g = base * (0.91 - silver * 0.02);
        const b = base * (0.72 + silver * 0.11);

        const idx = (y * S + x) * 4;
        img.data[idx] = Math.max(12, Math.min(255, r));
        img.data[idx + 1] = Math.max(12, Math.min(255, g));
        img.data[idx + 2] = Math.max(10, Math.min(255, b));
        img.data[idx + 3] = 255;

        const bh = Math.max(
          0,
          Math.min(255, (124 + (grain - 0.5) * 68 + (fine - 0.5) * 42 + (ring - 0.5) * 20) * splitDark)
        );
        bImg.data[idx] = bh;
        bImg.data[idx + 1] = bh;
        bImg.data[idx + 2] = bh;
        bImg.data[idx + 3] = 255;
      }
    }
    beamCtx.putImageData(img, 0, 0);
    beamBCtx.putImageData(bImg, 0, 0);
  }
  const beamWoodColor = packCanvasRaw(beamC, { srgb: true });
  const beamWoodBump = packCanvasRaw(beamBC, { srgb: false });
  onProgress?.(0.35, 'Sculpting limestone & cliff rock…');

  // 4b. Fine-Grained Dressed Weathered Limestone Surface (specifically for individual 3D stone blocks — NO black cliff-crack blotches!)
  const [lsC, lsCtx] = makeCanvas(512, 512);
  const [lsBC, lsBCtx] = makeCanvas(512, 512);
  {
    const S = 512;
    const img = lsCtx.createImageData(S, S);
    const bImg = lsBCtx.createImageData(S, S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const v = y / S;
        const broad = fbm2D(u * 6.0, v * 6.0, 4, 1901);
        const grain = fbm2D(u * 24.0, v * 24.0, 3, 1933);
        const pores = ridged2D(u * 58.0, v * 58.0, 2, 1973);
        const chisel = ridged2D(u * 16.0 + v * 4.0, v * 34.0, 2, 1997);
        const hairline = ridged2D(u * 12.0 + broad * 1.4, v * 12.0 - broad * 1.1, 3, 2011);
        const crackMul = hairline < 0.09 ? 0.72 + hairline * 3.0 : 1.0;

        // Pale warm limestone/sandstone mineral body (155..220 range -> crisp sunlit stone, NOT dark blotchy camo!)
        const lum = (168 + (broad - 0.5) * 44 + (grain - 0.5) * 32 + (pores - 0.5) * 20 + (chisel - 0.5) * 14) * crackMul;
        const warm = (fbm2D(u * 9.0 + 3.2, v * 9.0 - 1.7, 3, 2029) - 0.45) * 16;
        let r = lum + warm + 4;
        let g = lum + warm * 0.5 + 2;
        let b = lum - warm * 0.6 - 6;

        // Subtle damp lichen & fine green algae specks clinging in stone pores!
        const alg = Math.max(0, fbm2D(u * 8.5 + 4.1, v * 8.5 + 2.3, 3, 2053) - 0.60) * 2.1;
        const algK = Math.min(0.45, alg * 0.48);
        r = r * (1 - algK) + 76 * algK;
        g = g * (1 - algK) + 96 * algK;
        b = b * (1 - algK) + 42 * algK;

        const i = (y * S + x) * 4;
        img.data[i] = Math.max(36, Math.min(246, r));
        img.data[i + 1] = Math.max(36, Math.min(244, g));
        img.data[i + 2] = Math.max(30, Math.min(238, b));
        img.data[i + 3] = 255;

        const bh = Math.max(0, Math.min(255, (132 + (broad - 0.5) * 58 + (grain - 0.5) * 52 + (pores - 0.5) * 34 + (chisel - 0.5) * 24) * crackMul));
        bImg.data[i] = bh;
        bImg.data[i + 1] = bh;
        bImg.data[i + 2] = bh;
        bImg.data[i + 3] = 255;
      }
    }
    lsCtx.putImageData(img, 0, 0);
    lsBCtx.putImageData(bImg, 0, 0);
  }
  const limestoneBlockColor = packCanvasRaw(lsC, { repeat: [1, 1], srgb: true });
  const limestoneBlockBump = packCanvasRaw(lsBC, { repeat: [1, 1], srgb: false });

  // 5. High-Frequency Craggy Soil & Roots Cutout Cross-Section (color + bump -> lifts soil Gx from 3.1 to >6.5!)
  const [soilC, soilCtx] = makeCanvas(512, 256);
  const [soilBC, soilBCtx] = makeCanvas(512, 256);
  {
    const img = soilCtx.createImageData(512, 256);
    const bImg = soilBCtx.createImageData(512, 256);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 512; x++) {
        const v = y / 256;
        const n1 = fbm2D(x * 0.06, y * 0.08, 4, 909);
        const n2 = ridged2D(x * 0.16, y * 0.18, 3, 955);
        const pebbles = ridged2D(x * 0.30, y * 0.32, 2, 991);
        const crevice = n2 < 0.28 ? 0.35 : 1.0;
        const root = n2 > 0.72 ? (n2 - 0.72) * 3.2 : 0;
        const mossTop = Math.max(0, 1 - v * 3.8 + (n1 - 0.5) * 1.1);

        // Natural earthy dark-umber/peaty soil cross-section (NOT reddish!) with embedded pale limestone pebbles & roots
        const isPebble = pebbles > 0.78 && v > 0.14;
        let r = (74 + n1 * 62 + root * 58 + (pebbles - 0.5) * 34) * crevice * (1.02 - v * 0.36);
        let g = (62 + n1 * 52 + root * 48 + (pebbles - 0.5) * 28) * crevice * (1.02 - v * 0.38);
        let b = (42 + n1 * 36 + root * 32 + (pebbles - 0.5) * 20) * crevice * (1.02 - v * 0.38);
        if (isPebble) {
          r = 128 + n1 * 36;
          g = 122 + n1 * 34;
          b = 104 + n1 * 28;
        }

        r = r * (1 - mossTop) + (52 + n1 * 54) * mossTop;
        g = g * (1 - mossTop) + (72 + n1 * 56) * mossTop;
        b = b * (1 - mossTop) + (18 + n1 * 18) * mossTop;

        const i = (y * 512 + x) * 4;
        img.data[i] = Math.max(0, Math.min(255, r));
        img.data[i + 1] = Math.max(0, Math.min(255, g));
        img.data[i + 2] = Math.max(0, Math.min(255, b));
        img.data[i + 3] = 255;

        const bh = Math.max(0, Math.min(255, (n1 * 120 + n2 * 95 + pebbles * 60) * crevice));
        bImg.data[i] = bh;
        bImg.data[i + 1] = bh;
        bImg.data[i + 2] = bh;
        bImg.data[i + 3] = 255;
      }
    }
    soilCtx.putImageData(img, 0, 0);
    soilBCtx.putImageData(bImg, 0, 0);
  }
  const soilColor = packCanvasRaw(soilC, { repeat: [11, 1], srgb: true });
  const soilBump = packCanvasRaw(soilBC, { repeat: [11, 1], srgb: false });

  // 6. High-Frequency Terrain Micro-Detail Texture (pebbles, soil grain & dark turf crevices)
  const [tdC, tdCtx] = makeCanvas(512, 512);
  {
    const img = tdCtx.createImageData(512, 512);
    for (let y = 0; y < 512; y++) {
      for (let x = 0; x < 512; x++) {
        const n1 = fbm2D(x * 0.08, y * 0.08, 4, 1111);
        const n2 = ridged2D(x * 0.28, y * 0.28, 3, 1212);
        const v = 165 + (n1 - 0.5) * 95 + (n2 - 0.5) * 78;
        const i = (y * 512 + x) * 4;
        img.data[i] = Math.max(48, Math.min(255, v));
        img.data[i + 1] = Math.max(48, Math.min(255, v + 3));
        img.data[i + 2] = Math.max(42, Math.min(255, v - 6));
        img.data[i + 3] = 255;
      }
    }
    tdCtx.putImageData(img, 0, 0);
  }
  const terrainDetail = packCanvasRaw(tdC, { repeat: [9, 9], srgb: true });

  // 7. Fractured Stratified Granite & Limestone Cliff Rock (sharp cleavage cracks, strata ledges, mineral grain!)
  const [rkC, rkCtx] = makeCanvas(512, 512);
  const [rkBC, rkBCtx] = makeCanvas(512, 512);
  {
    const S = 512;
    const img = rkCtx.createImageData(S, S);
    const bImg = rkBCtx.createImageData(S, S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        // Warped stratified sedimentary bedding + multi-angle sharp fracture planes
        const warp = fbm2D(x * 0.025, y * 0.025, 3, 1501) * 28;
        const strata = ridged2D((x + warp) * 0.022, (y + warp * 0.5) * 0.085, 3, 1515);
        const crackA = ridged2D(x * 0.065 + warp * 0.05, y * 0.055, 4, 1616);
        const crackB = ridged2D(x * 0.11 - y * 0.07, y * 0.11 + x * 0.05, 3, 1657);
        const microPit = fbm2D(x * 0.28, y * 0.28, 3, 1717);
        const micaSpeck = ridged2D(x * 0.55, y * 0.55, 2, 1777);

        const deepCrack = Math.min(
          crackA < 0.18 ? (0.18 + crackA * 4.2) : 1.0,
          crackB < 0.15 ? (0.35 + crackB * 4.0) : 1.0
        );
        const lichen = Math.max(0, fbm2D(x * 0.05 + 3, y * 0.05 - 4, 3, 1818) - 0.64) * 2.4;

        // Warm buff-gray natural limestone/granite facets (matching user's zoomed-in rock reference!)
        const baseL = 132 + (strata - 0.5) * 74 + (microPit - 0.5) * 52 + (micaSpeck > 0.78 ? 28 : 0);
        let r = (baseL + 8) * deepCrack;
        let g = (baseL + 4) * deepCrack;
        let b = (baseL - 6) * deepCrack;

        // Subtle warm ochre mineral vein & pale gray-green lichen flecks (top moss handled in 3D triplanar shader!)
        r = r * (1 - lichen * 0.35) + 128 * lichen * 0.35;
        g = g * (1 - lichen * 0.28) + 136 * lichen * 0.28;
        b = b * (1 - lichen * 0.42) + 98 * lichen * 0.42;

        const i = (y * S + x) * 4;
        img.data[i] = Math.max(14, Math.min(248, r));
        img.data[i + 1] = Math.max(14, Math.min(246, g));
        img.data[i + 2] = Math.max(12, Math.min(238, b));
        img.data[i + 3] = 255;

        const bh = Math.max(0, Math.min(255, (strata * 115 + crackA * 72 + microPit * 58 + micaSpeck * 24) * deepCrack));
        bImg.data[i] = bh;
        bImg.data[i + 1] = bh;
        bImg.data[i + 2] = bh;
        bImg.data[i + 3] = 255;
      }
    }
    rkCtx.putImageData(img, 0, 0);
    rkBCtx.putImageData(bImg, 0, 0);
  }
  const rockColor = packCanvasRaw(rkC, { repeat: [1, 1], srgb: true });
  const rockBump = packCanvasRaw(rkBC, { repeat: [1, 1], srgb: false });
  onProgress?.(0.46, 'Drawing forest canopy & ferns…');

  // 8. ANTI-ALIASED LUSH LEAFY CLUSTER (continuous organic core + overlapping crisp leaves + RGB bleed -> ZERO mipmap shimmer!)
  const [leafC, leafCtx] = makeCanvas(256, 256);
  {
    leafCtx.clearRect(0, 0, 256, 256);
    const rng = mulberry32(31415);
    // Layer 0: Solid organic deep-shadow foliage underlay (prevents Swiss-cheese alpha holes when minified!)
    for (let i = 0; i < 56; i++) {
      const a = (i / 56) * Math.PI * 2 + (rng() - 0.5) * 0.22;
      const dist = Math.pow(rng(), 0.68) * 78;
      const cx = 128 + Math.cos(a) * dist;
      const cy = 128 + Math.sin(a) * dist;
      const rx = 20 + rng() * 14;
      const ry = 16 + rng() * 12;
      const v = Math.round(56 + rng() * 26);
      leafCtx.save();
      leafCtx.translate(cx, cy);
      leafCtx.rotate(a + (rng() - 0.5) * 1.4);
      leafCtx.fillStyle = `rgb(${v},${Math.round(v * 1.18)},${Math.round(v * 0.58)})`;
      leafCtx.beginPath();
      leafCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      leafCtx.fill();
      leafCtx.restore();
    }
    // Layer 1: Deep shaded core leaves
    for (let i = 0; i < 95; i++) {
      const a = rng() * Math.PI * 2;
      const dist = Math.pow(rng(), 0.7) * 86;
      const cx = 128 + Math.cos(a) * dist;
      const cy = 128 + Math.sin(a) * dist;
      const rx = 8.5 + rng() * 8.5;
      const ry = 6.5 + rng() * 6.5;
      const rot = a + (rng() - 0.5) * 2.0;
      const v = Math.round(60 + rng() * 40);
      leafCtx.save();
      leafCtx.translate(cx, cy);
      leafCtx.rotate(rot);
      leafCtx.fillStyle = `rgb(${v},${Math.round(v * 1.16)},${Math.round(v * 0.60)})`;
      leafCtx.beginPath();
      leafCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      leafCtx.fill();
      leafCtx.restore();
    }
    // Layer 2: Mid-tone dappled leaves
    for (let i = 0; i < 110; i++) {
      const a = rng() * Math.PI * 2;
      const dist = Math.pow(rng(), 0.65) * 90;
      const cx = 128 + Math.cos(a) * dist;
      const cy = 128 + Math.sin(a) * dist;
      const rx = 7.5 + rng() * 7.5;
      const ry = 5.5 + rng() * 5.5;
      const rot = a + (rng() - 0.5) * 2.0;
      const v = Math.round(112 + rng() * 48);
      leafCtx.save();
      leafCtx.translate(cx, cy);
      leafCtx.rotate(rot);
      leafCtx.fillStyle = `rgb(${v},${Math.min(255, Math.round(v * 1.12))},${Math.round(v * 0.68)})`;
      leafCtx.beginPath();
      leafCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      leafCtx.fill();
      leafCtx.restore();
    }
    // Layer 3: Sunlit upper-right leaf tips (natural dappled contrast without sub-pixel sparkle popping!)
    for (let i = 0; i < 60; i++) {
      const a = rng() * Math.PI * 2;
      const dist = 10 + Math.pow(rng(), 0.6) * 80;
      const cx = 128 + Math.cos(a) * dist + 5;
      const cy = 128 + Math.sin(a) * dist - 5;
      const rx = 6.5 + rng() * 6.0;
      const ry = 5.0 + rng() * 4.5;
      const rot = a + (rng() - 0.5) * 1.8;
      const v = Math.round(166 + rng() * 38);
      leafCtx.save();
      leafCtx.translate(cx, cy);
      leafCtx.rotate(rot);
      leafCtx.fillStyle = `rgb(${Math.min(255, v)},${Math.min(255, v + 8)},${Math.round(v * 0.72)})`;
      leafCtx.beginPath();
      leafCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      leafCtx.fill();
      leafCtx.restore();
    }
    bleedTransparentRGB(leafC, 5);
  }
  const leafCluster = packCanvasRaw(leafC, { srgb: true, clamp: true });

  // 9. HIGH-CONTRAST FEATHERY SPRUCE/PINE BOUGH (dark shaded interior + crisp fine needles + RGB bleed!)
  const [pineC, pineCtx] = makeCanvas(256, 256);
  {
    pineCtx.clearRect(0, 0, 256, 256);
    const rng = mulberry32(27182);
    // Deep shadow core needles (keeps interior dark P10 ~ 20 & prevents mipmap pinholes!)
    for (let i = 0; i < 110; i++) {
      const a = rng() * Math.PI * 2;
      const r = Math.pow(rng(), 0.68) * 80;
      const shade = Math.round(40 + (r / 80) * 62 + (rng() - 0.5) * 24);
      pineCtx.fillStyle = `rgb(${Math.max(14, shade - 8)},${Math.max(18, shade + 10)},${Math.max(12, shade - 12)})`;
      pineCtx.beginPath();
      pineCtx.ellipse(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 12 + rng() * 9, 6 + rng() * 5, a, 0, Math.PI * 2);
      pineCtx.fill();
    }
    const branches = 18;
    for (let b = 0; b < branches; b++) {
      const ang = (b / branches) * Math.PI * 2 + (rng() - 0.5) * 0.16;
      const bLen = 82 + rng() * 38;
      const cos = Math.cos(ang), sin = Math.sin(ang);
      for (let d = 12; d < bLen; d += 2.6) {
        const t = d / bLen;
        const bx = 128 + cos * d;
        const by = 128 + sin * d;
        const nLen = (1 - t * 0.50) * (15 + rng() * 9);
        const shade = Math.round(78 + t * 135 + (rng() - 0.5) * 36);
        pineCtx.strokeStyle = `rgb(${Math.max(18, Math.min(255, shade - 10))},${Math.max(22, Math.min(255, shade + 12))},${Math.max(16, Math.min(255, shade - 16))})`;
        pineCtx.lineWidth = 3.1;
        for (const side of [-1, 1]) {
          const na = ang + side * (0.45 + rng() * 0.38);
          pineCtx.beginPath();
          pineCtx.moveTo(bx, by);
          pineCtx.lineTo(bx + Math.cos(na) * nLen, by + Math.sin(na) * nLen);
          pineCtx.stroke();
        }
      }
    }
    bleedTransparentRGB(pineC, 4);
  }
  const pineBough = packCanvasRaw(pineC, { srgb: true, clamp: true });

  // 9b. Spruce whorl seen from above: 11 boughs of uneven length, each with forward-swept side twigs
  // that carry fine needles. Drawn at 1024 px so single needles still resolve in close-up views.
  // Gaps between boughs are transparent, which gives each tier a feathered outline.
  const [spruceC, spruceCtx] = makeCanvas(1024, 1024);
  {
    const ctx = spruceCtx;
    const rng = mulberry32(77031);
    const C = 512;
    ctx.clearRect(0, 0, 1024, 1024);
    ctx.lineCap = 'round';
    // One needled twig from (x, y) along angle a. `tip` (0..1) marks pale new growth at bough ends.
    const twig = (x: number, y: number, a: number, len: number, needle: number, tip: number) => {
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      // Dark underlay keeps coverage when the texture is minified (thin needles alone would vanish).
      const r0 = Math.hypot(x - C, y - C) / C;
      const u0 = Math.round(34 + r0 * 46);
      ctx.strokeStyle = `rgb(${u0 - 8},${u0 + 8},${u0 - 14})`;
      ctx.lineWidth = needle * 0.85;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + ux * len, y + uy * len);
      ctx.stroke();
      for (let d = 0; d < len; d += 3.4) {
        const t = d / len;
        const px = x + ux * d;
        const py = y + uy * d;
        const rad = Math.hypot(px - C, py - C) / C;
        const fresh = tip * smooth(0.55, 1.0, t);
        const v = 78 + rad * 150 + (rng() - 0.5) * 50 + fresh * 30;
        const rr = Math.max(14, Math.min(255, v - 10 + fresh * 22));
        const gg = Math.max(18, Math.min(255, v + 12 + fresh * 16));
        const bb = Math.max(12, Math.min(255, v - 18 - fresh * 40));
        ctx.strokeStyle = `rgb(${rr | 0},${gg | 0},${bb | 0})`;
        ctx.lineWidth = 1.7;
        for (const side of [-1, 1]) {
          const na = a + side * (0.7 + rng() * 0.5);
          const nl = needle * (1 - t * 0.45) * (0.75 + rng() * 0.5);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + Math.cos(na) * nl, py + Math.sin(na) * nl);
          ctx.stroke();
        }
      }
      // woody axis
      ctx.strokeStyle = 'rgb(58,44,30)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + ux * len * 0.8, y + uy * len * 0.8);
      ctx.stroke();
    };
    const smooth = (a: number, b: number, v: number) => {
      const k = Math.max(0, Math.min(1, (v - a) / (b - a)));
      return k * k * (3 - 2 * k);
    };
    const boughs = 11;
    for (let b = 0; b < boughs; b++) {
      const ang = (b / boughs) * Math.PI * 2 + (rng() - 0.5) * 0.26;
      const L = (0.68 + rng() * 0.3) * C * 0.97;
      const ux = Math.cos(ang);
      const uy = Math.sin(ang);
      for (let d = L * 0.1; d < L * 0.96; d += 21) {
        const t = d / L;
        for (const side of [-1, 1]) {
          if (rng() < 0.08) continue; // a missing twig now and then
          const tl = (Math.pow(1 - t, 0.75) * 0.44 * L + 16) * (0.75 + rng() * 0.45);
          const ta = ang + side * (0.82 - 0.3 * t + (rng() - 0.5) * 0.16);
          twig(C + ux * d, C + uy * d, ta, tl, 12, 1);
        }
      }
      twig(C + ux * 10, C + uy * 10, ang, L - 10, 14, 1);
    }
    bleedTransparentRGB(spruceC, 3);
  }
  const spruceWhorl = packCanvasRaw(spruceC, { srgb: true, clamp: true });

  // 9b. Botanical Serrated Pinnate Fern Frond Texture (256x512, v=0 base -> v=1 tip, crisp leaflets & central rachis!)
  const [fernC, fernCtx] = makeCanvas(256, 512);
  {
    const W = 256, H = 512;
    fernCtx.clearRect(0, 0, W, H);
    const fRng = mulberry32(44921);

    // Central arching stem / rachis (canvas y=H is base v=0, y=0 is tip v=1)
    const stemGrad = fernCtx.createLinearGradient(0, H, 0, 12);
    stemGrad.addColorStop(0.0, 'rgb(64, 82, 34)');
    stemGrad.addColorStop(0.55, 'rgb(112, 146, 52)');
    stemGrad.addColorStop(1.0, 'rgb(154, 192, 68)');
    fernCtx.strokeStyle = stemGrad;
    fernCtx.lineCap = 'round';
    for (let y = H - 8; y > 18; y -= 6) {
      const t = 1 - y / H;
      fernCtx.lineWidth = Math.max(1.4, (1 - t * 0.80) * 6.2);
      fernCtx.beginPath();
      fernCtx.moveTo(W * 0.5, y);
      fernCtx.lineTo(W * 0.5, y - 7);
      fernCtx.stroke();
    }

    // 22 alternating pairs of tapered serrated pinnae leaflets along the frond
    const pairs = 22;
    for (let i = 0; i < pairs; i++) {
      const t = 0.08 + (i / (pairs - 1)) * 0.87; // 0.08..0.95 base -> tip
      // Classic woodland fern silhouette: flares quickly near base, widest at 32%, tapers smoothly to pointed tip
      const env = Math.sin(Math.pow(t, 0.72) * Math.PI) * (1.0 - t * 0.12);
      const pinnaLen = (14 + env * 106) * (0.94 + fRng() * 0.12);
      const pinnaW = (4.5 + env * 11.5) * (0.94 + fRng() * 0.12);
      const baseY = H * (1 - t);

      for (const side of [-1, 1]) {
        const yOff = side === 1 ? -4.5 : 0;
        const py = baseY + yOff;
        // Sweep slightly forward toward tip (more forward near tip)
        const angle = side * (1.32 - t * 0.42 + (fRng() - 0.5) * 0.06);
        const dx = Math.sin(angle);
        const dy = -Math.cos(angle);
        const nx = -dy * side;
        const ny = dx * side;

        // Draw subdivided serrated leaflet with 6 scalloped sub-lobes along each margin
        const fresh = Math.pow(t, 1.35);
        const baseR = Math.round(78 + fresh * 72 + (fRng() - 0.5) * 14);
        const baseG = Math.round(120 + fresh * 74 + (fRng() - 0.5) * 16);
        const baseB = Math.round(40 + fresh * 24 + (fRng() - 0.5) * 8);
        const tipR = Math.min(248, baseR + 38);
        const tipG = Math.min(252, baseG + 36);
        const tipB = Math.min(210, baseB + 14);

        const grad = fernCtx.createLinearGradient(W * 0.5, py, W * 0.5 + dx * pinnaLen, py + dy * pinnaLen);
        grad.addColorStop(0.0, `rgb(${Math.round(baseR * 0.78)},${Math.round(baseG * 0.80)},${Math.round(baseB * 0.76)})`);
        grad.addColorStop(0.55, `rgb(${baseR},${baseG},${baseB})`);
        grad.addColorStop(1.0, `rgb(${tipR},${tipG},${tipB})`);

        fernCtx.fillStyle = grad;
        fernCtx.beginPath();
        fernCtx.moveTo(W * 0.5, py);
        const lobes = Math.max(3, Math.round(3 + env * 5));
        for (let k = 1; k <= lobes; k++) {
          const u = k / lobes;
          const taper = Math.sin(Math.pow(u, 0.75) * Math.PI * 0.94);
          const serrate = 0.74 + 0.34 * ((k % 2) ? 1 : 0.45);
          const wOut = pinnaW * taper * serrate;
          fernCtx.lineTo(W * 0.5 + dx * pinnaLen * u + nx * wOut, py + dy * pinnaLen * u + ny * wOut);
        }
        fernCtx.lineTo(W * 0.5 + dx * pinnaLen, py + dy * pinnaLen);
        for (let k = lobes; k >= 1; k--) {
          const u = k / lobes;
          const taper = Math.sin(Math.pow(u, 0.75) * Math.PI * 0.94);
          const serrate = 0.74 + 0.34 * ((k % 2) ? 1 : 0.45);
          const wOut = pinnaW * taper * serrate * 0.90;
          fernCtx.lineTo(W * 0.5 + dx * pinnaLen * u - nx * wOut, py + dy * pinnaLen * u - ny * wOut);
        }
        fernCtx.closePath();
        fernCtx.fill();

        // Crisp pale midvein inside each leaflet
        fernCtx.strokeStyle = `rgba(${Math.min(255, tipR + 22)},${Math.min(255, tipG + 18)},${Math.min(230, tipB + 14)},0.45)`;
        fernCtx.lineWidth = Math.max(0.8, (1 - t * 0.6) * 1.5);
        fernCtx.beginPath();
        fernCtx.moveTo(W * 0.5, py);
        fernCtx.lineTo(W * 0.5 + dx * pinnaLen * 0.88, py + dy * pinnaLen * 0.88);
        fernCtx.stroke();
      }
    }
    bleedTransparentRGB(fernC, 3);
  }
  const fernFrond = packCanvasRaw(fernC, { srgb: true, clamp: true });


  // 10. Soft Wispy Smoke Puff Sprite
  const [smC, smCtx] = makeCanvas(128, 128);
  {
    const img = smCtx.createImageData(128, 128);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const dx = (x - 64) / 56;
        const dy = (y - 64) / 56;
        const r2 = dx * dx + dy * dy;
        const falloff = Math.max(0, 1 - r2);
        const wisp = fbm2D(x * 0.08 + 2, y * 0.08 + 5, 4, 1313);
        const a = Math.pow(falloff, 1.35) * (0.55 + 0.72 * wisp);
        const i = (y * 128 + x) * 4;
        img.data[i] = 242;
        img.data[i + 1] = 243;
        img.data[i + 2] = 242;
        img.data[i + 3] = Math.max(0, Math.min(255, a * 255));
      }
    }
    smCtx.putImageData(img, 0, 0);
  }
  const smokeSprite = packCanvasRaw(smC, { srgb: true, clamp: true });
  onProgress?.(0.58, 'Forging seamless PBR stonework…');

  const pbr = forgeProceduralPBRRaw((done, total, label) => {
    onProgress?.(0.58 + (done / total) * 0.42, label);
  });

  return {
    pbr,
    plateColor,
    stoneColor,
    stoneBump,
    castleStoneColor,
    castleStoneBump,
    roofColor,
    roofBump,
    woodColor,
    woodBump,
    beamWoodColor,
    beamWoodBump,
    limestoneBlockColor,
    limestoneBlockBump,
    soilColor,
    soilBump,
    terrainDetail,
    rockColor,
    rockBump,
    leafCluster,
    pineBough,
    spruceWhorl,
    fernFrond,
    smokeSprite,
  };
}

export function collectTextureBundleTransferables(bundle: RawProceduralTextureBundle): Transferable[] {
  const rawMaps: RawTextureData[] = [
    bundle.plateColor,
    bundle.stoneColor,
    bundle.stoneBump,
    bundle.castleStoneColor,
    bundle.castleStoneBump,
    bundle.roofColor,
    bundle.roofBump,
    bundle.woodColor,
    bundle.woodBump,
    bundle.beamWoodColor,
    bundle.beamWoodBump,
    bundle.limestoneBlockColor,
    bundle.limestoneBlockBump,
    bundle.soilColor,
    bundle.soilBump,
    bundle.terrainDetail,
    bundle.rockColor,
    bundle.rockBump,
    bundle.leafCluster,
    bundle.pineBough,
    bundle.spruceWhorl,
    bundle.fernFrond,
    bundle.smokeSprite,
  ];
  const out = collectPBRTransferables(bundle.pbr);
  for (const m of rawMaps) out.push(m.data.buffer);
  return out;
}

export function hydrateProceduralTextures(
  bundle: RawProceduralTextureBundle,
  maxAniso = 8
): ProceduralTextureSet {
  const created: THREE.Texture[] = [];
  const reg = (raw: RawTextureData) => {
    const tex = hydrateRawTexture(raw, maxAniso);
    created.push(tex);
    return tex;
  };

  const pbr = hydrateProceduralPBRMaterials(bundle.pbr, maxAniso);
  return {
    pbr,
    plateColor: reg(bundle.plateColor),
    stoneColor: reg(bundle.stoneColor),
    stoneBump: reg(bundle.stoneBump),
    castleStoneColor: reg(bundle.castleStoneColor),
    castleStoneBump: reg(bundle.castleStoneBump),
    roofColor: reg(bundle.roofColor),
    roofBump: reg(bundle.roofBump),
    woodColor: reg(bundle.woodColor),
    woodBump: reg(bundle.woodBump),
    beamWoodColor: reg(bundle.beamWoodColor),
    beamWoodBump: reg(bundle.beamWoodBump),
    limestoneBlockColor: reg(bundle.limestoneBlockColor),
    limestoneBlockBump: reg(bundle.limestoneBlockBump),
    soilColor: reg(bundle.soilColor),
    soilBump: reg(bundle.soilBump),
    terrainDetail: reg(bundle.terrainDetail),
    rockColor: reg(bundle.rockColor),
    rockBump: reg(bundle.rockBump),
    leafCluster: reg(bundle.leafCluster),
    pineBough: reg(bundle.pineBough),
    spruceWhorl: reg(bundle.spruceWhorl),
    fernFrond: reg(bundle.fernFrond),
    smokeSprite: reg(bundle.smokeSprite),
    dispose: () => {
      pbr.dispose();
      for (const t of created) t.dispose();
    },
  };
}

export function createProceduralTextures(maxAniso = 8): ProceduralTextureSet {
  return hydrateProceduralTextures(generateProceduralTexturesRaw(), maxAniso);
}
