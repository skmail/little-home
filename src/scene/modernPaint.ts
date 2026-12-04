import { fbm2D, mulberry32, smoothstep } from './noise';
import { PaintCanvas } from './paintCanvas';

/*
 * The modern building's painted maps (board-formed concrete, rain streaks, warm oak, interior
 * plaster) as plain pixels: no DOM and no three.js, so the paint worker runs them during the texture
 * forge (~240 ms on the desktop main thread, measured 2026-12-04). modernBuilding.ts turns the
 * pixels into textures.
 */

/** Converts a scalar heightfield (0..1) into a crisp tangent-space RGB normal map via wrapped Sobel filter. */
function heightToNormalCanvas(heights: Float32Array, size: number, strength: number): PaintCanvas {
  const c = new PaintCanvas();
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const at = (x: number, y: number) => heights[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = at(x - 1, y - 1), tc = at(x, y - 1), tr = at(x + 1, y - 1);
      const ml = at(x - 1, y),                        mr = at(x + 1, y);
      const bl = at(x - 1, y + 1), bc = at(x, y + 1), br = at(x + 1, y + 1);
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const dz = 1.0;
      const inv = 1.0 / Math.hypot(dx, dy, dz);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round((-dx * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round((dy * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round((dz * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export function paintBoardConcrete(): PaintCanvas[] {
  const size = 512;
  const colCanvas = new PaintCanvas();
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);

  const rghCanvas = new PaintCanvas();
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rCtx = rghCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const heights = new Float32Array(size * size);

  // Broad architectural cast-in-place panel courses (4 large smooth panels, NOT busy wood planks!)
  const panelCount = 4;
  const panelH = size / panelCount;

  for (let y = 0; y < size; y++) {
    const panelIdx = Math.floor(y / panelH);
    const localY = (y % panelH) / panelH;
    const seamDist = Math.min(localY, 1 - localY);
    const hSeam = 1.0 - smoothstep(0.0, 0.012, seamDist);
    const panelHash = (((Math.sin(panelIdx * 12.9898 + 4.1) * 43758.5453) % 1) + 1) % 1;
    const panelShift = (panelIdx % 2) * 0.5;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const au = u * Math.PI * 2;
      const av = v * Math.PI * 2;
      const cu = Math.cos(au), su = Math.sin(au);
      const cv = Math.cos(av), sv = Math.sin(av);

      // Soft silky troweled architectural concrete clouding (low contrast, painterly mineral blend)
      const macro = fbm2D(cu * 1.2 + cv * 0.6 + 3.1, su * 1.2 + sv * 0.6 - 1.9, 3, 41);
      const mid = fbm2D(cu * 3.2 - sv * 1.6 + 7.2, su * 3.2 + cv * 1.6 + 2.4, 3, 73);
      const fine = fbm2D(cu * 11.0 + cv * 5.0, su * 11.0 + sv * 5.0, 2, 109);
      const rainWash = fbm2D(cu * 5.5 + 1.3, sv * 0.9 + 5.7, 2, 137);

      // Whisper-subtle vertical panel joint
      const buttPhase = ((u * 2.0 + panelShift) % 1.0 + 1.0) % 1.0;
      const vSeam = 1.0 - smoothstep(0.0, 0.006, Math.min(buttPhase, 1.0 - buttPhase));

      // Delicate subtle architectural tie-rod dimples (small & understated)
      const tieU = (((u * 2.0 + (panelIdx % 2) * 0.5 + 0.25) % 1.0) + 1.0) % 1.0 - 0.5;
      const tieV = localY - 0.5;
      const tieR = Math.hypot(tieU * 2.0, tieV * 0.95);
      const tieHole = 1.0 - smoothstep(0.010, 0.024, tieR);

      const seamMask = Math.max(hSeam, vSeam * 0.65);
      // Smooth architectural fair-faced warm-grey concrete (#c9c4bb .. #dbd6ce) with rich velvety midtones!
      let shade = 0.77 + (macro - 0.5) * 0.12 + (mid - 0.5) * 0.05 + (fine - 0.5) * 0.025;
      shade += (panelHash - 0.5) * 0.024;
      shade -= (rainWash - 0.5) * 0.036;
      shade -= seamMask * 0.055;
      shade -= tieHole * 0.10;

      const warmShift = (macro - 0.5) * 0.025;
      const r = Math.max(0, Math.min(255, Math.round(shade * (244 + warmShift * 26))));
      const g = Math.max(0, Math.min(255, Math.round(shade * (238 + warmShift * 14))));
      const b = Math.max(0, Math.min(255, Math.round(shade * (226 - warmShift * 16))));

      const hVal = 0.56 + (mid - 0.5) * 0.06 + (fine - 0.5) * 0.04 - seamMask * 0.16 - tieHole * 0.22;
      heights[y * size + x] = Math.max(0, Math.min(1, hVal));

      const rough = Math.max(
        0,
        Math.min(255, Math.round((0.74 + (macro - 0.5) * 0.08 + (fine - 0.5) * 0.05 + seamMask * 0.08) * 255))
      );

      const idx = (y * size + x) * 4;
      cImg.data[idx] = r;
      cImg.data[idx + 1] = g;
      cImg.data[idx + 2] = b;
      cImg.data[idx + 3] = 255;

      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  return [colCanvas, heightToNormalCanvas(heights, size, 1.35), rghCanvas];
}

export function paintWarmOakInterior(): PaintCanvas[] {
  const size = 512;
  const colCanvas = new PaintCanvas();
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);

  const rghCanvas = new PaintCanvas();
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rCtx = rghCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const heights = new Float32Array(size * size);

  const planks = 12;
  const pW = size / planks;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Periodic coordinates along Y so wood grain tiles 100% seamlessly with zero horizontal repeat seam
    const vyA = Math.sin(v * Math.PI * 2) * 0.95;
    const vyB = Math.cos(v * Math.PI * 2) * 0.95;
    for (let x = 0; x < size; x++) {
      const pIdx = Math.floor(x / pW);
      const localX = (x % pW) / pW;
      const pSeed = (((Math.sin(pIdx * 19.3 + 2.7) * 43758.5453) % 1) + 1) % 1;
      const rawBoard = v * 2.0 + pSeed * 1.7;
      const buttV = ((rawBoard % 1.0) + 1.0) % 1.0;
      // Crisp hairline micro-bevel plank joints (flat sanded hardwood, NOT deep embossed bricks!)
      const seamX = 1.0 - smoothstep(0.0, 0.018, Math.min(localX, 1 - localX));
      const seamY = 1.0 - smoothstep(0.0, 0.0055, Math.min(buttV, 1 - buttV));
      const seam = Math.max(seamX, seamY * 0.85);

      // Modulo 2 board slot so plank tone wraps seamlessly across the v=0/1 tile boundary
      const boardSlot = ((Math.floor(rawBoard) % 2) + 2) % 2;
      const boardId = pIdx * 7 + boardSlot;
      const bTone = (((Math.sin(boardId * 41.7 + 1.3) * 43758.5453) % 1) + 1) % 1;
      // Realistic cathedral wood grain rings stretched smoothly along Y (seamless periodic sampling)
      const gBase = fbm2D(localX * 4.8 + boardId * 3.1 + vyA * 0.55, vyB * 1.35 + boardId * 1.7, 3, 211);
      const rings = Math.sin((localX * 8.5 + gBase * 5.8) * Math.PI) * 0.5 + 0.5;
      const fiber = fbm2D(x * 0.28 + boardId, vyA * 3.6 + vyB * 3.6 + boardId * 2.1, 2, 317);

      const tone = 0.74 + (bTone - 0.5) * 0.14 + (rings - 0.5) * 0.12 + (fiber - 0.5) * 0.06 - seam * 0.26;
      const idx = (y * size + x) * 4;
      cImg.data[idx] = Math.max(0, Math.min(255, Math.round(tone * 246)));
      cImg.data[idx + 1] = Math.max(0, Math.min(255, Math.round(tone * 188)));
      cImg.data[idx + 2] = Math.max(0, Math.min(255, Math.round(tone * 106)));
      cImg.data[idx + 3] = 255;

      // Flat sanded oak planks with only subtle fine wood pore micro-relief and crisp hairline seam recess
      heights[y * size + x] = Math.max(
        0,
        Math.min(1, 0.62 + (rings - 0.5) * 0.022 + (fiber - 0.5) * 0.018 - seam * 0.16)
      );

      // Natural satin-matte oiled European oak roughness directly in [0.74..0.94] (material uses roughness: 1.0)
      const rgh = Math.max(0, Math.min(255, Math.round((0.78 + (rings - 0.5) * 0.07 + seam * 0.14) * 255)));
      rImg.data[idx] = rgh;
      rImg.data[idx + 1] = rgh;
      rImg.data[idx + 2] = rgh;
      rImg.data[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  return [colCanvas, heightToNormalCanvas(heights, size, 0.95), rghCanvas];
}

export function paintWeatherStreak(): PaintCanvas[] {
  const W = 1024;
  const H = 512;
  const hash = (i: number, j: number, seed: number) => {
    let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  // Value noise on a lattice of `px` x `py` cells that wraps, so the texture tiles.
  const vnoise = (x: number, y: number, px: number, py: number, seed: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const x0 = ((xi % px) + px) % px, x1 = (x0 + 1) % px;
    const y0 = ((yi % py) + py) % py, y1 = (y0 + 1) % py;
    const a = hash(x0, y0, seed), b = hash(x1, y0, seed);
    const c = hash(x0, y1, seed), d = hash(x1, y1, seed);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };

  // --- R: paint each run from the edge (row 0) down ---
  const runs = new Float32Array(W * H);
  const rng = mulberry32(9127);
  const maxLen = H * 0.86; // every run ends before the tile repeats
  const paintRun = (x0: number, len: number, halfW: number, amp: number, id: number) => {
    for (let y = 0; y < len; y++) {
      const t = y / len;
      const xc = x0 + (vnoise(y / 46, id * 0.37, 64, 64, 17) - 0.5) * 16 * t;
      const w = Math.max(0.7, halfW * (1 - 0.72 * Math.pow(t, 1.3)));
      // Strong under the edge, thinner on the way, a crisp rounded tip; it breaks up along the way.
      const a =
        amp * (0.38 + 0.62 * (1 - t)) * (1 - smoothstep(0.93, 1.0, t)) * (0.7 + 0.3 * vnoise(y / 7, id * 0.61, 128, 64, 29));
      const reach = Math.ceil(w * 2.2);
      for (let dx = -reach; dx <= reach; dx++) {
        const x = (((Math.round(xc) + dx) % W) + W) % W;
        const q = (Math.round(xc) + dx - xc) / w;
        const val = a * Math.exp(-q * q * 1.6);
        const idx = y * W + x;
        runs[idx] = 1 - (1 - runs[idx]) * (1 - val);
      }
    }
  };
  for (let n = 0; n < 62; n++) {
    // Mostly short, narrow runs; a few long ones. Runs come in loose groups, with clean wall between.
    const len = (0.08 + 0.92 * Math.pow(rng(), 2.6)) * maxLen;
    const halfW = 0.9 + Math.pow(rng(), 2.6) * 6.5;
    const x0 = (Math.floor(rng() * 9) / 9 + (rng() - 0.5) * 0.085) * W;
    paintRun(x0, len, halfW, 0.30 + 0.60 * rng(), n);
  }
  for (let n = 0; n < 14; n++) {
    paintRun(rng() * W, (0.55 + 0.45 * rng()) * maxLen, 16 + rng() * 22, 0.16 + 0.14 * rng(), 200 + n);
  }

  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const wash = vnoise(u * 5, v * 2, 5, 2, 71) * 0.6 + vnoise(u * 20, v * 2, 20, 2, 83) * 0.4;
      const grain =
        vnoise(u * 128, v * 64, 128, 64, 97) * 0.34 +
        vnoise(u * 256, v * 128, 256, 128, 101) * 0.36 +
        vnoise(u * 512, v * 256, 512, 256, 113) * 0.30;
      const idx = (y * W + x) * 4;
      data[idx] = Math.round(Math.min(1, runs[y * W + x]) * 255);
      data[idx + 1] = Math.round(wash * 255);
      data[idx + 2] = Math.round(grain * 255);
      data[idx + 3] = 255;
    }
  }
  return [PaintCanvas.from(W, H, new Uint8ClampedArray(data.buffer))];
}

export function paintInteriorWall(): PaintCanvas[] {
  const S = 512;
  const c = new PaintCanvas();
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const heights = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    // v = 1 at top ceiling cove, 0 at floor baseboard
    const v = 1.0 - y / (S - 1);
    const coveGlow = 0.80 + 0.20 * Math.pow(v, 1.25) - (1.0 - smoothstep(0.0, 0.11, v)) * 0.11;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      // Soft hand-troweled limewash clouds + fine mineral plaster micro-grain
      const broad = fbm2D(x * 0.016 + 1.4, y * 0.016 + 3.2, 3, 503);
      const trowel = fbm2D(x * 0.045 + broad * 1.4, y * 0.032 - broad * 0.9, 3, 619);
      const grain = fbm2D(x * 0.16 + 4.1, y * 0.16 + 2.7, 2, 743);
      // Gentle architectural wall-wash scallop from recessed ceiling downlights
      const wash = 0.95 + 0.06 * Math.cos((u * 3.0) * Math.PI * 2) * Math.pow(v, 1.5);
      const t = coveGlow * wash + (broad - 0.5) * 0.065 + (trowel - 0.5) * 0.048 + (grain - 0.5) * 0.025;
      const idx = (y * S + x) * 4;
      // Soft, warm creamy linen / sunlit travertine limewash (never harsh yellow/orange!)
      img.data[idx] = Math.max(0, Math.min(255, Math.round(t * 248)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(t * 235)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(t * 214)));
      img.data[idx + 3] = 255;

      heights[y * S + x] = 0.5 + (broad - 0.5) * 0.22 + (trowel - 0.5) * 0.34 + (grain - 0.5) * 0.26;
    }
  }
  ctx.putImageData(img, 0, 0);
  return [c, heightToNormalCanvas(heights, S, 1.65)];
}
