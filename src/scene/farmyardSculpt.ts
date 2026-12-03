import * as THREE from 'three';
import { fbm2D } from './noise';
import { buildSDFSurfaceNetsGeometry, sdCapsule, sdEllipsoid, smax, smin } from './sdfSculpt';

/**
 * The farmyard sculpts (two hens, one rabbit), split from farmyard.ts so the sculpt worker can build
 * them off the main thread: this module imports only three, noise and sdfSculpt, never the DOM or
 * the scene. farmyard.ts places the meshes and drives their rigs.
 */

/** Seeds of the farmyard sculpts. The bake worker and farmyard.ts both read them, so a baked mesh is found. */
export const HEN_SEED = { russet: 41, cream: 73 } as const;
export const RABBIT_SEED = 57;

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

export interface HenSpec {
  kind: 'russet' | 'cream';
  seed: number;
}

/** Shared hen rig numbers per kind, also fed to the vertex shader (neck pivot x/y, top of the legs). */
export const HEN_RIG = {
  russet: { neckX: 0.032, neckY: 0.100, legTop: 0.040 },
  cream: { neckX: 0.036, neckY: 0.098, legTop: 0.028 },
} as const;

export function buildHenGeometry(spec: HenSpec): THREE.BufferGeometry {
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
export const RABBIT_RIG = { headX: 0.030, headY: 0.074, earX: 0.038, earY: 0.106, earZ: 0.012, noseX: 0.086, noseY: 0.082 } as const;

export function buildRabbitGeometry(seed: number): THREE.BufferGeometry {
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
