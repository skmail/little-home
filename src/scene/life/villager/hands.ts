import * as THREE from 'three';
import { hexToLinearRGB } from '../../lifeSculpt';
import { type AnatomicalLoftRing, buildAnatomicalLoftGeo } from './torso';

/**
 * Builds a single smooth, anatomically tapered 3-phalanx lofted humanoid finger (MCP knuckle ->
 * PIP joint -> DIP joint -> rounded fingertip with subtle dorsal fingernail tint).
 */
function buildLoftedFingerGeo(
  joints: ReadonlyArray<THREE.Vector3>,
  radii: ReadonlyArray<number>,
  upHint: THREE.Vector3
): THREE.BufferGeometry {
  const cSkin = hexToLinearRGB(0xb87852);
  const cKnuckle = hexToLinearRGB(0xa15d3e);
  const cTip = hexToLinearRGB(0xc48864);

  const curve = new THREE.CatmullRomCurve3([...joints], false, 'centripetal', 0.35);
  const segs = 16;
  const rings: AnatomicalLoftRing[] = [];
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i <= segs; i++) tangents.push(curve.getTangent(i / segs).normalize());

  let prevRight = new THREE.Vector3().crossVectors(tangents[0], upHint).normalize();
  if (prevRight.lengthSq() < 1e-4) prevRight.set(1, 0, 0);
  let prevUp = new THREE.Vector3().crossVectors(prevRight, tangents[0]).normalize();

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = curve.getPoint(t);
    const tan = tangents[i];
    if (i > 0) {
      const q = new THREE.Quaternion().setFromUnitVectors(tangents[i - 1], tan);
      prevRight = prevRight.clone().applyQuaternion(q).normalize();
      prevUp = new THREE.Vector3().crossVectors(prevRight, tan).normalize();
    }

    // Smooth anatomical finger taper + gentle PIP (0.40) & DIP (0.72) joint contours + rounded dome fingertip
    const fIdx = t * (radii.length - 1);
    const i0 = Math.min(Math.floor(fIdx), radii.length - 2);
    const frac = fIdx - i0;
    let rad = radii[i0] + (radii[i0 + 1] - radii[i0]) * frac;
    const pipSwell = 1.0 + 0.06 * Math.exp(-Math.pow((t - 0.40) / 0.08, 2));
    const dipSwell = 1.0 + 0.04 * Math.exp(-Math.pow((t - 0.72) / 0.07, 2));
    const tipCap = t > 0.88 ? Math.sqrt(Math.max(0.10, 1.0 - Math.pow((t - 0.88) / 0.125, 2))) : 1.0;
    rad *= pipSwell * dipSwell * tipCap;

    const rVec = prevRight.clone();
    const uVec = prevUp.clone();
    const isJointTint =
      Math.exp(-Math.pow((t - 0.14) / 0.09, 2)) * 0.34 +
      Math.exp(-Math.pow((t - 0.40) / 0.08, 2)) * 0.30 +
      Math.exp(-Math.pow((t - 0.72) / 0.07, 2)) * 0.24;
    const tipWarm = Math.max(0, Math.min(1, (t - 0.84) / 0.14)) * 0.25;

    rings.push({
      center: p,
      right: rVec,
      fwd: uVec,
      rx: rad * 1.04,
      rz: rad * 0.94,
      v: t,
      ao: 0.90 + 0.10 * t,
      shape: (theta) => {
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        const kw = isJointTint * (0.5 + 0.5 * Math.max(0, st));
        const r = cSkin[0] + (cKnuckle[0] - cSkin[0]) * kw + (cTip[0] - cSkin[0]) * tipWarm;
        const g = cSkin[1] + (cKnuckle[1] - cSkin[1]) * kw + (cTip[1] - cSkin[1]) * tipWarm;
        const b = cSkin[2] + (cKnuckle[2] - cSkin[2]) * kw + (cTip[2] - cSkin[2]) * tipWarm;
        const aoMul = 0.88 + 0.12 * (0.5 + 0.5 * st);
        return { sx: ct, sz: st, aoMul, col: [r, g, b] };
      },
    });
  }

  return buildAnatomicalLoftGeo(rings, 12, 1.0, true, true);
}

/**
 * Builds a proper articulated polygonal humanoid hand (ZERO SDF clay blobs, ZERO white seam caps!):
 *  - Tapered wrist tucking cleanly inside the knitted cuff
 *  - Sculpted arched metacarpal palm with fleshy thenar & hypothenar pads
 *  - 4 fleshy, closely nestled 3-phalanx articulated fingers (index, middle, ring, pinky)
 *  - 2-phalanx opposable thumb emerging smoothly from the thenar pad
 */
export function buildArticulatedHumanoidHand(
  pose: 'armrest' | 'pipe',
  skinMat: THREE.Material,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Group {
  const hand = new THREE.Group();
  hand.name = pose === 'armrest' ? 'villagerLeftHand' : 'villagerRightHand';
  const cSkin = hexToLinearRGB(0xb87852);
  const cKnuckle = hexToLinearRGB(0xa15d3e);

  const isArm = pose === 'armrest';

  // 1. Sculpted Wrist -> Metacarpal Palm Loft (softly rounded front knuckle edge, ZERO sharp lip!)
  const palmRight = isArm ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const palmUp    = isArm ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const palmSpecs: Array<{ z: number; rx: number; ry: number; yOff: number; thenar: number; knuck: number; ao: number }> = [
    { z: -0.015, rx: 0.0115, ry: 0.0094, yOff:  0.0000, thenar: 0.00, knuck: 0.00, ao: 0.82 }, // tucked inside sleeve cuff
    { z: -0.002, rx: 0.0120, ry: 0.0092, yOff: -0.0004, thenar: 0.18, knuck: 0.00, ao: 0.92 }, // wrist crease
    { z:  0.007, rx: 0.0146, ry: 0.0086, yOff: -0.0008, thenar: 0.85, knuck: 0.00, ao: 0.97 }, // heel of palm & thenar muscle
    { z:  0.015, rx: 0.0156, ry: 0.0078, yOff: -0.0008, thenar: 0.55, knuck: 0.30, ao: 1.00 }, // mid metacarpal arch
    { z:  0.022, rx: 0.0148, ry: 0.0066, yOff: -0.0010, thenar: 0.08, knuck: 0.78, ao: 0.98 }, // smooth MCP knuckle arch
    { z:  0.025, rx: 0.0124, ry: 0.0044, yOff: -0.0016, thenar: 0.00, knuck: 0.40, ao: 0.92 }, // softly tucked inter-finger web
  ];
  const palmRings: AnatomicalLoftRing[] = palmSpecs.map((sp, idx) => {
    const center = new THREE.Vector3(0, 0, sp.z).addScaledVector(palmUp, sp.yOff);
    return {
      center,
      right: palmRight,
      fwd: palmUp,
      rx: sp.rx,
      rz: sp.ry,
      v: idx / (palmSpecs.length - 1),
      ao: sp.ao,
      shape: (theta) => {
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        let sx = Math.sign(ct) * Math.pow(Math.abs(ct), 0.78);
        let sz = Math.sign(st) * Math.pow(Math.abs(st), 0.76);
        sz += (1.0 - ct * ct) * 0.14;
        if (sp.thenar > 0 && ct > 0 && st < 0) {
          const pad = Math.exp(-Math.pow((ct - 0.55) / 0.45, 2)) * (-st);
          sz -= pad * 0.34 * sp.thenar;
          sx += pad * 0.12 * sp.thenar;
        }
        const kw = sp.knuck * Math.max(0, st) * (0.5 + 0.5 * Math.cos(ct * Math.PI * 3.5));
        sz += kw * 0.10;
        const r = cSkin[0] + (cKnuckle[0] - cSkin[0]) * kw * 0.40;
        const g = cSkin[1] + (cKnuckle[1] - cSkin[1]) * kw * 0.40;
        const b = cSkin[2] + (cKnuckle[2] - cSkin[2]) * kw * 0.40;
        return { sx, sz, aoMul: 0.90 + 0.10 * (0.5 + 0.5 * st), col: [r, g, b] };
      },
    };
  });
  const palmMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(palmRings, 18, 1.0, true, true)), skinMat);
  palmMesh.castShadow = true;
  palmMesh.receiveShadow = true;
  hand.add(palmMesh);

  if (isArm) {
    // 2a. Left Hand Resting Naturally ON the Curved Wooden Windsor Armrest (4 fleshy closely-nestled fingers!)
    const fSpecs: ReadonlyArray<{ x: number; p1: number; p2: number; p3: number; r0: number; curl: number; splay: number }> = [
      { x:  0.0104, p1: 0.0135, p2: 0.0086, p3: 0.0068, r0: 0.0036, curl: 0.88, splay:  0.0005 }, // index
      { x:  0.0033, p1: 0.0148, p2: 0.0094, p3: 0.0072, r0: 0.0037, curl: 0.96, splay:  0.0000 }, // middle
      { x: -0.0038, p1: 0.0138, p2: 0.0088, p3: 0.0068, r0: 0.0035, curl: 1.06, splay: -0.0004 }, // ring
      { x: -0.0102, p1: 0.0112, p2: 0.0074, p3: 0.0058, r0: 0.0031, curl: 1.16, splay: -0.0008 }, // pinky
    ];
    for (const f of fSpecs) {
      // Anchor finger base 5mm INSIDE the metacarpal palm so knuckle transitions seamlessly!
      const kZ = 0.0195 - Math.abs(f.x - 0.003) * 0.22;
      const j0 = new THREE.Vector3(f.x, -0.0008, kZ);
      const a1 = 0.24 * f.curl;
      const a2 = 0.68 * f.curl;
      const a3 = 1.08 * f.curl;
      const j1 = j0.clone().add(new THREE.Vector3(f.splay * 0.4, -Math.sin(a1) * f.p1, Math.cos(a1) * f.p1));
      const j2 = j1.clone().add(new THREE.Vector3(f.splay * 0.3, -Math.sin(a2) * f.p2, Math.cos(a2) * f.p2));
      const j3 = j2.clone().add(new THREE.Vector3(f.splay * 0.2, -Math.sin(a3) * f.p3, Math.cos(a3) * f.p3));
      const fMesh = new THREE.Mesh(
        track(buildLoftedFingerGeo([j0, j1, j2, j3], [f.r0, f.r0 * 0.92, f.r0 * 0.84, f.r0 * 0.74], new THREE.Vector3(0, 1, 0))),
        skinMat
      );
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      hand.add(fMesh);
    }

    // Opposable Left Thumb emerging smoothly from the fleshy thenar pad along the inner armrest rail
    const thJoints = [
      new THREE.Vector3(0.0095, -0.0022, 0.0060),
      new THREE.Vector3(0.0158, -0.0035, 0.0150),
      new THREE.Vector3(0.0180, -0.0062, 0.0238),
      new THREE.Vector3(0.0172, -0.0094, 0.0304),
    ];
    const thMesh = new THREE.Mesh(
      track(buildLoftedFingerGeo(thJoints, [0.0052, 0.0044, 0.0039, 0.0033], new THREE.Vector3(0, 1, 0))),
      skinMat
    );
    thMesh.castShadow = true;
    thMesh.receiveShadow = true;
    hand.add(thMesh);
  } else {
    // 2b. Right Hand Gripping the Carved Briarwood Pipe Stem Snugly (4 fleshy fingers side-by-side, ZERO fork gaps!)
    const fSpecs: ReadonlyArray<{ y: number; p1: number; p2: number; p3: number; r0: number }> = [
      { y:  0.0102, p1: 0.0136, p2: 0.0088, p3: 0.0068, r0: 0.0036 }, // index (top)
      { y:  0.0032, p1: 0.0148, p2: 0.0095, p3: 0.0072, r0: 0.0037 }, // middle
      { y: -0.0038, p1: 0.0138, p2: 0.0088, p3: 0.0068, r0: 0.0035 }, // ring
      { y: -0.0102, p1: 0.0114, p2: 0.0074, p3: 0.0058, r0: 0.0031 }, // pinky (bottom)
    ];
    for (const f of fSpecs) {
      const kZ = 0.0195 - Math.abs(f.y - 0.003) * 0.20;
      const j0 = new THREE.Vector3( 0.0008, f.y, kZ);
      // Clean fleshy C-curl wrapping snugly around the briarwood pipe stem at (-0.006, y, 0.030)
      const j1 = j0.clone().add(new THREE.Vector3(-f.p1 * 0.38, 0,  f.p1 * 0.92));
      const j2 = j1.clone().add(new THREE.Vector3(-f.p2 * 0.94, 0,  f.p2 * 0.28));
      const j3 = j2.clone().add(new THREE.Vector3(-f.p3 * 0.56, 0, -f.p3 * 0.80));
      const fMesh = new THREE.Mesh(
        track(buildLoftedFingerGeo([j0, j1, j2, j3], [f.r0, f.r0 * 0.92, f.r0 * 0.84, f.r0 * 0.74], new THREE.Vector3(1, 0, 0))),
        skinMat
      );
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      hand.add(fMesh);
    }

    // Opposable Right Thumb resting warmly OVER the top of the pipe stem!
    const thJoints = [
      new THREE.Vector3(-0.0015, 0.0092, 0.0058),
      new THREE.Vector3(-0.0062, 0.0154, 0.0158),
      new THREE.Vector3(-0.0096, 0.0148, 0.0260),
      new THREE.Vector3(-0.0108, 0.0112, 0.0328),
    ];
    const thMesh = new THREE.Mesh(
      track(buildLoftedFingerGeo(thJoints, [0.0050, 0.0042, 0.0037, 0.0031], new THREE.Vector3(0, 1, 0))),
      skinMat
    );
    thMesh.castShadow = true;
    thMesh.receiveShadow = true;
    hand.add(thMesh);
  }

  return hand;
}
