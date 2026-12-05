import * as THREE from 'three';
import { buildSDFSurfaceNetsGeometry, sdCapsule, sdEllipsoid, smin, smax } from './sdfSculpt';
import { fbm2D, ridged2D, smoothstep } from './noise';
import { MOUNTAIN_CENTER, type TunnelFrames } from './trainTrack';

type MountainTunnel = Pick<TunnelFrames, 'tunnelFrontPortal' | 'tunnelRearPortal' | 'getTunnelBoreDist'>;

/** The crag's rock SDF and per-vertex colour. Pure (no scene, no textures), so the sculpt worker can
 * build the mesh: ~83 ms on the main thread in one task (measured 2026-12-04). */
export function makeMountainRockFields(trackSys: MountainTunnel) {
  const mx = MOUNTAIN_CENTER.x;
  const mz = MOUNTAIN_CENTER.z;
  const fPos = trackSys.tunnelFrontPortal.pos;
  const fOut = trackSys.tunnelFrontPortal.tangent.clone().setY(0).normalize();
  const fRight = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), fOut).normalize();
  const rPos = trackSys.tunnelRearPortal.pos;
  const rOut = trackSys.tunnelRearPortal.tangent.clone().setY(0).normalize();
  const rRight = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), rOut).normalize();

  /** Clean local-frame portal clearance SDF: clears the front face & track approach while letting mountain rock hug the outer stone pilasters & parapet ends tightly (zero hollow side pockets!). */
  const sdPortalFrontClearance = (
    x: number, y: number, z: number,
    pPos: THREE.Vector3, pOut: THREE.Vector3, pRight: THREE.Vector3
  ): number => {
    const dx = x - pPos.x;
    const dy = y - pPos.y;
    const dz = z - pPos.z;
    const lx = dx * pRight.x + dz * pRight.z;
    const lz = dx * pOut.x + dz * pOut.z;
    const alx = Math.abs(lx);

    // Portal front-face, parapet & track approach clearance: |lx| <= 1.10, dy in [-1.46, +1.76], lz in [-0.04, +2.68].
    // The buttresses, drip caps and quoins reach |lx| 1.06 (trainMountain.ts), so a narrower box let the rock cut into them.
    const rad = 0.06;
    const qx1 = alx - 1.10 + rad;
    const qy1 = Math.abs(dy - 0.15) - 1.61 + rad;
    const qz1 = Math.abs(lz - 1.32) - 1.36 + rad;
    const ox1 = Math.max(qx1, 0), oy1 = Math.max(qy1, 0), oz1 = Math.max(qz1, 0);
    const dFace = Math.sqrt(ox1 * ox1 + oy1 * oy1 + oz1 * oz1) + Math.min(Math.max(qx1, Math.max(qy1, qz1)), 0) - rad;

    // Beside each buttress, back to the masonry's rear face (lz -0.41): no rock, so it cannot bulge over the
    // buttress side and swallow the drip cap; the hillside meets the pillar behind it. |lx| 0.75..1.30 keeps the rock behind the headwall.
    const qx2 = Math.abs(alx - 1.025) - 0.275 + rad;
    const qz2 = Math.abs(lz + 0.245) - 0.205 + rad;
    const ox2 = Math.max(qx2, 0), oz2 = Math.max(qz2, 0);
    const dSide = Math.sqrt(ox2 * ox2 + oy1 * oy1 + oz2 * oz2) + Math.min(Math.max(qx2, Math.max(qy1, qz2)), 0) - rad;
    return Math.min(dFace, dSide);
  };

  // =========================================================================
  // 1. SOLID WATERTIGHT 3D SDF CRAGGY MOUNTAIN (HUGS BOTH PORTALS, ZERO CLIPPING OR PINHOLES!)
  // =========================================================================
  const evalMountainRockSDF = (x: number, y: number, z: number): number => {
    // Primary jagged craggy peak rising to y ~ 4.68 on left-front of crag!
    let d = sdCapsule(x, y, z, mx - 0.28, 1.30, mz + 0.20, mx - 0.32, 4.18, mz - 0.02, 1.96, 0.56);

    // Thick mossy ridge dome wrapping organically over the taller tunnel barrel & behind BOTH stone portals!
    const dTunnelMass = sdEllipsoid(x, y, z, mx + 0.86, 2.58, mz - 0.58, 1.62, 1.48, 1.86);
    d = smin(d, dTunnelMass, 0.56);

    // Solid rear-left shoulder cradling the rear tunnel portal cleanly inside island rim (zero pinhole!)
    const dRearShoulder = sdEllipsoid(x, y, z, rPos.x + 0.36, 2.28, rPos.z + 0.62, 1.28, 1.46, 1.26);
    d = smin(d, dRearShoulder, 0.48);

    // Back-left buttress ridge grounding the peak into the rear island slope
    const dBackButtress = sdEllipsoid(x, y, z, mx - 0.88, 1.95, mz - 0.95, 1.45, 1.55, 1.42);
    d = smin(d, dBackButtress, 0.45);

    // Front-left dark slate cliff shoulder overlooking the stone arch bridge & meadow
    const dFrontShoulder = sdEllipsoid(x, y, z, mx - 0.85, 1.55, mz + 1.15, 1.25, 1.15, 1.08);
    d = smin(d, dFrontShoulder, 0.42);

    // Right rocky shoulder firmly merged into the mountain behind/beside the front portal right wing-wall!
    const dRightShoulder = sdEllipsoid(x, y, z, fPos.x + 0.68, 1.65, fPos.z - 0.15, 0.82, 1.05, 0.92);
    d = smin(d, dRightShoulder, 0.42);

    // Sculpt jagged slate cliff ribs, natural rocky strata & mossy terrace undulations (clamped to prevent voids!)
    const strata = ridged2D(x * 1.05 + y * 0.54, z * 1.05 - y * 0.30, 3, 137);
    const crag = fbm2D(x * 1.75 - 2.3, z * 1.75 + y * 1.15, 3, 211);
    const disp = Math.max(-0.24, Math.min(0.32, (strata - 0.42) * 0.42 + (crag - 0.5) * 0.20));
    d -= disp;

    // Gentle rolling organic mossy knoll above the tunnel
    const platDist = Math.hypot((x - (mx + 0.86)) * 0.80, (z - (mz - 0.65)) * 0.78);
    if (platDist < 1.55) {
      const platMask = 1.0 - smoothstep(0.65, 1.55, platDist);
      const undul = (fbm2D(x * 1.35 + 1.2, z * 1.35 - 0.8, 2, 517) - 0.5) * 0.30;
      const dCap = y - (3.58 + undul);
      d = smax(d, dCap * platMask + d * (1.0 - platMask), 0.32);
    }

    // Ground cleanly below terrain floor without poking under the plate
    d = smax(d, 0.86 - y, 0.16);

    // Smooth organic island rim taper (modulated with rock strata so side cliffs never look flat-sliced!)
    const rOuter = Math.hypot(x, z);
    d = smax(d, rOuter - (8.34 + (crag - 0.5) * 0.24), 0.48);

    // BOOLEAN-SUBTRACT THE FULL-CLEARANCE CURVED RAILWAY TUNNEL BORE (guaranteed zero rock poking inside tunnel!)
    const boreDist = trackSys.getTunnelBoreDist(x, y, z);
    const dTunnelVoid = 0.59 - boreDist;
    d = smax(d, dTunnelVoid, 0.14);

    // EXACT LOCAL-FRAME PORTAL CLEARANCE: keeps rock cleanly behind headwalls & side buttresses (zero overlap or pinholes!)
    const dFrontClear = sdPortalFrontClearance(x, y, z, fPos, fOut, fRight);
    d = smax(d, -dFrontClear, 0.10);

    const dRearClear = sdPortalFrontClearance(x, y, z, rPos, rOut, rRight);
    d = smax(d, -dRearClear, 0.10);

    return d;
  };

  // Evaluate cool deep alpine slate rock + rich velvety moss shelves per vertex
  const evalMountainColor = (
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number
  ): [number, number, number] => {
    const n1 = fbm2D(x * 1.15 + 4.1, z * 1.15 + y * 0.7, 3, 307);
    const n2 = ridged2D(x * 1.85 - 1.2, z * 1.85 + y * 1.2, 2, 419);

    let r = 0.13 + n1 * 0.10 + n2 * 0.08;
    let g = 0.17 + n1 * 0.11 + n2 * 0.08;
    let b = 0.21 + n1 * 0.12 + n2 * 0.09;

    const ridgeW = smoothstep(2.5, 4.3, y) * smoothstep(0.40, 0.80, n2);
    r += ridgeW * 0.06;
    g += ridgeW * 0.06;
    b += ridgeW * 0.04;

    const mossSlope = smoothstep(0.46, 0.78, ny + (n1 - 0.48) * 0.28);
    const notNearBore = smoothstep(0.66, 1.02, trackSys.getTunnelBoreDist(x, y, z));
    const mossMask = mossSlope * notNearBore;

    const mr = 0.16 + n1 * 0.10;
    const mg = 0.25 + n1 * 0.13;
    const mb = 0.08 + n1 * 0.04;

    r = r + (mr - r) * mossMask;
    g = g + (mg - g) * mossMask;
    b = b + (mb - b) * mossMask;

    const boreDark = 1.0 - smoothstep(0.45, 0.78, trackSys.getTunnelBoreDist(x, y, z));
    const shade = 1.0 - boreDark * 0.65;
    const ao = 0.76 + 0.24 * Math.max(0, ny * 0.6 + nx * 0.25 + nz * 0.15 + 0.3);

    return [r * shade * ao, g * shade * ao, b * shade * ao];
  };

  return { evalMountainRockSDF, evalMountainColor };
}

export function buildMountainRockGeometry(trackSys: MountainTunnel): THREE.BufferGeometry {
  const { evalMountainRockSDF, evalMountainColor } = makeMountainRockFields(trackSys);
  const mx = MOUNTAIN_CENTER.x;
  const mz = MOUNTAIN_CENTER.z;
  return buildSDFSurfaceNetsGeometry({
    min: [mx - 2.85, 0.70, mz - 3.25],
    max: [mx + 3.05, 4.95, mz + 2.65],
    res: [48, 42, 46],
    evalSDF: evalMountainRockSDF,
    evalColor: evalMountainColor,
    smoothIterations: 2,
  });
}
