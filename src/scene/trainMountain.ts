import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildSDFSurfaceNetsGeometry, sdCapsule, sdEllipsoid, smin, smax } from './sdfSculpt';
import { fbm2D, mulberry32, ridged2D, smoothstep } from './noise';
import { applyTriplanarPBR } from './triplanarPBR';
import { createCrossedLeafGeo } from './architecture';
import { MOUNTAIN_CENTER, type PortalFrame, type TrainTrackSystem } from './trainTrack';
import { getTerrainHeight } from './terrain';
import type { ProceduralTextureSet } from './textures';

export interface TrainMountainSystem {
  group: THREE.Group;
  /** Summit/plateau height helper so mountain-crown trees sit solidly on the rock/moss! */
  getMountainSurfaceY: (x: number, z: number) => number;
}

/** Merges an array of non-indexed/normalized BufferGeometries cleanly into one draw call. */
function mergeNormalized(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geos.length === 0) return null;
  const norm = geos.map((src) => {
    const g = src.index ? src.toNonIndexed() : src.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    }
    return g;
  });
  const merged = mergeGeometries(norm, false);
  for (const g of norm) g.dispose();
  return merged;
}

/**
 * Builds a museum-grade dressed-stone railway tunnel portal anchored EXACTLY at `frame.pos`:
 *  - Genuine hollow arched ExtrudeGeometry headwall (spanning z = -0.22 .. +0.20 so the interior
 *    stone barrel seats at z = 0 with ZERO gap and ZERO protrusion outside the arch!)
 *  - Deep grounded stone foundation abutment extending -1.45m straight into the terrain (ZERO floating corners!)
 *  - Stepped stone bridge-seat shelf supporting the exiting railway track girders cleanly
 *  - Tapered sloped stone wing-walls flaring naturally into the rocky hillside
 *  - Individually chiseled beveled parapet capstones & radial voussoir arch ring with proud keystone
 */
function buildTunnelPortal(
  frame: PortalFrame,
  stoneMat: THREE.Material,
  voussoirMat: THREE.Material,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  name: string
): THREE.Group {
  const portal = new THREE.Group();
  portal.name = name;

  // Local +Z = out of tunnel along horizontal track tangent, +Y = world up, +X = right
  const outZ = frame.tangent.clone().setY(0).normalize();
  const upY = new THREE.Vector3(0, 1, 0);
  const rightX = new THREE.Vector3().crossVectors(upY, outZ).normalize();
  const basis = new THREE.Matrix4().makeBasis(rightX, upY, outZ);

  // Anchor EXACTLY at frame.pos so tunnelSamples[0] and tunnelSamples[last] meet z=0 mid-headwall!
  portal.position.set(frame.pos.x, frame.pos.y, frame.pos.z);
  portal.quaternion.setFromRotationMatrix(basis);

  const archR = 0.485;
  const springY = 0.62; // full locomotive clearance (crown = 1.105m > 0.95m smokestack, 0.975m > 0.80m cab eaves!)
  const wallHalfW = 0.88;
  const wallTopY = 1.48;
  const wallDepth = 0.42;
  const wallZBack = -0.21;
  const frontZ = wallZBack + wallDepth; // +0.21

  const mainGeos: THREE.BufferGeometry[] = [];
  const trimGeos: THREE.BufferGeometry[] = [];

  const pushTransformed = (
    target: THREE.BufferGeometry[],
    src: THREE.BufferGeometry,
    pos: [number, number, number],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] = [1, 1, 1]
  ) => {
    const g = src.clone();
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...pos),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
      new THREE.Vector3(...scale)
    );
    g.applyMatrix4(m);
    target.push(g);
  };

  // 1. Hollow arched headwall extending cleanly down to y = -1.45 (buried solidly inside terrain!)
  const shape = new THREE.Shape();
  shape.moveTo(-wallHalfW, -1.45);
  shape.lineTo(-wallHalfW, wallTopY);
  shape.lineTo(wallHalfW, wallTopY);
  shape.lineTo(wallHalfW, -1.45);
  shape.lineTo(archR, -1.45);
  shape.lineTo(archR, springY);
  shape.absarc(0, springY, archR, 0, Math.PI, false); // counter-clockwise arch across top!
  shape.lineTo(-archR, -1.45);
  shape.closePath();

  const headwallGeo = new THREE.ExtrudeGeometry(shape, {
    depth: wallDepth,
    bevelEnabled: true,
    bevelThickness: 0.022,
    bevelSize: 0.018,
    bevelSegments: 1,
    curveSegments: 16,
  });
  headwallGeo.translate(0, 0, wallZBack);
  mainGeos.push(headwallGeo);

  // 2. Solid grounded stone abutment & track bridge-seat directly under the exiting railway!
  //    Supports the track girders cleanly at the portal mouth and grounds the opening into the earth.
  const seatGeo = new RoundedBoxGeometry(archR * 2 + 0.16, 1.34, wallDepth + 0.18, 1, 0.024);
  pushTransformed(mainGeos, seatGeo, [0, -0.145 - 0.67, 0.02]);
  seatGeo.dispose();

  // Stepped masonry bridge-seat threshold ledge right under the girders
  const sillGeo = new RoundedBoxGeometry(archR * 2 + 0.14, 0.09, wallDepth + 0.24, 1, 0.018);
  pushTransformed(trimGeos, sillGeo, [0, -0.165, 0.04]);
  sillGeo.dispose();

  // 3. Authentic Stepped Dressed-Stone Corner Pilaster Buttresses & Interlocking Quoins
  //    (Replaces sharp diagonal wedge cut with genuine 19th-century stepped masonry buttresses + beveled drip caps!)
  const upperPilGeo = new RoundedBoxGeometry(0.28, wallTopY + 1.42, wallDepth + 0.18, 1, 0.022);
  const lowerButGeo = new RoundedBoxGeometry(0.32, 1.82, wallDepth + 0.32, 1, 0.024);
  const dripCapGeo = new RoundedBoxGeometry(0.36, 0.085, wallDepth + 0.38, 1, 0.020);
  const cornerQuoinGeo = new RoundedBoxGeometry(0.16, 0.135, 0.16, 1, 0.018);

  for (const side of [-1, 1]) {
    const px = side * (wallHalfW - 0.02);
    // Full-height upper corner pilaster seated deeply into hillside (z = -0.31 .. +0.29) & tucked under parapet capstones
    pushTransformed(mainGeos, upperPilGeo, [px, (-1.45 + wallTopY - 0.03) * 0.5, -0.02]);
    // Lower projecting stone buttress pier grounding the portal corners solidly into the mountainside
    pushTransformed(mainGeos, lowerButGeo, [px + side * 0.018, -1.45 + 0.91, -0.02]);
    // Chiseled beveled stone weather-drip cap topping the lower buttress step-back!
    pushTransformed(trimGeos, dripCapGeo, [px + side * 0.020, 0.39, -0.01]);

    // Alternating interlocking chiseled corner quoin stones wrapping cleanly around front-outer corners!
    for (let q = 0; q < 6; q++) {
      const qy = 0.52 + q * 0.155;
      if (qy > wallTopY - 0.10) break;
      const sx = q % 2 === 0 ? 1.0 : 1.18;
      const sz = q % 2 === 0 ? 1.18 : 1.0;
      pushTransformed(
        trimGeos,
        cornerQuoinGeo,
        [side * (wallHalfW + 0.055), qy, frontZ + 0.015],
        [0, 0, 0],
        [sx, 1, sz]
      );
    }
  }
  upperPilGeo.dispose();
  lowerButGeo.dispose();
  dripCapGeo.dispose();
  cornerQuoinGeo.dispose();

  // 4. Individually chiseled beveled parapet coping capstones crowning headwall & corner pilasters!
  const capCount = 8;
  const totalCapW = wallHalfW * 2 + 0.34;
  const capBlockW = totalCapW / capCount;
  const capBlockGeo = new RoundedBoxGeometry(capBlockW - 0.010, 0.108, wallDepth + 0.24, 1, 0.020);
  for (let i = 0; i < capCount; i++) {
    const cx = -totalCapW * 0.5 + (i + 0.5) * capBlockW;
    const hVar = (i % 2 === 0 ? 0.004 : -0.004);
    pushTransformed(trimGeos, capBlockGeo, [cx, wallTopY + 0.045 + hVar, -0.01]);
  }
  capBlockGeo.dispose();

  // Continuous horizontal stone cornice string-course band directly below parapet capstones
  const bandGeo = new RoundedBoxGeometry(wallHalfW * 2 + 0.28, 0.058, wallDepth + 0.20, 1, 0.016);
  pushTransformed(trimGeos, bandGeo, [0, wallTopY - 0.045, -0.01]);
  bandGeo.dispose();

  // 5. 17 Individually beveled radial voussoir wedge stones + proud chamfered keystone!
  const numVoussoirs = 17;
  const ringR = archR + 0.080;
  const vGeo = new RoundedBoxGeometry(0.118, 0.155, 0.115, 1, 0.018);
  for (let i = 0; i < numVoussoirs; i++) {
    const t = (i + 0.5) / numVoussoirs;
    const ang = Math.PI - t * Math.PI;
    const isKey = i === Math.floor(numVoussoirs / 2);
    pushTransformed(
      trimGeos,
      vGeo,
      [Math.cos(ang) * ringR, springY + Math.sin(ang) * ringR, frontZ + (isKey ? 0.024 : 0.006)],
      [0, 0, ang - Math.PI * 0.5],
      isKey ? [1.22, 1.34, 1.18] : [1, 1, 1]
    );
  }
  vGeo.dispose();

  // 6. Beveled jamb quoin stones lining both straight arch sides down to bridge-seat!
  const jambGeo = new RoundedBoxGeometry(0.145, 0.125, 0.11, 1, 0.016);
  for (const side of [-1, 1]) {
    for (let j = 0; j < 5; j++) {
      const alt = j % 2 === 0 ? 1.0 : 1.12;
      pushTransformed(
        trimGeos,
        jambGeo,
        [side * (archR + 0.074), -0.08 + j * 0.155, frontZ + 0.002],
        [0, 0, 0],
        [alt, 1, 1]
      );
    }
  }
  jambGeo.dispose();

  // Flush into 2 clean batched draw calls per portal (main wall + chiseled trim!)
  const mergedMain = mergeNormalized(mainGeos);
  for (const g of mainGeos) g.dispose();
  if (mergedMain) {
    track(mergedMain);
    const m = new THREE.Mesh(mergedMain, stoneMat);
    m.castShadow = true;
    m.receiveShadow = true;
    portal.add(m);
  }

  const mergedTrim = mergeNormalized(trimGeos);
  for (const g of trimGeos) g.dispose();
  if (mergedTrim) {
    track(mergedTrim);
    const m = new THREE.Mesh(mergedTrim, voussoirMat);
    m.castShadow = true;
    m.receiveShadow = true;
    portal.add(m);
  }

  return portal;
}

/**
 * Builds the continuous curved stone-vaulted interior tunnel barrel strictly between rearPortal and frontPortal:
 *  - Baked per-vertex tunnel-depth AO gradient (natural daylight bounce near portals -> rich sooty darkness inside!)
 *  - Interior arched stone structural ribs spaced along the vault
 *  - Solid sloped crushed-stone gravel ballast bed supporting the sleepers cleanly inside the tunnel
 */
function buildTunnelVaultLiner(
  samples: THREE.Vector3[],
  linerMat: THREE.Material,
  ballastMat: THREE.Material,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Group {
  const grp = new THREE.Group();
  grp.name = 'tunnelVaultInterior';

  const archR = 0.475;
  const springY = 0.62;
  // Smooth arch profile from bottom-left ballast shoulder -> jamb -> semicircular crown -> right jamb -> ballast shoulder
  const profile: Array<[number, number]> = [
    [-archR, -0.14],
    [-archR, 0.22],
    [-archR, springY],
  ];
  const arcSteps = 14;
  for (let i = 1; i < arcSteps; i++) {
    const ang = Math.PI - (i / arcSteps) * Math.PI;
    profile.push([Math.cos(ang) * archR, springY + Math.sin(ang) * archR]);
  }
  profile.push([archR, springY], [archR, 0.22], [archR, -0.14]);

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const nPts = samples.length;
  const pCols = profile.length;
  const tan = new THREE.Vector3();
  const right = new THREE.Vector3();

  for (let s = 0; s < nPts; s++) {
    const cur = samples[s];
    const prev = samples[Math.max(0, s - 1)];
    const next = samples[Math.min(nPts - 1, s + 1)];
    tan.subVectors(next, prev).normalize();
    right.set(-tan.z, 0, tan.x).normalize();

    // Distance from nearest sunlit portal mouth (0 at portal mouth -> 0.5 at deepest middle!)
    const frac = s / (nPts - 1);
    const depthIn = Math.min(frac, 1 - frac) * 2.0; // 0 at portal, 1 at deepest center
    const depthAO = 0.10 + 0.64 * Math.pow(1.0 - depthIn, 2.2);

    const vCoord = frac * 5.2;
    for (let k = 0; k < pCols; k++) {
      const [rx, ry] = profile[k];
      positions.push(
        cur.x + right.x * rx,
        cur.y + ry,
        cur.z + right.z * rx
      );
      const inX = -rx;
      const inY = -(ry - springY * 0.65);
      const len = Math.hypot(inX, inY) || 1;
      normals.push((right.x * inX) / len, inY / len, (right.z * inX) / len);
      uvs.push((k / (pCols - 1)) * 3.8, vCoord);

      // Slight vertical soot darkening near the arched crown (from steam locomotive exhaust!)
      const crownSoot = 1.0 - smoothstep(0.62, 1.08, ry) * 0.42;
      const shade = depthAO * crownSoot;
      colors.push(shade * 0.96, shade * 0.93, shade * 0.88);
    }
  }

  for (let s = 0; s < nPts - 1; s++) {
    for (let k = 0; k < pCols - 1; k++) {
      const a = s * pCols + k;
      const b = a + 1;
      const c = (s + 1) * pCols + k;
      const d = c + 1;
      // Inward-facing winding
      indices.push(a, b, c, b, d, c);
    }
  }

  const linerGeo = new THREE.BufferGeometry();
  linerGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  linerGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  linerGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  linerGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  linerGeo.setIndex(indices);

  // 5 Interior Stone Structural Arch Ribs merged directly with linerGeo (1 draw call instead of 2!)
  const ribGeos: THREE.BufferGeometry[] = [linerGeo];
  const ribTorus = new THREE.TorusGeometry(archR - 0.018, 0.028, 6, 14, Math.PI);
  for (let r = 1; r <= 5; r++) {
    const idx = Math.round((r / 6) * (nPts - 1));
    const cur = samples[idx];
    const prev = samples[Math.max(0, idx - 1)];
    const next = samples[Math.min(nPts - 1, idx + 1)];
    tan.subVectors(next, prev).normalize();
    right.set(-tan.z, 0, tan.x).normalize();
    const basis = new THREE.Matrix4().makeBasis(right, new THREE.Vector3(0, 1, 0), tan.clone().negate());
    basis.setPosition(cur.x, cur.y + springY, cur.z);
    const g = ribTorus.clone();
    g.applyMatrix4(basis);
    // Bake dark soot vertex color so ribs match tunnel depth smoothly
    const frac = idx / (nPts - 1);
    const depthIn = Math.min(frac, 1 - frac) * 2.0;
    const sh = 0.12 + 0.45 * Math.pow(1.0 - depthIn, 2.0);
    const vc = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < g.attributes.position.count; i++) {
      vc[i * 3] = sh; vc[i * 3 + 1] = sh * 0.96; vc[i * 3 + 2] = sh * 0.90;
    }
    g.setAttribute('color', new THREE.BufferAttribute(vc, 3));
    ribGeos.push(g);
  }
  ribTorus.dispose();
  const mergedVault = mergeGeometries(ribGeos, false)!;
  for (const g of ribGeos) g.dispose();
  track(mergedVault);
  const linerMesh = new THREE.Mesh(mergedVault, linerMat);
  linerMesh.receiveShadow = true;
  grp.add(linerMesh);

  // Solid Crushed-Stone Gravel Ballast Bed supporting the sleepers continuously through the tunnel!
  const bPos: number[] = [];
  const bNorm: number[] = [];
  const bUvs: number[] = [];
  const bCol: number[] = [];
  const bIdx: number[] = [];
  const bProf: Array<[number, number]> = [
    [-archR - 0.02, -0.14],
    [-0.30, -0.024],
    [ 0.30, -0.024],
    [ archR + 0.02, -0.14],
  ];
  const bCols = bProf.length;
  for (let s = 0; s < nPts; s++) {
    const cur = samples[s];
    const prev = samples[Math.max(0, s - 1)];
    const next = samples[Math.min(nPts - 1, s + 1)];
    tan.subVectors(next, prev).normalize();
    right.set(-tan.z, 0, tan.x).normalize();
    const frac = s / (nPts - 1);
    const depthIn = Math.min(frac, 1 - frac) * 2.0;
    const sh = 0.22 + 0.72 * Math.pow(1.0 - depthIn, 1.8);
    for (let k = 0; k < bCols; k++) {
      const [rx, ry] = bProf[k];
      bPos.push(cur.x + right.x * rx, cur.y + ry, cur.z + right.z * rx);
      bNorm.push(0, 1, 0);
      bUvs.push(k / (bCols - 1), frac * 4.0);
      bCol.push(sh, sh * 0.96, sh * 0.90);
    }
  }
  for (let s = 0; s < nPts - 1; s++) {
    for (let k = 0; k < bCols - 1; k++) {
      const a = s * bCols + k;
      const b = a + 1;
      const c = (s + 1) * bCols + k;
      const d = c + 1;
      bIdx.push(a, c, b, b, c, d);
    }
  }
  const balGeo = track(new THREE.BufferGeometry());
  balGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
  balGeo.setAttribute('normal', new THREE.Float32BufferAttribute(bNorm, 3));
  balGeo.setAttribute('uv', new THREE.Float32BufferAttribute(bUvs, 2));
  balGeo.setAttribute('color', new THREE.Float32BufferAttribute(bCol, 3));
  balGeo.setIndex(bIdx);
  const balMesh = new THREE.Mesh(balGeo, ballastMat);
  balMesh.receiveShadow = true;
  grp.add(balMesh);

  return grp;
}

export function buildTrainMountain(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  trackSys: TrainTrackSystem
): TrainMountainSystem {
  const group = new THREE.Group();
  group.name = 'trainMountainAndTunnel';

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

    // Tight portal front-face, parapet & track approach clearance: |lx| <= 0.98, dy in [-1.46, +1.76], lz in [-0.04, +2.68]
    const rad = 0.06;
    const qx1 = alx - 0.98 + rad;
    const qy1 = Math.abs(dy - 0.15) - 1.61 + rad;
    const qz1 = Math.abs(lz - 1.32) - 1.36 + rad;
    const ox1 = Math.max(qx1, 0), oy1 = Math.max(qy1, 0), oz1 = Math.max(qz1, 0);
    return Math.sqrt(ox1 * ox1 + oy1 * oy1 + oz1 * oz1) + Math.min(Math.max(qx1, Math.max(qy1, qz1)), 0) - rad;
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

  const mountainGeo = track(
    buildSDFSurfaceNetsGeometry({
      min: [mx - 2.85, 0.70, mz - 3.25],
      max: [mx + 3.05, 4.95, mz + 2.65],
      res: [48, 42, 46],
      evalSDF: evalMountainRockSDF,
      evalColor: evalMountainColor,
      smoothIterations: 2,
    })
  );

  const mountainMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.04,
      envMapIntensity: 0.32,
    })),
    {
      procMode: 'rock',
      scale: 0.95,
      bumpStrength: 0.92,
      pbrNormalScale: 0.88,
      pbrGain: 1.18,
      topMoss: 0.22,
      mossSlope: 0.62,
      microGrain: 0.34,
      pbrSet: textures.pbr.naturalStone,
    }
  );

  const mountainMesh = new THREE.Mesh(mountainGeo, mountainMat);
  mountainMesh.name = 'sculptedCragMountain';
  mountainMesh.castShadow = true;
  mountainMesh.receiveShadow = true;
  group.add(mountainMesh);

  // =========================================================================
  // 2. GROUNDED CHISELED STONE PORTALS + VAULTED INTERIOR BARREL WITH DEPTH AO
  // =========================================================================
  const portalStoneMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xd0c6b2,
      roughness: 0.86,
      metalness: 0.02,
      envMapIntensity: 0.36,
    })),
    {
      procMode: 'masonry',
      scale: 2.05,
      topScaleRatio: 0.92,
      masonryMood: 0.24,
      bumpStrength: 0.96,
      pbrNormalScale: 0.94,
      pbrGain: 1.18,
      topMoss: 0.28,
      mossSlope: 0.56,
      microGrain: 0.30,
      pbrSet: textures.pbr.stoneWall,
      topPbrSet: textures.pbr.stoneFlagstone,
    }
  );

  const voussoirMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xbfb49e,
      roughness: 0.85,
      metalness: 0.03,
      envMapIntensity: 0.38,
    })),
    {
      procMode: 'masonry',
      scale: 2.35,
      masonryMood: 0.20,
      bumpStrength: 0.88,
      pbrNormalScale: 0.86,
      pbrGain: 1.12,
      topMoss: 0.20,
      mossSlope: 0.62,
      microGrain: 0.28,
      pbrSet: textures.pbr.stoneWall,
      topPbrSet: textures.pbr.stoneFlagstone,
    }
  );

  // Vertex-colored weathered stone vault interior (matte MeshLambertMaterial -> zero IBL/GGX overhead inside dark tunnel!)
  const tunnelLinerMat = track(new THREE.MeshLambertMaterial({
    color: 0x7c766c,
    vertexColors: true,
    map: textures.stoneColor,
    bumpMap: textures.stoneBump,
    bumpScale: 0.045,
    side: THREE.DoubleSide,
  }));

  const tunnelBallastMat = track(new THREE.MeshLambertMaterial({
    color: 0x48433b,
    vertexColors: true,
    map: textures.rockColor,
    bumpMap: textures.rockBump,
    bumpScale: 0.05,
  }));

  const frontPortal = buildTunnelPortal(
    trackSys.tunnelFrontPortal,
    portalStoneMat,
    voussoirMat,
    track,
    'tunnelFrontStonePortal'
  );
  const rearPortal = buildTunnelPortal(
    trackSys.tunnelRearPortal,
    portalStoneMat,
    voussoirMat,
    track,
    'tunnelRearStonePortal'
  );
  const vaultLiner = buildTunnelVaultLiner(
    trackSys.tunnelSamples,
    tunnelLinerMat,
    tunnelBallastMat,
    track
  );
  group.add(frontPortal, rearPortal, vaultLiner);

  // =========================================================================
  // 3. MOUNTAIN-SURFACE HEIGHT HELPER + FEATHERY MOSS, TRAILING PORTAL IVY & FINE FLORA
  // =========================================================================
  const getMountainSurfaceY = (x: number, z: number): number => {
    for (let y = 4.95; y >= 1.1; y -= 0.06) {
      if (evalMountainRockSDF(x, y, z) < 0) {
        return y + 0.03;
      }
    }
    return getTerrainHeight(x, z);
  };

  const rng = mulberry32(61843);
  const sprigGeo = track(createCrossedLeafGeo(0.26));
  const sprigMat = track(new THREE.MeshLambertMaterial({
    color: 0xffffff,
    map: textures.leafCluster,
    alphaTest: 0.32,
    alphaToCoverage: true,
    side: THREE.FrontSide,
  }));
  // Tiny delicate alpine wildflower cluster florets (NO oversized yellow golf balls!)
  const flowerGeo = track(new THREE.IcosahedronGeometry(0.016, 0));
  const flowerMat = track(new THREE.MeshLambertMaterial({
    color: 0xffffff,
  }));

  const tuftMatrices: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const flowerMatrices: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const dummy = new THREE.Object3D();

  // 3a. Scatter natural mossy foliage & delicate tiny wildflowers across rock ledges & upper knoll
  for (let i = 0; i < 360; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = Math.sqrt(rng()) * 2.40;
    const sx = mx + Math.cos(ang) * rad;
    const sz = mz - 0.15 + Math.sin(ang) * rad;
    const sy = getMountainSurfaceY(sx, sz);
    if (sy < 1.50 || sy > 4.35) continue;
    if (trackSys.getTunnelBoreDist(sx, sy, sz) < 0.88) continue;

    const hR = getMountainSurfaceY(sx + 0.16, sz);
    const hF = getMountainSurfaceY(sx, sz + 0.16);
    const slope = Math.hypot(hR - sy, hF - sy) / 0.16;
    if (slope > 1.25) continue;

    const sc = 0.50 + rng() * 0.68;
    dummy.position.set(sx, sy + 0.04 * sc, sz);
    dummy.rotation.set((rng() - 0.5) * 0.55, rng() * Math.PI * 2, (rng() - 0.5) * 0.55);
    dummy.scale.set(sc * 1.12, sc * 0.82, sc * 1.12);
    dummy.updateMatrix();

    const col = new THREE.Color().setHSL(
      0.22 + rng() * 0.045,
      0.40 + rng() * 0.14,
      0.15 + rng() * 0.12
    );
    tuftMatrices.push({ mat: dummy.matrix.clone(), col });

    if (rng() < 0.22) {
      // Cluster 3 tiny natural miniature florets instead of 1 big ball!
      const fCol = rng() < 0.58 ? new THREE.Color(0xdcc25c) : new THREE.Color(0xe6e0cc);
      for (let f = 0; f < 3; f++) {
        dummy.position.set(
          sx + (rng() - 0.5) * 0.14,
          sy + 0.06 + rng() * 0.05,
          sz + (rng() - 0.5) * 0.14
        );
        dummy.scale.setScalar(0.75 + rng() * 0.55);
        dummy.updateMatrix();
        flowerMatrices.push({ mat: dummy.matrix.clone(), col: fCol });
      }
    }
  }

  // 3b. Drape organic mossy foliage & trailing vines seamlessly along BOTH stone tunnel parapet tops!
  //     Softens the masonry-to-mountain seam so the stone portals look centuries old!
  const drapePortalParapet = (frame: PortalFrame) => {
    const out = frame.tangent.clone().setY(0).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), out).normalize();
    for (let k = 0; k < 24; k++) {
      const sideU = (rng() - 0.5) * 1.68;
      const depthOff = -0.22 + rng() * 0.40;
      const px = frame.pos.x + right.x * sideU + out.x * depthOff;
      const pz = frame.pos.z + right.z * sideU + out.z * depthOff;
      const py = frame.pos.y + 1.53 + (rng() - 0.5) * 0.06;
      const sc = 0.45 + rng() * 0.55;
      dummy.position.set(px, py, pz);
      dummy.rotation.set((rng() - 0.5) * 0.6, rng() * Math.PI * 2, (rng() - 0.5) * 0.6);
      dummy.scale.set(sc * 1.1, sc * 0.72, sc * 1.1);
      dummy.updateMatrix();
      const col = new THREE.Color().setHSL(0.23 + rng() * 0.04, 0.42 + rng() * 0.12, 0.15 + rng() * 0.11);
      tuftMatrices.push({ mat: dummy.matrix.clone(), col });
    }
  };
  drapePortalParapet(trackSys.tunnelFrontPortal);
  drapePortalParapet(trackSys.tunnelRearPortal);

  if (tuftMatrices.length > 0) {
    const tuftInst = new THREE.InstancedMesh(sprigGeo, sprigMat, tuftMatrices.length);
    tuftInst.name = 'mountainLedgeMossShrubs';
    tuftInst.castShadow = true;
    tuftInst.receiveShadow = true;
    tuftMatrices.forEach((t, i) => {
      tuftInst.setMatrixAt(i, t.mat);
      tuftInst.setColorAt(i, t.col);
    });
    tuftInst.instanceMatrix.needsUpdate = true;
    if (tuftInst.instanceColor) tuftInst.instanceColor.needsUpdate = true;
    group.add(tuftInst);
  }

  if (flowerMatrices.length > 0) {
    const flInst = new THREE.InstancedMesh(flowerGeo, flowerMat, flowerMatrices.length);
    flInst.name = 'mountainLedgeWildflowers';
    flowerMatrices.forEach((f, i) => {
      flInst.setMatrixAt(i, f.mat);
      flInst.setColorAt(i, f.col);
    });
    flInst.instanceMatrix.needsUpdate = true;
    if (flInst.instanceColor) flInst.instanceColor.needsUpdate = true;
    group.add(flInst);
  }

  scene.add(group);

  return {
    group,
    getMountainSurfaceY,
  };
}
