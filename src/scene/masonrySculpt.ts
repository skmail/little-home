import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm2D, ridged2D } from './noise';

function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Welds coincident vertices across split box/patch seams (averaging vertex colors smoothly)
 * so computeVertexNormals() wraps smoothly across beveled stone edges instead of creating
 * razor-sharp 90° flat-shaded normal cuts!
 */
export function weldSmoothGeometry(geo: THREE.BufferGeometry, tol = 2e-4): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  const col = geo.attributes.color;
  const srcIdx = geo.index;
  const inv = 1 / tol;

  const map = new Map<string, number>();
  const outPos: number[] = [];
  const outCol: number[] = [];
  const counts: number[] = [];
  const remap = new Uint32Array(pos.count);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = `${Math.round(x * inv)}_${Math.round(y * inv)}_${Math.round(z * inv)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = outPos.length / 3;
      map.set(key, idx);
      outPos.push(x, y, z);
      counts.push(1);
      if (col) outCol.push(col.getX(i), col.getY(i), col.getZ(i));
    } else {
      counts[idx]++;
      if (col) {
        outCol[idx * 3] += col.getX(i);
        outCol[idx * 3 + 1] += col.getY(i);
        outCol[idx * 3 + 2] += col.getZ(i);
      }
    }
    remap[i] = idx;
  }

  if (col) {
    for (let i = 0; i < counts.length; i++) {
      const invC = 1 / counts[i];
      outCol[i * 3] *= invC;
      outCol[i * 3 + 1] *= invC;
      outCol[i * 3 + 2] *= invC;
    }
  }

  const newIndices: number[] = [];
  if (srcIdx) {
    for (let i = 0; i < srcIdx.count; i += 3) {
      const a = remap[srcIdx.getX(i)];
      const b = remap[srcIdx.getX(i + 1)];
      const c = remap[srcIdx.getX(i + 2)];
      if (a !== b && b !== c && c !== a) newIndices.push(a, b, c);
    }
  } else {
    for (let i = 0; i < pos.count; i += 3) {
      const a = remap[i], b = remap[i + 1], c = remap[i + 2];
      if (a !== b && b !== c && c !== a) newIndices.push(a, b, c);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  if (col) out.setAttribute('color', new THREE.Float32BufferAttribute(outCol, 3));
  out.setIndex(newIndices);
  out.computeVertexNormals();
  geo.dispose();
  return out;
}

/**
 * Evaluates a continuous 3D running-bond ashlar stone-course field at surface coordinates (u, v):
 * - Returns stone face height (0 = shallow recessed mortar groove, 1 = raised chiseled stone face)
 * - Plus deterministic per-stone shade & warm tint so every stone reads as an individual sculpted block
 *   with ZERO physical gaps or missing courses!
 */
export function evalStoneCourse(
  u: number,
  v: number,
  courseH = 0.088,
  stoneW = 0.165,
  seed = 17
): { height: number; shade: number; warm: number; mortar: number } {
  const rowF = v / courseH;
  const row = Math.floor(rowF);
  const rv = rowF - row; // 0..1 within course height

  // Slight organic warp so stone edges look hand-chiseled, never sterile digital bricks
  const warpU = (fbm2D(u * 4.5 + seed, v * 4.5, 2, seed + 3) - 0.5) * 0.022;
  const warpV = (fbm2D(u * 5.2, v * 5.2 + seed, 2, seed + 11) - 0.5) * 0.014;

  const stagger = (row & 1) * 0.5 + (hash2(row, seed) - 0.5) * 0.25;
  const colF = (u + warpU) / stoneW + stagger;
  const col = Math.floor(colF);
  const cu = colF - col; // 0..1 within stone width

  const h1 = hash2(col + seed * 3.1, row + seed * 1.7);
  const h2 = hash2(col * 1.9 + 7.3, row * 2.3 + seed);
  const localV = Math.max(0, Math.min(1, rv + warpV / courseH));

  // Crisp shallow beveled mortar groove (10% of course height, smooth bevel -> tight drystone/mortared fit!)
  const distU = Math.min(cu, 1.0 - cu) * (stoneW / courseH);
  const distV = Math.min(localV, 1.0 - localV);
  const edge = Math.min(distU, distV);
  const bevel = Math.max(0, Math.min(1, (edge - 0.045) / 0.14));
  const smoothBevel = bevel * bevel * (3 - 2 * bevel);

  // Subtle pillowed rock face + chisel micro-relief
  const pillow = Math.sin(Math.PI * Math.max(0, Math.min(1, cu))) * Math.sin(Math.PI * localV);
  const chip = (fbm2D(u * 22.0 + h1 * 9, v * 22.0 + h2 * 9, 2, seed + 29) - 0.5) * 0.24;
  const height = smoothBevel * (0.65 + 0.35 * h1 + 0.22 * pillow + chip);

  return {
    height,
    shade: 0.72 + h1 * 0.28,
    warm: (h2 - 0.45) * 0.08,
    mortar: 1.0 - smoothBevel,
  };
}

export interface MasonryBoxOptions {
  courseH?: number;
  stoneW?: number;
  relief?: number;
  ruinTop?: boolean;
  seed?: number;
  mossTop?: number;
  stepDens?: number;
  /**
   * The box centre in a frame shared with its neighbours. Set, the stone courses, their relief and
   * the stone shade follow that frame (rows from the frame's height, joints from its x and z), so
   * a merlon's courses run on from the belt under it. Unset, each box starts its courses at its base.
   */
  frame?: readonly [number, number, number];
  /** Seed of the course field when `frame` is set, the same for all boxes that share the frame. */
  courseSeed?: number;
  /** No rounding and full relief on the bottom edges: the box rises out of the stone it stands in. */
  flatBottom?: boolean;
  /**
   * [depth, height]: the side faces' lowest `height` tuck in by up to `depth`, so a box sunk into the
   * stone below crosses that stone's face inside it and shows no bottom edge.
   */
  footTuck?: readonly [number, number];
  /**
   * Footprints [x0, z0, x1, z1] (box-local) of what stands on this box's top: there the top edge keeps
   * full relief and no rounding, so the face runs on into the piece above with no rolled crease.
   */
  crispTop?: ReadonlyArray<readonly [number, number, number, number]>;
  /**
   * A dressed capstone crown (needs `frame`): the top course becomes one full course of dressed caps
   * (flat faces, tight joints, one cap joint across the top on a wide box), the top face is flat and
   * its arris has a 6 mm radius. Everything below the cap course builds as without it.
   */
  crown?: boolean;
}

/** Radius of a crown's top arris: an extra grid line sits this far from each top edge. */
const CROWN_R = 0.006;

/**
 * Builds a watertight, high-subdivision continuous 3D sculpted stone masonry volume
 * (walls, towers, merlons, chimneys) with real physically displaced stone courses,
 * beveled joints, optional eroded ruined top crest & per-vertex limestone/moss shading.
 * Zero loose brick gaps, zero exposed flat mortar boxes!
 */
export function createSculptedMasonryBox(
  w: number,
  h: number,
  d: number,
  opts: MasonryBoxOptions = {}
): THREE.BufferGeometry {
  const courseH = opts.courseH ?? 0.092;
  const stoneW = opts.stoneW ?? 0.165;
  const relief = opts.relief ?? 0.022;
  const ruinTop = opts.ruinTop ?? false;
  const seed = opts.seed ?? 101;
  const mossTop = opts.mossTop ?? 0.48;
  const step = opts.stepDens ?? 0.042;
  const frame = opts.frame;
  const [fx, fy, fz] = frame ?? [0, h * 0.5, 0];
  const cSeed = frame ? (opts.courseSeed ?? seed) : seed;
  // The shade field keeps its old local origin for boxes without a frame.
  const [sx, sy, sz] = frame ?? [0, 0, 0];
  const flatBottom = opts.flatBottom ?? false;
  const [tuckD, tuckH] = opts.footTuck ?? [0, 1];
  const crispTop = opts.crispTop ?? [];
  // 1 inside a footprint, easing to 0 over 2 cm outside it.
  const crispAt = (x: number, z: number): number => {
    let m = 0;
    for (const [ax, az, bx, bz] of crispTop) {
      const dx = Math.max(ax - x, 0, x - bx), dz = Math.max(az - z, 0, z - bz);
      const t = Math.min(1, Math.hypot(dx, dz) / 0.02);
      m = Math.max(m, 1 - t * t * (3 - 2 * t));
    }
    return m;
  };

  const segX = Math.max(3, Math.min(48, Math.round(w / step)));
  const segY = Math.max(3, Math.min(48, Math.round(h / step)));
  const segZ = Math.max(3, Math.min(48, Math.round(d / step)));

  const crown = (opts.crown ?? false) && !ruinTop;
  // A crown keeps every grid line of the plain box and adds one CROWN_R inside each top edge (and
  // inside the vertical edges, which the top edges end on), so the arris can be tight.
  const geo = crown
    ? new THREE.BoxGeometry(w, h, d, segX + 2, segY + 1, segZ + 2)
    : new THREE.BoxGeometry(w, h, d, segX, segY, segZ);
  const lineX = (v: number, len: number, seg: number): number => {
    const j = Math.round((v + len * 0.5) / (len / (seg + 2)));
    if (j === 0 || j === seg + 2) return v;
    if (j === 1) return -len * 0.5 + CROWN_R;
    if (j === seg + 1) return len * 0.5 - CROWN_R;
    return -len * 0.5 + (j - 1) * (len / seg);
  };
  const lineY = (v: number): number => {
    const j = Math.round((v + h * 0.5) / (h / (segY + 1)));
    if (j === segY + 1) return v;
    if (j === segY) return h * 0.5 - CROWN_R;
    return -h * 0.5 + j * (h / segY);
  };
  // The cap course: from the last course joint at least half a course below the top, to the top.
  const capTop = h * 0.5 + fy;
  const capJoint = Math.floor((capTop - courseH * 0.5) / courseH) * courseH;
  const capBed = capJoint - fy;
  // A box wider than 20 cm has two caps: one joint across its long axis, off centre.
  const capAlongX = w >= d;
  const capLen = capAlongX ? w : d;
  const capSplit = capLen > 0.2 ? (hash2(capTop * 13.1 + cSeed, capLen * 7.7) - 0.5) * 0.3 * capLen : null;
  // Dressed cap face: tight joints, a near-flat face, a small tooled grain; each cap its own height.
  const capCourse = (x: number, y: number, z: number, faceU: boolean, top: boolean): number => {
    const along = capAlongX ? x : z;
    const distV = top ? Infinity : (y - capBed) / courseH;
    const crossesJoint = top || faceU;
    const distU = capSplit !== null && crossesJoint ? Math.abs(along - capSplit) / courseH : Infinity;
    const edge = Math.min(distV, distU);
    const t = Math.max(0, Math.min(1, (edge - 0.03) / 0.09));
    const bev = t * t * (3 - 2 * t);
    const cap = capSplit !== null && along > capSplit ? 1 : 0;
    const hc = hash2(cap + cSeed * 0.7, capTop * 5.3);
    const tool = (fbm2D(x * 38 + z * 21 + cSeed, y * 38 - z * 17, 2, cSeed + 7) - 0.5) * 0.10;
    return bev * (0.74 + 0.10 * hc + tool);
  };
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  // Pure position-only 3D displacement helper: ALL split vertices sharing a box edge or corner
  // receive the EXACT IDENTICAL (dx, dy, dz) offset -> 100% mathematically watertight seams!
  for (let i = 0; i < pos.count; i++) {
    const x0 = crown ? lineX(pos.getX(i), w, segX) : pos.getX(i);
    const y0 = crown ? lineY(pos.getY(i)) : pos.getY(i);
    const z0 = crown ? lineX(pos.getZ(i), d, segZ) : pos.getZ(i);

    let x = x0;
    let y = y0;
    let z = z0;

    // 1. Organic ruined crest height variation near top of wall (pure function of x0, y0, z0!)
    if (ruinTop && y0 > h * 0.5 - courseH * 1.8) {
      const topFrac = Math.max(0, (y0 - (h * 0.5 - courseH * 1.8)) / (courseH * 1.8));
      const erode = (fbm2D(x0 * 3.8 + seed, z0 * 3.8 - seed * 0.5, 3, seed + 51) - 0.45) * courseH * 1.15;
      y += erode * topFrac;
    }

    // 2. Position-only boundary flags (identical across split faces meeting at any edge/corner!)
    const onX = Math.abs(Math.abs(x0) - w * 0.5) < 1e-4 ? Math.sign(x0) : 0;
    const onY = Math.abs(Math.abs(y0) - h * 0.5) < 1e-4 ? Math.sign(y0) : 0;
    const onZ = Math.abs(Math.abs(z0) - d * 0.5) < 1e-4 ? Math.sign(z0) : 0;

    // Continuous 3D stone-course displacement evaluated identically on shared edges (zero split-vertex cracks!)
    const scX = evalStoneCourse(z0 + fz + (onX > 0 ? 0.37 : 1.13), y0 + fy, courseH, stoneW, cSeed);
    const scZ = evalStoneCourse(x0 + fx + (onZ > 0 ? 0.0 : 0.71), y0 + fy, courseH, stoneW, cSeed);
    const scY = evalStoneCourse(x0 + fx + 0.5 * (z0 + fz), z0 + fz + 0.3 * (x0 + fx), stoneW * 0.9, stoneW, cSeed);
    // In the cap course the dressed caps replace the coursed field (faces across the cap joint: ±z when the caps run along x).
    const inCap = crown && y0 > capBed;
    const hX = inCap ? capCourse(x0, y0, z0, !capAlongX, false) : scX.height;
    const hZ = inCap ? capCourse(x0, y0, z0, capAlongX, false) : scZ.height;
    const hY = crown ? capCourse(x0, y0, z0, false, true) : scY.height;

    // Taper normal displacement smoothly to 0 along the 12 edges so shared seams stay 100% locked together,
    // while keeping crisp 3D relief across every wall & top face!
    // The dressed caps keep their face out to a tighter vertical arris than the coursed stone below.
    const taper = inCap ? 0.012 : 0.032;
    const inX = Math.min(1, Math.abs(Math.abs(x0) - w * 0.5) / taper);
    const bottom = flatBottom && y0 < 0;
    const crisp = crispTop.length > 0 && y0 > 0 ? crispAt(x0, z0) : 0;
    const inY0 = bottom || (crown && y0 > 0) ? 1 : Math.min(1, Math.abs(Math.abs(y0) - h * 0.5) / 0.032);
    const inY = inY0 + (1 - inY0) * crisp;
    const inZ = Math.min(1, Math.abs(Math.abs(z0) - d * 0.5) / taper);
    // A crown's top face is flat out to the arris: no taper toward its edges.
    const topIn = crown && onY > 0 ? 1 : inX * inZ;

    if (onX !== 0) x += onX * (hX - 0.35) * relief * inY * inZ;
    if (onY !== 0 && !(bottom && onY < 0)) y += onY * (hY - 0.35) * relief * 0.85 * topIn;
    if (onZ !== 0) z += onZ * (hZ - 0.35) * relief * inX * inY;
    if (tuckD > 0 && y0 < -h * 0.5 + tuckH) {
      const t = 1 - (y0 + h * 0.5) / tuckH;
      x -= onX * tuckD * t * t;
      z -= onZ * tuckD * t * t;
    }

    // 3. True 3D weathered chamfer & chipped stone bevel along all 12 edges & 8 corners (pure position-only -> 100% watertight!)
    const bevR = Math.min(0.028, Math.min(w, h, d) * 0.16);
    const ex = Math.max(0, 1 - (w * 0.5 - Math.abs(x0)) / bevR);
    const ey = bottom ? 0 : Math.max(0, 1 - (h * 0.5 - Math.abs(y0)) / bevR) * (1 - crisp);
    const ez = Math.max(0, 1 - (d * 0.5 - Math.abs(z0)) / bevR);
    const edgeWear = 0.65 + 0.70 * fbm2D(x0 * 7.5 + y0 * 4.3 + seed * 0.3, z0 * 7.5 - y0 * 5.1, 2, seed + 131);
    let pullX = (ex * ex) * Math.max(ey, ez) * bevR * 0.38 * edgeWear;
    let pullY = (ey * ey) * Math.max(ex, ez) * bevR * 0.38 * edgeWear;
    let pullZ = (ez * ez) * Math.max(ex, ey) * bevR * 0.38 * edgeWear;
    if (crown && y0 > 0) {
      // The top arris rounds over CROWN_R only (the vertical arrises keep bevR), with a few small chips.
      const near = (v: number, half: number) => Math.max(0, 1 - (half - Math.abs(v)) / CROWN_R);
      const cx = near(x0, w * 0.5), cy = near(y0, h * 0.5), cz = near(z0, d * 0.5);
      const chip = 0.7 + 1.1 * Math.max(0, fbm2D(x0 * 31 + z0 * 17 + seed, y0 * 29 - x0 * 13, 2, seed + 151) - 0.42) * 3;
      const rr = CROWN_R * 0.45 * chip;
      const rV = inCap ? Math.min(bevR, 0.012) : bevR;
      const vx = Math.max(0, 1 - (w * 0.5 - Math.abs(x0)) / rV), vz = Math.max(0, 1 - (d * 0.5 - Math.abs(z0)) / rV);
      pullX = (vx * vx) * Math.max(vz * rV * 0.38 * edgeWear, cy * rr);
      pullZ = (vz * vz) * Math.max(vx * rV * 0.38 * edgeWear, cy * rr);
      pullY = (cy * cy) * Math.max(cx, cz) * rr;
    }
    x -= Math.sign(x0) * pullX;
    y -= Math.sign(y0) * pullY;
    z -= Math.sign(z0) * pullZ;

    pos.setXYZ(i, x, y, z);

    // Pure continuous 3D position-based weathering tint (ZERO binary ny > 0.5 green paint cap cut!)
    // Rich stone blocks & fibrous moss are rendered seamlessly by the triplanar shader across welded beveled edges.
    const xs = x + sx, ys = y + sy, zs = z + sz;
    const stoneVar = 0.84 + 0.16 * fbm2D(xs * 3.2 + zs * 2.4 + cSeed, ys * 3.6 - cSeed * 0.7, 2, cSeed + 41);
    const warmShift = (fbm2D(xs * 2.1 - zs * 1.9, ys * 2.5 + cSeed, 2, cSeed + 67) - 0.48) * 0.06;
    let r = stoneVar + warmShift;
    let g = stoneVar + warmShift * 0.45;
    let b = stoneVar - warmShift * 0.55 - 0.015;

    // Gentle continuous moss creep near the upper 16 cm of the wall (identical on both top & side vertices at shared edges!)
    const topRamp = Math.max(0, Math.min(1, (y0 - (h * 0.5 - 0.16)) / 0.16));
    const mossNoise = fbm2D(x * 3.4 + z * 2.6 + seed, y * 3.2 - seed, 3, seed + 83);
    const mossK = Math.max(0, Math.min(0.32, (mossNoise - 0.34) * topRamp * mossTop * 1.15));
    r = r * (1 - mossK) + 0.42 * mossK;
    g = g * (1 - mossK) + 0.54 * mossK;
    b = b * (1 - mossK) + 0.24 * mossK;

    colors[i * 3] = Math.max(0.28, Math.min(1.0, r));
    colors[i * 3 + 1] = Math.max(0.28, Math.min(1.0, g));
    colors[i * 3 + 2] = Math.max(0.24, Math.min(1.0, b));
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return weldSmoothGeometry(geo, 2e-4);
}

/**
 * Sculpts a genuine 3D hand-hewn, beveled, worn & physically cracked medieval stone block
 * (ZERO razor-sharp 90° CAD box edges!). Ideal for corner quoins, corbel brackets, coping slabs,
 * arch voussoirs, stacked ruined breach stones, and fallen masonry blocks.
 */
export function createChiseledStoneBlockGeo(opts: {
  w?: number;
  h?: number;
  d?: number;
  bevel?: number;
  crack?: boolean;
  chipCorner?: number; // 0 = none, 1..4 = bite out a weathered corner
  seed?: number;
} = {}): THREE.BufferGeometry {
  const w = opts.w ?? 1.0;
  const h = opts.h ?? 1.0;
  const d = opts.d ?? 1.0;
  const bevel = opts.bevel ?? 0.14; // fraction of half-extent rounded/chamfered
  const crack = opts.crack ?? false;
  const chipCorner = opts.chipCorner ?? 0;
  const seed = opts.seed ?? 409;

  const geo = new THREE.BoxGeometry(w, h, d, 6, 4, 6);
  const pos = geo.attributes.position;
  const hw = w * 0.5;
  const hh = h * 0.5;
  const hd = d * 0.5;

  // Deterministic crack plane orientation if enabled
  const crackAngle = ((seed * 37) % 100) / 100 * Math.PI - Math.PI * 0.5;
  const crCos = Math.cos(crackAngle);
  const crSin = Math.sin(crackAngle);
  const crackOff = (((seed * 19) % 100) / 100 - 0.5) * 0.35;

  for (let i = 0; i < pos.count; i++) {
    const x0 = pos.getX(i);
    const y0 = pos.getY(i);
    const z0 = pos.getZ(i);

    // Normalized [-1..+1] block coordinates (pure position-only -> 100% watertight seams!)
    const nx = x0 / hw;
    const ny = y0 / hh;
    const nz = z0 / hd;
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);

    // 1. True 3D hand-chiseled chamfer/bevel softening EVERY edge & corner (zero sharp 90° edges!)
    const ex = Math.max(0, (ax - (1 - bevel)) / bevel);
    const ey = Math.max(0, (ay - (1 - bevel)) / bevel);
    const ez = Math.max(0, (az - (1 - bevel)) / bevel);
    const edge2 = ex * ey + ey * ez + ex * ez;
    const corner3 = ex * ey * ez;
    const wearNoise = 0.72 + 0.56 * fbm2D(nx * 2.8 + seed * 0.13, nz * 2.8 + ny * 2.1, 2, seed + 17);
    const cham = (edge2 * 0.085 + corner3 * 0.075) * wearNoise;

    let x = x0 - Math.sign(nx) * hw * cham * ex;
    let y = y0 - Math.sign(ny) * hh * cham * ey;
    let z = z0 - Math.sign(nz) * hd * cham * ez;

    // 2. Subtle organic hand-dressed stone face chisel undulation
    const chisel = (fbm2D(nx * 3.6 + ny * 2.2 + seed * 0.2, nz * 3.6 - ny * 1.9, 3, seed + 53) - 0.5) * 0.075;
    x += nx * hw * chisel * 0.45;
    y += ny * hh * chisel * 0.40;
    z += nz * hd * chisel * 0.45;

    // 3. Optional physical 3D weathered crack V-groove carved right across the stone surface!
    if (crack) {
      const uC = nx * crCos + nz * crSin - crackOff + (fbm2D(nx * 4.5, nz * 4.5, 2, seed + 91) - 0.5) * 0.18;
      const crackGroove = Math.max(0, 1.0 - Math.abs(uC) / 0.11);
      const grooveDepth = crackGroove * crackGroove * (0.35 + 0.65 * Math.max(0, ny));
      y -= hh * grooveDepth * 0.16 * (ny >= 0 ? 1 : -0.3);
      x -= Math.sign(nx) * hw * grooveDepth * 0.05 * ax;
      z -= Math.sign(nz) * hd * grooveDepth * 0.05 * az;
    }

    // 4. Optional physical 3D chipped/broken stone corner bite!
    if (chipCorner > 0) {
      const sx = chipCorner === 1 || chipCorner === 3 ? 1 : -1;
      const sz = chipCorner === 1 || chipCorner === 2 ? 1 : -1;
      const bite = Math.max(0, (nx * sx + ny * 0.85 + nz * sz) - 1.55);
      if (bite > 0) {
        const cut = Math.min(0.45, bite * 0.38);
        x -= sx * hw * cut;
        y -= hh * cut * 0.85;
        z -= sz * hd * cut;
      }
    }

    pos.setXYZ(i, x, y, z);
  }

  return weldSmoothGeometry(geo, 2e-4);
}

export interface ArchWindowHole {
  x: number;
  y: number; // center Y of the window opening (measured from wall base y = 0)
  w: number;
  h: number;
}

/**
 * Builds a hollow arched curtain/tower wall section (optional lower archway + optional TRUE 3D HOLLOW
 * arched lancet windows cut cleanly through the full wall thickness + optional jagged ruined top crest!)
 * so real sunlight pours through windows onto the interior stone walls & splayed stone sills!
 */
export function createSculptedArchWall(
  totalW: number,
  wallH: number,
  wallD: number,
  archHalfW: number,
  archSpringY: number,
  seed = 313,
  topProfile?: ReadonlyArray<[number, number]>,
  windowHoles?: ReadonlyArray<ArchWindowHole>
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const hw = totalW * 0.5;
  shape.moveTo(-hw, 0);
  if (archHalfW > 0.001) {
    shape.lineTo(-archHalfW, 0);
    shape.lineTo(-archHalfW, archSpringY);
    const archSegs = 16;
    for (let i = 0; i <= archSegs; i++) {
      const a = Math.PI - (i / archSegs) * Math.PI;
      shape.lineTo(Math.cos(a) * archHalfW, archSpringY + Math.sin(a) * archHalfW);
    }
    shape.lineTo(archHalfW, 0);
  }
  shape.lineTo(hw, 0);
  if (topProfile && topProfile.length >= 2) {
    // Jagged stepped medieval ruin crest running right (+hw) -> left (-hw)
    for (const [px, py] of topProfile) {
      shape.lineTo(px, py);
    }
  } else {
    shape.lineTo(hw, wallH);
    shape.lineTo(-hw, wallH);
  }
  shape.closePath();

  // Cut TRUE 3D HOLLOW ARCHED LANCET WINDOWS straight through the full stone wall thickness!
  if (windowHoles && windowHoles.length > 0) {
    for (const wh of windowHoles) {
      const wr = wh.w * 0.5;
      const yBot = wh.y - wh.h * 0.5;
      const yArch = wh.y + wh.h * 0.5 - wr;
      const hole = new THREE.Path();
      hole.moveTo(wh.x - wr, yBot);
      hole.lineTo(wh.x + wr, yBot);
      hole.lineTo(wh.x + wr, yArch);
      const wSegs = 12;
      for (let i = 0; i <= wSegs; i++) {
        const a = (i / wSegs) * Math.PI;
        hole.lineTo(wh.x + Math.cos(a) * wr, yArch + Math.sin(a) * wr);
      }
      hole.closePath();
      shape.holes.push(hole);
    }
  }

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: wallD,
    steps: Math.max(4, Math.round(wallD / 0.06)),
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.015,
    bevelSegments: 2,
    curveSegments: 16,
  });
  geo.translate(0, 0, -wallD * 0.5);
  geo.computeVertexNormals();

  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i++) {
    const x0 = pos.getX(i), y0 = pos.getY(i), z0 = pos.getZ(i);
    const ny = norm.getY(i);
    // Position-only continuous 3D stone displacement (identical across split cap/bevel/side vertices -> zero seam cracks!)
    const sc = evalStoneCourse(x0 + z0 * 0.45, y0, 0.092, 0.16, seed);
    const disp = (sc.height - 0.35) * 0.015;
    const onZ = Math.abs(Math.abs(z0) - (wallD * 0.5 + 0.015)) < 0.018 ? Math.sign(z0) : 0;
    const edgeFade = Math.min(
      1,
      Math.max(0, (hw - Math.abs(x0)) / 0.045),
      Math.max(0, (wallH - y0) / 0.045),
      Math.max(0, y0 / 0.045)
    );
    const archDist = Math.abs(Math.hypot(x0, Math.max(0, y0 - archSpringY)) - archHalfW);
    const archFade = y0 >= archSpringY - 0.03 ? Math.min(1, archDist / 0.045) : Math.min(1, Math.abs(Math.abs(x0) - archHalfW) / 0.045);
    const z = z0 + onZ * disp * edgeFade * archFade;
    pos.setXYZ(i, x0, y0, z);

    const base = 0.86 + (sc.shade - 0.85) * 0.35;
    const mossK = Math.max(0, Math.min(0.24, (ny - 0.12) * 0.28));
    colors[i * 3] = base * (1 - mossK) + 0.44 * mossK;
    colors[i * 3 + 1] = base * (1 - mossK) + 0.54 * mossK;
    colors[i * 3 + 2] = (base - 0.015) * (1 - mossK) + 0.24 * mossK;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a single, 100% watertight, continuously sculpted 3D stone-arch bridge geometry:
 * - Semicircular open stone barrel arch over the river with raised radial voussoir ring
 * - Full-height spandrel walls & saddle-curved parapets (ZERO missing rows, ZERO black bands!)
 * - Sculpted curved coping crest + cobbled arched roadway + flared stone end piers
 * - Per-vertex pale limestone + shallow mortar + velvety mossy crest shading!
 */
export function createSculptedArchBridgeGeometry(opts: {
  span: number;
  width: number;
  archInnerW: number;
  deckAt: (u: number) => number;
  soffitAt: (u: number) => number;
  paraTopAt: (u: number) => number;
}): THREE.BufferGeometry {
  const { span, width, archInnerW, deckAt, soffitAt, paraTopAt } = opts;
  const halfSpan = span * 0.5;
  const halfW = width * 0.5;
  const paraT = 0.17; // parapet wall thickness

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const pushVert = (x: number, y: number, z: number, cr: number, cg: number, cb: number) => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    colors.push(cr, cg, cb);
    return idx;
  };

  // Helper: stone-displaced color & micro-relief for any point on bridge masonry
  const stoneSample = (
    uStone: number, vStone: number,
    worldX: number, worldY: number, worldZ: number,
    upWeight: number,
    isVoussoir = false,
    seed = 441
  ): { disp: number; r: number; g: number; b: number } => {
    const sc = evalStoneCourse(
      uStone,
      vStone,
      isVoussoir ? 0.11 : 0.072,
      isVoussoir ? 0.12 : 0.145,
      seed
    );
    // Kept low: at 0.017 each wall stone bulged like a cushion at walking distance.
    const disp = (sc.height - 0.35) * (isVoussoir ? 0.014 : 0.009);
    // Pure continuous 3D position-based weathering + damp water-line darkening near the river springing!
    const stoneVar = 0.80 + 0.16 * fbm2D(worldX * 2.4 + worldZ * 2.1, worldY * 2.8 + 1.3, 2, seed + 41);
    const waterDamp = Math.max(0, Math.min(1, (0.28 - worldY) / 0.45));
    const dampMul = 1.0 - waterDamp * 0.34;
    let r = (stoneVar + sc.warm * 0.55) * dampMul;
    let g = (stoneVar + sc.warm * 0.25) * dampMul;
    let b = (stoneVar - sc.warm * 0.35 - 0.015) * (dampMul + waterDamp * 0.04);

    // Gentle organic damp moss patina near waterline & parapet base (subtle — 3D ivy & stone copings carry the silhouette!)
    const uSpan = (worldX + halfSpan) / span;
    const pTop = paraTopAt(Math.max(0, Math.min(1, uSpan)));
    const nearTop = Math.max(0, 1 - Math.abs(pTop - worldY) / 0.22);
    const mNoise = fbm2D(worldX * 2.8 + worldZ * 1.9, worldY * 3.2 + 4.1, 3, seed + 67);
    const mossK = Math.max(0, Math.min(0.28, (mNoise - 0.36) * (nearTop * 0.55 + waterDamp * 0.72 + upWeight * 0.14)));
    r = r * (1 - mossK) + 0.34 * mossK;
    g = g * (1 - mossK) + 0.46 * mossK;
    b = b * (1 - mossK) + 0.20 * mossK;
    return { disp, r, g, b };
  };

  const addGridPatch = (
    nu: number,
    nv: number,
    evalPt: (iu: number, iv: number) => { x: number; y: number; z: number; r: number; g: number; b: number },
    flip = false
  ) => {
    const base = positions.length / 3;
    for (let iv = 0; iv <= nv; iv++) {
      for (let iu = 0; iu <= nu; iu++) {
        const p = evalPt(iu / nu, iv / nv);
        pushVert(p.x, p.y, p.z, p.r, p.g, p.b);
      }
    }
    const stride = nu + 1;
    for (let iv = 0; iv < nv; iv++) {
      for (let iu = 0; iu < nu; iu++) {
        const a = base + iv * stride + iu;
        const b = a + 1;
        const c = a + stride + 1;
        const d = a + stride;
        if (!flip) {
          indices.push(a, b, c, a, c, d);
        } else {
          indices.push(a, c, b, a, d, c);
        }
      }
    }
  };

  const bottomLimitAt = (x: number) => {
    if (Math.abs(x) < archInnerW) {
      const au = (x + archInnerW) / (archInnerW * 2);
      return soffitAt(au);
    }
    return -0.38;
  };

  // 1. Front (+Z) & Back (-Z) FULL-HEIGHT sculpted spandrel + parapet facades (matched nu=64 -> welded parapet crest!)
  const nuWall = 64, nvWall = 26;
  for (const side of [1, -1]) {
    addGridPatch(
      nuWall,
      nvWall,
      (fu, fv) => {
        const x = -halfSpan + fu * span;
        const yBot = bottomLimitAt(x);
        const yTop = paraTopAt(fu);
        const y = yBot + fv * (yTop - yBot);

        // Detect radial voussoir ring hugging the open semicircular arch!
        let isVoussoir = false;
        let uS = x, vS = y;
        if (Math.abs(x) < archInnerW + 0.08) {
          const au = Math.max(0, Math.min(1, (x + archInnerW) / (archInnerW * 2)));
          const sY = soffitAt(au);
          if (y - sY < 0.16 && y >= sY - 0.02) {
            isVoussoir = true;
            uS = au * archInnerW * 2.4;
            vS = (y - sY) * 1.1;
          }
        }
        const st = stoneSample(uS, vS, x, y, side * halfW, fv > 0.88 ? 0.35 : 0.05, isVoussoir, side > 0 ? 441 : 449);
        // Taper displacement smoothly to 0 along patch boundary seams + roll top shoulder inward slightly for rounded coping!
        const seamFade = Math.min(1, Math.min(fv, 1 - fv) * 10) * Math.min(1, Math.min(fu, 1 - fu) * 24);
        const crestBevel = fv > 0.94 ? Math.pow((fv - 0.94) / 0.06, 2) * 0.012 : 0;
        const z = side * (halfW - crestBevel + st.disp * seamFade);
        return { x, y, z, r: st.r, g: st.g, b: st.b };
      },
      side < 0
    );
  }

  // 2. Sculpted curved parapet TOP coping crests (welded seamlessly to front & inner walls at nu=64!)
  for (const side of [1, -1]) {
    const zOuter = side * (halfW - 0.012);
    const zInner = side * (halfW - paraT + 0.012);
    addGridPatch(
      64,
      6,
      (fu, fv) => {
        const x = -halfSpan + fu * span;
        const z = zInner + fv * (zOuter - zInner);
        const yBase = paraTopAt(fu);
        // Smooth rounded coping crown meeting both walls continuously
        const crown = Math.sin(fv * Math.PI) * 0.010;
        const seamFade = Math.sin(fv * Math.PI) * Math.min(1, Math.min(fu, 1 - fu) * 24);
        const st = stoneSample(x, z * 1.4, x, yBase, z, 0.35, false, 461);
        return { x, y: yBase + crown + st.disp * 0.85 * seamFade, z, r: st.r, g: st.g, b: st.b };
      },
      side > 0
    );

    // Inner roadway-facing parapet wall (matched nu=64 -> welded seamlessly to BOTH the curved curb fillet below AND the parapet crest above!)
    const curbFilletR = 0.058;
    const roadInnerW = halfW - paraT;
    addGridPatch(
      64,
      10,
      (fu, fv) => {
        const x = -halfSpan + fu * span;
        const yBot = deckAt(fu) + curbFilletR;
        const yTop = paraTopAt(fu);
        const y = yBot + fv * (yTop - yBot);
        const seamFade = Math.min(1, Math.min(fv, 1 - fv) * 8) * Math.min(1, Math.min(fu, 1 - fu) * 24);
        const crestBevel = fv > 0.92 ? Math.pow((fv - 0.92) / 0.08, 2) * 0.012 : 0;
        const st = stoneSample(x, y, x, y, side * roadInnerW, 0.2, false, 467);
        // Subtle damp gutter shading near the base of the inner parapet wall matching the curb edge identically
        const baseGutter = Math.pow(1 - fv, 3.0) * 0.24;
        const r = st.r * (1 - baseGutter) + 0.36 * baseGutter;
        const g = st.g * (1 - baseGutter) + 0.44 * baseGutter;
        const b = st.b * (1 - baseGutter) + 0.20 * baseGutter;
        return { x, y, z: side * (roadInnerW + crestBevel) - side * st.disp * 0.75 * seamFade, r, g, b };
      },
      side > 0
    );
  }

  // 3. Sculpted weathered cobblestone arched ROADWAY deck with smooth coved stone curb fillets welded 1:1 to inner parapet walls!
  // Eliminates the sharp 90-degree T-intersection & chopped flagstone seam along both bridge edges!
  const curbFilletR = 0.058;
  const roadInnerW = halfW - paraT;
  const flatHalfW = Math.max(0.08, roadInnerW - curbFilletR);
  addGridPatch(
    64,
    20,
    (fu, fv) => {
      const x = -halfSpan + fu * span;
      const s = fv * 2 - 1; // -1 .. +1
      const sgn = s < 0 ? -1 : 1;
      const a = Math.abs(s);
      const flatSplit = 0.74;
      let z: number;
      let y = deckAt(fu);
      let filletT = 0;

      if (a <= flatSplit) {
        z = sgn * (a / flatSplit) * flatHalfW;
      } else {
        filletT = (a - flatSplit) / (1 - flatSplit); // 0 -> 1 smoothly curving up into inner parapet wall!
        const theta = filletT * Math.PI * 0.5;
        z = sgn * (flatHalfW + Math.sin(theta) * curbFilletR);
        y += (1 - Math.cos(theta)) * curbFilletR;
      }

      const sc = evalStoneCourse(x, z, 0.125, 0.135, 487);
      // Taper roadway cobble relief cleanly to 0 right at the welded wall joint (filletT -> 1)
      const cobbleFade = Math.max(0, 1 - filletT * filletT);
      const cobble = (sc.height - 0.35) * 0.008 * cobbleFade;
      y += cobble;

      // Harmonized warm weathered stone roadway blending smoothly into the inner parapet wall's exact color at filletT=1!
      const wallSt = stoneSample(x, y, x, y, sgn * roadInnerW, 0.2, false, 467);
      const wallGutter = 0.24;
      const wR = wallSt.r * (1 - wallGutter) + 0.36 * wallGutter;
      const wG = wallSt.g * (1 - wallGutter) + 0.44 * wallGutter;
      const wB = wallSt.b * (1 - wallGutter) + 0.20 * wallGutter;

      const curbMoss = Math.pow(a, 2.6) * 0.34;
      const base = (0.72 + sc.shade * 0.20) * (1 - sc.mortar * 0.24);
      let r = (base + 0.03) * (1 - curbMoss) + 0.34 * curbMoss;
      let g = (base + 0.01) * (1 - curbMoss) + 0.44 * curbMoss;
      let b = (base - 0.04) * (1 - curbMoss) + 0.18 * curbMoss;

      // Seamless color & AO transition right into the welded inner parapet base!
      const blendToWall = filletT * filletT * (3 - 2 * filletT);
      r = r * (1 - blendToWall) + wR * blendToWall;
      g = g * (1 - blendToWall) + wG * blendToWall;
      b = b * (1 - blendToWall) + wB * blendToWall;

      return { x, y, z, r, g, b };
    },
    true
  );

  // 4. Sculpted stone ARCH BARREL VAULT underside (watertight mossy stone underside — ZERO black arch wedge!)
  addGridPatch(
    42,
    12,
    (fu, fv) => {
      const x = -archInnerW + fu * archInnerW * 2;
      const z = -halfW + fv * width;
      const yBase = soffitAt(fu);
      const sc = evalStoneCourse(fu * archInnerW * 2.4, z, 0.12, 0.16, 499);
      const damp = 0.62 + 0.20 * sc.shade;
      const seamFade = Math.sin(fv * Math.PI) * Math.sin(fu * Math.PI);
      return {
        x,
        y: yBase - (sc.height - 0.35) * 0.014 * seamFade,
        z,
        r: damp * 0.88,
        g: damp * 0.90,
        b: damp * 0.86,
      };
    },
    false
  );

  // 5. End abutment vertical caps (-halfSpan & +halfSpan) closing the bridge ends completely watertight!
  for (const endSign of [-1, 1]) {
    const xEnd = endSign * halfSpan;
    const fu = endSign < 0 ? 0 : 1;
    // Lower abutment below deck
    addGridPatch(
      12,
      10,
      (fz, fy) => {
        const z = -halfW + fz * width;
        const y = -0.38 + fy * (deckAt(fu) + 0.38);
        const st = stoneSample(z, y, xEnd, y, z, 0.1, false, 503);
        return { x: xEnd + endSign * st.disp * 0.7, y, z, r: st.r, g: st.g, b: st.b };
      },
      endSign > 0
    );
    // Parapet end faces at each end
    for (const side of [-1, 1]) {
      const zA = side > 0 ? halfW - paraT : -halfW;
      const zB = side > 0 ? halfW : -halfW + paraT;
      addGridPatch(
        4,
        8,
        (fz, fy) => {
          const z = zA + fz * (zB - zA);
          const y = deckAt(fu) + fy * (paraTopAt(fu) - deckAt(fu));
          const st = stoneSample(z, y, xEnd, y, z, 0.2, false, 509);
          return { x: xEnd + endSign * st.disp * 0.7, y, z, r: st.r, g: st.g, b: st.b };
        },
        endSign > 0
      );
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return weldSmoothGeometry(geo, 3e-4);
}

/**
 * Builds a high-subdivision 3D stepped-shingle cottage roof slab with organically sculpted
 * low-profile velvety moss blankets blended directly into the mesh surface (ZERO broccoli balls!).
 */
export function createShingledMossRoofSlab(
  width: number,
  thickness: number,
  slopeLen: number,
  mossStyle: 'golden' | 'emerald',
  seed: number
): THREE.BufferGeometry {
  const segX = Math.max(24, Math.round(width / 0.048));
  const segZ = Math.max(20, Math.round(slopeLen / 0.048));
  const geo = new THREE.BoxGeometry(width, thickness, slopeLen, segX, 1, segZ);

  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const colors = new Float32Array(pos.count * 3);
  const isGolden = mossStyle === 'golden';

  const courseLen = 0.105;
  const shingleW = 0.095;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    let y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = norm.getY(i);

    const u = (x + width * 0.5) / width;
    const v = (z + slopeLen * 0.5) / slopeLen; // 0 = ridge, 1 = eave

    // Displace ALL top-plane vertices (y > 0) identically across BOTH the +Y top face AND the top edge
    // of all 4 split side faces of BoxGeometry -> 100% mathematically watertight roof slab with ZERO lid crack!
    if (y > 0) {
      const rowF = (z + slopeLen * 0.5) / courseLen;
      const rowIdx = Math.floor(rowF);
      const rowT = rowF - rowIdx;
      const colF = (x + width * 0.5) / shingleW + (rowIdx & 1) * 0.5;
      const colIdx = Math.floor(colF);
      const colT = colF - colIdx;

      const h1 = hash2(colIdx + seed, rowIdx * 2.1);
      const gapX = Math.min(colT, 1.0 - colT);
      const seamDip = gapX < 0.07 ? -0.006 : 0.0;
      const shingleH = rowT * 0.016 + h1 * 0.006 + seamDip;

      const mBroad = fbm2D(u * 3.8 + seed * 0.13, v * 3.2 - seed * 0.07, 4, seed);
      const mDetail = ridged2D(u * 18.0 + 2.1, v * 16.0 - 1.3, 3, seed + 29);
      const eaveBoost = isGolden ? (0.10 - Math.abs(v - 0.50) * 0.16) : (0.12 * v + 0.04);
      const rawMoss = (mBroad * 0.78 + mDetail * 0.22 + eaveBoost - (isGolden ? 0.45 : 0.48)) * 3.2;
      const mossK = Math.max(0, Math.min(1, rawMoss));

      const mossMicro = fbm2D(u * 34.0, v * 34.0, 2, seed + 53);
      const mossLift = mossK * (0.014 + 0.014 * mDetail + 0.008 * mossMicro);

      y += shingleH * (1 - mossK * 0.55) + mossLift;
      pos.setY(i, y);

      if (ny > 0.5) {
        const shShade = (isGolden ? 0.28 : 0.30) + h1 * 0.14 - (1 - rowT) * 0.08;
        const sr = shShade * 1.04;
        const sg = shShade * 0.94;
        const sb = shShade * 0.84;

        // Deep natural weathered forest-moss & aged cedar-slate palette (never glowing phosphor under direct sun!)
        const mr = isGolden ? (0.14 + 0.08 * mossMicro) : (0.16 + 0.10 * mossMicro);
        const mg = isGolden ? (0.20 + 0.09 * mossMicro) : (0.26 + 0.12 * mossMicro);
        const mb = isGolden ? (0.07 + 0.03 * mossMicro) : (0.08 + 0.04 * mossMicro);

        colors[i * 3] = sr * (1 - mossK) + mr * mossK;
        colors[i * 3 + 1] = sg * (1 - mossK) + mg * mossK;
        colors[i * 3 + 2] = sb * (1 - mossK) + mb * mossK;
      } else {
        colors[i * 3] = 0.38;
        colors[i * 3 + 1] = 0.34;
        colors[i * 3 + 2] = 0.28;
      }
    } else {
      colors[i * 3] = 0.38;
      colors[i * 3 + 1] = 0.34;
      colors[i * 3 + 2] = 0.28;
    }
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * A broken stone fragment, about w x h x d, centred on the origin: a box cut by six fracture planes
 * into flat angular faces and five shallow ones that chip edges and corners, a little rough relief on
 * each face, crisp edges between the faces (normals creased at 20 degrees). Keeps the box uv, like the other stone
 * pieces that share its material.
 */
export function createStoneFragmentGeo(w: number, h: number, d: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d, 4, 3, 4);
  const p = g.attributes.position;
  const planes: Array<[THREE.Vector3, number]> = [];
  for (let k = 0; k < 11; k++) {
    const a = hash2(seed + k * 3.1, k * 1.7) * Math.PI * 2;
    const ny = hash2(k * 2.3, seed * 0.37) * 1.3 - 0.3;
    const s = Math.sqrt(Math.max(0, 1 - ny * ny));
    const n = new THREE.Vector3(Math.cos(a) * s, ny, Math.sin(a) * s).normalize();
    const support = Math.abs(n.x) * w * 0.5 + Math.abs(n.y) * h * 0.5 + Math.abs(n.z) * d * 0.5;
    // Big fracture faces first, then small chips knocked off edges and corners.
    planes.push([n, support * (k < 6 ? 0.5 + 0.24 * hash2(seed + k, 9.1) : 0.74 + 0.14 * hash2(seed + k, 9.1))]);
  }
  const v = new THREE.Vector3();
  const m = Math.min(w, h, d);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    for (const [n, dist] of planes) {
      const over = v.dot(n) - dist;
      if (over > 0) v.addScaledVector(n, -over);
    }
    // Rough fracture relief, a function of position only, so the box's split face vertices stay closed.
    const r = (fbm2D(v.x * 90 + v.y * 40 + seed, v.z * 90 - v.y * 50, 2, seed + 3) - 0.5) * m * 0.04;
    v.multiplyScalar(1 + r / Math.max(1e-6, v.length()));
    p.setXYZ(i, v.x, v.y, v.z);
  }
  const out = toCreasedNormals(g, Math.PI / 9);
  g.dispose();
  return out;
}
