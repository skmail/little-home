import * as THREE from 'three';
import { cellular2DWrapped, clamp, distanceToPolyline, fbm2D, lerp, ridged2D, smoothstep } from './noise';
import { SCENE_PARAMS, type SceneVariant } from './params';
import { plateTopHeightAt } from './plate';
import type { ProceduralTextureSet } from './textures';
import {
  HEADRACE,
  HEADRACE_HALF_WIDTH,
  LAYOUT,
  MILL_POND,
  MODERN_BROOK,
  MODERN_BROOK_HALF_WIDTH,
  TAILRACE,
  TAILRACE_HALF_WIDTH,
} from './layout';
import { setGlobalTerrainGroundMap } from './triplanarPBR';
import { WATER_ENV_UNIFORMS } from './water';
import { BACKDROP_RENDER_ORDER } from './drawOrder';
import { PaintCanvas } from './paintCanvas';

let activeTerrainVariant: SceneVariant = 'classic';
export function setTerrainVariant(variant: SceneVariant): void {
  activeTerrainVariant = variant;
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

function groundBeforeTailrace(x: number, z: number): number {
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

function tailraceLevels(): Float32Array {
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
const WRAP_BLEND = 0.3;
const TWO_PI = Math.PI * 2;
function wrapAng(ang: number, f: (a: number) => number): number {
  const start = TWO_PI - WRAP_BLEND;
  if (ang <= start) return f(ang);
  return lerp(f(ang), f(ang - TWO_PI), smoothstep(start, TWO_PI, ang));
}

// ---- Cutaway soil wall: one profile shared by the skirt mesh, the turf lip and the clods ----
const RIM_SEGS = 180; // angular segments of the terrain top; the skirt top ring lies on these edges
const SOIL_SUB = 4; // skirt columns per rim segment (0.075 units; the instanced clods carry the finer relief)
const SOIL_ARC = SCENE_PARAMS.island.radius; // arc length per radian, so wall noise is isotropic
const SOIL_NOMINAL_H = 0.78;
const SOIL_Y_BOT = SCENE_PARAMS.island.edgeBaseY - 0.04; // seats inside the plate well: no bottom gap
const CLOD_BIG = 0.30;
const CLOD_MID = 0.16;
const CLOD_BIG_PERIOD = Math.round((TWO_PI * SOIL_ARC) / CLOD_BIG);
const CLOD_MID_PERIOD = Math.round((TWO_PI * SOIL_ARC) / CLOD_MID);

let rimCache: Float32Array | null = null;
/** Point on the outer edge of the terrain top. `u` is in rim segments (0..RIM_SEGS). */
function rimPointAt(u: number, out: THREE.Vector3): THREE.Vector3 {
  if (!rimCache) {
    rimCache = new Float32Array((RIM_SEGS + 1) * 3);
    for (let i = 0; i <= RIM_SEGS; i++) {
      const a = (i / RIM_SEGS) * TWO_PI;
      const r = getIslandRadiusAtAngle(a);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      rimCache.set([x, getTerrainHeight(x, z), z], i * 3);
    }
  }
  const w = ((u % RIM_SEGS) + RIM_SEGS) % RIM_SEGS;
  const i = Math.floor(w);
  const f = w - i;
  const a = i * 3;
  return out.set(
    lerp(rimCache[a], rimCache[a + 3], f),
    lerp(rimCache[a + 1], rimCache[a + 4], f),
    lerp(rimCache[a + 2], rimCache[a + 5], f)
  );
}

interface SoilWallSample {
  /** Radial offset from the rim, positive = outward. Zero at fy = 0 (watertight with the top). */
  offset: number;
  /** 0 on a clod crown, 1 in the crease between clods. */
  crease: number;
  /** 1 where a clod fell out and left a hollow. */
  hollow: number;
  /** The old strata relief, kept for the colour of the wall. */
  crag: number;
}
const wallSample: SoilWallSample = { offset: 0, crease: 0, hollow: 0, crag: 0 };
const cellId = [0];
function sampleSoilWall(ang: number, fy: number): SoilWallSample {
  const turn = ang / TWO_PI;
  // Strata relief of the first version, unchanged.
  const crag1 = (wrapAng(ang, (a) => fbm2D(a * 16.0, fy * 5.0, 3, 888)) - 0.5) * 0.34;
  const crag2 = (wrapAng(ang, (a) => ridged2D(a * 34.0, fy * 9.5, 3, 777)) - 0.45) * 0.22;
  const crag3 = (wrapAng(ang, (a) => fbm2D(a * 58.0 + 3.1, fy * 14.0, 2, 619)) - 0.5) * 0.10;
  const midEnv = Math.sin(fy * Math.PI); // 0 at fy=0 and fy=1

  // Rounded clods: a dome per cell, a crease between cells; some cells are hollows (a fallen clod).
  const yCells = fy * SOIL_NOMINAL_H;
  const dBig = cellular2DWrapped(turn * CLOD_BIG_PERIOD, yCells / CLOD_BIG, CLOD_BIG_PERIOD, 4101, cellId);
  const bigId = cellId[0];
  const domeBig = 1 - smoothstep(0.22, 0.66, dBig);
  const hollow = bigId < 0.2 ? domeBig : 0;
  const dMid = cellular2DWrapped(turn * CLOD_MID_PERIOD, yCells / CLOD_MID, CLOD_MID_PERIOD, 4203, cellId);
  const domeMid = 1 - smoothstep(0.2, 0.62, dMid);
  const clodEnv = smoothstep(0.03, 0.16, fy);
  const clods =
    (hollow > 0 ? -0.09 * hollow : (0.03 + 0.08 * bigId) * domeBig) + (0.012 + 0.03 * cellId[0]) * domeMid;

  // The turf mat holds; the soil below it crumbled away. This is the undercut below the lip.
  const underAmp = 0.05 + 0.08 * wrapAng(ang, (a) => fbm2D(a * SOIL_ARC * 1.3, 2.7, 2, 4307));
  const under = -underAmp * smoothstep(0.0, 0.07, fy) * (1 - smoothstep(0.12, 0.4, fy));
  // Fallen soil lies against the foot of the wall.
  const talusAmp = 0.03 + 0.1 * wrapAng(ang, (a) => fbm2D(a * SOIL_ARC * 1.9, 6.1, 2, 4409));
  const talus = Math.pow(smoothstep(0.6, 1.0, fy), 1.4) * talusAmp;

  wallSample.offset = (crag1 + crag2 + crag3) * midEnv * 0.7 + clods * clodEnv + under + talus;
  wallSample.crease = lerp(smoothstep(0.3, 0.7, dBig), smoothstep(0.3, 0.7, dMid), 0.35) * clodEnv;
  wallSample.hollow = hollow * clodEnv;
  wallSample.crag = crag1 + crag2;
  return wallSample;
}

const wallRim = new THREE.Vector3();
/** A point on the soil wall surface. `fy`: 0 = turf edge, 1 = foot in the plate well. */
export function getSoilWallPoint(ang: number, fy: number, out: THREE.Vector3): THREE.Vector3 {
  rimPointAt((ang / TWO_PI) * RIM_SEGS, wallRim);
  const off = sampleSoilWall(ang, fy).offset;
  const x = wallRim.x + Math.cos(ang) * off;
  const z = wallRim.z + Math.sin(ang) * off;
  return out.set(x, soilWallY(wallRim.y, fy, x, z), z);
}

/** Height of a wall point. The foot stops just inside the plate surface and never goes through the plate. */
function soilWallY(yTop: number, fy: number, x: number, z: number): number {
  return Math.max(lerp(yTop, SOIL_Y_BOT, fy), plateTopHeightAt(Math.hypot(x, z)) - 0.012);
}

function rimR2(ang: number): number {
  const r = getIslandRadiusAtAngle(ang);
  return r * r;
}

// ---- Turf lip profile ----
const LIP_PTS = 9;
interface LipSample {
  /** 0 = no turf lip here (river mouth), 1 = full lip. */
  presence: number;
}
const lipSample: LipSample = { presence: 0 };
const lipRim = new THREE.Vector3();
// Radial position (x overhang) and height (x droop) of the hanging points 3..7, as fractions.
const LIP_OUT = [0.5, 1.0, 1.02, 0.75, 0.4];
const LIP_DROP = [0, 0.12, 0.5, 0.85, 1.0];
/** Writes the LIP_PTS points of the lip cross-section at `ang` into `out` (xyz each). */
function lipProfileAt(ang: number, out: Float32Array): LipSample {
  rimPointAt((ang / TWO_PI) * RIM_SEGS, lipRim);
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const arc = (a: number) => a * SOIL_ARC;
  const riv = getRiverSample(lipRim.x, lipRim.z);
  const mouth = 1 - smoothstep(riv.halfWidth * 0.65, riv.halfWidth * 1.48, riv.dist);
  const path = getPathMask(lipRim.x, lipRim.z);
  // Stretches of thin, broken turf between stretches of full lip.
  const cover = wrapAng(ang, (a) => fbm2D(arc(a) * 0.8, 4.2, 3, 2201));
  const p = (0.14 + 0.86 * smoothstep(0.34, 0.5, cover)) * (1 - mouth) * (1 - 0.7 * path);
  const over = p * (0.035 + 0.11 * wrapAng(ang, (a) => fbm2D(arc(a) * 2.1, 9.1, 2, 2203)));
  const tongue = Math.pow(wrapAng(ang, (a) => fbm2D(arc(a) * 1.5, 3.3, 3, 2207)), 2.0) * 0.3;
  const ragged = wrapAng(ang, (a) => ridged2D(arc(a) * 4.5, 1.7, 2, 2211)) * 0.08;
  const wallH = lipRim.y - SOIL_Y_BOT;
  const droop = Math.min(p * (0.05 + tongue + ragged), wallH * 0.62);
  const thick = 0.012 + p * (0.02 + 0.035 * wrapAng(ang, (a) => fbm2D(arc(a) * 3.1, 5.5, 2, 2213)));
  const inset = 0.16 + 0.14 * wrapAng(ang, (a) => fbm2D(arc(a) * 2.7, 7.7, 2, 2217));

  // Points 0..2 lie on the terrain top, inside the rim. Point 0 starts below the surface.
  const topRho = [-inset, -inset * 0.6, -inset * 0.2];
  const topLift = [-0.015, thick * 0.75, thick];
  for (let j = 0; j < 3; j++) {
    const x = lipRim.x + c * topRho[j];
    const z = lipRim.z + s * topRho[j];
    out.set([x, getTerrainHeight(x, z) + topLift[j], z], j * 3);
  }
  // Points 3..7 roll over the edge and hang. Moss-cushion lumps move them a little.
  for (let j = 3; j < 8; j++) {
    const lump = wrapAng(ang, (a) => fbm2D(arc(a) * 5.0, j * 0.83, 2, 2223)) - 0.5;
    const rho = over * LIP_OUT[j - 3] + lump * 0.05 * p;
    const y = lipRim.y + thick * (j === 3 ? 0.8 : 0.1) - droop * LIP_DROP[j - 3] + lump * 0.03 * p;
    out.set([lipRim.x + c * rho, y, lipRim.z + s * rho], j * 3);
  }
  // Point 8 is the underside: it goes back into the wall, so the lip has no open back.
  const tuckDrop = droop * 0.82;
  const tuckRho = Math.min(sampleSoilWall(ang, tuckDrop / wallH).offset, 0) - 0.05;
  out.set([lipRim.x + c * tuckRho, lipRim.y - tuckDrop, lipRim.z + s * tuckRho], 24);

  lipSample.presence = p;
  return lipSample;
}

const lipPointProfile = new Float32Array(LIP_PTS * 3);
/**
 * A point on the turf lip surface, for plants that grow on it.
 * `along` runs down the profile: 2 = top just inside the rim, 4 = nose of the overhang, 7 = hanging tip.
 * Returns the lip presence (0 = no lip here, 1 = full lip).
 */
export function getTurfLipPoint(ang: number, along: number, out: THREE.Vector3): number {
  const presence = lipProfileAt(ang, lipPointProfile).presence;
  const j = Math.min(Math.floor(along), LIP_PTS - 2);
  const f = along - j;
  const a = j * 3;
  out.set(
    lerp(lipPointProfile[a], lipPointProfile[a + 3], f),
    lerp(lipPointProfile[a + 1], lipPointProfile[a + 4], f),
    lerp(lipPointProfile[a + 2], lipPointProfile[a + 5], f)
  );
  return presence;
}

/**
 * Soil material of the cutaway wall and its clods. On top of the soil map it adds world-space
 * granular detail (3 octaves of 3D value noise) for close-ups. Each octave fades out before its
 * grain goes below one pixel, so the wall does not shimmer from the hero camera.
 */
export function createSoilMaterial(textures: ProceduralTextureSet, vertexColors: boolean): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xf2ece4,
    emissive: 0x15110c,
    emissiveIntensity: 0.4,
    vertexColors,
    map: textures.soilColor,
    bumpMap: textures.soilBump,
    bumpScale: 0.14,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSoilWp;`)
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 soilWp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          soilWp = instanceMatrix * soilWp;
        #endif
        vSoilWp = (modelMatrix * soilWp).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSoilWp;
        float sHash(vec3 p){ p=fract(p*vec3(0.1031,0.1030,0.0973)); p+=dot(p,p.yxz+33.33); return fract((p.x+p.y)*p.z); }
        float sNoise(vec3 p){
          vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(
            mix(mix(sHash(i),sHash(i+vec3(1,0,0)),f.x), mix(sHash(i+vec3(0,1,0)),sHash(i+vec3(1,1,0)),f.x), f.y),
            mix(mix(sHash(i+vec3(0,0,1)),sHash(i+vec3(1,0,1)),f.x), mix(sHash(i+vec3(0,1,1)),sHash(i+vec3(1,1,1)),f.x), f.y),
            f.z);
        }
        vec3 sPerturb(vec3 sp, vec3 sn, float h, float sc){
          vec3 sx=dFdx(sp), sy=dFdy(sp);
          vec3 r1=cross(sy,sn), r2=cross(sn,sx);
          float det=dot(sx,r1);
          vec2 dh=vec2(dFdx(h),dFdy(h))*sc;
          return normalize(abs(det)*sn - sign(det)*(dh.x*r1 + dh.y*r2));
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float sPix = max(length(fwidth(vSoilWp)), 1e-5);
        float sW1 = 1.0 - smoothstep(0.07, 0.22, sPix * 22.0);
        float sW2 = 1.0 - smoothstep(0.07, 0.22, sPix * 60.0);
        float sW3 = 1.0 - smoothstep(0.07, 0.22, sPix * 150.0);
        float sG1 = sW1 > 0.01 ? sNoise(vSoilWp * 22.0) : 0.5;
        float sG2 = sW2 > 0.01 ? sNoise(vSoilWp * 60.0 + 3.7) : 0.5;
        float sG3 = sW3 > 0.01 ? sNoise(vSoilWp * 150.0 + 9.1) : 0.5;
        float sGrit = smoothstep(0.80, 0.90, sG2) * sW2;
        float sH = sG1 * 0.40 * sW1 + sG2 * 0.28 * sW2 + sG3 * 0.14 * sW3;
        diffuseColor.rgb *= 1.0 + (sG1 - 0.5) * 0.40 * sW1 + (sG2 - 0.5) * 0.30 * sW2 + (sG3 - 0.5) * 0.18 * sW3;
        diffuseColor.rgb += vec3(0.10, 0.09, 0.07) * sGrit;`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (sW1 > 0.01) normal = sPerturb(-vViewPosition, normal, sH, 0.02);`
      );
  };
  mat.customProgramCacheKey = () => 'soil_grain_v1';
  return mat;
}

const TER_GRASS_SUN = new THREE.Color(0x6d7c22); // rich sunlit golden-olive meadow turf (matches reference depth!)
const TER_GRASS_LUSH = new THREE.Color(0x3a4a14); // deep velvety forest-emerald shadow turf
const TER_FOREST_MOSS = new THREE.Color(0x1a280c);
const TER_PATH_OCHRE = new THREE.Color(0x9c7c4a); // rich earthy sandy-ochre village lane & footpath
const TER_ROCK_GRAY = new THREE.Color(0x525652);
const TER_RIVER_BED = new THREE.Color(0x0c2426);
const TER_WET_BANK = new THREE.Color(0x202714);

/** Vertex colour of the terrain top at a point, written to `out`. Pure: it runs in a worker too. */
function terrainColorAt(x: number, z: number, out: THREE.Color): void {
  const n1 = fbm2D(x * 0.45 + 7, z * 0.45 - 5, 3, 313);
  const n2 = fbm2D(x * 1.15 - 2, z * 1.15 + 9, 2, 419);

  // Base grass variation (rich olive-moss + warm sunlit meadow)
  out.copy(TER_GRASS_LUSH).lerp(TER_GRASS_SUN, smoothstep(0.28, 0.78, n1 * 0.75 + n2 * 0.25));

  // Darker deep forest floor on back-left
  const forestMask = 1 - smoothstep(1.8, 6.0, Math.hypot(x + 4.4, z + 3.6));
  out.lerp(TER_FOREST_MOSS, forestMask * 0.68);

  // Rocky gray crag under castle
  const cragDist = Math.hypot((x - LAYOUT.crag.x) * 0.92, (z - LAYOUT.crag.z) * 0.95);
  const rockMask = (1 - smoothstep(1.2, 3.4, cragDist)) * smoothstep(0.32, 0.68, ridged2D(x * 0.7, z * 0.7, 3, 55));
  out.lerp(TER_ROCK_GRAY, rockMask * 0.82);

  // Dirt footpath (warm sandy-ochre)
  const pathM = getPathMask(x, z);
  out.lerp(TER_PATH_OCHRE, pathM * (0.78 + 0.2 * n2));

  // Wet dark banks and submerged bright limestone riverbed (river, eddy cove & brook/millrace)
  const riv = getRiverSample(x, z);
  let sideBedM = 0;
  let sideWetM = 0;
  if (activeTerrainVariant === 'modern' || activeTerrainVariant === 'train') {
    const mbC = distanceToPolyline(x, z, MODERN_BROOK);
    sideBedM = 1 - smoothstep(MODERN_BROOK_HALF_WIDTH * 0.42, MODERN_BROOK_HALF_WIDTH * 1.05, mbC.dist);
    sideWetM = 1 - smoothstep(MODERN_BROOK_HALF_WIDTH * 0.72, MODERN_BROOK_HALF_WIDTH * 1.50, mbC.dist);
  } else {
    const pondD = Math.hypot(x - MILL_POND.x, z - MILL_POND.z);
    const pondBedM = 1 - smoothstep(MILL_POND.r * 0.46, MILL_POND.r * 0.96, pondD);
    const pondWetM = 1 - smoothstep(MILL_POND.r * 0.72, MILL_POND.r * 1.28, pondD);
    const trC = distanceToPolyline(x, z, TAILRACE);
    const tailBedM = 1 - smoothstep(TAILRACE_HALF_WIDTH * 0.45, TAILRACE_HALF_WIDTH * 1.05, trC.dist);
    const tailWetM = 1 - smoothstep(TAILRACE_HALF_WIDTH * 0.72, TAILRACE_HALF_WIDTH * 1.48, trC.dist);
    sideBedM = Math.max(pondBedM, tailBedM * 0.92);
    sideWetM = Math.max(pondWetM, tailWetM);
  }
  const wetMask = Math.max(1 - smoothstep(riv.halfWidth * 0.72, riv.halfWidth * 1.38, riv.dist), sideWetM);
  const bedMask = Math.max(1 - smoothstep(riv.halfWidth * 0.35, riv.halfWidth * 0.95, riv.dist), sideBedM);
  out.lerp(TER_WET_BANK, wetMask * 0.55);
  out.lerp(TER_RIVER_BED, Math.max(bedMask * 0.86, riv.inEddy * 0.85));
}


/**
 * The 256x256 ground-blend map (RGB = terrain albedo, A = height / 3) of the active variant, painted
 * pure so the paint worker can make it during the texture phase (~100 ms of the "Shaping porcelain
 * plate & hills" freeze, measured 2026-12-04). Values are the same on either thread.
 */
export function paintTerrainGroundMap(): PaintCanvas {
  const col = new THREE.Color();
  const gSize = 256;
  const gSpan = 18.4; // [-9.2, +9.2]
  const gData = new Uint8ClampedArray(gSize * gSize * 4);
  for (let iz = 0; iz < gSize; iz++) {
    const wz = ((iz + 0.5) / gSize - 0.5) * gSpan;
    const row = iz * gSize;
    for (let ix = 0; ix < gSize; ix++) {
      const wx = ((ix + 0.5) / gSize - 0.5) * gSpan;
      terrainColorAt(wx, wz, col);
      const hy = getTerrainHeight(wx, wz);
      const idx = (row + ix) * 4;
      // Match rendered terrain brightness (topMat multiplies vertex color by terrainDetail avg ~0.88)
      gData[idx] = Math.round(clamp(col.r * 0.88, 0, 1) * 255);
      gData[idx + 1] = Math.round(clamp(col.g * 0.88, 0, 1) * 255);
      gData[idx + 2] = Math.round(clamp(col.b * 0.88, 0, 1) * 255);
      gData[idx + 3] = Math.round(clamp(hy / 3.0, 0, 1) * 255);
    }
  }
  return PaintCanvas.from(gSize, gSize, gData);
}

/**
 * The terrain top's geometry (polar grid, with vertex colour, uv, wetness and normals) of the active
 * variant. Pure, so the sculpt worker can build it during the texture phase; the same on either thread.
 */
export function buildTerrainTopGeometry(): THREE.BufferGeometry {
  // Top Terrain Surface (Polar grid: 112 rings x 180 angular segments — EXACT match with skirt!) ---
  const rings = 112;
  const segs = RIM_SEGS;
  const vertCount = (rings + 1) * (segs + 1);
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const wetness = new Float32Array(vertCount);

  const col = new THREE.Color();

  let ptr = 0;
  let uvPtr = 0;
  let wetPtr = 0;
  for (let ir = 0; ir <= rings; ir++) {
    // Non-linear radial spacing: denser near outer rim & mid terrain
    const fr = ir / rings;
    const rFrac = Math.pow(fr, 0.92);
    for (let is = 0; is <= segs; is++) {
      const ang = (is / segs) * Math.PI * 2;
      const maxR = getIslandRadiusAtAngle(ang);
      const r = rFrac * maxR;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      const y = getTerrainHeight(x, z);

      positions[ptr] = x;
      positions[ptr + 1] = y;
      positions[ptr + 2] = z;

      uvs[uvPtr] = (x + 9) / 18;
      uvs[uvPtr + 1] = (z + 9) / 18;

      terrainColorAt(x, z, col);

      // Compute damp shoreline wetness margin for capillary darkened wet-earth bank transition!
      const rivW = getRiverSample(x, z);
      let wBank = (1 - smoothstep(rivW.waterY + 0.02, rivW.waterY + 0.22, y)) * (1 - smoothstep(rivW.halfWidth * 0.75, rivW.halfWidth * 1.55, rivW.dist));
      if (activeTerrainVariant === 'modern' || activeTerrainVariant === 'train') {
        const mbW = distanceToPolyline(x, z, MODERN_BROOK);
        if (mbW.dist < MODERN_BROOK_HALF_WIDTH * 1.65) {
          const bwy = getModernBrookWaterY(mbW.t);
          const wBrook = (1 - smoothstep(bwy + 0.01, bwy + 0.15, y)) * (1 - smoothstep(MODERN_BROOK_HALF_WIDTH * 0.55, MODERN_BROOK_HALF_WIDTH * 1.55, mbW.dist));
          wBank = Math.max(wBank, wBrook);
        }
      } else {
        const trW = distanceToPolyline(x, z, TAILRACE);
        if (trW.dist < TAILRACE_HALF_WIDTH * 1.65) {
          const twy = getTailraceWaterY(trW.t);
          const wTail = (1 - smoothstep(twy + 0.01, twy + 0.14, y)) * (1 - smoothstep(TAILRACE_HALF_WIDTH * 0.55, TAILRACE_HALF_WIDTH * 1.55, trW.dist));
          wBank = Math.max(wBank, wTail);
        }
        const pondWDist = Math.hypot(x - MILL_POND.x, z - MILL_POND.z);
        if (pondWDist < MILL_POND.r * 1.35) {
          const pwy = getTailraceWaterY(0.0);
          const wPond = (1 - smoothstep(pwy + 0.01, pwy + 0.16, y)) * (1 - smoothstep(MILL_POND.r * 0.65, MILL_POND.r * 1.32, pondWDist));
          wBank = Math.max(wBank, wPond);
        }
      }
      if (rivW.inEddy > 0.01) {
        wBank = Math.max(wBank, (1 - smoothstep(0.58, 0.74, y)) * rivW.inEddy);
      }
      wetness[wetPtr++] = clamp(wBank, 0, 1);

      colors[ptr] = col.r;
      colors[ptr + 1] = col.g;
      colors[ptr + 2] = col.b;

      ptr += 3;
      uvPtr += 2;
    }
  }

  const indices: number[] = [];
  const stride = segs + 1;
  for (let ir = 0; ir < rings; ir++) {
    for (let is = 0; is < segs; is++) {
      const a = ir * stride + is;
      const b = (ir + 1) * stride + is;
      const c = (ir + 1) * stride + (is + 1);
      const d = ir * stride + (is + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  const topGeo = new THREE.BufferGeometry();
  topGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  topGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  topGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  topGeo.setAttribute('aWetness', new THREE.BufferAttribute(wetness, 1));
  topGeo.setIndex(indices);
  topGeo.computeVertexNormals();
  return topGeo;
}

// Quad strip indices, outward-facing. Rows run down the profile, columns run round the island.
function stripIndices(rows: number, cols: number, keep?: (col: number) => boolean): number[] {
  const idx: number[] = [];
  const st = cols + 1;
  for (let iy = 0; iy < rows; iy++) {
    for (let is = 0; is < cols; is++) {
      if (keep && !keep(is)) continue;
      const a = iy * st + is;
      const b = (iy + 1) * st + is;
      const c = (iy + 1) * st + (is + 1);
      const d = iy * st + (is + 1);
      idx.push(a, d, b, b, d, c);
    }
  }
  return idx;
}
// The first and last columns are the same place: give them one normal, or the light breaks there.
function weldWrapNormals(geo: THREE.BufferGeometry, rows: number, cols: number): void {
  const tmpN = new THREE.Vector3();
  const nor = geo.attributes.normal as THREE.BufferAttribute;
  for (let iy = 0; iy <= rows; iy++) {
    const a = iy * (cols + 1);
    const b = a + cols;
    tmpN.set(nor.getX(a) + nor.getX(b), nor.getY(a) + nor.getY(b), nor.getZ(a) + nor.getZ(b)).normalize();
    nor.setXYZ(a, tmpN.x, tmpN.y, tmpN.z);
    nor.setXYZ(b, tmpN.x, tmpN.y, tmpN.z);
  }
}


/** The cutaway soil wall under the rim. Pure (the sculpt worker builds it too). */
export function buildTerrainSkirtGeometry(): THREE.BufferGeometry {
  const tmp = new THREE.Color();
  // The top ring lies on the outer edges of the top mesh (SOIL_SUB columns per rim segment), so the
  // wall has no gap at the turf edge. The profile comes from sampleSoilWall().
  const skirtRows = 12;
  const skirtSegs = RIM_SEGS * SOIL_SUB;
  const sVerts = (skirtRows + 1) * (skirtSegs + 1);
  const sPos = new Float32Array(sVerts * 3);
  const sCol = new Float32Array(sVerts * 3);
  const sUvs = new Float32Array(sVerts * 2);
  let sp = 0;
  let suv = 0;

  // Vertex-colour multipliers on the soil map. Neutral, not warm: the reference soil is a dark,
  // low-saturation umber, and the warm key light adds the red.
  const cSoilDark = new THREE.Color(0x6a6257);
  const cSoilMid = new THREE.Color(0xd9cfc0);
  const cSoilRoot = new THREE.Color(0xf2e6d2);
  const rim = new THREE.Vector3();

  for (let iy = 0; iy <= skirtRows; iy++) {
    const fy = iy / skirtRows; // 0 = top terrain outer ring, 1 = foot in the plate well
    for (let is = 0; is <= skirtSegs; is++) {
      const ang = (is / skirtSegs) * TWO_PI;
      rimPointAt(is / SOIL_SUB, rim);
      const wall = sampleSoilWall(ang, fy);

      sPos[sp] = rim.x + Math.cos(ang) * wall.offset;
      sPos[sp + 2] = rim.z + Math.sin(ang) * wall.offset;
      sPos[sp + 1] = soilWallY(rim.y, fy, sPos[sp], sPos[sp + 2]);

      // Strata tone, pale root flecks, dark creases between clods, dark hollows, shade below the lip.
      const nCol = wrapAng(ang, (a) => fbm2D(a * 24.0, fy * 8.0, 3, 941));
      tmp.copy(cSoilDark).lerp(cSoilMid, smoothstep(-0.18, 0.16, wall.crag) * 0.9);
      if (nCol > 0.62 && fy > 0.18 && fy < 0.85) {
        tmp.lerp(cSoilRoot, (nCol - 0.62) * 1.8);
      }
      const lipShade = 0.5 + 0.5 * smoothstep(0.02, 0.34, fy);
      const contactShade = 1 - smoothstep(0.78, 1.0, fy) * 0.3; // where the soil meets the plate
      tmp.multiplyScalar((1 - 0.5 * wall.crease) * (1 - 0.45 * wall.hollow) * lipShade * contactShade);

      sCol[sp] = tmp.r;
      sCol[sp + 1] = tmp.g;
      sCol[sp + 2] = tmp.b;

      // The soil map has a painted moss band at its top edge (v near 1; canvas textures are flipped).
      // The wall uses the part below it, top of the wall first: the lip is real geometry now.
      sUvs[suv] = (is / skirtSegs) * 2.5;
      sUvs[suv + 1] = (1 - fy) * 0.72;

      sp += 3;
      suv += 2;
    }
  }

  const skirtGeo = new THREE.BufferGeometry();
  skirtGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
  skirtGeo.setAttribute('color', new THREE.BufferAttribute(sCol, 3));
  skirtGeo.setAttribute('uv', new THREE.BufferAttribute(sUvs, 2));
  skirtGeo.setIndex(stripIndices(skirtRows, skirtSegs));
  skirtGeo.computeVertexNormals();
  weldWrapNormals(skirtGeo, skirtRows, skirtSegs);

  return skirtGeo;
}

/** The turf lip over the cut edge. Pure (the sculpt worker builds it too). */
export function buildTerrainLipGeometry(): THREE.BufferGeometry {
  const tmp = new THREE.Color();
  const skirtSegs = RIM_SEGS * SOIL_SUB;
  // One closed profile per column: it starts under the turf inside the rim, rises to a low mound,
  // rolls over the edge, hangs down, and tucks back into the wall. It uses the terrain material, so
  // the lip reads as the same turf.
  const lipSegs = skirtSegs;
  const lVerts = LIP_PTS * (lipSegs + 1);
  const lPos = new Float32Array(lVerts * 3);
  const lCol = new Float32Array(lVerts * 3);
  const lUvs = new Float32Array(lVerts * 2);
  const lipAlive = new Uint8Array(lipSegs + 1);
  const cLipMoss = new THREE.Color(0x3d4a1c);
  const cLipDry = new THREE.Color(0x7d7434);
  const lipShade = [1, 1, 1, 0.95, 0.9, 0.78, 0.62, 0.5, 0.16]; // down the profile; the last is the underside
  const profile = new Float32Array(LIP_PTS * 3);
  for (let is = 0; is <= lipSegs; is++) {
    const ang = (is / lipSegs) * TWO_PI;
    const lip = lipProfileAt(ang, profile);
    lipAlive[is] = lip.presence > 0.04 ? 1 : 0;
    const dry = wrapAng(ang, (a) => fbm2D(a * SOIL_ARC * 2.6, 8.8, 2, 2231));
    for (let j = 0; j < LIP_PTS; j++) {
      const v = j * (lipSegs + 1) + is;
      const x = profile[j * 3];
      const z = profile[j * 3 + 2];
      lPos.set([x, profile[j * 3 + 1], z], v * 3);
      // The top keeps the terrain colour; the hanging part turns to dark moss with dry tips.
      const k = Math.min(1, x * x + z * z > rimR2(ang) ? 1 : 0);
      terrainColorAt(k ? Math.cos(ang) * Math.sqrt(rimR2(ang)) : x, k ? Math.sin(ang) * Math.sqrt(rimR2(ang)) : z, tmp);
      const hang = smoothstep(2, 5, j);
      tmp.lerp(cLipMoss, hang * 0.75);
      tmp.lerp(cLipDry, hang * smoothstep(0.45, 0.8, dry) * 0.55);
      tmp.multiplyScalar(lipShade[j]);
      lCol.set([tmp.r, tmp.g, tmp.b], v * 3);
      lUvs.set([(x + 9) / 18, (z + 9) / 18], v * 2);
    }
  }
  const lipGeo = new THREE.BufferGeometry();
  lipGeo.setAttribute('position', new THREE.BufferAttribute(lPos, 3));
  lipGeo.setAttribute('color', new THREE.BufferAttribute(lCol, 3));
  lipGeo.setAttribute('uv', new THREE.BufferAttribute(lUvs, 2));
  lipGeo.setAttribute('aWetness', new THREE.BufferAttribute(new Float32Array(lVerts), 1));
  // No lip at the river mouth: the water runs over the edge there.
  lipGeo.setIndex(stripIndices(LIP_PTS - 1, lipSegs, (is) => lipAlive[is] === 1 && lipAlive[is + 1] === 1));
  lipGeo.computeVertexNormals();
  weldWrapNormals(lipGeo, LIP_PTS - 1, lipSegs);
  return lipGeo;
}

export function buildTerrain(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  /** paintTerrainGroundMap() and the build*Geometry() results made in a worker, if any. */
  groundMap?: PaintCanvas,
  topGeometry?: THREE.BufferGeometry,
  skirtGeometry?: THREE.BufferGeometry,
  lipGeometry?: THREE.BufferGeometry
): THREE.Group {
  const group = new THREE.Group();

  // --- A. Top Terrain Surface and its ground-blend map (made by buildTerrainTopGeometry and
  // paintTerrainGroundMap, in workers when they ran) ---

  const ground = groundMap ?? paintTerrainGroundMap();
  const groundMapTex = track(new THREE.DataTexture(
    new Uint8Array(ground.pixels!.buffer, ground.pixels!.byteOffset, ground.pixels!.length),
    ground.width,
    ground.height,
    THREE.RGBAFormat
  ));
  groundMapTex.colorSpace = THREE.NoColorSpace;
  groundMapTex.wrapS = THREE.ClampToEdgeWrapping;
  groundMapTex.wrapT = THREE.ClampToEdgeWrapping;
  groundMapTex.minFilter = THREE.LinearFilter;
  groundMapTex.magFilter = THREE.LinearFilter;
  groundMapTex.generateMipmaps = false;
  groundMapTex.needsUpdate = true;
  setGlobalTerrainGroundMap(groundMapTex);

  const topGeo = track(topGeometry ?? buildTerrainTopGeometry());

  const topMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.0,
  }));
  // True world-space triplanar PBR turf/moss/steep-bank loam + 3D isotropic micro-grit + wet shoreline & riverbed caustics!
  // Eliminates ALL planar XZ UV stretching on steep riverbanks & cliffs!
  topMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWaterTime = WATER_ENV_UNIFORMS.uWaterTime;
    shader.uniforms.uWaterNight = WATER_ENV_UNIFORMS.uWaterNight;
    shader.uniforms.uTurfNorm = { value: textures.pbr.mossyRoof.normal };
    shader.uniforms.uTurfPack = { value: textures.pbr.mossyRoof.pack };
    shader.uniforms.uBankAlbedo = { value: textures.pbr.naturalStone.albedo };
    shader.uniforms.uBankNorm = { value: textures.pbr.naturalStone.normal };
    shader.uniforms.uBankPack = { value: textures.pbr.naturalStone.pack };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float aWetness;\nvarying vec3 vTerWp;\nvarying vec3 vTerWn;\nvarying float vWet;`)
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vTerWn = normalize(mat3(modelMatrix) * objectNormal);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vWet = aWetness;
        vTerWp = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWaterTime;
        uniform float uWaterNight;
        uniform sampler2D uTurfNorm;
        uniform sampler2D uTurfPack;
        uniform sampler2D uBankAlbedo;
        uniform sampler2D uBankNorm;
        uniform sampler2D uBankPack;
        varying vec3 vTerWp;
        varying vec3 vTerWn;
        varying float vWet;
        float tHash(vec2 p){ p=fract(p*vec2(127.1,311.7)); p+=dot(p,p+34.53); return fract(p.x*p.y); }
        float tNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(tHash(i),tHash(i+vec2(1,0)),f.x),mix(tHash(i+vec2(0,1)),tHash(i+vec2(1,1)),f.x),f.y); }
        float tHash3(vec3 p){ p=fract(p*vec3(0.1031,0.1030,0.0973)); p+=dot(p,p.yxz+33.33); return fract((p.x+p.y)*p.z); }
        float tNoise3(vec3 p){
          vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(
            mix(mix(tHash3(i),tHash3(i+vec3(1,0,0)),f.x), mix(tHash3(i+vec3(0,1,0)),tHash3(i+vec3(1,1,0)),f.x), f.y),
            mix(mix(tHash3(i+vec3(0,0,1)),tHash3(i+vec3(1,0,1)),f.x), mix(tHash3(i+vec3(0,1,1)),tHash3(i+vec3(1,1,1)),f.x), f.y),
            f.z);
        }
        // A plane whose blend weight is under 1/512 adds less than half an 8-bit level, so it is not
        // fetched (on gentle ground two of the three planes). Where the skip starts, the plane's
        // weight is ~1/512, so a neighbour-dependent mip choice there cannot show either.
        const float TRI_SKIP = 0.001953125;
        vec3 sampleTerTriRGB(sampler2D tex, vec3 wp, vec3 w, float sc) {
          vec3 acc = vec3(0.0);
          if (w.x > TRI_SKIP) acc += texture2D(tex, wp.zy * sc).rgb * w.x;
          if (w.y > TRI_SKIP) acc += texture2D(tex, wp.xz * sc).rgb * w.y;
          if (w.z > TRI_SKIP) acc += texture2D(tex, wp.xy * sc).rgb * w.z;
          return acc;
        }
        vec3 sampleTerTriNormal(sampler2D nMap, vec3 wp, vec3 wn, vec3 w, float sc, float str) {
          vec3 acc = vec3(0.0);
          if (w.x > TRI_SKIP) {
            vec3 tx = texture2D(nMap, wp.zy * sc).xyz * 2.0 - 1.0;
            acc += vec3(wn.x, tx.y * str + wn.y, tx.x * str + wn.z) * w.x;
          }
          if (w.y > TRI_SKIP) {
            vec3 ty = texture2D(nMap, wp.xz * sc).xyz * 2.0 - 1.0;
            acc += vec3(ty.x * str + wn.x, wn.y, ty.y * str + wn.z) * w.y;
          }
          if (w.z > TRI_SKIP) {
            vec3 tz = texture2D(nMap, wp.xy * sc).xyz * 2.0 - 1.0;
            acc += vec3(tz.x * str + wn.x, tz.y * str + wn.y, wn.z) * w.z;
          }
          return normalize(acc);
        }
        vec3 bedCausticPrism(vec2 p, float t){
          vec2 p1 = p + vec2(t * 0.22, -t * 0.42);
          vec2 p2 = mat2(0.80, -0.60, 0.60, 0.80) * p * 1.38 + vec2(-t * 0.28, t * 0.20);
          float s1 = sin(p1.x + sin(p1.y * 1.15 + t * 0.65)) + cos(p1.y + cos(p1.x * 1.12 - t * 0.58));
          float s2 = sin(p2.x - cos(p2.y * 1.22 - t * 0.72)) + cos(p2.y + sin(p2.x * 1.08 + t * 0.52));
          vec3 w1 = abs(vec3(s1 + 0.13, s1, s1 - 0.13));
          vec3 w2 = abs(vec3(s2 - 0.11, s2, s2 + 0.11));
          vec3 a1 = clamp(1.0 - w1 * 0.56, 0.0, 1.0); a1 *= a1; a1 *= a1;
          vec3 a2 = clamp(1.0 - w2 * 0.56, 0.0, 1.0); a2 *= a2; a2 *= a2;
          return clamp((a1 + a2) * 0.72 + a1 * a2 * 1.55, vec3(0.0), vec3(1.4));
        }
        vec3 tPerturb(vec3 sp, vec3 sn, float h, float sc){
          vec3 sx=dFdx(sp), sy=dFdy(sp);
          vec3 r1=cross(sy,sn), r2=cross(sn,sx);
          float det=dot(sx,r1);
          vec2 dh=vec2(dFdx(h),dFdy(h))*sc;
          return normalize(abs(det)*sn - sign(det)*(dh.x*r1 + dh.y*r2));
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        vec3 terWn = normalize(vTerWn);
        vec3 terTriW = pow(abs(terWn), vec3(4.5));
        terTriW /= max(terTriW.x + terTriW.y + terTriW.z, 1e-4);

        // True 3D isotropic micro-grain (ZERO vertical stretching on steep riverbanks or hills!)
        float tPix = max(length(fwidth(vTerWp)), 1e-5);
        float tW1 = 1.0 - smoothstep(0.07, 0.22, tPix * 24.0);
        float tW2 = 1.0 - smoothstep(0.07, 0.22, tPix * 84.0);
        float tW3 = 1.0 - smoothstep(0.07, 0.22, tPix * 210.0);
        float tG1 = tW1 > 0.01 ? tNoise3(vTerWp * 22.0) : 0.5;
        float tG2 = tW2 > 0.01 ? tNoise3(vTerWp * 78.0 + vec3(3.1, 5.7, 7.4)) : 0.5;
        float tG3 = tW3 > 0.01 ? tNoise3(vTerWp * 195.0 + vec3(9.2, 4.3, 1.8)) : 0.5;
        float tMacro = tNoise3(vTerWp * 3.8 + vec3(1.4, 2.7, -3.1));

        // 1. Dual-Octave Triplanar PBR Shaggy Turf / Moss Relief (razor-sharp even at 0.35m macro distance!)
        vec3 turfPack = sampleTerTriRGB(uTurfPack, vTerWp, terTriW, 1.05);
        vec3 turfPackFine = sampleTerTriRGB(uTurfPack, vTerWp + vec3(0.37, 0.19, 0.61), terTriW, 3.20);
        float turfAO = mix(turfPack.g, turfPackFine.g, 0.48 * tW1);
        float turfHeight = mix(turfPack.b, turfPackFine.b, 0.48 * tW1);
        float turfRough = clamp(mix(turfPack.r, turfPackFine.r, 0.40), 0.78, 0.98);

        // Preserve warm storybook vertex colors while adding crisp tufted cavity AO & tactile soil/turf grit!
        vec3 turfCol = diffuseColor.rgb * mix(0.62, 1.10, turfAO);
        turfCol *= (1.0 + (tG1 - 0.5) * 0.34 * tW1 + (tG2 - 0.5) * 0.30 * tW2 + (tG3 - 0.5) * 0.22 * tW3);
        float tClod = smoothstep(0.62, 0.86, tG1) * tW1;
        turfCol = mix(turfCol, turfCol * vec3(0.76, 0.72, 0.62), tClod * 0.34);
        float tPebble = smoothstep(0.72, 0.88, tG2) * tW2 * 0.28;
        turfCol += vec3(0.11, 0.10, 0.07) * tPebble;

        // 2. Steep Bank / Hillside Exposed Rocky Earth, Clay-Shale & Mossy Overhang (ZERO stretched green grass!)
        // Naturally breaks into dark pebbly bank loam & stratified earth with organic ragged root/moss transition!
        float slopeRaw = 1.0 - max(0.0, terWn.y);
        float ragged = (tMacro - 0.5) * 0.20 + (turfHeight - 0.5) * 0.12 + (tG1 - 0.5) * 0.06 * tW1;
        float bankMask = smoothstep(0.09, 0.42, slopeRaw + ragged);
        vec3 bankPack = vec3(0.92, 0.85, 0.5);
        vec3 bankCol = turfCol;
        if (bankMask > 0.005) {
          vec3 bAlb = sampleTerTriRGB(uBankAlbedo, vTerWp, terTriW, 1.65);
          bankPack = sampleTerTriRGB(uBankPack, vTerWp, terTriW, 1.65);
          // The fine octave is weighted by tW1, which is 0 beyond ~1 cm per pixel: fetch it only when it counts.
          if (tW1 > 0.0) {
            vec3 bFineWp = vTerWp + vec3(0.41, 0.23, 0.77);
            bAlb = mix(bAlb, sampleTerTriRGB(uBankAlbedo, bFineWp, terTriW, 4.10), 0.44 * tW1);
            bankPack = mix(bankPack, sampleTerTriRGB(uBankPack, bFineWp, terTriW, 4.10), 0.46 * tW1);
          }
          float bLum = dot(bAlb, vec3(0.299, 0.587, 0.114));
          // Natural damp river-bank earth & rocky loam palette harmonizing seamlessly with granite riverbankStones!
          vec3 darkLoam = vec3(0.085, 0.068, 0.044);
          vec3 warmShale = vec3(0.27, 0.24, 0.19);
          bankCol = mix(darkLoam, warmShale, smoothstep(0.12, 0.74, bLum)) * mix(0.54, 1.18, bankPack.g);
          // Crisp embedded river gravel & fine mineral sand specks inside the exposed bank earth
          float bankPeb = smoothstep(0.70, 0.86, tG2) * tW2;
          bankCol = mix(bankCol, vec3(0.34, 0.31, 0.26), bankPeb * 0.52);
          bankCol *= (1.0 + (tG1 - 0.5) * 0.28 * tW1 + (tG3 - 0.5) * 0.22 * tW3);
          // Velvety dark forest moss creeping organically down from the upper grassy bank lip
          float mossCreep = smoothstep(0.08, 0.36, bankMask) * (1.0 - smoothstep(0.48, 0.88, bankMask)) * smoothstep(0.28, 0.72, tMacro + (turfHeight - 0.5) * 0.50);
          vec3 rimMoss = vec3(0.11, 0.17, 0.048) * mix(0.68, 1.18, turfAO);
          bankCol = mix(bankCol, rimMoss, mossCreep * 0.68);
        }

        diffuseColor.rgb = mix(turfCol, bankCol, bankMask);
        float terRoughFinal = mix(turfRough, clamp(bankPack.r + 0.08, 0.76, 0.98), bankMask);
        float tH = tG1 * 0.36 * tW1 + tG2 * 0.28 * tW2 + tG3 * 0.18 * tW3 + tPebble * 0.24;

        // Organic capillary wet-earth bank margin + submerged horizontal riverbed cobbles!
        // Note: planar XZ riverbed cobbles are masked strictly to horizontal floor (terWn.y > 0.52) so they NEVER stretch vertically up steep banks!
        float wetMask = 0.0;
        if (vWet > 0.01) {
          float wetNoise = tNoise3(vTerWp * 5.2 + vec3(1.7, 2.3, -2.9));
          wetMask = smoothstep(0.08, 0.82, vWet + (wetNoise - 0.5) * 0.24 * smoothstep(0.0, 0.35, vWet));
          float flatFloorMask = smoothstep(0.52, 0.84, terWn.y);
          float bedMask = smoothstep(0.45, 0.95, vWet) * flatFloorMask;
          // Damp capillary darkening preserves 100% of our crisp triplanar bank loam on steep wet walls!
          vec3 wetEdgeCol = diffuseColor.rgb * mix(0.56, 0.46, bankMask);
          vec3 wetFinal = wetEdgeCol;
          if (bedMask > 0.01) {
            float cobW1 = 1.0 - smoothstep(0.07, 0.22, tPix * 8.5);
            float cobW2 = 1.0 - smoothstep(0.07, 0.22, tPix * 19.0);
            vec2 cUv1 = vTerWp.xz * 7.5;
            vec2 cCell1 = floor(cUv1);
            vec2 cF1 = fract(cUv1) - 0.5;
            float cH1 = tHash(cCell1);
            vec2 cOff1 = vec2(tHash(cCell1 + vec2(3.1, 1.7)) - 0.5, tHash(cCell1 + vec2(7.3, 5.2)) - 0.5) * 0.42;
            float cob1 = 1.0 - smoothstep(0.18, 0.44, length(cF1 - cOff1));
            vec2 cUv2 = vTerWp.xz * 17.5 + vec2(4.2, -3.1);
            vec2 cCell2 = floor(cUv2);
            vec2 cF2 = fract(cUv2) - 0.5;
            float cH2 = tHash(cCell2 + vec2(11.3, 2.9));
            vec2 cOff2 = vec2(tHash(cCell2 + vec2(1.9, 6.4)) - 0.5, tHash(cCell2 + vec2(8.1, 3.7)) - 0.5) * 0.40;
            float cob2 = 1.0 - smoothstep(0.18, 0.44, length(cF2 - cOff2));
            vec3 bedSand = vec3(0.27, 0.34, 0.31) * (0.80 + 0.38 * wetNoise);
            vec3 cobCol1 = mix(vec3(0.11, 0.16, 0.16), vec3(0.44, 0.43, 0.36), cH1);
            vec3 cobCol2 = mix(vec3(0.14, 0.19, 0.18), vec3(0.48, 0.46, 0.38), cH2);
            vec3 riverBed = mix(bedSand, cobCol1, cob1 * 0.74 * cobW1);
            riverBed = mix(riverBed, cobCol2, cob2 * 0.56 * cobW2);
            // Animated single-pass chromatic R/G/B prismatic sunlight caustics on submerged riverbed cobbles & cove floor!
            float cFade = 1.0 - smoothstep(0.06, 0.22, tPix * 9.0);
            if (cFade > 0.01) {
              vec3 bedPrism = bedCausticPrism(vTerWp.xz * 4.8, uWaterTime) * vec3(0.92, 1.08, 1.15);
              riverBed += bedPrism * (0.48 * bedMask * cFade * mix(1.0, 0.22, uWaterNight));
            }
            wetFinal = mix(wetEdgeCol, riverBed, bedMask * 0.86);
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, wetFinal, wetMask);
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(terRoughFinal, 0.34, wetMask * 0.85);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // True dual-octave triplanar PBR Whiteout normal mapping (matching riverbankStones sharpness at macro zoom!)
          float nFade = 1.0 - smoothstep(0.08, 0.30, tPix * 10.0);
          // A layer at strength 0 returns the geometric normal and a layer at mix weight 0 drops out,
          // so each layer is fetched only where its weight is above 0 (nFade and tW1 reach 0 with
          // distance): same normal, fewer fetches.
          vec3 terWnN = normalize(terWn);
          vec3 nTurfW = nFade > 0.0 ? sampleTerTriNormal(uTurfNorm, vTerWp, terWn, terTriW, 1.05, 0.82 * nFade) : terWnN;
          if (tW1 > 0.0) {
            vec3 nTurfFine = sampleTerTriNormal(uTurfNorm, vTerWp + vec3(0.37, 0.19, 0.61), terWn, terTriW, 3.20, 0.68 * tW1);
            vec3 nTurfMicro = sampleTerTriNormal(uBankNorm, vTerWp + vec3(0.19, 0.53, 0.29), terWn, terTriW, 4.60, 0.42 * tW1);
            nTurfW = normalize(mix(mix(nTurfW, nTurfFine, 0.48 * tW1), nTurfMicro, 0.28 * tW1));
          }
          vec3 nFinalW = nTurfW;
          if (bankMask > 0.005) {
            vec3 nBankW = nFade > 0.0 ? sampleTerTriNormal(uBankNorm, vTerWp, terWn, terTriW, 1.65, 1.15 * nFade) : terWnN;
            if (tW1 > 0.0) {
              vec3 nBankFine = sampleTerTriNormal(uBankNorm, vTerWp + vec3(0.41, 0.23, 0.77), terWn, terTriW, 4.10, 0.78 * tW1);
              nBankW = normalize(mix(nBankW, nBankFine, 0.42 * tW1));
            }
            nFinalW = normalize(mix(nTurfW, nBankW, bankMask));
          }
          normal = normalize((viewMatrix * vec4(nFinalW, 0.0)).xyz);
          if (tW1 > 0.01) normal = tPerturb(-vViewPosition, normal, tH, mix(0.036, 0.046, bankMask));
        }`
      );
  };
  topMat.customProgramCacheKey = () => 'terrain_triplanar_pbr_v7';
  const topMesh = new THREE.Mesh(topGeo, topMat);
  topMesh.name = 'terrainTop';
  topMesh.renderOrder = BACKDROP_RENDER_ORDER;
  topMesh.castShadow = true;
  topMesh.receiveShadow = true;
  group.add(topMesh);

  // --- B. Cutaway soil wall (buildTerrainSkirtGeometry) ---
  const skirtGeo = track(skirtGeometry ?? buildTerrainSkirtGeometry());
  const skirtMesh = new THREE.Mesh(skirtGeo, track(createSoilMaterial(textures, true)));
  skirtMesh.name = 'soilCutoutSkirt';
  skirtMesh.renderOrder = BACKDROP_RENDER_ORDER;
  // Top terrain + turf lip already cast the full diorama-rim shadow onto the plate; skipping skirt saves 34.5k shadow tris!
  skirtMesh.castShadow = false;
  skirtMesh.receiveShadow = true;
  group.add(skirtMesh);

  // --- C. Turf lip: the grass mat hangs over the cut edge in ragged tongues (buildTerrainLipGeometry) ---
  const lipGeo = track(lipGeometry ?? buildTerrainLipGeometry());
  const lipMesh = new THREE.Mesh(lipGeo, topMat);
  lipMesh.name = 'turfLip';
  lipMesh.renderOrder = BACKDROP_RENDER_ORDER;
  // Top terrain already casts the diorama rim shadow onto the porcelain plate; skipping lip saves shadow rasterization
  lipMesh.castShadow = false;
  lipMesh.receiveShadow = true;
  group.add(lipMesh);

  scene.add(group);
  return group;
}
