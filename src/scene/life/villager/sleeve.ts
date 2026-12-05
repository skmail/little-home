import * as THREE from 'three';
import { type AnatomicalLoftRing, buildAnatomicalLoftGeo } from './torso';

export interface LimbNode {
  pos: THREE.Vector3;
  rx: number; // cross-section semi-axis along local side
  ry: number; // cross-section semi-axis along local up/bend plane
  fold?: number; // localized inner-joint cloth compression ripple
  ao?: number;
}

/**
 * Builds a clean anatomical set-in sleeve (deltoid cap -> bicep/tricep -> structured bent elbow
 * with crisp inner-crook fabric folds -> brachioradialis forearm -> slim oval wrist!).
 */
export function buildHumanoidSleeveGeo(
  nodes: ReadonlyArray<LimbNode>,
  sideSign: -1 | 1
): { sleeveGeo: THREE.BufferGeometry; elbowPatchGeo: THREE.BufferGeometry; endDir: THREE.Vector3 } {
  const pts = nodes.map((n) => n.pos);
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.45);
  const samples = 24;
  const rings: AnatomicalLoftRing[] = [];

  // Smooth parallel-transport frames so there is ZERO twisting along the bend!
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i <= samples; i++) {
    tangents.push(curve.getTangent(i / samples).normalize());
  }
  const initUp = new THREE.Vector3(0, 0, 1);
  let prevRight = new THREE.Vector3().crossVectors(tangents[0], initUp).normalize();
  if (prevRight.lengthSq() < 1e-4) prevRight.set(1, 0, 0);
  let prevFwd = new THREE.Vector3().crossVectors(prevRight, tangents[0]).normalize();

  let arcLen = 0;
  let prevPos = curve.getPoint(0);

  // Store elbow-region frame data so we can conform a flush 1.5mm suede patch right on the outer elbow!
  const elbowFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; rx: number; ry: number }> = [];

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const pos = curve.getPoint(t);
    if (i > 0) arcLen += pos.distanceTo(prevPos);
    prevPos = pos;

    const tan = tangents[i];
    if (i > 0) {
      const q = new THREE.Quaternion().setFromUnitVectors(tangents[i - 1], tan);
      prevRight = prevRight.clone().applyQuaternion(q).normalize();
      prevFwd = new THREE.Vector3().crossVectors(prevRight, tan).normalize();
    }

    // Interpolate anatomical cross-section radii & fold intensity from control nodes
    const fIdx = t * (nodes.length - 1);
    const i0 = Math.min(Math.floor(fIdx), nodes.length - 2);
    const frac = fIdx - i0;
    const n0 = nodes[i0], n1 = nodes[i0 + 1];
    const rx = n0.rx + (n1.rx - n0.rx) * frac;
    const ry = n0.ry + (n1.ry - n0.ry) * frac;
    const fold = (n0.fold ?? 0) + ((n1.fold ?? 0) - (n0.fold ?? 0)) * frac;
    const ao = (n0.ao ?? 0.96) + ((n1.ao ?? 0.96) - (n0.ao ?? 0.96)) * frac;

    const rVec = prevRight.clone();
    const fVec = prevFwd.clone();
    const isShoulderSeam = Math.exp(-Math.pow((t - 0.14) / 0.055, 2));

    rings.push({
      center: pos,
      right: rVec,
      fwd: fVec,
      rx,
      ry: undefined as never,
      rz: ry,
      v: arcLen * 15.0,
      ao: ao * (1.0 - 0.07 * isShoulderSeam), // gentle natural armhole seam shadow (no Tudor pinch!)
      shape: (theta) => {
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        // Subtle knit compression folds on inner elbow crook, smooth taut wool on outer elbow!
        const ripple = fold * Math.sin(t * Math.PI * 16.0 + st * 2.2) * Math.max(0, st);
        const rScale = 1.0 + ripple;
        return {
          sx: ct * rScale,
          sz: st * rScale,
          aoMul: 0.90 + 0.10 * Math.max(0, 0.55 - st * 0.45) - Math.max(0, -ripple * 3.0),
        };
      },
    } as AnatomicalLoftRing);

    // Collect outer-back elbow frames around t in [0.43..0.58] for flush suede elbow patch
    if (t >= 0.43 && t <= 0.58) {
      const outDir = new THREE.Vector3(sideSign * 0.65, -0.25, -0.72).normalize();
      outDir.addScaledVector(tan, -outDir.dot(tan)).normalize();
      const sideAxis = new THREE.Vector3().crossVectors(tan, outDir).normalize();
      const surfDist = Math.max(rx, ry) * 1.04 + 0.0020;
      elbowFrames.push({
        pos: pos.clone().addScaledVector(outDir, surfDist),
        out: outDir,
        right: sideAxis,
        rx,
        ry,
      });
    }
  }

  const sleeveGeo = buildAnatomicalLoftGeo(rings, 22, 2.5, true, true);
  const endDir = tangents[samples].clone();

  // Build crisp curved oval suede elbow patch conforming smoothly (1.2mm thick) onto the outer elbow!
  const patchFrames = elbowFrames.map((ef, idx) => {
    const u = idx / Math.max(1, elbowFrames.length - 1);
    const oval = Math.sin(u * Math.PI);
    return {
      pos: ef.pos,
      out: ef.out,
      right: ef.right,
      hw: 0.0115 * Math.max(0.28, Math.sqrt(oval)),
      ht: 0.0012,
      v: u,
    };
  });
  const elbowPatchGeo = buildFlatRibbonGeo(patchFrames);

  return { sleeveGeo, elbowPatchGeo, endDir };
}

/**
 * Builds a smooth, flat rounded-edge fabric ribbon conforming 1:1 to an explicit array of
 * center points + outward normals + half-widths + half-thicknesses (ZERO cylindrical sausage tubes!).
 */
export function buildFlatRibbonGeo(
  frames: ReadonlyArray<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number }>
): THREE.BufferGeometry {
  // Smooth rounded-rectangle cross-section (10 points around perimeter)
  const prof: Array<[number, number, number]> = [
    [-1.00,  0.00, 0.00],
    [-0.86,  0.80, 0.12],
    [-0.35,  1.00, 0.25],
    [ 0.35,  1.00, 0.38],
    [ 0.86,  0.80, 0.50],
    [ 1.00,  0.00, 0.62],
    [ 0.86, -0.80, 0.72],
    [ 0.35, -1.00, 0.82],
    [-0.35, -1.00, 0.90],
    [-0.86, -0.80, 0.96],
  ];
  const pCols = prof.length;
  const nRows = frames.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < nRows; r++) {
    const f = frames[r];
    for (let c = 0; c < pCols; c++) {
      const [px, py, u] = prof[c];
      positions.push(
        f.pos.x + f.right.x * (px * f.hw) + f.out.x * (py * f.ht),
        f.pos.y + f.right.y * (px * f.hw) + f.out.y * (py * f.ht),
        f.pos.z + f.right.z * (px * f.hw) + f.out.z * (py * f.ht)
      );
      uvs.push(u, f.v);
    }
  }
  for (let r = 0; r < nRows - 1; r++) {
    for (let c = 0; c < pCols; c++) {
      const cn = (c + 1) % pCols;
      const a = r * pCols + c;
      const b = r * pCols + cn;
      const d = (r + 1) * pCols + c;
      const e = (r + 1) * pCols + cn;
      indices.push(a, d, b, b, d, e);
    }
  }
  // Cap start & end cleanly
  const startCenterIdx = positions.length / 3;
  positions.push(frames[0].pos.x, frames[0].pos.y, frames[0].pos.z);
  uvs.push(0.5, frames[0].v);
  for (let c = 0; c < pCols; c++) {
    indices.push(startCenterIdx, c, (c + 1) % pCols);
  }
  const endCenterIdx = positions.length / 3;
  const last = frames[nRows - 1];
  positions.push(last.pos.x, last.pos.y, last.pos.z);
  uvs.push(0.5, last.v);
  const lastBase = (nRows - 1) * pCols;
  for (let c = 0; c < pCols; c++) {
    indices.push(endCenterIdx, lastBase + ((c + 1) % pCols), lastBase + c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
