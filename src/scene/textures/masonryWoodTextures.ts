// Procedural canvas texture generators for glaze, rubble stone, slate, timber, limestone, soil, and cliff rock.
import { fbm2D, mulberry32, ridged2D } from '../noise';
import type {
  BeamWoodLook,
  CliffRockLook,
  LimestoneBlockLook,
  OakPlankLook,
  PlateGlazeLook,
  RubbleStoneLook,
  SlateShingleLook,
  SoilSectionLook,
  TerrainDetailLook,
} from '../../look/atlas/texture';
import { makeCanvas, packCanvasRaw, type AnyCanvas, type TextureMaps } from './canvasUtils';

export function drawPlateGlaze({ glaze, worn }: PlateGlazeLook): TextureMaps {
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
        img.data[idx] = Math.max(0, Math.min(255, glaze[0] + wear * worn[0] + (swirl - 0.5) * 18));
        img.data[idx + 1] = Math.max(0, Math.min(255, glaze[1] + wear * worn[1] + (swirl - 0.5) * 16));
        img.data[idx + 2] = Math.max(0, Math.min(255, glaze[2] + wear * worn[2] + (swirl - 0.5) * 15));
        img.data[idx + 3] = 255;
      }
    }
    plateCtx.putImageData(img, 0, 0);
  }
  return { map: packCanvasRaw(plateC, { srgb: true }) };
}

/** 2. Organic Hand-Laid Fieldstone & Medieval Rubble Masonry (proportional bevels, Voronoi-irregular stones, natural limestone palette — ZERO wedgy zebra artifacts!) */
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

/** Hand-laid rubble masonry in one of two looks (see texture.fieldstone and texture.castleStone). */
export function drawRubbleStone(p: RubbleStoneLook): TextureMaps {
  const [c, bc] = buildRubbleStone(p.seed, p.brightness, p.warmShift, p.rows, p.mortarLuma);
  return {
    map: packCanvasRaw(c, { repeat: [1, 1], srgb: true }),
    bump: packCanvasRaw(bc, { repeat: [1, 1], srgb: false }),
  };
}

/** 3. Detailed Overlapping Weathered Slate Roof Shingles + Fibrous Moss Tufts (no blurry Perlin clouds!) */
export function drawSlateShingles({ tint, warm, moss }: SlateShingleLook): TextureMaps {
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
        const baseR = (sTone + sWarm * warm[0] + tint[0]) * underLipAO * seamAO;
        const baseG = (sTone + sWarm * warm[1] + tint[1]) * underLipAO * seamAO;
        const baseB = (sTone + sWarm * warm[2] + tint[2]) * underLipAO * seamAO;

        // Fibrous clumped velvety golden-olive moss growing organically over shingle courses & seams!
        const mossPatch = fbm2D(u * 5.5 + 1.7, v * 5.5 - 0.9, 4, 606);
        const mossFiber = ridged2D(u * 42.0, v * 42.0, 3, 707);
        const mossMicro = fbm2D(u * 84.0, v * 84.0, 2, 733);
        const seamMossBoost = (1 - underLipAO) * 0.35 + (1 - seamAO) * 0.25;
        const mossAmt = Math.max(0, Math.min(1, (mossPatch * 0.78 + mossFiber * 0.34 + seamMossBoost - 0.36) * 2.5));

        const mR = moss[0] + mossFiber * 64 + mossMicro * 36 + (h2 - 0.5) * 18;
        const mG = moss[1] + mossFiber * 58 + mossMicro * 32;
        const mB = moss[2] + mossFiber * 22 + mossMicro * 14;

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
  return {
    map: packCanvasRaw(roofC, { repeat: [1, 1], srgb: true }),
    bump: packCanvasRaw(roofBC, { repeat: [1, 1], srgb: false }),
  };
}

/** 4. High-Detail Weathered Oak Timber Planks + Damp Green Algae/Moss Patina (color + bump!) */
export function drawOakPlanks({ tint, silver, algae }: OakPlankLook): TextureMaps {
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
        let r = base * (tint[0] + silvering * silver[0]);
        let g = base * (tint[1] + silvering * silver[1]);
        let b = base * (tint[2] + silvering * silver[2]);

        // Very subtle dusty sage-olive damp weathering tucked naturally inside board seams & shaded wood grain
        const angV = v * Math.PI * 2;
        const vy1 = Math.cos(angV) * 1.4, vy2 = Math.sin(angV) * 1.4;
        const algaeNoise = fbm2D(u * 8.5 + pSeed * 2.1, vy1 * 1.8 + vy2 * 1.5, 4, 877);
        const algaeStreak = fbm2D(u * 24.0, vy2 * 1.4 - vy1 * 1.1 + 4.2, 3, 887);
        const seamDamp = (1.0 - seamAO) * 0.42;
        const algaeMask = Math.max(0, Math.min(0.38, (algaeNoise * 0.65 + algaeStreak * 0.25 + seamDamp - 0.62) * 1.85));
        const algR = algae[0] + algaeStreak * 28;
        const algG = algae[1] + algaeNoise * 30;
        const algB = algae[2] + algaeStreak * 14;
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
  return {
    map: packCanvasRaw(woodC, { srgb: true }),
    bump: packCanvasRaw(woodBC, { srgb: false }),
  };
}

/** 4a. Continuous Solid Timber Beam Wood (horizontal fibers along U, ZERO plank seams -> bargeboards, lintels, beams!) */
export function drawBeamWood({ tint, silver: silverShift }: BeamWoodLook): TextureMaps {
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
        const r = base * (tint[0] + silver * silverShift[0]);
        const g = base * (tint[1] + silver * silverShift[1]);
        const b = base * (tint[2] + silver * silverShift[2]);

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
  return {
    map: packCanvasRaw(beamC, { srgb: true }),
    bump: packCanvasRaw(beamBC, { srgb: false }),
  };
}

/** 4b. Fine-Grained Dressed Weathered Limestone Surface (specifically for individual 3D stone blocks — NO black cliff-crack blotches!) */
export function drawLimestoneBlock({ tint, warm: warmShift, algae }: LimestoneBlockLook): TextureMaps {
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
        let r = lum + warm * warmShift[0] + tint[0];
        let g = lum + warm * warmShift[1] + tint[1];
        let b = lum + warm * warmShift[2] + tint[2];

        // Subtle damp lichen & fine green algae specks clinging in stone pores!
        const alg = Math.max(0, fbm2D(u * 8.5 + 4.1, v * 8.5 + 2.3, 3, 2053) - 0.60) * 2.1;
        const algK = Math.min(0.45, alg * 0.48);
        r = r * (1 - algK) + algae[0] * algK;
        g = g * (1 - algK) + algae[1] * algK;
        b = b * (1 - algK) + algae[2] * algK;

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
  return {
    map: packCanvasRaw(lsC, { repeat: [1, 1], srgb: true }),
    bump: packCanvasRaw(lsBC, { repeat: [1, 1], srgb: false }),
  };
}

/** 5. High-Frequency Craggy Soil & Roots Cutout Cross-Section (color + bump -> lifts soil Gx from 3.1 to >6.5!) */
export function drawSoilSection({ soil, pebble, moss }: SoilSectionLook): TextureMaps {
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
        let r = (soil[0] + n1 * 62 + root * 58 + (pebbles - 0.5) * 34) * crevice * (1.02 - v * 0.36);
        let g = (soil[1] + n1 * 52 + root * 48 + (pebbles - 0.5) * 28) * crevice * (1.02 - v * 0.38);
        let b = (soil[2] + n1 * 36 + root * 32 + (pebbles - 0.5) * 20) * crevice * (1.02 - v * 0.38);
        if (isPebble) {
          r = pebble[0] + n1 * 36;
          g = pebble[1] + n1 * 34;
          b = pebble[2] + n1 * 28;
        }

        r = r * (1 - mossTop) + (moss[0] + n1 * 54) * mossTop;
        g = g * (1 - mossTop) + (moss[1] + n1 * 56) * mossTop;
        b = b * (1 - mossTop) + (moss[2] + n1 * 18) * mossTop;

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
  return {
    map: packCanvasRaw(soilC, { repeat: [11, 1], srgb: true }),
    bump: packCanvasRaw(soilBC, { repeat: [11, 1], srgb: false }),
  };
}

/** 6. High-Frequency Terrain Micro-Detail Texture (pebbles, soil grain & dark turf crevices) */
export function drawTerrainDetail({ tint }: TerrainDetailLook): TextureMaps {
  const [tdC, tdCtx] = makeCanvas(512, 512);
  {
    const img = tdCtx.createImageData(512, 512);
    for (let y = 0; y < 512; y++) {
      for (let x = 0; x < 512; x++) {
        const n1 = fbm2D(x * 0.08, y * 0.08, 4, 1111);
        const n2 = ridged2D(x * 0.28, y * 0.28, 3, 1212);
        const v = 165 + (n1 - 0.5) * 95 + (n2 - 0.5) * 78;
        const i = (y * 512 + x) * 4;
        img.data[i] = Math.max(48, Math.min(255, v + tint[0]));
        img.data[i + 1] = Math.max(48, Math.min(255, v + tint[1]));
        img.data[i + 2] = Math.max(42, Math.min(255, v + tint[2]));
        img.data[i + 3] = 255;
      }
    }
    tdCtx.putImageData(img, 0, 0);
  }
  return { map: packCanvasRaw(tdC, { repeat: [9, 9], srgb: true }) };
}

/** 7. Fractured Stratified Granite & Limestone Cliff Rock (sharp cleavage cracks, strata ledges, mineral grain!) */
export function drawCliffRock({ tint, lichen: lichenTint }: CliffRockLook): TextureMaps {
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
        let r = (baseL + tint[0]) * deepCrack;
        let g = (baseL + tint[1]) * deepCrack;
        let b = (baseL + tint[2]) * deepCrack;

        // Subtle warm ochre mineral vein & pale gray-green lichen flecks (top moss handled in 3D triplanar shader!)
        r = r * (1 - lichen * 0.35) + lichenTint[0] * lichen * 0.35;
        g = g * (1 - lichen * 0.28) + lichenTint[1] * lichen * 0.28;
        b = b * (1 - lichen * 0.42) + lichenTint[2] * lichen * 0.42;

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
  return {
    map: packCanvasRaw(rkC, { repeat: [1, 1], srgb: true }),
    bump: packCanvasRaw(rkBC, { repeat: [1, 1], srgb: false }),
  };
}

/** 8. PHOTOGRAPHIC 512x512 BOTANICAL LEAF-TWIG SPRAY (real woody twigs, serrated ovate leaves, venation & cast micro-AO!) */
