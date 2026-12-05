import * as THREE from 'three';
import type { GrandfatherFabricMaterials } from './cloth';
import { type AnatomicalLoftRing, buildAnatomicalLoftGeo } from './torso';

/**
 * Builds crisp tailored herringbone-tweed seated trousers (ZERO blobby clay U-pretzel!):
 *  - Seated pelvis/seat block nestled cleanly on the crimson chair cushion under the cardigan hem
 *  - Separate left & right lofted trouser legs with real hip fullness, crisp tailored front press
 *    creases down the thigh & shin, natural knee bend clearing the chair front edge, calf taper,
 *    and real folded turn-up trouser cuffs!
 */
export function buildTailoredTrousersGroup(
  mats: GrandfatherFabricMaterials,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  castShadow: boolean
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'villagerTailoredTrousers';

  // 1. Seated pelvis / trouser seat resting on the crimson cushion (fills inner lap below cardigan hem cleanly!)
  const pelvRight = new THREE.Vector3(1, 0, 0);
  const pelvFwd = new THREE.Vector3(0, 0, 1);
  const pelvSpecs: Array<[number, number, number, number, number]> = [
    [0.172, -0.008, 0.068, 0.046, 0.76],
    [0.186, -0.006, 0.074, 0.050, 0.88],
    [0.195, -0.014, 0.070, 0.043, 0.84],
    [0.205, -0.020, 0.062, 0.036, 0.76],
  ];
  const pelvRings: AnatomicalLoftRing[] = pelvSpecs.map(([y, cz, rx, rz, ao], i) => ({
    center: new THREE.Vector3(0, y, cz),
    right: pelvRight,
    fwd: pelvFwd,
    rx,
    rz,
    v: i * 0.45,
    ao,
    shape: (theta) => {
      const ct = Math.cos(theta), st = Math.sin(theta);
      return {
        sx: Math.sign(ct) * Math.pow(Math.abs(ct), 0.84),
        sz: Math.sign(st) * Math.pow(Math.abs(st), 0.84),
      };
    },
  }));
  const pelvisMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(pelvRings, 24, 4.5, true, true)), mats.tweedLoftMat);
  pelvisMesh.castShadow = castShadow;
  pelvisMesh.receiveShadow = true;
  group.add(pelvisMesh);

  // 2. Separate Left & Right Tailored Trouser Legs with crisp pressed front creases & turn-up cuffs!
  const legSpecs: Array<{
    side: -1 | 1;
    nodes: Array<{ pos: THREE.Vector3; rx: number; ry: number; crease: number; ao: number }>;
  }> = [
    {
      side: -1,
      nodes: [
        { pos: new THREE.Vector3(-0.040, 0.195, -0.016), rx: 0.034, ry: 0.030, crease: 0.25, ao: 0.84 }, // hip socket tucked under cardigan hem
        { pos: new THREE.Vector3(-0.047, 0.197,  0.046), rx: 0.034, ry: 0.031, crease: 1.00, ao: 0.98 }, // mid-thigh
        { pos: new THREE.Vector3(-0.052, 0.194,  0.104), rx: 0.030, ry: 0.029, crease: 0.85, ao: 1.00 }, // above knee
        { pos: new THREE.Vector3(-0.054, 0.183,  0.128), rx: 0.028, ry: 0.028, crease: 0.65, ao: 0.98 }, // knee cap bend (clears seat!)
        { pos: new THREE.Vector3(-0.055, 0.146,  0.135), rx: 0.026, ry: 0.027, crease: 0.90, ao: 0.96 }, // upper calf
        { pos: new THREE.Vector3(-0.054, 0.104,  0.137), rx: 0.023, ry: 0.024, crease: 0.80, ao: 0.93 }, // lower shin
        { pos: new THREE.Vector3(-0.053, 0.072,  0.136), rx: 0.021, ry: 0.022, crease: 0.50, ao: 0.88 }, // ankle hem
      ],
    },
    {
      side: 1,
      nodes: [
        { pos: new THREE.Vector3( 0.040, 0.195, -0.016), rx: 0.034, ry: 0.030, crease: 0.25, ao: 0.84 }, // hip socket tucked under cardigan hem
        { pos: new THREE.Vector3( 0.046, 0.196,  0.044), rx: 0.034, ry: 0.031, crease: 1.00, ao: 0.98 }, // mid-thigh
        { pos: new THREE.Vector3( 0.050, 0.193,  0.099), rx: 0.030, ry: 0.029, crease: 0.85, ao: 1.00 }, // above knee
        { pos: new THREE.Vector3( 0.052, 0.182,  0.120), rx: 0.028, ry: 0.028, crease: 0.65, ao: 0.98 }, // knee cap bend
        { pos: new THREE.Vector3( 0.051, 0.145,  0.125), rx: 0.026, ry: 0.027, crease: 0.90, ao: 0.96 }, // upper calf
        { pos: new THREE.Vector3( 0.050, 0.102,  0.125), rx: 0.023, ry: 0.024, crease: 0.80, ao: 0.93 }, // lower shin
        { pos: new THREE.Vector3( 0.049, 0.070,  0.123), rx: 0.021, ry: 0.022, crease: 0.50, ao: 0.88 }, // ankle hem
      ],
    },
  ];

  for (const leg of legSpecs) {
    const curve = new THREE.CatmullRomCurve3(leg.nodes.map((n) => n.pos), false, 'centripetal', 0.4);
    const segs = 24;
    const rings: AnatomicalLoftRing[] = [];
    let arc = 0;
    let prevP = curve.getPoint(0);

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const p = curve.getPoint(t);
      if (i > 0) arc += p.distanceTo(prevP);
      prevP = p;
      const tan = curve.getTangent(t).normalize();
      // Right axis stays horizontal (+X), front/top crease axis is orthogonal to tan & right!
      const right = new THREE.Vector3(1, 0, 0);
      right.addScaledVector(tan, -right.dot(tan)).normalize();
      const creaseDir = new THREE.Vector3().crossVectors(tan, right).normalize(); // points UP on thigh & FORWARD on shin!

      const fIdx = t * (leg.nodes.length - 1);
      const i0 = Math.min(Math.floor(fIdx), leg.nodes.length - 2);
      const frac = fIdx - i0;
      const a = leg.nodes[i0], b = leg.nodes[i0 + 1];
      const rx = a.rx + (b.rx - a.rx) * frac;
      const ry = a.ry + (b.ry - a.ry) * frac;
      const crease = a.crease + (b.crease - a.crease) * frac;
      const ao = a.ao + (b.ao - a.ao) * frac;

      rings.push({
        center: p,
        right,
        fwd: creaseDir,
        rx,
        rz: ry,
        v: arc * 15.5,
        ao,
        shape: (theta) => {
          const ct = Math.cos(theta);
          const st = Math.sin(theta);
          // Crisp pressed tailor's trouser crease along top of thigh & front of shin (st > 0)
          const frontPeak = st > 0 ? Math.pow(st, 6.0) * 0.105 * crease : 0;
          // Gentle inner-thigh AO shadow where legs sit near each other
          const innerMask = Math.max(0, -leg.side * ct);
          const lapShade = 1.0 - 0.14 * innerMask * Math.max(0, 1.0 - t * 1.8);
          return {
            sx: ct * (1.0 - frontPeak * 0.25),
            sz: st * (1.0 + frontPeak),
            aoMul: lapShade * (0.90 + 0.10 * Math.max(0, st * 0.5 + 0.5)),
          };
        },
      });
    }

    const legMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(rings, 24, 3.0, true, true)), mats.tweedLoftMat);
    legMesh.castShadow = castShadow;
    legMesh.receiveShadow = true;
    group.add(legMesh);

    // Crisp folded turn-up trouser cuff band at the ankle (real flat turned wool cuff, NOT a rubber donut!)
    const endPos = leg.nodes[leg.nodes.length - 1].pos;
    const cuffRings: AnatomicalLoftRing[] = [
      { center: new THREE.Vector3(endPos.x, endPos.y - 0.004, endPos.z), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0225, rz: 0.0235, v: 0.0, ao: 0.82 },
      { center: new THREE.Vector3(endPos.x, endPos.y - 0.001, endPos.z), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0242, rz: 0.0252, v: 0.15, ao: 0.94 },
      { center: new THREE.Vector3(endPos.x, endPos.y + 0.011, endPos.z), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0244, rz: 0.0254, v: 0.65, ao: 0.96 },
      { center: new THREE.Vector3(endPos.x, endPos.y + 0.014, endPos.z), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0218, rz: 0.0228, v: 0.80, ao: 0.84 },
    ];
    const cuffMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(cuffRings, 20, 2.8, false, false)), mats.tweedLoftMat);
    cuffMesh.castShadow = castShadow;
    cuffMesh.receiveShadow = true;
    group.add(cuffMesh);
  }

  return group;
}

/**
 * Adds handcrafted cobbled leather ankle boots (welted sole, stacked heel, stitched toe cap,
 * tongue, laces & gleaming tiny brass eyelets) — plus optional folded cuff ring for the engineer.
 */
export function addGrandfatherBootsAndBelt(
  g: THREE.Group,
  mats: GrandfatherFabricMaterials,
  _matBrass: THREE.Material,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  castShadow: boolean,
  customAnkles?: ReadonlyArray<{ x: number; y: number; z: number; yaw: number }>,
  includeTorusCuff = true
): void {
  const cuffGeo = includeTorusCuff ? track(new THREE.TorusGeometry(0.0195, 0.0042, 8, 18)) : null;
  if (cuffGeo) cuffGeo.rotateX(Math.PI * 0.5);

  const ankleSpecs = customAnkles ?? [
    { x: -0.052, y: 0.072, z: 0.136, yaw: -0.05 },
    { x:  0.048, y: 0.070, z: 0.122, yaw:  0.06 },
  ];

  // Shared boot sub-geometries (crisp silhouette, zero melted Play-Doh!)
  const collarGeo = track(new THREE.CylinderGeometry(0.0175, 0.0195, 0.032, 14));
  const vampGeo = track(new THREE.SphereGeometry(0.0185, 16, 12));
  vampGeo.scale(1.06, 0.82, 1.55);
  const toeCapGeo = track(new THREE.SphereGeometry(0.0155, 14, 10));
  toeCapGeo.scale(1.05, 0.72, 1.08);
  const soleGeo = track(new THREE.CapsuleGeometry(0.0185, 0.034, 6, 12));
  soleGeo.rotateX(Math.PI * 0.5);
  soleGeo.scale(1.08, 0.34, 1.0);
  const heelGeo = track(new THREE.CylinderGeometry(0.0165, 0.0175, 0.013, 12));
  const laceGeo = track(new THREE.CylinderGeometry(0.0014, 0.0014, 0.016, 6));
  laceGeo.rotateZ(Math.PI * 0.5);

  for (const a of ankleSpecs) {
    const footGrp = new THREE.Group();
    footGrp.position.set(a.x, a.y, a.z);
    footGrp.rotation.y = a.yaw;

    // Folded tweed trouser turn-up cuff right above the boot collar (when not built into tailored trousers)
    if (cuffGeo) {
      const cuff = new THREE.Mesh(cuffGeo, mats.tweedPlainMat);
      cuff.position.set(0, 0.002, 0);
      cuff.castShadow = castShadow;
      footGrp.add(cuff);
    }

    // Boot ankle shaft
    const shaft = new THREE.Mesh(collarGeo, mats.leatherMat);
    shaft.position.set(0, -0.016, 0.001);
    shaft.castShadow = castShadow;
    footGrp.add(shaft);

    // Burnished leather vamp & stitched rounded toe cap
    const vamp = new THREE.Mesh(vampGeo, mats.leatherMat);
    vamp.position.set(0, -0.025, 0.016);
    vamp.castShadow = castShadow;
    footGrp.add(vamp);

    const toeCap = new THREE.Mesh(toeCapGeo, mats.leatherMat);
    toeCap.position.set(0, -0.027, 0.031);
    footGrp.add(toeCap);

    // Thick dark welted leather sole + distinct stacked heel block
    const sole = new THREE.Mesh(soleGeo, mats.soleMat);
    sole.position.set(0, -0.036, 0.016);
    sole.castShadow = castShadow;
    footGrp.add(sole);

    const heel = new THREE.Mesh(heelGeo, mats.soleMat);
    heel.position.set(0, -0.037, -0.004);
    footGrp.add(heel);

    // 3 crisp boot laces across the instep + gleaming tiny brass eyelets!
    const eyeletGeo = track(new THREE.SphereGeometry(0.0014, 6, 5));
    for (let l = 0; l < 3; l++) {
      const ly = -0.009 - l * 0.0055;
      const lz = 0.016 + l * 0.0045;
      const lace = new THREE.Mesh(laceGeo, mats.soleMat);
      lace.position.set(0, ly, lz);
      lace.rotation.x = 0.25;
      footGrp.add(lace);
      for (const ex of [-0.0085, 0.0085]) {
        const eye = new THREE.Mesh(eyeletGeo, _matBrass);
        eye.position.set(ex, ly, lz - 0.0005);
        footGrp.add(eye);
      }
    }

    g.add(footGrp);
  }
}
