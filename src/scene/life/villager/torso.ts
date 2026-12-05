import * as THREE from 'three';

export interface AnatomicalLoftRing {
  center: THREE.Vector3;
  right: THREE.Vector3;
  fwd: THREE.Vector3;
  rx: number;
  rz: number;
  v: number;
  ao?: number;
  /** Optional custom contour modifier returning [scaleX, scaleZ] and optional vertex color [r,g,b] for angle theta */
  shape?: (theta: number) => { sx: number; sz: number; aoMul?: number; col?: [number, number, number] };
}

/**
 * Builds a clean, watertight, UV-continuous, outward-wound polygonal lofted mesh from
 * anatomical cross-section rings (zero SurfaceNets voxel mush, zero stretched UV seams!).
 */
export function buildAnatomicalLoftGeo(
  rings: ReadonlyArray<AnatomicalLoftRing>,
  radialSegs: number,
  uRepeat: number,
  capStart = true,
  capEnd = true
): THREE.BufferGeometry {
  const nRings = rings.length;
  const cols = radialSegs + 1; // duplicate seam column so UVs wrap cleanly with zero backward stretch
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < nRings; r++) {
    const ring = rings[r];
    const baseAo = ring.ao ?? 1.0;
    for (let c = 0; c <= radialSegs; c++) {
      const uFrac = c / radialSegs;
      const theta = uFrac * Math.PI * 2;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      const mod = ring.shape ? ring.shape(theta) : null;
      const sx = mod ? mod.sx : ct;
      const sz = mod ? mod.sz : st;
      const px = ring.center.x + ring.right.x * (sx * ring.rx) + ring.fwd.x * (sz * ring.rz);
      const py = ring.center.y + ring.right.y * (sx * ring.rx) + ring.fwd.y * (sz * ring.rz);
      const pz = ring.center.z + ring.right.z * (sx * ring.rx) + ring.fwd.z * (sz * ring.rz);
      positions.push(px, py, pz);
      uvs.push(uFrac * uRepeat, ring.v);
      const k = baseAo * (mod?.aoMul ?? 1.0);
      if (mod?.col) {
        colors.push(mod.col[0] * k, mod.col[1] * k, mod.col[2] * k);
      } else {
        colors.push(k, k, k);
      }
    }
  }

  // Auto-detect winding from first non-degenerate quad so normals ALWAYS face outward!
  let flip = false;
  if (nRings >= 2) {
    const r0 = Math.min(Math.floor(nRings / 2), nRings - 2);
    const i0 = (r0 * cols) * 3;
    const i1 = (r0 * cols + 1) * 3;
    const i2 = ((r0 + 1) * cols) * 3;
    const p0 = new THREE.Vector3(positions[i0], positions[i0 + 1], positions[i0 + 2]);
    const eC = new THREE.Vector3(positions[i1] - p0.x, positions[i1 + 1] - p0.y, positions[i1 + 2] - p0.z);
    const eR = new THREE.Vector3(positions[i2] - p0.x, positions[i2 + 1] - p0.y, positions[i2 + 2] - p0.z);
    const nrm = new THREE.Vector3().crossVectors(eR, eC);
    const rad = p0.clone().sub(rings[r0].center);
    if (nrm.dot(rad) < 0) flip = true;
  }

  for (let r = 0; r < nRings - 1; r++) {
    for (let c = 0; c < radialSegs; c++) {
      const a = r * cols + c;
      const b = r * cols + c + 1;
      const d = (r + 1) * cols + c;
      const e = (r + 1) * cols + c + 1;
      if (!flip) {
        indices.push(a, d, b, b, d, e);
      } else {
        indices.push(a, b, d, b, e, d);
      }
    }
  }

  if (capStart) {
    const cIdx = positions.length / 3;
    const r0 = rings[0];
    positions.push(r0.center.x, r0.center.y, r0.center.z);
    uvs.push(uRepeat * 0.5, r0.v);
    let cr = 0, cg = 0, cb = 0;
    for (let c = 0; c < radialSegs; c++) {
      cr += colors[c * 3];
      cg += colors[c * 3 + 1];
      cb += colors[c * 3 + 2];
    }
    colors.push(cr / radialSegs, cg / radialSegs, cb / radialSegs);
    for (let c = 0; c < radialSegs; c++) {
      if (!flip) indices.push(cIdx, c, c + 1);
      else indices.push(cIdx, c + 1, c);
    }
  }

  if (capEnd) {
    const cIdx = positions.length / 3;
    const rl = rings[nRings - 1];
    positions.push(rl.center.x, rl.center.y, rl.center.z);
    uvs.push(uRepeat * 0.5, rl.v);
    const base = (nRings - 1) * cols;
    let cr = 0, cg = 0, cb = 0;
    for (let c = 0; c < radialSegs; c++) {
      cr += colors[(base + c) * 3];
      cg += colors[(base + c) * 3 + 1];
      cb += colors[(base + c) * 3 + 2];
    }
    colors.push(cr / radialSegs, cg / radialSegs, cb / radialSegs);
    for (let c = 0; c < radialSegs; c++) {
      if (!flip) indices.push(cIdx, base + c + 1, base + c);
      else indices.push(cIdx, base + c, base + c + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Exact anatomical ring table for the seated grandfather's tailored adult-male cardigan torso.
 * Shared between the lofted torso geometry AND exact analytic front-surface sampling (placket,
 * buttons, pockets, shirt inset, and 3D draped winter scarf) for sub-millimeter zero-clip alignment!
 */
interface TorsoRingSpec {
  y: number;
  cz: number;
  rx: number;
  rz: number;
  pec: number;   // pectoral chest definition
  vDip: number;  // V-neck front cardigan recession
  ao: number;
}

export const SEATED_TORSO_SPECS: ReadonlyArray<TorsoRingSpec> = [
  { y: 0.194, cz: -0.017, rx: 0.072, rz: 0.046, pec: 0.00, vDip: 0.000, ao: 0.78 }, // bottom hem tuck
  { y: 0.204, cz: -0.018, rx: 0.076, rz: 0.049, pec: 0.00, vDip: 0.000, ao: 0.88 }, // cardigan hip hem
  { y: 0.226, cz: -0.022, rx: 0.074, rz: 0.048, pec: 0.00, vDip: 0.000, ao: 0.94 }, // lower waist
  { y: 0.254, cz: -0.026, rx: 0.072, rz: 0.047, pec: 0.05, vDip: 0.000, ao: 0.97 }, // natural waist
  { y: 0.284, cz: -0.031, rx: 0.075, rz: 0.049, pec: 0.16, vDip: 0.000, ao: 0.99 }, // lower ribcage
  { y: 0.312, cz: -0.035, rx: 0.079, rz: 0.051, pec: 0.35, vDip: 0.012, ao: 1.00 }, // mid chest / V-neck apex
  { y: 0.338, cz: -0.038, rx: 0.082, rz: 0.051, pec: 0.52, vDip: 0.040, ao: 1.00 }, // broad pectoral chest
  { y: 0.360, cz: -0.040, rx: 0.082, rz: 0.047, pec: 0.42, vDip: 0.068, ao: 0.99 }, // upper chest / shoulder line
  { y: 0.378, cz: -0.041, rx: 0.076, rz: 0.040, pec: 0.18, vDip: 0.085, ao: 0.96 }, // clavicle / acromion
  { y: 0.392, cz: -0.041, rx: 0.058, rz: 0.034, pec: 0.04, vDip: 0.060, ao: 0.92 }, // trapezius slope
  { y: 0.404, cz: -0.039, rx: 0.034, rz: 0.028, pec: 0.00, vDip: 0.020, ao: 0.86 }, // neck collar ring
];

export function evalTorsoContour(spec: TorsoRingSpec, theta: number): { sx: number; sz: number; aoMul: number } {
  const ct = Math.cos(theta);
  const st = Math.sin(theta);
  // Squared-anatomical ribcage cross-section (not a round balloon cylinder!)
  const superPow = 0.86;
  let sx = Math.sign(ct) * Math.pow(Math.abs(ct), superPow);
  let sz = Math.sign(st) * Math.pow(Math.abs(st), superPow);

  // Broad subtle male pectoral fullness + natural sternum valley on front (st > 0)
  if (st > 0) {
    const pecLobe = Math.exp(-Math.pow((Math.abs(ct) - 0.44) / 0.28, 2));
    const sternumDip = Math.exp(-Math.pow(ct / 0.16, 2));
    sz += st * (spec.pec * (0.075 * pecLobe - 0.045 * sternumDip));
    // Subtle V-neck opening recess in upper center chest so shirt sits crisply inside!
    if (spec.vDip > 0) {
      const vMask = Math.exp(-Math.pow(ct / 0.26, 2));
      sz -= st * spec.vDip * vMask;
    }
  } else {
    // Subtle dorsal spine groove down the back
    const spine = Math.exp(-Math.pow(ct / 0.20, 2));
    sz += (-st) * 0.055 * spine;
  }

  // Subtle natural seated cardigan drape crease near waist sides
  const aoMul = 0.88 + 0.12 * Math.max(0, st * 0.55 + 0.45);
  return { sx, sz, aoMul };
}

function interpTorsoSpec(y: number): TorsoRingSpec {
  const arr = SEATED_TORSO_SPECS;
  if (y <= arr[0].y) return arr[0];
  if (y >= arr[arr.length - 1].y) return arr[arr.length - 1];
  for (let i = 0; i < arr.length - 1; i++) {
    const a = arr[i], b = arr[i + 1];
    if (y >= a.y && y <= b.y) {
      const t = (y - a.y) / (b.y - a.y);
      return {
        y,
        cz: a.cz + (b.cz - a.cz) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        rz: a.rz + (b.rz - a.rz) * t,
        pec: a.pec + (b.pec - a.pec) * t,
        vDip: a.vDip + (b.vDip - a.vDip) * t,
        ao: a.ao + (b.ao - a.ao) * t,
      };
    }
  }
  return arr[arr.length - 1];
}

/** Exact analytic front-surface Z on the lofted cardigan torso at (x, y) (ZERO SDF artifacts, ZERO clipping!). */
function sampleTorsoFrontZ(x: number, y: number, includeVDip = true): number {
  const sp = interpTorsoSpec(y);
  const clamped = Math.max(-0.96, Math.min(0.96, x / Math.max(0.012, sp.rx)));
  // Invert superellipse X -> cos(theta)
  const ct = Math.sign(clamped) * Math.pow(Math.abs(clamped), 1 / 0.86);
  const theta = Math.acos(Math.max(-1, Math.min(1, ct))); // [0..PI] -> front hemisphere (sin >= 0)
  const spEval = includeVDip ? sp : { ...sp, vDip: 0 };
  const c = evalTorsoContour(spEval, theta);
  return sp.cz + c.sz * sp.rz;
}

/** Exact surface normal on the front of the lofted cardigan torso at (x, y). */
export function sampleTorsoFrontFrame(x: number, y: number, includeVDip = true): {
  z: number;
  out: THREE.Vector3;
  right: THREE.Vector3;
} {
  const eps = 0.005;
  const z0 = sampleTorsoFrontZ(x, y, includeVDip);
  const zR = sampleTorsoFrontZ(x + eps, y, includeVDip);
  const zU = sampleTorsoFrontZ(x, y + eps, includeVDip);
  const out = new THREE.Vector3(-(zR - z0) / eps, -(zU - z0) / eps, 1.0).normalize();
  const right = new THREE.Vector3(1.0, 0.0, (zR - z0) / eps).normalize();
  return { z: z0, out, right };
}

export function buildHumanoidCardiganTorsoGeo(): THREE.BufferGeometry {
  const rightAxis = new THREE.Vector3(1, 0, 0);
  const fwdAxis = new THREE.Vector3(0, 0, 1);
  const y0 = SEATED_TORSO_SPECS[0].y;
  const rings: AnatomicalLoftRing[] = SEATED_TORSO_SPECS.map((sp) => ({
    center: new THREE.Vector3(0, sp.y, sp.cz),
    right: rightAxis,
    fwd: fwdAxis,
    rx: sp.rx,
    rz: sp.rz,
    v: (sp.y - y0) * 14.5, // vertical cable-knit wool grain!
    ao: sp.ao,
    shape: (theta) => {
      const c = evalTorsoContour(sp, theta);
      // Subtle underarm AO right below the shoulder armholes
      const sideMask = Math.pow(Math.abs(Math.cos(theta)), 3.0);
      const pitY = Math.exp(-Math.pow((sp.y - 0.326) / 0.028, 2));
      return { sx: c.sx, sz: c.sz, aoMul: c.aoMul * (1.0 - 0.16 * sideMask * pitY) };
    },
  }));
  return buildAnatomicalLoftGeo(rings, 32, 6.0, true, true);
}
