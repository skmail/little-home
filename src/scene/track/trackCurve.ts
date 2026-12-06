// Master alpine railway curve, constants, 2D proximity queries, and tunnel portal frames.
import * as THREE from 'three';

export interface PortalFrame {
  pos: THREE.Vector3;
  tangent: THREE.Vector3; // points OUT of the tunnel along track direction
  right: THREE.Vector3;
  up: THREE.Vector3;
  u: number;
}

export interface TrainTrackSystem {
  group: THREE.Group;
  /** Unified continuous closed 3D grand railway loop connecting high viaduct, mountain tunnel, river trestle & forest climb. */
  trackCurve: THREE.CatmullRomCurve3;
  trackLength: number;
  /** Backwards-compatible aliases pointing to the unified loop. */
  upperCurve: THREE.CatmullRomCurve3;
  upperLength: number;
  /** Exact normalized arc-length parameter u on trackCurve where the hero locomotive nose sits at t = 0. */
  heroLocomotiveU: number;
  tunnelFrontPortal: PortalFrame;
  tunnelRearPortal: PortalFrame;
  /** Centerline polyline samples inside the mountain tunnel (from rear portal through bore to front portal). */
  tunnelSamples: THREE.Vector3[];
  /** Distance from any 3D point to the tunnel bore centerline (used to carve the mountain cleanly!). */
  getTunnelBoreDist: (x: number, y: number, z: number) => number;
  /** Returns true when normalized parameter u is inside the mountain tunnel bore. */
  isInsideTunnelU: (u: number) => boolean;
  /** What carries the rails at u: ground, a timber trestle, the iron viaduct, or the tunnel (TRACK_DECK). */
  deckAtU: (u: number) => TrackDeck;
  setNight: (nightE: number) => void;
}

// =========================================================================
// TRACK CONSTANTS & UNIFIED GRAND LOOP CURVE (Single source of truth!)
// =========================================================================
export const TRACK_GAUGE = 0.34;

/** What carries the rails: the train's wheels sound different on each. */
export const TRACK_DECK = { ground: 0, timber: 1, iron: 2, tunnel: 3 } as const;
export type TrackDeck = (typeof TRACK_DECK)[keyof typeof TRACK_DECK];
export const RAIL_TOP_OFFSET = 0.068; // vertical offset from curve centerline (sleeper top) to rail running top

// Mountain core center (replaces classic castle / modern rocket on LAYOUT.crag)
export const MOUNTAIN_CENTER = { x: 6.08, z: -0.95 } as const;

// Unified Continuous Closed 3D Double-Coil Railway Loop (~73m total, 1 grade-separated overpass with >= 1.31m clearance!)
// Clockwise grand tour traversed by the single 6-car steam train:
//   Leg 1: High diagonal hero viaduct over river & stone pier -> OVER-CROSSING (+1.38m above foreground trestle!)
//   Leg 2: Outer-left horseshoe -> back forest perimeter -> behind upper waterfall & upper river
//   Leg 3: Through the craggy mountain stone tunnel (rear portal -> vaulted stone bore -> front-right portal)
//   Leg 4: Far-right rocky cove -> wildflower sweep -> foreground X-braced wooden river trestle -> UNDER-CROSSING!
//   Leg 5: Scenic inner-left forest clearing climb -> high back-ridge lattice viaduct -> back onto Leg 1!
export const MASTER_TRACK_PTS: ReadonlyArray<[number, number, number]> = [
  // Leg 1: Hero High River Viaduct
  [ 4.25, 3.78, -2.35], // 0: smooth back-right bend behind mountain shoulder
  [ 3.18, 3.56, -0.62], // 1: right lattice viaduct pier (rear coach at t=0)
  [ 1.55, 3.28,  0.98], // 2: mid viaduct spanning river above stone arch bridge
  [-0.22, 3.04,  2.46], // 3: hero locomotive nose at t=0
  [-1.12, 2.96,  3.25], // 4: hero dressed-stone masonry viaduct pier
  [-3.32, 2.90,  4.68], // 5: OVER-CROSSING (+1.38m above Leg 4 foreground trestle!)

  // Leg 2: Outer-Left Horseshoe -> Back Forest Perimeter -> Behind Upper River
  [-5.92, 2.74,  4.25], // 6: outer-left front curve
  [-7.80, 2.52,  1.95], // 7: far-left horseshoe apex
  [-7.45, 2.38, -0.60], // 8: outer-left heading back
  [-5.95, 2.28, -3.15], // 9: back-left pines perimeter
  [-3.65, 2.20, -5.25], // 10: deep back-left perimeter
  [-0.35, 2.14, -6.22], // 11: behind back forest & upper waterfall
  [ 3.52, 2.10, -5.15], // 12: behind upper river toward rear of mountain

  // Leg 3: Mountain Stone Tunnel (Rear Portal -> Vaulted Bore -> Front Portal)
  [ 5.88, 2.06, -3.08], // 13: rear stone tunnel portal entrance
  [ 6.72, 2.04, -1.96], // 14: inside curved vaulted mountain bore
  [ 7.36, 2.02, -0.78], // 15: front-right stone tunnel portal exit!

  // Leg 4: Far-Right Cove -> Wildflowers -> Foreground Wooden River Trestle -> Under-Crossing
  [ 7.36, 1.84,  1.78], // 16: far-right cove timber trestle
  [ 5.02, 1.64,  4.62], // 17: front-right wildflower sweep
  [ 2.08, 1.54,  5.60], // 18: front-center-right sweep in front of stone bridge
  [-0.58, 1.52,  5.22], // 19: foreground lower river X-braced timber trestle!
  [-3.32, 1.52,  4.24], // 20: UNDER-CROSSING (-1.38m cleanly under Leg 1 viaduct!)
  [-5.45, 1.80,  2.60], // 21: sweeping behind front-left pines (beginning climb)

  // Leg 5: Scenic Inner-Left Forest Clearing Climb -> High Back Ridge -> Back to Hero Viaduct
  [-5.82, 2.34,  0.35], // 22: inner-left west clearing (clears watchtower at -4.72, 0.22!)
  [-4.95, 2.94, -1.80], // 23: inner-left forest clearing curve
  [-3.68, 3.52, -3.55], // 24: climbing smoothly onto high back-left ridge
  [-2.05, 4.06, -4.55], // 25: high back-left crest
  [-0.05, 4.34, -4.78], // 26: high back-center crest
  [ 2.15, 4.20, -4.42], // 27: high back-right span over upper river
  [ 3.65, 4.02, -3.65], // 28: smooth sweeping turn behind mountain shoulder
];

// Cached unified curve for fast spatial queries from vegetation.ts before/during build
let cachedMasterCurve: THREE.CatmullRomCurve3 | null = null;
let cachedMasterPts2D: Array<[number, number, number]> | null = null;

export function ensureTrackCurve(): THREE.CatmullRomCurve3 {
  if (!cachedMasterCurve) {
    cachedMasterCurve = new THREE.CatmullRomCurve3(
      MASTER_TRACK_PTS.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
      true,
      'centripetal',
      0.5
    );
  }
  return cachedMasterCurve;
}

/**
 * Fast 2D clearance check used by vegetation.ts so no tree trunk or tall pine clips through
 * any segment of the unified railway loop, trestle piers, or the mountain rock mass.
 */
export function isNearTrainTrack2D(x: number, z: number, pad = 0.72): boolean {
  const curve = ensureTrackCurve();
  if (!cachedMasterPts2D) {
    cachedMasterPts2D = [];
    for (let i = 0; i < 320; i++) {
      const p = curve.getPointAt(i / 320);
      cachedMasterPts2D.push([p.x, p.y, p.z]);
    }
  }
  const padSq = pad * pad;
  for (let i = 0; i < cachedMasterPts2D.length; i++) {
    const dx = x - cachedMasterPts2D[i][0];
    const dz = z - cachedMasterPts2D[i][2];
    if (dx * dx + dz * dz < padSq) return true;
  }
  return false;
}

/** Returns true if (x, z) is inside the mountain footprint (keeps random vegetation off the sheer rock face). */
export function isInsideTrainMountain2D(x: number, z: number, radius = 2.35): boolean {
  const dx = (x - MOUNTAIN_CENTER.x) * 0.92;
  const dz = (z - MOUNTAIN_CENTER.z) * 1.05;
  return dx * dx + dz * dz < radius * radius;
}

/** Stable world-up-locked track frame (zero banking twist, smooth pitch along grades). */
export function sampleTrackFrame(
  curve: THREE.CatmullRomCurve3,
  u: number,
  outPos = new THREE.Vector3(),
  outTan = new THREE.Vector3(),
  outRight = new THREE.Vector3(),
  outUp = new THREE.Vector3()
): { pos: THREE.Vector3; tan: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3 } {
  const uw = ((u % 1) + 1) % 1;
  curve.getPointAt(uw, outPos);
  curve.getTangentAt(uw, outTan).normalize();
  outRight.set(-outTan.z, 0, outTan.x);
  if (outRight.lengthSq() < 1e-6) outRight.set(1, 0, 0);
  else outRight.normalize();
  outUp.crossVectors(outRight, outTan).normalize();
  return { pos: outPos, tan: outTan, right: outRight, up: outUp };
}

/**
 * Builds a single closed swept tubular geometry from a 2D cross-section profile along a closed 3D curve.
 * Profile points are [rightOffset, upOffset] ordered counter-clockwise looking along +tangent.
 */

export function findClosestU(curve: THREE.CatmullRomCurve3, target: THREE.Vector3, samples = 640): number {
  let bestU = 0;
  let bestD = Infinity;
  const p = new THREE.Vector3();
  for (let i = 0; i < samples; i++) {
    const u = i / samples;
    curve.getPointAt(u, p);
    const d = p.distanceToSquared(target);
    if (d < bestD) { bestD = d; bestU = u; }
  }
  return bestU;
}

export type TunnelFrames = ReturnType<typeof buildTunnelFrames>;

/** Portal frames and the bore distance along the master curve. Pure, so the sculpt worker can carve
 * the mountain with the same tunnel (trainMountainRock.ts). */
export function buildTunnelFrames(trackCurve: THREE.CatmullRomCurve3) {
  const frontPortalU = findClosestU(trackCurve, new THREE.Vector3(7.36, 2.02, -0.78));
  const rearPortalU = findClosestU(trackCurve, new THREE.Vector3(5.94, 2.06, -3.02));
  const heroLocomotiveU = findClosestU(trackCurve, new THREE.Vector3(0.05, 3.10, 2.25));

  const fp = sampleTrackFrame(trackCurve, frontPortalU);
  const tunnelFrontPortal: PortalFrame = {
    pos: fp.pos.clone(),
    tangent: fp.tan.clone(), // points OUT of front portal (forward along track!)
    right: fp.right.clone(),
    up: fp.up.clone(),
    u: frontPortalU,
  };

  const rp = sampleTrackFrame(trackCurve, rearPortalU);
  const tunnelRearPortal: PortalFrame = {
    pos: rp.pos.clone(),
    tangent: rp.tan.clone().negate(), // points OUT of rear portal (backward along track!)
    right: rp.right.clone().negate(),
    up: rp.up.clone(),
    u: rearPortalU,
  };

  // Wrap-safe arc interval check from rearPortalU -> frontPortalU
  const isInsideTunnelU = (u: number): boolean => {
    const uw = ((u % 1) + 1) % 1;
    if (rearPortalU > frontPortalU) {
      return uw >= rearPortalU || uw <= frontPortalU;
    }
    return uw >= rearPortalU && uw <= frontPortalU;
  };

  // tunnelSamples: STRICTLY inside the tunnel from rearPortalU to frontPortalU (ZERO protrusion past either stone arch!)
  const tunnelSamples: THREE.Vector3[] = [];
  const tunnelSpan = rearPortalU > frontPortalU ? (1.0 - rearPortalU) + frontPortalU : (frontPortalU - rearPortalU);
  for (let i = 0; i <= 20; i++) {
    const frac = i / 20;
    const u = (rearPortalU + frac * tunnelSpan + 1) % 1;
    tunnelSamples.push(trackCurve.getPointAt(u));
  }

  // boreCarveSamples: extends slightly past both portals so the mountain SDF carves cleanly through the full portal arch openings!
  const boreCarveSamples: THREE.Vector3[] = [];
  const carvePadU = 0.014;
  let bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
  for (let i = 0; i <= 18; i++) {
    const frac = i / 18;
    const u = ((rearPortalU - carvePadU) + frac * (tunnelSpan + carvePadU * 2) + 1) % 1;
    const pt = trackCurve.getPointAt(u);
    boreCarveSamples.push(pt);
    if (pt.x < bMinX) bMinX = pt.x; if (pt.x > bMaxX) bMaxX = pt.x;
    if (pt.y < bMinY) bMinY = pt.y; if (pt.y > bMaxY) bMaxY = pt.y;
    if (pt.z < bMinZ) bMinZ = pt.z; if (pt.z > bMaxZ) bMaxZ = pt.z;
  }
  bMinX -= 1.15; bMaxX += 1.15;
  bMinY -= 0.75; bMaxY += 1.72;
  bMinZ -= 1.15; bMaxZ += 1.15;

  const getTunnelBoreDist = (x: number, y: number, z: number): number => {
    if (x < bMinX || x > bMaxX || y < bMinY || y > bMaxY || z < bMinZ || z > bMaxZ) return 9.9;
    let minDSq = Infinity;
    for (let i = 0; i < boreCarveSamples.length - 1; i++) {
      const a = boreCarveSamples[i];
      const b = boreCarveSamples[i + 1];
      const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
      const apx = x - a.x, apy = y - a.y, apz = z - a.z;
      const abLenSq = abx * abx + aby * aby + abz * abz + 1e-8;
      const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / abLenSq));
      const cx = a.x + abx * t;
      const cy = a.y + aby * t + 0.50; // full-clearance center of taller locomotive tunnel bore!
      const cz = a.z + abz * t;
      const dx = x - cx;
      const dy = (y - cy) * 0.80; // taller vertical oval matching springY=0.62 + archR=0.485!
      const dz = z - cz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < minDSq) minDSq = dSq;
    }
    return Math.sqrt(minDSq);
  };
  return { heroLocomotiveU, tunnelFrontPortal, tunnelRearPortal, isInsideTunnelU, tunnelSamples, getTunnelBoreDist };
}

/** The tunnel frames of the one master track (built on demand on either thread). */
export function masterTunnelFrames(): TunnelFrames {
  return buildTunnelFrames(ensureTrackCurve());
}

/**
 * A generator: each `yield` lets the async build repaint. The caller adds the group to the scene,
 * so a hot rebuild (dev) can build it beside the live one.
 */
