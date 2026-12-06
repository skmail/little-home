// Island heightfield, river centerline, path masks, mill race/brook water levels, and water surface queries.
import { clamp, distanceToPolyline, fbm2D, lerp, ridged2D, smoothstep } from '../noise';
import { SCENE_PARAMS, type SceneVariant } from '../params';
import { plateTopHeightAt } from '../plate';
import {
  HEADRACE,
  HEADRACE_HALF_WIDTH,
  LAYOUT,
  MILL_POND,
  MODERN_BROOK,
  MODERN_BROOK_HALF_WIDTH,
  TAILRACE,
  TAILRACE_HALF_WIDTH,
} from '../layout';

let activeTerrainVariant: SceneVariant = 'classic';
export function setTerrainVariant(variant: SceneVariant): void {
  activeTerrainVariant = variant;
}
export function getActiveTerrainVariant(): SceneVariant {
  return activeTerrainVariant;
}

// S-curve river centerline aligned from iter15 silhouette_iou (lower reach +0.28 right to fix lower_river dxPx=-13.7!)
export const RIVER_CENTERLINE: ReadonlyArray<[number, number]> = [
  [4.18, -8.5],
  [3.62, -6.5],
  [2.98, -4.6],
  [2.62, -2.4],
  [2.25, -0.2],
  [1.85, 1.45],
  [1.3, 3.05],
  [0.42, 4.75],
  [-0.50, 6.55],
  [-1.02, 8.7],
];

// Winding dirt footpaths: village courtyard -> bridge -> castle steps -> front-right rim
export const PATH_LEFT: ReadonlyArray<[number, number]> = [
  [-3.3, 3.0],
  [-2.7, 2.3],
  [-2.2, 1.2],
  [-1.5, 0.8],
  [-0.6, 1.25],
  [0.2, 1.9],
];

export const PATH_RIGHT: ReadonlyArray<[number, number]> = [
  [3.35, 2.7],
  [4.1, 3.05],
  [4.8, 3.6],
  [5.45, 4.45],
  [6.0, 5.3],
  [6.35, 5.75],
];

export const PATH_CASTLE_BRANCH: ReadonlyArray<[number, number]> = [
  [4.15, 3.05],
  [4.75, 2.10],
  [5.28, 1.22],
  [5.68, 0.42],
  [5.88, -0.10],
];

// The two falls: the window in river t over which the bed ramps down, and the total drop.
// The water surface (river.ts) drops inside the same window, but over a much shorter run.
export const RIVER_FALLS = [
  { t0: 0.19, t1: 0.245, drop: 0.34 },
  { t0: 0.725, t1: 0.775, drop: 0.42 },
] as const;

export interface RiverSample {
  dist: number;
  t: number; // 0 (back) .. 1 (front)
  halfWidth: number;
  waterY: number;
  slope: number; // >0 at waterfalls/cascades
  inEddy: number; // 0..1 for front-left side rock pool
}

export function getRiverSample(x: number, z: number): RiverSample {
  const { dist, t } = distanceToPolyline(x, z, RIVER_CENTERLINE);

  // Upper river wider & prominent (fixes R1C2 blue deficit!), tighter under bridge, widening at front outlet
  let halfWidth = 0.72;
  halfWidth += 0.3 * (1 - smoothstep(0.0, 0.42, t));             // wide sparkling upper rapids basin!
  halfWidth -= 0.14 * Math.exp(-Math.pow((t - 0.54) / 0.12, 2));  // narrows gracefully under bridge
  halfWidth += 0.62 * smoothstep(0.72, 0.98, t);                  // fans out at front pool

  // Sharper 3D stepped waterfall elevation profile (true vertical cascade ledges!) staying cleanly above riverbed & plate rim
  const drop1 = smoothstep(RIVER_FALLS[0].t0, RIVER_FALLS[0].t1, t);
  const drop2 = smoothstep(RIVER_FALLS[1].t0, RIVER_FALLS[1].t1, t);
  const gentleSlope = t * 0.06;
  const outletDrop = smoothstep(0.86, 0.99, t) * 0.05;
  const waterY = 1.16 - drop1 * RIVER_FALLS[0].drop - drop2 * RIVER_FALLS[1].drop - gentleSlope - outletDrop;

  // Crisp cascade peaks at upper waterfall (t=0.22) and lower waterfall (t=0.70)
  const c1 = Math.exp(-Math.pow((t - 0.22) / 0.036, 2));
  const c2 = Math.exp(-Math.pow((t - 0.75) / 0.032, 2));
  const slope = clamp(c1 * 0.95 + c2 * 1.0, 0, 1);

  // Open rock-rimmed front-left eddy pool around (-1.65, 5.45) with smooth natural bank roll-off
  const ed = Math.hypot((x - LAYOUT.eddy.x) * 0.95, (z - LAYOUT.eddy.z) * 1.12);
  const inEddy = 1 - smoothstep(0.58, 1.12, ed);

  return { dist, t, halfWidth, waterY, slope, inEddy };
}

export function getPathMask(x: number, z: number): number {
  const d1 = distanceToPolyline(x, z, PATH_LEFT).dist;
  const d2 = distanceToPolyline(x, z, PATH_RIGHT).dist;
  const d3 = distanceToPolyline(x, z, PATH_CASTLE_BRANCH).dist;
  // Tighter winding village lane so lush mossy gardens hug right up to cottage & mill walls!
  const dCourt = Math.hypot((x - LAYOUT.yard.x) * 0.85, (z - LAYOUT.yard.z) * 1.3);
  const m1 = 1 - smoothstep(0.24, 0.54, d1);
  const m2 = 1 - smoothstep(0.28, 0.62, d2);
  const m3 = 1 - smoothstep(0.26, 0.56, d3);
  const mC = 1 - smoothstep(0.45, 0.98, dCourt);
  return Math.max(m1, m2, m3, mC * 0.78);
}

export function getIslandRadiusAtAngle(angle: number): number {
  const base = SCENE_PARAMS.island.radius;
  const wobble =
    Math.sin(angle * 5 + 0.6) * 0.08 +
    Math.cos(angle * 11 - 0.3) * 0.05 +
    Math.sin(angle * 19 + 1.2) * 0.03;
  return base + wobble;
}

export function groundBeforeTailrace(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const base = SCENE_PARAMS.island.edgeBaseY + SCENE_PARAMS.island.soilHeight; // ~0.86

  // Organic undulating hills
  const nBroad = fbm2D(x * 0.22 + 3.1, z * 0.22 - 1.7, 4, 17);
  const nDetail = fbm2D(x * 0.75 - 4.2, z * 0.75 + 2.3, 3, 29);
  let h = base + (nBroad - 0.42) * 0.55 + (nDetail - 0.5) * 0.14;

  // 1. Back-left forest hill rises behind the village
  const forestDist = Math.hypot((x + 4.4) * 0.75, (z + 4.8) * 0.85);
  const forestLift = (1 - smoothstep(1.2, 5.2, forestDist)) * 0.92;
  h += forestLift;

  // 2. Village terrace: gently flattened platform around the 3 cottages so foundations sit solidly
  const villDist = Math.hypot((x + 3.2) * 0.6, (z - 0.6) * 0.62);
  const villFlat = 1 - smoothstep(1.5, 2.7, villDist);
  h = lerp(h, 1.02 + (nDetail - 0.5) * 0.05, villFlat * 0.75);

  // 3. Stepped rocky crag under the ruined castle — slightly tighter so exposed fractured granite boulders sit proudly on front!
  const cragDist = Math.hypot((x - LAYOUT.crag.x) * 0.95, (z - LAYOUT.crag.z) * 1.0);
  const cragRock = ridged2D(x * 0.55 + 2, z * 0.55 - 1, 3, 77);
  const cragLift = (1 - smoothstep(0.9, 3.3, cragDist)) * (1.2 + cragRock * 0.3);
  const cragTop = 1 - smoothstep(1.35, 2.15, cragDist);
  h += cragLift;
  h = lerp(h, 1.86, cragTop * 0.85);

  // 4. Front-right wildflower mound & front-left mossy bank
  const rightMeadow = (1 - smoothstep(0.8, 4.0, Math.hypot(x - 3.6, z - 4.3))) * 0.32;
  const leftBank = (1 - smoothstep(0.8, 3.8, Math.hypot(x + 4.2, z - 3.8))) * 0.28;
  h += rightMeadow + leftBank;

  // 5. Gently taper near outer edge of island (except where rocky crag is)
  const edgeFade = smoothstep(7.2, 8.4, r);
  h = lerp(h, Math.max(0.82, h - 0.18), edgeFade * 0.5);

  // 6. Carve the S-curve river gorge cleanly!
  const riv = getRiverSample(x, z);
  // Ensure upper-reach riverbanks rise naturally above the elevated rear waterline so water is always
  // contained inside solid mossy banks with zero overhanging fin or empty gap at the rear cutaway!
  if (riv.t < 0.30) {
    const upperW = 1 - smoothstep(0.14, 0.30, riv.t);
    const bankShoulder = 1 - smoothstep(riv.halfWidth * 1.15, riv.halfWidth * 2.55, riv.dist);
    const minBankY = riv.waterY + 0.18 + (nDetail - 0.5) * 0.06;
    if (h < minBankY) {
      h = lerp(h, minBankY, upperW * bankShoulder);
    }
  }
  const bankFactor = 1 - smoothstep(riv.halfWidth * 0.58, riv.halfWidth * 1.38, riv.dist);
  const bedDepth = 0.42 + 0.16 * (1 - smoothstep(0, riv.halfWidth * 0.6, riv.dist));
  const targetBedY = riv.waterY - bedDepth;
  h = lerp(h, targetBedY, bankFactor);

  // 7. Carve the small front-left rock eddy pool
  if (riv.inEddy > 0.001) {
    h = lerp(h, 0.24, riv.inEddy * 0.92);
  }

  // Front river mouth: keep riverbed cobbles above the plate well until r=8.46, then tuck cleanly under the plate rim!
  if (z > 5.0 && r > 7.7 && riv.dist < riv.halfWidth * 1.25) {
    const py = plateTopHeightAt(r);
    const channelW = 1 - smoothstep(riv.halfWidth * 0.85, riv.halfWidth * 1.25, riv.dist);
    const rimTuck = smoothstep(8.46, 8.61, r);
    const floorY = lerp(Math.max(h, py + 0.015), py - 0.018, rimTuck);
    h = lerp(h, floorY, channelW);
  }

  return Math.max(0.145, h);
}

// Water level along the mill tailrace, at TAIL_STEPS + 1 even steps of the polyline parameter.
const TAIL_STEPS = 32;
let tailLevels: Float32Array | null = null;

export function tailraceLevels(): Float32Array {
  if (tailLevels) return tailLevels;
  const lv = new Float32Array(TAIL_STEPS + 1);
  const atRiver = new Uint8Array(TAIL_STEPS + 1);
  const segCount = TAILRACE.length - 1;
  const [ex, ez] = TAILRACE[segCount];
  // The stream ends just under the river surface, so its end is never seen as a cut edge.
  const riverLevel = getRiverSample(ex, ez).waterY - 0.01;
  for (let i = 0; i <= TAIL_STEPS; i++) {
    const u = Math.min(segCount - 1e-6, (i / TAIL_STEPS) * segCount);
    const k = Math.floor(u);
    const [ax, az] = TAILRACE[k];
    const [bx, bz] = TAILRACE[k + 1];
    const x = lerp(ax, bx, u - k);
    const z = lerp(az, bz, u - k);
    const len = Math.hypot(bx - ax, bz - az);
    const nx = -(bz - az) / len;
    const nz = (bx - ax) / len;
    // The water is level across the ribbon, so it must sit below the ground on both sides of it.
    let ground = Infinity;
    for (let o = -1; o <= 1; o++) {
      ground = Math.min(ground, groundBeforeTailrace(x + nx * o * TAILRACE_HALF_WIDTH, z + nz * o * TAILRACE_HALF_WIDTH));
    }
    // Through the river bank the stream is already at river level and flat. A stream that still slopes at
    // the mouth takes the light at another angle than the river, and the join shows as a line.
    const riv = getRiverSample(x, z);
    atRiver[i] = riv.dist < riv.halfWidth * 1.42 ? 1 : 0;
    lv[i] = atRiver[i] ? riverLevel : Math.max(riverLevel, ground - 0.05);
    // Water only runs downhill.
    if (i > 0) lv[i] = Math.min(lv[i], lv[i - 1]);
  }
  // Round the steps off (a 3-tap mean of a falling series still falls); the mouth stays pinned.
  const sm = new Float32Array(TAIL_STEPS + 1);
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i <= TAIL_STEPS; i++) {
      sm[i] = atRiver[i] ? riverLevel : (lv[Math.max(0, i - 1)] + lv[i] + lv[Math.min(TAIL_STEPS, i + 1)]) / 3;
    }
    lv.set(sm);
  }
  tailLevels = lv;
  return lv;
}

/** Water level of the mill tailrace at polyline parameter t (0 wheel pit .. 1 river). */
export function getTailraceWaterY(t: number): number {
  const lv = tailraceLevels();
  const u = clamp(t, 0, 1) * TAIL_STEPS;
  const k = Math.min(TAIL_STEPS - 1, Math.floor(u));
  return lerp(lv[k], lv[k + 1], u - k);
}

/** Water level of the mill headrace leat at polyline parameter t (0 upper river intake .. 1 mill chute). */
export function getHeadraceWaterY(t: number): number {
  const startY = getRiverSample(HEADRACE[0][0], HEADRACE[0][1]).waterY - 0.008; // ~1.15m matching upper river!
  const endY = 1.055; // gently slopes downhill into the breastshot wooden sluice chute!
  return lerp(startY, endY, clamp(t, 0, 1));
}

/** Water level of the continuous modern garden brook at polyline parameter t (0 upper river .. 1 lower river). */
export function getModernBrookWaterY(t: number): number {
  const startY = getRiverSample(MODERN_BROOK[0][0], MODERN_BROOK[0][1]).waterY - 0.008;
  const last = MODERN_BROOK[MODERN_BROOK.length - 1];
  const endY = getRiverSample(last[0], last[1]).waterY - 0.006;
  const u = clamp(t, 0, 1);
  // Gentle upper glide + natural rocky riffle drop through the mid bend (t ~ 0.48..0.82) into lower river
  const profile = u * 0.55 + smoothstep(0.35, 0.85, u) * 0.45;
  return lerp(startY, endY, profile);
}

export function getTerrainHeight(x: number, z: number): number {
  let h = groundBeforeTailrace(x, z);
  if (activeTerrainVariant === 'modern' || activeTerrainVariant === 'train') {
    // Single continuous carved brook bed along MODERN_BROOK (eliminates classic wheelpit gap!)
    const mb = distanceToPolyline(x, z, MODERN_BROOK);
    if (mb.dist < MODERN_BROOK_HALF_WIDTH * 2.5) {
      const wY = getModernBrookWaterY(mb.t);
      const bankEnv = smoothstep(MODERN_BROOK_HALF_WIDTH * 0.85, MODERN_BROOK_HALF_WIDTH * 1.40, mb.dist)
                    * (1 - smoothstep(MODERN_BROOK_HALF_WIDTH * 1.40, MODERN_BROOK_HALF_WIDTH * 2.45, mb.dist))
                    * smoothstep(0.04, 0.12, mb.t)
                    * (1 - smoothstep(0.88, 0.98, mb.t));
      const minEmbankY = wY + 0.10;
      if (h < minEmbankY) h = lerp(h, minEmbankY, bankEnv * 0.88);
      if (mb.dist < MODERN_BROOK_HALF_WIDTH * 1.30) {
        const bed = wY - 0.24;
        const chan = 1 - smoothstep(0.16, MODERN_BROOK_HALF_WIDTH * 1.30, mb.dist);
        if (bed < h) h = lerp(h, bed, chan);
      }
    }
    return h;
  }
  // 8a. Carved mill headrace leat from the upper river (above upper waterfall) straight to the waterwheel chute!
  const hr = distanceToPolyline(x, z, HEADRACE);
  if (hr.dist < HEADRACE_HALF_WIDTH * 2.5) {
    const wY = getHeadraceWaterY(hr.t);
    // Keep outer earthen leat embankments smoothly above waterline so water is always neatly contained in mossy banks
    const bankEnv = smoothstep(HEADRACE_HALF_WIDTH * 0.85, HEADRACE_HALF_WIDTH * 1.40, hr.dist)
                  * (1 - smoothstep(HEADRACE_HALF_WIDTH * 1.40, HEADRACE_HALF_WIDTH * 2.45, hr.dist))
                  * smoothstep(0.06, 0.16, hr.t);
    const minEmbankY = wY + 0.11;
    if (h < minEmbankY) h = lerp(h, minEmbankY, bankEnv * 0.92);
    // Carve wide, deep water channel bed cleanly below headrace surface (zero terrain bridge poke-through!)
    if (hr.dist < HEADRACE_HALF_WIDTH * 1.32) {
      const bed = wY - 0.28;
      const chan = 1 - smoothstep(0.18, HEADRACE_HALF_WIDTH * 1.32, hr.dist);
      if (bed < h) h = lerp(h, bed, chan);
    }
  }
  // 8b. Carved millpond / wheelpit basin directly under the wooden waterwheel
  const pondDist = Math.hypot(x - MILL_POND.x, z - MILL_POND.z);
  if (pondDist < MILL_POND.r) {
    const pondBed = getTailraceWaterY(0.0) - 0.24;
    const pondCarve = 1 - smoothstep(MILL_POND.r * 0.44, MILL_POND.r, pondDist);
    if (pondBed < h) h = lerp(h, pondBed, pondCarve);
  }
  // 8c. Mill tailrace: continuous carved channel from the millpond down to the river (zero grass poke-through!)
  const tr = distanceToPolyline(x, z, TAILRACE);
  if (tr.dist < TAILRACE_HALF_WIDTH * 1.15) {
    const bed = getTailraceWaterY(tr.t) - 0.14;
    const chan = 1 - smoothstep(0.14, TAILRACE_HALF_WIDTH * 1.15, tr.dist);
    if (bed < h) h = lerp(h, bed, chan);
  }
  return h;
}

export interface WaterSurfaceQuery {
  inWater: boolean;
  waterY: number;
  flowX: number;
  flowZ: number;
  turbulence: number;
}

const WATER_FALL_RUN = 0.015;

/**
 * Exact unified water surface sampler across river, waterfalls, front rock eddy pool,
 * modern/train garden brook, and classic mill pond/races. Writes into `out` (zero allocations!).
 */
export function getWaterSurfaceAt(
  x: number,
  z: number,
  variant: SceneVariant,
  out: WaterSurfaceQuery
): WaterSurfaceQuery {
  out.inWater = false;
  out.waterY = -10;
  out.flowX = 0;
  out.flowZ = 0;
  out.turbulence = 0;

  // 1. Main river channel (matching river.ts sharp waterfall step surface!)
  const riv = getRiverSample(x, z);
  if (riv.dist < riv.halfWidth * 1.22) {
    const jitter = (fbm2D(x * 1.9, z * 1.9, 2, 97) - 0.5) * 0.012;
    let wy = riv.waterY;
    for (const f of RIVER_FALLS) {
      const lip = (f.t0 + f.t1) / 2 + jitter - WATER_FALL_RUN / 2;
      const d = clamp((riv.t - lip) / WATER_FALL_RUN, 0, 1);
      wy += f.drop * (smoothstep(f.t0, f.t1, riv.t) - d * d * (3 - 2 * d));
    }
    // Downstream tangent direction from RIVER_CENTERLINE
    const segCount = RIVER_CENTERLINE.length - 1;
    const idx = Math.min(segCount - 1, Math.max(0, Math.floor(riv.t * segCount)));
    const fx = RIVER_CENTERLINE[idx + 1][0] - RIVER_CENTERLINE[idx][0];
    const fz = RIVER_CENTERLINE[idx + 1][1] - RIVER_CENTERLINE[idx][1];
    const fLen = Math.hypot(fx, fz) || 1;
    out.inWater = true;
    out.waterY = wy;
    out.flowX = fx / fLen;
    out.flowZ = fz / fLen;
    out.turbulence = clamp(0.18 + riv.slope * 0.82, 0, 1);
  }

  // 2. Front-left sheltered rock eddy pool (y = 0.52)
  if (riv.inEddy > 0.14) {
    const eddyY = 0.52;
    if (!out.inWater || eddyY > out.waterY) {
      out.inWater = true;
      out.waterY = eddyY;
      out.flowX = 0;
      out.flowZ = 0;
      out.turbulence = 0.04;
    }
  }

  // 3. Variant-specific brooks & mill races
  if (variant === 'modern' || variant === 'train') {
    const mb = distanceToPolyline(x, z, MODERN_BROOK);
    if (mb.dist < MODERN_BROOK_HALF_WIDTH * 1.25) {
      const wy = getModernBrookWaterY(mb.t);
      if (!out.inWater || wy > out.waterY) {
        const segs = MODERN_BROOK.length - 1;
        const idx = Math.min(segs - 1, Math.max(0, Math.floor(mb.t * segs)));
        const fx = MODERN_BROOK[idx + 1][0] - MODERN_BROOK[idx][0];
        const fz = MODERN_BROOK[idx + 1][1] - MODERN_BROOK[idx][1];
        const fLen = Math.hypot(fx, fz) || 1;
        out.inWater = true;
        out.waterY = wy;
        out.flowX = fx / fLen;
        out.flowZ = fz / fLen;
        out.turbulence = 0.22;
      }
    }
  } else {
    const hr = distanceToPolyline(x, z, HEADRACE);
    if (hr.dist < HEADRACE_HALF_WIDTH * 1.25) {
      const wy = getHeadraceWaterY(hr.t);
      if (!out.inWater || wy > out.waterY) {
        out.inWater = true;
        out.waterY = wy;
        out.turbulence = 0.16;
      }
    }
    const pondDist = Math.hypot(x - MILL_POND.x, z - MILL_POND.z);
    if (pondDist < MILL_POND.r * 0.96) {
      const wy = getTailraceWaterY(0.0);
      if (!out.inWater || wy > out.waterY) {
        out.inWater = true;
        out.waterY = wy;
        out.turbulence = 0.28;
      }
    }
    const tr = distanceToPolyline(x, z, TAILRACE);
    if (tr.dist < TAILRACE_HALF_WIDTH * 1.15) {
      const wy = getTailraceWaterY(tr.t);
      if (!out.inWater || wy > out.waterY) {
        out.inWater = true;
        out.waterY = wy;
        out.turbulence = 0.22;
      }
    }
  }

  return out;
}

// The skirt noise is a function of the angle, so it does not repeat at 2*PI: the last column of the
// wall did not meet the first one and the plate showed through the gap. This blends the last
// WRAP_BLEND radians into the values of the first turn, so both columns get the same value.
