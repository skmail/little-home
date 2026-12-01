import * as THREE from 'three';
import { getTerrainHeight } from './terrain';
import { fbm2D } from './noise';
import { LAYOUT } from './layout';
import { buildSDFSurfaceNetsGeometry, sdCapsule, sdEllipsoid, smax, smin } from './sdfSculpt';
import type { WalkGrid } from './walkGrid';

/**
 * Two hens and a wild rabbit in the mill yard.
 *
 * Intent: small, calm life that rewards a close look — a russet hen that walks with the real chicken
 * head-hold-then-thrust, a round cream hen that scratches and pecks, a rabbit that nibbles and twitches
 * and makes one short hop now and then. At night all three settle down and stay still.
 *
 * Decisions that carry it: (1) the two hens differ in kind — upright sleek russet with a tall tail fan
 * and big single comb vs. a low round cream hen with feathered legs and a small knobbly comb; (2) motion
 * is the real animal's signature verb, never generic bobbing; (3) they never pass through scenery or
 * each other: every target is a clear straight line on the shared WalkGrid and every step is checked.
 *
 * Each animal is one continuous SDF sculpt (no assembled primitives), matte, vertex-coloured plumage and
 * fur. Head, legs, ears and tail move in the vertex shader from per-animal uniforms (3 draws, 2 programs).
 */
export interface FarmyardSystem {
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
  attachWalkGrid: (grid: WalkGrid) => void;
}

/** Name of the scene subtree; the shadow system renders it every frame and the walk grid ignores it. */
export const FARMYARD_GROUP_NAME = 'farmyardAnimals';

function lin(hex: number): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}
function mix3(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function scale3(a: [number, number, number], k: number): [number, number, number] {
  return [a[0] * k, a[1] * k, a[2] * k];
}
function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function sstep(e0: number, e1: number, v: number): number {
  const t = clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Sculpt grid cell (world units). 0.0032 keeps comb points, toes and ears while holding each animal near
 * 15k triangles; measured at 0.0024 the three cost 82k triangles and +0.7 ms a frame.
 */
const SCULPT_CELL = 0.0032;

// ============================================================================
// Sculpts. Model space: +x forward (beak / nose), +y up, feet on y = 0, +z left side.
// ============================================================================

interface HenSpec {
  kind: 'russet' | 'cream';
  seed: number;
}

/** Shared hen rig numbers per kind, also fed to the vertex shader (neck pivot x/y, top of the legs). */
const HEN_RIG = {
  russet: { neckX: 0.032, neckY: 0.100, legTop: 0.040 },
  cream: { neckX: 0.036, neckY: 0.098, legTop: 0.028 },
} as const;

function buildHenGeometry(spec: HenSpec): THREE.BufferGeometry {
  const russet = spec.kind === 'russet';
  const seed = spec.seed;

  const parts = (x: number, y: number, z: number) => {
    const az = Math.abs(z);
    let body: number;
    let tail: number;
    let neck: number;
    let head: number;
    let legs: number;
    let wing: number;

    if (russet) {
      // Upright, sleek laying hen: deep breast, back sloping up into a tall dark tail fan.
      const breast = sdEllipsoid(x, y, z, 0.020, 0.070, 0, 0.046, 0.042, 0.040);
      const saddle = sdEllipsoid(x, y, z, -0.028, 0.082, 0, 0.050, 0.036, 0.037);
      const underFluff = sdEllipsoid(x, y, z, -0.040, 0.060, 0, 0.034, 0.026, 0.031);
      body = smin(smin(breast, saddle, 0.022), underFluff, 0.016);
      // Tail: two thin fans with a soft central parting, tilted up and back.
      const tA = sdCapsule(x, y, (z - 0.005) * 2.1, -0.052, 0.092, 0, -0.084, 0.140, 0, 0.021, 0.012);
      const tB = sdCapsule(x, y, (z + 0.005) * 2.1, -0.052, 0.092, 0, -0.082, 0.136, 0, 0.021, 0.012);
      tail = smin(tA, tB, 0.004);
      neck = sdCapsule(x, y, z, 0.028, 0.096, 0, 0.050, 0.127, 0, 0.023, 0.016);
      head = sdEllipsoid(x, y, z, 0.056, 0.134, 0, 0.018, 0.016, 0.0135);
      // Folded wing: a thin plate lying on the flank, crease kept with a tight blend.
      wing = sdCapsule(x, y, 0.034 + (az - 0.034) * 2.2, 0.018, 0.082, 0.034, -0.052, 0.094, 0.031, 0.020, 0.009);
      // Bare yellow shanks and toes.
      const shank = sdCapsule(x, y, az, 0.004, 0.044, 0.016, 0.007, 0.006, 0.018, 0.0050, 0.0042);
      const toeM = sdCapsule(x, y, az, 0.007, 0.0034, 0.018, 0.031, 0.0028, 0.019, 0.0034, 0.0029);
      const toeO = sdCapsule(x, y, az, 0.007, 0.0034, 0.018, 0.026, 0.0028, 0.029, 0.0034, 0.0029);
      const toeI = sdCapsule(x, y, az, 0.007, 0.0034, 0.018, 0.026, 0.0028, 0.009, 0.0034, 0.0029);
      const toeB = sdCapsule(x, y, az, 0.007, 0.0034, 0.018, -0.011, 0.0030, 0.017, 0.0034, 0.0029);
      legs = smin(shank, Math.min(Math.min(toeM, toeO), Math.min(toeI, toeB)), 0.003);
    } else {
      // Round, low, heavily feathered hen: a ball of plumage with a fluffy rear cushion.
      const ball = sdEllipsoid(x, y, z, -0.004, 0.068, 0, 0.062, 0.050, 0.051);
      const cushion = sdEllipsoid(x, y, z, -0.044, 0.080, 0, 0.040, 0.040, 0.044);
      const bib = sdEllipsoid(x, y, z, 0.030, 0.070, 0, 0.034, 0.038, 0.036);
      body = smin(smin(ball, cushion, 0.024), bib, 0.02);
      // Short tail tuft barely clearing the cushion.
      tail = sdCapsule(x, y, z * 1.7, -0.060, 0.098, 0, -0.078, 0.116, 0, 0.018, 0.011);
      neck = sdCapsule(x, y, z, 0.034, 0.094, 0, 0.054, 0.119, 0, 0.026, 0.018);
      head = sdEllipsoid(x, y, z, 0.060, 0.126, 0, 0.0165, 0.0148, 0.0130);
      wing = sdCapsule(x, y, 0.042 + (az - 0.042) * 2.0, 0.016, 0.076, 0.042, -0.046, 0.086, 0.040, 0.019, 0.010);
      // Feathered legs: fluffy trousers down to the toes.
      const trouser = sdEllipsoid(x, y, az, 0.006, 0.020, 0.019, 0.013, 0.020, 0.012);
      const toeM = sdCapsule(x, y, az, 0.008, 0.0034, 0.019, 0.030, 0.0028, 0.020, 0.0034, 0.0029);
      const toeO = sdCapsule(x, y, az, 0.008, 0.0034, 0.019, 0.025, 0.0028, 0.030, 0.0034, 0.0029);
      const toeI = sdCapsule(x, y, az, 0.008, 0.0034, 0.019, 0.025, 0.0028, 0.010, 0.0034, 0.0029);
      const toeB = sdCapsule(x, y, az, 0.008, 0.0034, 0.019, -0.010, 0.0030, 0.018, 0.0034, 0.0029);
      legs = smin(trouser, Math.min(Math.min(toeM, toeO), Math.min(toeI, toeB)), 0.004);
    }

    const hx = russet ? 0.056 : 0.060;
    const hy = russet ? 0.134 : 0.126;

    // Beak: short, slightly hooked horn.
    const upperBeak = sdCapsule(x, y, z, hx + 0.012, hy - 0.001, 0, hx + 0.028, hy - 0.007, 0, 0.0055, 0.0016);
    const lowerBeak = sdCapsule(x, y, z, hx + 0.011, hy - 0.005, 0, hx + 0.023, hy - 0.008, 0, 0.0040, 0.0015);
    const beak = smin(upperBeak, lowerBeak, 0.002);

    // Comb: russet = tall serrated single blade, cream = low knobbly rose comb.
    let comb: number;
    if (russet) {
      let pts = Infinity;
      const tips: Array<[number, number]> = [
        [hx - 0.010, hy + 0.022], [hx - 0.004, hy + 0.027], [hx + 0.002, hy + 0.0285],
        [hx + 0.008, hy + 0.026], [hx + 0.013, hy + 0.021],
      ];
      for (let i = 0; i < tips.length; i++) {
        const ex = x - tips[i][0], ey = y - tips[i][1];
        pts = Math.min(pts, Math.sqrt(ex * ex + ey * ey) - 0.0036);
      }
      const base = sdCapsule(x, y, 0, hx - 0.012, hy + 0.015, 0, hx + 0.015, hy + 0.013, 0, 0.0058, 0.0050);
      comb = smax(smin(pts, base, 0.003), az - 0.0028, 0.0010);
    } else {
      let bumps = Infinity;
      for (let i = 0; i < 4; i++) {
        const bx = hx - 0.008 + i * 0.006;
        const ex = x - bx, ey = y - (hy + 0.0145 - i * 0.0008), ez = az * 0.8;
        bumps = Math.min(bumps, Math.sqrt(ex * ex + ey * ey + ez * ez) - 0.0034);
      }
      comb = bumps;
    }
    const wattle = sdEllipsoid(x, y, az, hx + 0.012, hy - 0.016, 0.0036, 0.0050, russet ? 0.0085 : 0.0055, 0.0032);
    const eye = sdEllipsoid(x, y, az, hx + 0.007, hy + 0.003, russet ? 0.0108 : 0.0102, 0.0034, 0.0032, 0.0024);

    // Plumage: soft feather layering on the surface (shallow ridges, not noise speckle).
    const featherRidge = Math.sin(x * 230 + y * 90 + Math.sin(z * 190) * 1.4) * 0.0006
      + (fbm2D(x * 60 + seed, z * 60 + y * 50, 2, seed) - 0.5) * 0.0012;
    let plumage = smin(body, neck, russet ? 0.016 : 0.02);
    plumage = smin(plumage, head, 0.010);
    plumage = smin(plumage, tail, russet ? 0.014 : 0.018);
    plumage = smin(plumage, wing, 0.003);
    plumage -= featherRidge;

    let all = smin(plumage, beak, 0.002);
    all = smin(all, comb, 0.0018);
    all = smin(all, wattle, 0.002);
    all = smin(all, eye, 0.0012);
    all = smin(all, legs, russet ? 0.004 : 0.008);
    return { all, body, tail, neck, head, wing, legs, beak, comb, wattle, eye, az };
  };

  // Palettes (linear). Russet: mahogany body, golden hackle, near-black tail with a green cast.
  const P = russet
    ? {
        base: lin(0x8a3a1a), dark: lin(0x5c2210), hackle: lin(0xb8642a), wingEdge: lin(0x2c150c),
        tail: lin(0x1d1d17), tailEdge: lin(0x26301f), beak: lin(0xc79a4c), leg: lin(0xd2a235),
        comb: lin(0xa71f1a), combDeep: lin(0x6e1210), iris: lin(0xd07a1e), pupil: lin(0x0c0907), lobe: lin(0xb02a20),
      }
    : {
        base: lin(0xe6d3ab), dark: lin(0xbfa679), hackle: lin(0xeedfc0), wingEdge: lin(0x2a2622),
        tail: lin(0x1f1d1a), tailEdge: lin(0xd8ccb0), beak: lin(0xd9c38f), leg: lin(0xe3cfa6),
        comb: lin(0xb0231c), combDeep: lin(0x74140f), iris: lin(0xc8761c), pupil: lin(0x0c0907), lobe: lin(0xb02a20),
      };

  const min: [number, number, number] = [-0.108, -0.002, -0.056];
  const max: [number, number, number] = [0.098, russet ? 0.172 : 0.160, 0.056];
  const CELL = SCULPT_CELL;
  const res: [number, number, number] = [
    Math.ceil((max[0] - min[0]) / CELL), Math.ceil((max[1] - min[1]) / CELL), Math.ceil((max[2] - min[2]) / CELL),
  ];

  return buildSDFSurfaceNetsGeometry({
    min, max, res,
    smoothIterations: 1,
    evalSDF: (x, y, z) => parts(x, y, z).all,
    evalColor: (x, y, z, _nx, ny) => {
      const p = parts(x, y, z);
      const near = (d: number) => d < p.all + 0.0016;
      const ao = 0.70 + 0.30 * clamp01(ny * 0.6 + 0.45);
      const hx = russet ? 0.056 : 0.060;
      const hy = russet ? 0.134 : 0.126;

      if (near(p.eye) && p.eye < p.head) {
        const dPupil = Math.hypot(y - (hy + 0.003), x - (hx + 0.0085));
        return dPupil < 0.0016 ? P.pupil : P.iris;
      }
      if (near(p.comb) && p.comb < p.head + 0.0005) {
        return mix3(P.comb, P.combDeep, clamp01((hy + 0.024 - y) * 60) * 0.4);
      }
      if (near(p.wattle) && p.wattle < p.head) return scale3(P.comb, 0.9);
      if (near(p.beak) && p.beak < p.head) return mix3(P.beak, scale3(P.beak, 0.7), clamp01((x - hx - 0.02) * 90));
      if (near(p.legs) && p.legs < p.body - 0.001 && (russet || y < 0.006)) {
        return scale3(P.leg, 0.85 + 0.15 * clamp01(ny + 0.5));
      }

      const f = fbm2D(x * 70 + seed * 0.3, z * 70 + y * 64, 2, seed + 7);
      // Feather scallops: rows of small rounded feather ends, darker at each edge.
      const row = x * 150 - y * 70 + Math.sin(z * 260) * 0.35;
      const scallop = row - Math.floor(row);
      const edge = sstep(0.72, 0.95, scallop);
      let c: [number, number, number];

      const onHead = p.head < p.neck + 0.002 && p.head < p.body;
      const onNeck = p.neck < p.body + 0.004 && !onHead;
      const onTail = p.tail < p.body + 0.004 && x < -0.045;
      const onWing = p.wing < p.body + 0.0015 && p.az > 0.02;

      if (onTail) {
        const tipT = clamp01((y - 0.095) * 30);
        c = russet ? mix3(mix3(P.base, P.tail, tipT), P.tailEdge, edge * 0.5 * tipT) : mix3(P.base, P.tail, tipT * (1 - edge * 0.6));
      } else if (onWing) {
        // Folded primaries along the lower rear edge read as a darker bar.
        // Flight feathers: darker only toward the trailing (rear) lower edge of the folded wing.
        const primT = sstep(-0.02, -0.045, x) * sstep(0.092, 0.080, y);
        c = mix3(scale3(P.base, 0.9), P.wingEdge, primT * (russet ? 0.55 : 0.75));
        c = mix3(c, scale3(c, 0.82), edge);
      } else if (onNeck || onHead) {
        // Long hackle feathers fall down the neck in streaks; cream hen has black lacing there.
        const streak = 0.5 + 0.5 * Math.sin(Math.atan2(z, x - 0.03) * 22 + y * 120);
        if (russet) c = mix3(P.hackle, P.base, streak * 0.45 * (onHead ? 0 : 1));
        else c = onHead ? P.hackle : mix3(P.hackle, P.wingEdge, sstep(0.55, 0.8, streak) * clamp01((0.122 - y) * 60) * 0.85);
        if (onHead && p.az > 0.006) {
          // Bare red facial skin around the eye and down to the wattles.
          const faceT = 1 - sstep(0.004, 0.009, Math.hypot(x - (hx + 0.007), (y - (hy - 0.001)) * 1.15));
          c = mix3(c, scale3(P.lobe, 0.95), faceT * 0.9);
        }
      } else {
        const backT = clamp01((y - 0.08) * 28) * clamp01((0.01 - x) * 30);
        c = mix3(P.base, P.dark, backT * (russet ? 0.7 : 0.35));
        c = mix3(c, scale3(c, russet ? 0.8 : 0.9), edge);
        if (!russet) {
          // Sparse black speckles, broken up by noise so no lattice shows.
          const v = Math.sin(x * 310 + 1.3) * Math.sin(y * 287 + 0.7) * Math.sin(z * 333 + 2.1) + (f - 0.5) * 0.7;
          c = mix3(c, P.wingEdge, sstep(0.6, 0.95, v) * 0.75);
        }
      }
      const k = ao * (0.92 + 0.16 * f);
      return scale3(c, k);
    },
  });
}

/** Rabbit rig: head nod pivot, ear base (one side), nose tip. */
const RABBIT_RIG = { headX: 0.030, headY: 0.074, earX: 0.038, earY: 0.106, earZ: 0.012, noseX: 0.086, noseY: 0.082 } as const;

function buildRabbitGeometry(seed: number): THREE.BufferGeometry {
  const parts = (x: number, y: number, z: number) => {
    const az = Math.abs(z);
    // Sitting loaf: big haunch, arched back, chest, long hind feet tucked under.
    const haunch = sdEllipsoid(x, y, z, -0.028, 0.044, 0, 0.046, 0.042, 0.043);
    const chest = sdEllipsoid(x, y, z, 0.018, 0.050, 0, 0.036, 0.040, 0.033);
    const back = sdEllipsoid(x, y, z, -0.010, 0.068, 0, 0.040, 0.024, 0.030);
    const thigh = sdEllipsoid(x, y, az, -0.030, 0.034, 0.030, 0.034, 0.028, 0.015);
    const hindFoot = sdEllipsoid(x, y, az, 0.000, 0.0085, 0.032, 0.034, 0.0085, 0.011);
    let body = smin(smin(haunch, chest, 0.026), back, 0.02);
    body = smin(body, thigh, 0.012);
    body = smin(body, hindFoot, 0.008);
    const fLeg = sdCapsule(x, y, az, 0.030, 0.032, 0.015, 0.046, 0.007, 0.016, 0.0072, 0.0058);
    const fPaw = sdEllipsoid(x, y, az, 0.050, 0.0058, 0.016, 0.0100, 0.0058, 0.0066);
    const paws = smin(fLeg, fPaw, 0.004);
    body = smin(body, paws, 0.006);

    const skull = sdEllipsoid(x, y, z, 0.050, 0.086, 0, 0.028, 0.025, 0.023);
    const muzzle = sdEllipsoid(x, y, z, 0.070, 0.078, 0, 0.017, 0.016, 0.0165);
    const cheek = sdEllipsoid(x, y, az, 0.055, 0.077, 0.012, 0.016, 0.014, 0.010);
    const nose = sdEllipsoid(x, y, z, RABBIT_RIG.noseX, RABBIT_RIG.noseY, 0, 0.0045, 0.0040, 0.0055);
    let head = smin(smin(skull, muzzle, 0.012), cheek, 0.008);
    head = smin(head, nose, 0.003);
    const eye = sdEllipsoid(x, y, az, 0.060, 0.092, 0.0180, 0.0054, 0.0058, 0.0040);

    // Ears: flattened front-to-back, cupped open toward the front and out, tips tilted back.
    const S = 2.3;
    const ex = RABBIT_RIG.earX + (x - RABBIT_RIG.earX) * S;
    const tipXs = RABBIT_RIG.earX + (0.026 - RABBIT_RIG.earX) * S;
    const earOuter = sdCapsule(ex, y, az, RABBIT_RIG.earX, RABBIT_RIG.earY - 0.002, RABBIT_RIG.earZ, tipXs, 0.170, 0.024, 0.0108, 0.0086);
    const exIn = RABBIT_RIG.earX + (x - RABBIT_RIG.earX - 0.0042) * S;
    const earInner = sdCapsule(exIn, y, az, RABBIT_RIG.earX, RABBIT_RIG.earY + 0.008, RABBIT_RIG.earZ, tipXs, 0.168, 0.024, 0.0080, 0.0062);
    const ear = smax(earOuter, -earInner, 0.002);

    const tail = sdEllipsoid(x, y, z, -0.073, 0.040, 0, 0.012, 0.015, 0.014);
    const fur = (fbm2D(x * 90 + seed, z * 90 + y * 80, 2, seed) - 0.5) * 0.0010;

    let all = smin(body, head, 0.018);
    all = smin(all, ear, 0.006);
    all = smin(all, tail, 0.008);
    all -= fur;
    all = smin(all, eye, 0.0015);
    return { all, body, head, ear, earInner, eye, tail, nose, paws, az };
  };

  const agouti = lin(0x7a5b3c);
  const agoutiDark = lin(0x4a3826);
  const agoutiLight = lin(0xa8855c);
  const flank = lin(0x96764f);
  const belly = lin(0xd9ccb1);
  const nape = lin(0x9c5c2c);
  const earTip = lin(0x2a2018);
  const earIn = lin(0xa48478);
  const eyeRing = lin(0xcbbb9a);
  const eyeDark = lin(0x0d0a08);
  const noseCol = lin(0x8a6458);
  const scut = lin(0xf1ece2);

  const min: [number, number, number] = [-0.094, -0.002, -0.058];
  const max: [number, number, number] = [0.098, 0.182, 0.058];
  const CELL = SCULPT_CELL;
  const res: [number, number, number] = [
    Math.ceil((max[0] - min[0]) / CELL), Math.ceil((max[1] - min[1]) / CELL), Math.ceil((max[2] - min[2]) / CELL),
  ];

  return buildSDFSurfaceNetsGeometry({
    min, max, res,
    smoothIterations: 1,
    evalSDF: (x, y, z) => parts(x, y, z).all,
    evalColor: (x, y, z, nx, ny) => {
      const p = parts(x, y, z);
      const near = (d: number) => d < p.all + 0.0016;
      const ao = 0.72 + 0.28 * clamp01(ny * 0.6 + 0.45);
      if (near(p.eye) && p.eye < p.head + 0.001) return eyeDark;

      const f = fbm2D(x * 120 + seed * 0.1, z * 120 + y * 110, 2, seed + 3);
      // Agouti grizzle: banded hairs read as fine light/dark flecks over the brown.
      const g = fbm2D(x * 420 + 3.1, z * 420 + y * 380, 1, seed + 11);
      let c = mix3(agouti, g > 0.55 ? agoutiLight : agoutiDark, Math.abs(g - 0.5) * 1.1);

      if (near(p.ear) && p.ear < p.head - 0.001) {
        const inner = p.earInner < 0.0016 && nx > -0.2;
        c = inner ? mix3(earIn, agouti, 0.25) : c;
        c = mix3(c, earTip, sstep(0.150, 0.166, y) * 0.9);
      } else if (near(p.tail) && p.tail < p.body) {
        c = mix3(agouti, scut, clamp01(-ny * 1.2 + 0.6 + (-0.072 - x) * 40));
      } else {
        // Pale belly, chin and inner legs; rufous nape behind the ears; light eye ring.
        const under = clamp01(-ny * 1.1 + 0.15) * clamp01((0.05 - y) * 22 + 0.4);
        c = mix3(c, flank, clamp01(p.az * 18 - 0.25) * 0.5);
        c = mix3(c, belly, under);
        const chin = p.head < p.body && y < 0.072 && x > 0.05 ? 0.8 : 0;
        c = mix3(c, belly, chin);
        const napeT = clamp01(1 - Math.hypot(x - 0.024, y - 0.090, p.az * 0.8) / 0.020);
        c = mix3(c, nape, napeT * 0.8);
        const ring = Math.hypot(x - 0.060, y - 0.092) - 0.0085;
        if (p.head < p.body && p.az > 0.014 && ring < 0.0012 && ring > -0.0008) c = mix3(c, eyeRing, 0.4);
        if (Math.hypot(x - RABBIT_RIG.noseX, y - RABBIT_RIG.noseY, z) < 0.006) c = noseCol;
        if (near(p.paws) && p.paws < p.body - 0.0015) c = mix3(c, belly, 0.35);
      }
      return scale3(c, ao * (0.92 + 0.16 * f));
    },
  });
}

// ============================================================================
// Vertex-shader rigs. Deform in model space; normals rotate with the head so lighting stays right.
// ============================================================================

const GLSL_ROT = /* glsl */ `
  vec2 fyRot2(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
`;

const HEN_GLSL = /* glsl */ `
  uniform vec4 uPose;  // x peck (0 head up .. 1 beak on ground), y head bob (fwd), z leg phase, w walk amount
  uniform vec4 uPose2; // x settle (night roost), y head yaw, z scratch rake (-1..1), w tail flick
  uniform vec4 uRig;   // x neck pivot x, y neck pivot y, z top of legs
  ${GLSL_ROT}
  void henDeform(inout vec3 p, inout vec3 n) {
    vec3 p0 = p;
    vec2 pv = uRig.xy;
    float headW = smoothstep(pv.x - 0.012, pv.x + 0.022, p0.x) * smoothstep(pv.y - 0.020, pv.y + 0.006, p0.y);
    float pitch = -uPose.x * 1.25 * headW;
    p.xy = fyRot2(p.xy - pv, pitch) + pv;
    n.xy = fyRot2(n.xy, pitch);
    float yaw = uPose2.y * headW;
    vec2 xz = fyRot2(vec2(p.x - pv.x, p.z), yaw);
    p.x = xz.x + pv.x; p.z = xz.y;
    n.xz = fyRot2(n.xz, yaw);
    p.x += uPose.y * headW;

    float legTop = uRig.z;
    float legW = 1.0 - smoothstep(legTop * 0.7, legTop * 1.05, p0.y);
    float foot = clamp(1.0 - p0.y / legTop, 0.0, 1.0);
    float left = step(0.0, p0.z);
    float ph = uPose.z + left * 3.14159;
    float swing = sin(ph) * 0.012 * uPose.w;
    float lift = max(0.0, cos(ph)) * 0.007 * uPose.w;
    float rake = uPose2.z * (1.0 - left);
    p.x += (swing + rake * 0.012) * legW * foot;
    p.y += (lift + max(0.0, rake) * 0.006) * legW * foot;

    float tailW = (1.0 - smoothstep(-0.07, -0.045, p0.x)) * smoothstep(0.075, 0.095, p0.y);
    p.z += uPose2.w * 0.006 * tailW;

    float s = uPose2.x;
    p.y -= s * clamp(p.y, 0.0, legTop);
    p.xz *= 1.0 + 0.05 * s * (1.0 - legW);
  }
`;

const RABBIT_GLSL = /* glsl */ `
  uniform vec4 uPose;  // x head dip (nibble), y nose twitch, z left ear flick, w right ear flick
  uniform vec4 uPose2; // x hop stretch, y crouch (night), z ears back, w head turn
  ${GLSL_ROT}
  void rabbitDeform(inout vec3 p, inout vec3 n) {
    vec3 p0 = p;
    // Ears first, around their own base; then the head carries them.
    float earW = smoothstep(${(RABBIT_RIG.earY - 0.002).toFixed(3)}, ${(RABBIT_RIG.earY + 0.012).toFixed(3)}, p0.y);
    float left = step(0.0, p0.z);
    float flick = mix(uPose.w, uPose.z, left);
    vec2 eb = vec2(${RABBIT_RIG.earX.toFixed(3)}, ${RABBIT_RIG.earY.toFixed(3)});
    float back = (uPose2.z * 0.9 + flick * 0.35) * earW;
    p.xy = fyRot2(p.xy - eb, back) + eb;
    n.xy = fyRot2(n.xy, back);
    float sideZ = (left * 2.0 - 1.0) * ${RABBIT_RIG.earZ.toFixed(3)};
    float splay = (left * 2.0 - 1.0) * (flick * 0.25 + uPose2.z * 0.35) * earW;
    vec2 yz = fyRot2(vec2(p.y - eb.y, p.z - sideZ), -splay);
    p.y = yz.x + eb.y; p.z = yz.y + sideZ;
    n.yz = fyRot2(n.yz, -splay);

    vec2 hp = vec2(${RABBIT_RIG.headX.toFixed(3)}, ${RABBIT_RIG.headY.toFixed(3)});
    float headW = max(smoothstep(hp.x - 0.006, hp.x + 0.012, p0.x) * smoothstep(hp.y - 0.014, hp.y + 0.002, p0.y), earW);
    float dip = -uPose.x * 0.55 * headW;
    p.xy = fyRot2(p.xy - hp, dip) + hp;
    n.xy = fyRot2(n.xy, dip);
    float turn = uPose2.w * headW;
    vec2 xz = fyRot2(vec2(p.x - hp.x, p.z), turn);
    p.x = xz.x + hp.x; p.z = xz.y;
    n.xz = fyRot2(n.xz, turn);

    float noseW = 1.0 - smoothstep(0.004, 0.012, length(p0.xy - vec2(${RABBIT_RIG.noseX.toFixed(3)}, ${RABBIT_RIG.noseY.toFixed(3)})));
    p.y += uPose.y * 0.0014 * noseW;

    // Hop: hind feet push back, front paws reach, the body stretches long.
    float st = uPose2.x;
    float hindW = (1.0 - smoothstep(0.012, 0.032, p0.y)) * (1.0 - smoothstep(0.018, 0.036, p0.x));
    float frontW = smoothstep(0.034, 0.046, p0.x) * (1.0 - smoothstep(0.018, 0.034, p0.y));
    p.x += st * (0.010 * p0.x / 0.05 - 0.026 * hindW + 0.016 * frontW);
    p.y += st * 0.006 * smoothstep(0.02, 0.07, p0.y);

    p.y -= uPose2.y * 0.008 * smoothstep(0.015, 0.06, p0.y);
  }
`;

function makeRigMaterial(
  name: string,
  glsl: string,
  fn: string,
  uniforms: Record<string, THREE.IUniform>
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 });
  mat.name = name;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${glsl}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\nvec3 fyAnimP = position;\n${fn}(fyAnimP, objectNormal);`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\ntransformed = fyAnimP;`);
  };
  mat.customProgramCacheKey = () => `${fn}_v1`;
  return mat;
}

// ============================================================================
// Behaviour
// ============================================================================

const detRand = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
/** Yaw change toward `diff` this frame: eased by `gain`, capped at `maxRate` rad/s so nothing spins. */
function turnStep(diff: number, dt: number, gain: number, maxRate: number): number {
  const s = diff * Math.min(1, dt * gain);
  const lim = maxRate * dt;
  return s > lim ? lim : s < -lim ? -lim : s;
}
/** Frame-rate independent approach of `cur` to `target` at `rate` per second. */
function approach(cur: number, target: number, rate: number, dt: number): number {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}

const HEN_IDLE = 0, HEN_WALK = 1, HEN_PECK = 2, HEN_SCRATCH = 3;
const RAB_SIT = 0, RAB_ALERT = 1, RAB_TURN = 2, RAB_HOP = 3;

interface Hen {
  mesh: THREE.Mesh;
  pose: THREE.Vector4;
  pose2: THREE.Vector4;
  r: number;
  bodyId: number;
  homeX: number; homeZ: number; roam: number;
  x: number; z: number; yaw: number;
  tx: number; tz: number;
  state: number; timer: number; seed: number;
  legPhase: number; walk: number;
  peck: number; peckTarget: number; pecksLeft: number; peckTimer: number;
  headYaw: number; headYawTarget: number; headTimer: number;
  settle: number; tail: number; tailTarget: number;
}

interface Rabbit {
  mesh: THREE.Mesh;
  pose: THREE.Vector4;
  pose2: THREE.Vector4;
  r: number;
  bodyId: number;
  homeX: number; homeZ: number; roam: number;
  x: number; z: number; yaw: number;
  fromX: number; fromZ: number; tx: number; tz: number; wantYaw: number;
  state: number; timer: number; seed: number; t: number;
  dip: number; nibbleOn: number; noseOn: number; noseTimer: number;
  flickL: number; flickR: number; flickTimer: number;
  earsBack: number; crouch: number; headTurn: number; headTurnTarget: number;
  hopY: number; pitch: number;
}

export function buildFarmyardAnimals(
  scene: THREE.Scene,
  track: <T extends { dispose: () => void }>(obj: T) => T
): FarmyardSystem {
  const root = new THREE.Group();
  root.name = FARMYARD_GROUP_NAME;
  scene.add(root);

  const makeHen = (kind: 'russet' | 'cream', seed: number, homeX: number, homeZ: number, yaw: number, roam: number): Hen => {
    const rig = HEN_RIG[kind];
    const pose = new THREE.Vector4();
    const pose2 = new THREE.Vector4();
    const mat = track(makeRigMaterial(`hen_${kind}`, HEN_GLSL, 'henDeform', {
      uPose: { value: pose },
      uPose2: { value: pose2 },
      uRig: { value: new THREE.Vector4(rig.neckX, rig.neckY, rig.legTop, 0) },
    }));
    const geo = track(buildHenGeometry({ kind, seed }));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `hen_${kind}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
    return {
      mesh, pose, pose2, r: 0.075, bodyId: -1,
      homeX, homeZ, roam, x: homeX, z: homeZ, yaw, tx: homeX, tz: homeZ,
      state: HEN_IDLE, timer: 1 + detRand(seed) * 2, seed,
      legPhase: 0, walk: 0, peck: 0, peckTarget: 0, pecksLeft: 0, peckTimer: 0,
      headYaw: 0, headYawTarget: 0, headTimer: 0, settle: 0, tail: 0, tailTarget: 0,
    };
  };

  // Mill yard: the bare court in front of the grandfather's chair. Roam discs stay out of the fern and
  // flower beds, where the hens would be hidden (homes still snap to clear ground on the walk grid).
  const yx = LAYOUT.yard.x, yz = LAYOUT.yard.z;
  const hens: Hen[] = [
    makeHen('russet', 41, yx - 0.30, yz + 0.25, 0.6, 0.28),
    makeHen('cream', 73, yx + 0.25, yz + 0.25, 2.4, 0.25),
  ];

  const rabbitPose = new THREE.Vector4();
  const rabbitPose2 = new THREE.Vector4();
  const rabbitMat = track(makeRigMaterial('wildRabbit', RABBIT_GLSL, 'rabbitDeform', {
    uPose: { value: rabbitPose },
    uPose2: { value: rabbitPose2 },
  }));
  const rabbitMesh = new THREE.Mesh(track(buildRabbitGeometry(57)), rabbitMat);
  rabbitMesh.name = 'wildRabbit';
  rabbitMesh.castShadow = true;
  rabbitMesh.receiveShadow = true;
  root.add(rabbitMesh);
  const rabbit: Rabbit = {
    mesh: rabbitMesh, pose: rabbitPose, pose2: rabbitPose2, r: 0.07, bodyId: -1,
    // In the flower bed south of the yard, in a gap between the flower clumps (flowers are walk-through).
    homeX: yx + 0.0, homeZ: yz + 1.35, roam: 0.16,
    x: yx + 0.0, z: yz + 1.35, yaw: 2.2,
    fromX: 0, fromZ: 0, tx: 0, tz: 0, wantYaw: 2.6,
    state: RAB_SIT, timer: 4 + detRand(57) * 3, seed: 57, t: 0,
    dip: 0.4, nibbleOn: 1, noseOn: 1, noseTimer: 1.5, flickL: 0, flickR: 0, flickTimer: 2,
    earsBack: 0, crouch: 0, headTurn: 0, headTurnTarget: 0, hopY: 0, pitch: 0,
  };

  let walk: WalkGrid | null = null;
  let night = 0;
  const freeTmp = { x: 0, z: 0 };

  /** A clear straight walk from (x, z) to a random spot inside the roam disc; writes into freeTmp. */
  function pickTarget(x: number, z: number, homeX: number, homeZ: number, roam: number, minD: number, maxD: number, r: number, seed: number): boolean {
    if (!walk) return false;
    for (let k = 0; k < 8; k++) {
      const ang = detRand(seed + k * 13.7) * Math.PI * 2;
      const d = minD + detRand(seed + k * 7.3 + 1) * (maxD - minD);
      let tx = x + Math.cos(ang) * d;
      let tz = z + Math.sin(ang) * d;
      // Stay inside the home disc so each animal keeps to its own patch.
      const hx = tx - homeX, hz = tz - homeZ;
      const hd = Math.hypot(hx, hz);
      if (hd > roam) {
        tx = homeX + (hx / hd) * roam;
        tz = homeZ + (hz / hd) * roam;
      }
      if (Math.hypot(tx - x, tz - z) < minD * 0.6) continue;
      if (walk.canWalk(x, z, tx, tz, r)) {
        freeTmp.x = tx;
        freeTmp.z = tz;
        return true;
      }
    }
    return false;
  }

  function placeMesh(mesh: THREE.Mesh, x: number, y: number, z: number, yaw: number, pitch: number) {
    mesh.position.set(x, y, z);
    mesh.rotation.set(0, yaw, pitch, 'YXZ');
  }

  function updateHen(h: Hen, time: number, dt: number) {
    const roost = night > 0.55;
    h.timer -= dt;
    h.headTimer -= dt;

    // Quick, jerky head turns between still holds: the way hens look around.
    if (h.headTimer <= 0) {
      h.seed += 1;
      h.headYawTarget = roost ? (detRand(h.seed) - 0.5) * 0.3 : (detRand(h.seed) - 0.5) * 1.3;
      h.headTimer = roost ? 3 + detRand(h.seed + 2) * 4 : 0.5 + detRand(h.seed + 2) * 1.3;
    }

    if (h.state === HEN_IDLE && h.timer <= 0) {
      h.seed += 1;
      const r = detRand(h.seed + 5);
      if (roost) {
        h.timer = 2;
      } else if (r < 0.42 && pickTarget(h.x, h.z, h.homeX, h.homeZ, h.roam, 0.08, 0.26, h.r, h.seed * 3.1)) {
        h.tx = freeTmp.x;
        h.tz = freeTmp.z;
        h.state = HEN_WALK;
        h.timer = 8;
      } else if (r < 0.78) {
        h.state = HEN_PECK;
        h.pecksLeft = 2 + Math.floor(detRand(h.seed + 9) * 4);
        h.peckTimer = 0;
      } else {
        h.state = HEN_SCRATCH;
        h.timer = 1.3;
      }
    }

    let walkTarget = 0;
    let rake = 0;
    if (h.state === HEN_WALK) {
      const dx = h.tx - h.x, dz = h.tz - h.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.02 || h.timer <= 0) {
        h.state = detRand(h.seed + 17) < 0.6 ? HEN_PECK : HEN_IDLE;
        h.pecksLeft = 2 + Math.floor(detRand(h.seed + 19) * 3);
        h.peckTimer = 0.2;
        h.timer = 1.5 + detRand(h.seed + 21) * 2.5;
      } else {
        const diff = wrapAngle(Math.atan2(-dz, dx) - h.yaw);
        h.yaw += turnStep(diff, dt, 5, 3.5);
        const align = Math.abs(diff) < 0.6 ? Math.cos(diff) : 0;
        const step = Math.min(dist, 0.075 * dt * align * align);
        const nx = h.x + Math.cos(h.yaw) * step;
        const nz = h.z - Math.sin(h.yaw) * step;
        if (walk && walk.canStand(nx, nz, h.r) && walk.bodyFree(h.bodyId, nx, nz)) {
          h.x = nx;
          h.z = nz;
          walk.setBody(h.bodyId, nx, nz);
          h.legPhase += dt * 13 * (0.35 + 0.65 * align);
          walkTarget = 1;
        } else {
          h.state = HEN_IDLE;
          h.timer = 1 + detRand(h.seed + 23) * 1.5;
        }
      }
      h.headYawTarget = 0;
    } else if (h.state === HEN_PECK) {
      h.peckTimer -= dt;
      if (h.peckTimer <= 0) {
        h.seed += 1;
        if (h.peckTarget > 0.9) {
          h.peckTarget = 0.3; // hold low, eyeing the ground
          h.peckTimer = 0.25 + detRand(h.seed) * 0.45;
        } else if (h.pecksLeft > 0) {
          h.pecksLeft--;
          h.peckTarget = 1;
          h.peckTimer = 0.16;
        } else {
          h.peckTarget = 0;
          h.state = HEN_IDLE;
          h.timer = 1.2 + detRand(h.seed + 3) * 2.4;
        }
      }
      h.headYawTarget *= 0.5;
    } else if (h.state === HEN_SCRATCH) {
      // Two rakes back with one foot, a look down, then pecks at what was turned up.
      rake = Math.sin((1.3 - h.timer) * 10);
      h.peckTarget = 0.25;
      if (h.timer <= 0) {
        h.state = HEN_PECK;
        h.pecksLeft = 2;
        h.peckTimer = 0.1;
      }
    }

    if (roost) h.peckTarget = 0.18; // head drawn in when roosting
    else if (h.state === HEN_IDLE) h.peckTarget = 0;
    h.walk = approach(h.walk, walkTarget, 8, dt);
    h.peck = approach(h.peck, h.peckTarget, h.peckTarget > h.peck ? 22 : 10, dt);
    h.headYaw = approach(h.headYaw, h.headYawTarget, 16, dt);
    h.settle = approach(h.settle, roost && h.state === HEN_IDLE ? 1 : 0, 0.9, dt);
    if (detRand(Math.floor(time * 0.7) + h.seed * 0.01) > 0.93) h.tailTarget = Math.sin(time * 9);
    else h.tailTarget = 0;
    h.tail = approach(h.tail, h.tailTarget, 12, dt);

    // Head-hold then thrust: the head stays put in the world while the body walks under it.
    const s = (h.legPhase / Math.PI) % 1;
    const bob = (s < 0.75 ? 0.006 - (s / 0.75) * 0.012 : -0.006 + ((s - 0.75) / 0.25) * 0.012) * h.walk;

    h.pose.set(h.peck, bob, h.legPhase, h.walk);
    h.pose2.set(h.settle, h.headYaw, rake * (1 - h.settle), h.tail);
    const y = getTerrainHeight(h.x, h.z) + Math.abs(Math.sin(h.legPhase)) * 0.002 * h.walk;
    placeMesh(h.mesh, h.x, y, h.z, h.yaw, -0.06 * h.walk);
  }

  function updateRabbit(b: Rabbit, time: number, dt: number) {
    const rest = night > 0.55;
    b.timer -= dt;

    if (b.state === RAB_SIT && b.timer <= 0) {
      b.seed += 1;
      if (rest) {
        b.timer = 3;
      } else if (detRand(b.seed) < 0.3) {
        b.state = RAB_ALERT;
        b.timer = 1.2 + detRand(b.seed + 1) * 1.0;
        b.headTurnTarget = (detRand(b.seed + 2) - 0.5) * 0.7;
      } else if (pickTarget(b.x, b.z, b.homeX, b.homeZ, b.roam, 0.06, 0.10, b.r, b.seed * 5.3)) {
        b.fromX = b.x;
        b.fromZ = b.z;
        b.tx = freeTmp.x;
        b.tz = freeTmp.z;
        b.wantYaw = Math.atan2(-(b.tz - b.z), b.tx - b.x);
        b.state = RAB_TURN;
        b.t = 0;
      } else {
        b.timer = 2 + detRand(b.seed + 4) * 2;
      }
    }

    let stretch = 0;
    let hopY = 0;
    let pitch = 0;
    if (b.state === RAB_ALERT) {
      b.nibbleOn = 0;
      if (b.timer <= 0) {
        b.state = RAB_SIT;
        b.headTurnTarget = 0;
        b.timer = 6 + detRand(b.seed + 6) * 4;
      }
    } else if (b.state === RAB_TURN) {
      // Turn in a few small shuffles, never spin on the spot.
      const diff = wrapAngle(b.wantYaw - b.yaw);
      b.t += dt;
      b.yaw += turnStep(diff, dt, 6, 2.5);
      hopY = Math.abs(Math.sin(b.t * 18)) * 0.003;
      if (Math.abs(diff) < 0.12) {
        if (walk && walk.bodyFree(b.bodyId, b.tx, b.tz)) {
          b.state = RAB_HOP;
          b.t = 0;
        } else {
          b.state = RAB_SIT;
          b.timer = 2;
        }
      }
    } else if (b.state === RAB_HOP) {
      b.t += dt / 0.42;
      const t = Math.min(1, b.t);
      const e = t * t * (3 - 2 * t);
      b.x = b.fromX + (b.tx - b.fromX) * e;
      b.z = b.fromZ + (b.tz - b.fromZ) * e;
      if (walk) walk.setBody(b.bodyId, b.x, b.z);
      hopY = 4 * t * (1 - t) * 0.028;
      pitch = (0.5 - t) * 0.45;
      stretch = Math.sin(Math.PI * t);
      if (t >= 1) {
        b.state = RAB_SIT;
        b.timer = 6 + detRand(b.seed + 8) * 4;
        b.nibbleOn = 0;
      }
    }

    // Nibbling and nose-twitch bursts while sitting; single ear flicks now and then.
    if (b.state === RAB_SIT) {
      b.noseTimer -= dt;
      if (b.noseTimer <= 0) {
        b.seed += 1;
        b.nibbleOn = !rest && detRand(b.seed + 30) < 0.7 ? 1 : 0;
        b.noseOn = detRand(b.seed + 31) < (rest ? 0.3 : 0.8) ? 1 : 0;
        b.noseTimer = 1.2 + detRand(b.seed + 32) * 2.2;
      }
    }
    b.flickTimer -= dt;
    if (b.flickTimer <= 0) {
      b.seed += 1;
      if (detRand(b.seed + 40) < 0.5) b.flickL = 1;
      else b.flickR = 1;
      b.flickTimer = (rest ? 4 : 1.6) + detRand(b.seed + 41) * 3;
    }
    b.flickL = approach(b.flickL, 0, 7, dt);
    b.flickR = approach(b.flickR, 0, 7, dt);

    const dipTarget = b.state === RAB_ALERT ? -0.2 : b.state === RAB_SIT && b.nibbleOn ? 0.55 + Math.sin(time * 11) * 0.06 : 0.1;
    b.dip = approach(b.dip, dipTarget, 6, dt);
    b.headTurn = approach(b.headTurn, b.headTurnTarget, 5, dt);
    b.crouch = approach(b.crouch, rest && b.state === RAB_SIT ? 1 : 0, 0.9, dt);
    b.earsBack = approach(b.earsBack, rest ? 0.85 : b.state === RAB_ALERT ? -0.08 : 0.06, 1.5, dt);
    b.hopY = hopY;
    b.pitch = approach(b.pitch, pitch, 20, dt);

    const nose = b.noseOn ? Math.sin(time * 40) : 0;
    b.pose.set(b.dip, nose, b.flickL, b.flickR);
    b.pose2.set(stretch, b.crouch, b.earsBack, b.headTurn);
    placeMesh(b.mesh, b.x, getTerrainHeight(b.x, b.z) + b.hopY, b.z, b.yaw, b.pitch);
  }

  // Pose once at build time so the first frame is right even before any update.
  for (const h of hens) placeMesh(h.mesh, h.x, getTerrainHeight(h.x, h.z), h.z, h.yaw, 0);
  placeMesh(rabbit.mesh, rabbit.x, getTerrainHeight(rabbit.x, rabbit.z), rabbit.z, rabbit.yaw, 0);

  return {
    attachWalkGrid: (grid: WalkGrid) => {
      walk = grid;
      const settle = (a: { homeX: number; homeZ: number; x: number; z: number; r: number; bodyId: number }) => {
        // The 0.04 margin keeps a snapped home off the obstacle edge, where every step would be refused.
        if (grid.nearestStandable(a.homeX, a.homeZ, a.r + 0.04, 1.0, freeTmp)) {
          a.homeX = a.x = freeTmp.x;
          a.homeZ = a.z = freeTmp.z;
        }
        a.bodyId = grid.addBody(a.x, a.z, a.r);
      };
      for (const h of hens) settle(h);
      settle(rabbit);
    },
    setNight: (e: number) => {
      night = e;
    },
    update: (time: number, dt: number) => {
      const d = Math.max(0, Math.min(dt, 0.1));
      for (let i = 0; i < hens.length; i++) updateHen(hens[i], time, d);
      updateRabbit(rabbit, time, d);
    },
  };
}
