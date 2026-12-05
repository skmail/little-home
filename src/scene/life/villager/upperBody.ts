import * as THREE from 'three';
import type { GrandfatherFabricMaterials } from './cloth';
import { type AnatomicalLoftRing, SEATED_TORSO_SPECS, buildAnatomicalLoftGeo, buildHumanoidCardiganTorsoGeo, evalTorsoContour, sampleTorsoFrontFrame } from './torso';
import { type LimbNode, buildFlatRibbonGeo, buildHumanoidSleeveGeo } from './sleeve';
import { buildArticulatedHumanoidHand } from './hands';

/**
 * Builds a plush, softly pleated 3D knitted winter scarf loft from an explicit array of frames.
 * Uses an 18-point rounded thick-wool cross-section with soft longitudinal fabric pleats & valley AO
 * (ZERO flat cardboard bookmark look, ZERO cylindrical sausage tubes, auto outward-facing normals!).
 */
function buildPleatedScarfLoftGeo(
  frames: ReadonlyArray<{
    pos: THREE.Vector3;
    out: THREE.Vector3;
    right: THREE.Vector3;
    hw: number;
    ht: number;
    v: number;
    pleatAmp?: number;
    ao?: number;
  }>
): THREE.BufferGeometry {
  const nCols = 18;
  const cols = nCols + 1;
  const nRows = frames.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < nRows; r++) {
    const f = frames[r];
    const pleatAmp = f.pleatAmp ?? 0.34;
    const baseAo = f.ao ?? 1.0;
    for (let c = 0; c <= nCols; c++) {
      const frac = c / nCols;
      const theta = frac * Math.PI * 2;
      const ct = Math.cos(theta); // -1..+1 across width
      const st = Math.sin(theta); // -1..+1 across thickness (+1 = outer visible face)
      // Plush rounded wool-band cross-section (soft rounded edges, never razor flat!)
      const px = Math.sign(ct) * Math.pow(Math.abs(ct), 0.78);
      const basePy = Math.sign(st) * Math.pow(Math.abs(st), 0.68);
      // Soft longitudinal knit fabric pleats (3 gentle ripples across scarf width)
      const pleatWave = Math.sin(px * Math.PI * 2.5 + r * 0.14) * pleatAmp * (1.0 - px * px * 0.65);
      const py = basePy + pleatWave * (st >= 0 ? 1.0 : 0.45);

      positions.push(
        f.pos.x + f.right.x * (px * f.hw) + f.out.x * (py * f.ht),
        f.pos.y + f.right.y * (px * f.hw) + f.out.y * (py * f.ht),
        f.pos.z + f.right.z * (px * f.hw) + f.out.z * (py * f.ht)
      );
      // Map U continuously across width [0..1] on front & back so rib knit aligns straight along scarf
      uvs.push(0.5 + 0.5 * px, f.v);
      // Subtle AO shading inside the knit pleat valleys & tucked underside
      const foldShade = 0.90 + 0.12 * (pleatWave / Math.max(0.08, pleatAmp)) + 0.08 * Math.max(0, st);
      const k = Math.max(0.62, Math.min(1.06, baseAo * foldShade));
      colors.push(k, k, k);
    }
  }

  // Auto-detect outward normal winding!
  let flip = false;
  if (nRows >= 2) {
    const r0 = Math.min(Math.floor(nRows / 2), nRows - 2);
    const i0 = (r0 * cols) * 3;
    const i1 = (r0 * cols + 1) * 3;
    const i2 = ((r0 + 1) * cols) * 3;
    const p0 = new THREE.Vector3(positions[i0], positions[i0 + 1], positions[i0 + 2]);
    const eC = new THREE.Vector3(positions[i1] - p0.x, positions[i1 + 1] - p0.y, positions[i1 + 2] - p0.z);
    const eR = new THREE.Vector3(positions[i2] - p0.x, positions[i2 + 1] - p0.y, positions[i2 + 2] - p0.z);
    const nrm = new THREE.Vector3().crossVectors(eR, eC);
    const rad = p0.clone().sub(frames[r0].pos);
    if (nrm.dot(rad) < 0) flip = true;
  }

  for (let r = 0; r < nRows - 1; r++) {
    for (let c = 0; c < nCols; c++) {
      const a = r * cols + c;
      const b = r * cols + c + 1;
      const d = (r + 1) * cols + c;
      const e = (r + 1) * cols + c + 1;
      if (!flip) indices.push(a, d, b, b, d, e);
      else indices.push(a, b, d, b, e, d);
    }
  }

  // Watertight end caps
  const sIdx = positions.length / 3;
  positions.push(frames[0].pos.x, frames[0].pos.y, frames[0].pos.z);
  uvs.push(0.5, frames[0].v);
  const k0 = frames[0].ao ?? 0.9;
  colors.push(k0, k0, k0);
  for (let c = 0; c < nCols; c++) {
    if (!flip) indices.push(sIdx, c, c + 1);
    else indices.push(sIdx, c + 1, c);
  }

  const eIdx = positions.length / 3;
  const last = frames[nRows - 1];
  positions.push(last.pos.x, last.pos.y, last.pos.z);
  uvs.push(0.5, last.v);
  const kl = last.ao ?? 0.9;
  colors.push(kl, kl, kl);
  const base = (nRows - 1) * cols;
  for (let c = 0; c < nCols; c++) {
    if (!flip) indices.push(eIdx, base + c + 1, base + c);
    else indices.push(eIdx, base + c, base + c + 1);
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
 * Builds the seated grandfather's complete proper-humanoid upper body, set-in anatomical sleeves,
 * tailored shirt collar & cardigan details, plush 3D softly pleated & wrapped winter scarf,
 * articulated polygonal hands, and briarwood smoking pipe (returning pipeEmber for smoke!).
 */
export function addSeatedGrandfatherUpperBodyAndScarf(
  g: THREE.Group,
  mats: GrandfatherFabricMaterials,
  matPipe: THREE.Material,
  matPipeEmber: THREE.MeshStandardMaterial,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.Mesh {
  const upperGrp = new THREE.Group();
  upperGrp.name = 'villagerHumanoidUpperBody';
  g.add(upperGrp);

  // 1. Real Anatomical Neck (eliminates any floating-head gap from every camera angle!)
  const neckRings: AnatomicalLoftRing[] = [
    { center: new THREE.Vector3(0, 0.388, -0.039), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0245, rz: 0.0235, v: 0.0, ao: 0.78 },
    { center: new THREE.Vector3(0, 0.408, -0.037), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0220, rz: 0.0215, v: 0.5, ao: 0.88 },
    { center: new THREE.Vector3(0, 0.432, -0.036), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: 0.0215, rz: 0.0210, v: 1.0, ao: 0.86 },
  ];
  const neckMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(neckRings, 18, 1.0, false, false)), mats.skinMat);
  neckMesh.castShadow = true;
  neckMesh.receiveShadow = true;
  upperGrp.add(neckMesh);

  // 2. Proper Adult-Male Lofted Cable-Knit Cardigan Torso (broad shoulders, pectoral chest, waist taper!)
  const torsoMesh = new THREE.Mesh(track(buildHumanoidCardiganTorsoGeo()), mats.cardiganLoftMat);
  torsoMesh.name = 'villagerTorso';
  torsoMesh.castShadow = true;
  torsoMesh.receiveShadow = true;
  upperGrp.add(torsoMesh);

  // 3. Crisp Ribbed Knit Waistband Hem circling the entire bottom of the cardigan cleanly
  const hemBase = SEATED_TORSO_SPECS[1];
  const waistHemRings: AnatomicalLoftRing[] = [
    { center: new THREE.Vector3(0, 0.194, hemBase.cz + 0.001), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: hemBase.rx * 0.99, rz: hemBase.rz * 0.99, v: 0.0, ao: 0.84, shape: (th) => evalTorsoContour(hemBase, th) },
    { center: new THREE.Vector3(0, 0.200, hemBase.cz),         right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: hemBase.rx * 1.025, rz: hemBase.rz * 1.025, v: 0.35, ao: 0.96, shape: (th) => evalTorsoContour(hemBase, th) },
    { center: new THREE.Vector3(0, 0.212, hemBase.cz - 0.001), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: hemBase.rx * 1.020, rz: hemBase.rz * 1.020, v: 0.85, ao: 0.96, shape: (th) => evalTorsoContour(hemBase, th) },
    { center: new THREE.Vector3(0, 0.215, hemBase.cz - 0.002), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1), rx: hemBase.rx * 0.985, rz: hemBase.rz * 0.985, v: 1.0, ao: 0.86, shape: (th) => evalTorsoContour(hemBase, th) },
  ];
  const waistHemMesh = new THREE.Mesh(track(buildAnatomicalLoftGeo(waistHemRings, 32, 6.0, false, false)), mats.cardiganTrimMat);
  waistHemMesh.castShadow = true;
  waistHemMesh.receiveShadow = true;
  upperGrp.add(waistHemMesh);

  // 4. Crisp Cream Button-Down Dress Shirt Inset + Turned-Down Shirt Collar Points!
  const shirtFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number }> = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const y = 0.402 - t * 0.096; // 0.402 down cleanly past V-neck apex 0.306
    const vFrac = 1.0 - t;
    const fr = sampleTorsoFrontFrame(0, y, true);
    shirtFrames.push({
      pos: new THREE.Vector3(0, y, fr.z + 0.0012),
      out: fr.out,
      right: fr.right,
      hw: 0.004 + vFrac * 0.024,
      ht: 0.0022,
      v: t,
    });
  }
  const shirtInset = new THREE.Mesh(track(buildFlatRibbonGeo(shirtFrames)), mats.shirtMat);
  upperGrp.add(shirtInset);

  // Crisp left & right turned-down dress shirt collar points peeking cleanly above the V-neck
  for (const sx of [-1, 1]) {
    const colFrames = [
      { pos: new THREE.Vector3(sx * 0.025, 0.404, -0.024), out: new THREE.Vector3(sx * 0.55, 0.15, 0.82).normalize(), right: new THREE.Vector3(-sx * 0.3, 0.92, 0.25).normalize(), hw: 0.0065, ht: 0.0018, v: 0 },
      { pos: new THREE.Vector3(sx * 0.021, 0.394, -0.006), out: new THREE.Vector3(sx * 0.35, 0.05, 0.93).normalize(), right: new THREE.Vector3(-sx * 0.15, 0.98, 0.10).normalize(), hw: 0.0070, ht: 0.0018, v: 0.5 },
      { pos: new THREE.Vector3(sx * 0.011, 0.382,  0.006), out: new THREE.Vector3(sx * 0.15, 0.00, 0.99).normalize(), right: new THREE.Vector3(0, 1, 0), hw: 0.0042, ht: 0.0015, v: 1.0 },
    ];
    upperGrp.add(new THREE.Mesh(track(buildFlatRibbonGeo(colFrames)), mats.shirtMat));
  }

  // 5. Tailored Ribbed V-Neck Cardigan Placket (conforms analytically 1:1 to lofted torso!)
  for (const sx of [-1, 1]) {
    const frames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number }> = [];
    const steps = 18;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = 0.394 - t * 0.194; // 0.394 down to 0.200
      const vFrac = Math.max(0, Math.min(1, (y - 0.308) / (0.394 - 0.308)));
      const x = sx * (0.0058 + Math.pow(vFrac, 1.45) * 0.0225);
      const fr = sampleTorsoFrontFrame(x, y, true);
      frames.push({
        pos: new THREE.Vector3(x, y, fr.z + 0.0018),
        out: fr.out,
        right: fr.right,
        hw: 0.0062,
        ht: 0.0024,
        v: t * 3.5,
      });
    }
    const pMesh = new THREE.Mesh(track(buildFlatRibbonGeo(frames)), mats.cardiganTrimMat);
    pMesh.castShadow = true;
    upperGrp.add(pMesh);
  }

  // 5 Carved dark horn buttons with crisp crossed cream thread stitches seated flush on center placket!
  const btnGeo = track(new THREE.CylinderGeometry(0.0048, 0.0051, 0.0026, 14));
  btnGeo.rotateX(Math.PI * 0.5);
  const stitchGeo = track(new THREE.BoxGeometry(0.0042, 0.0009, 0.0008));
  for (const by of [0.306, 0.282, 0.258, 0.234, 0.210]) {
    const fr = sampleTorsoFrontFrame(0, by, true);
    const btn = new THREE.Mesh(btnGeo, mats.buttonMat);
    btn.position.set(0.0004, by, fr.z + 0.0045);
    upperGrp.add(btn);
    for (const rotZ of [0.75, -0.75]) {
      const st = new THREE.Mesh(stitchGeo, mats.shirtMat);
      st.position.set(0.0004, by, fr.z + 0.0060);
      st.rotation.z = rotZ;
      upperGrp.add(st);
    }
  }

  // 6. 2 Curved Knitted Hip Patch Pockets conformed seamlessly to lower cardigan front!
  for (const sx of [-1, 1]) {
    const frames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number }> = [];
    const cx = sx * 0.047;
    const steps = 8;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = 0.258 - t * 0.032;
      const fr = sampleTorsoFrontFrame(cx, y, false);
      frames.push({
        pos: new THREE.Vector3(cx, y, fr.z + 0.0022),
        out: fr.out,
        right: fr.right,
        hw: 0.0155 * (t > 0.8 ? 0.88 : 1.0),
        ht: 0.0026,
        v: t * 1.2,
      });
    }
    const pkt = new THREE.Mesh(track(buildFlatRibbonGeo(frames)), mats.cardiganPlainMat);
    pkt.castShadow = true;
    upperGrp.add(pkt);

    // Ribbed top pocket welt trim
    const frTop = sampleTorsoFrontFrame(cx, 0.259, false);
    const rimGeo = track(buildFlatRibbonGeo([
      { pos: new THREE.Vector3(cx, 0.261, frTop.z + 0.0028), out: frTop.out, right: frTop.right, hw: 0.0162, ht: 0.0028, v: 0 },
      { pos: new THREE.Vector3(cx, 0.256, frTop.z + 0.0028), out: frTop.out, right: frTop.right, hw: 0.0162, ht: 0.0028, v: 1 },
    ]));
    upperGrp.add(new THREE.Mesh(rimGeo, mats.cardiganTrimMat));
  }

  // 7. Proper Set-In Humanoid Sleeves (Smooth Natural Adult-Male Deltoid Slope — ZERO Puffed Shoulder Pads!)
  const suedeMat = track(new THREE.MeshStandardMaterial({ color: 0x5c3c24, roughness: 0.92, metalness: 0.0 }));

  const leftArmNodes: LimbNode[] = [
    { pos: new THREE.Vector3(-0.056, 0.354, -0.040), rx: 0.0220, ry: 0.0225, fold: 0.00, ao: 0.88 }, // tucked smoothly inside torso shoulder
    { pos: new THREE.Vector3(-0.080, 0.354, -0.039), rx: 0.0255, ry: 0.0255, fold: 0.00, ao: 0.99 }, // C1 tangent-continuous rounded deltoid!
    { pos: new THREE.Vector3(-0.096, 0.320, -0.028), rx: 0.0240, ry: 0.0245, fold: 0.01, ao: 0.99 }, // mid upper arm (bicep/tricep)
    { pos: new THREE.Vector3(-0.108, 0.290, -0.016), rx: 0.0225, ry: 0.0230, fold: 0.035, ao: 0.96 }, // structured bent elbow
    { pos: new THREE.Vector3(-0.110, 0.287,  0.016), rx: 0.0215, ry: 0.0220, fold: 0.015, ao: 0.98 }, // upper forearm (brachioradialis)
    { pos: new THREE.Vector3(-0.110, 0.284,  0.046), rx: 0.0172, ry: 0.0168, fold: 0.00, ao: 0.97 }, // tapered mid forearm
    { pos: new THREE.Vector3(-0.110, 0.283,  0.068), rx: 0.0138, ry: 0.0132, fold: 0.00, ao: 0.90 }, // slim oval wrist cleanly inside cuff
  ];
  const lSleeve = buildHumanoidSleeveGeo(leftArmNodes, -1);
  const lSleeveMesh = new THREE.Mesh(track(lSleeve.sleeveGeo), mats.cardiganLoftMat);
  lSleeveMesh.name = 'villagerLeftSleeve';
  lSleeveMesh.castShadow = true;
  lSleeveMesh.receiveShadow = true;
  upperGrp.add(lSleeveMesh);
  upperGrp.add(new THREE.Mesh(track(lSleeve.elbowPatchGeo), suedeMat));

  const rightArmNodes: LimbNode[] = [
    { pos: new THREE.Vector3( 0.056, 0.354, -0.040), rx: 0.0220, ry: 0.0225, fold: 0.00, ao: 0.88 }, // tucked smoothly inside torso shoulder
    { pos: new THREE.Vector3( 0.080, 0.354, -0.039), rx: 0.0255, ry: 0.0255, fold: 0.00, ao: 0.99 }, // C1 tangent-continuous rounded deltoid!
    { pos: new THREE.Vector3( 0.096, 0.320, -0.028), rx: 0.0240, ry: 0.0245, fold: 0.01, ao: 0.99 }, // mid upper arm
    { pos: new THREE.Vector3( 0.104, 0.290, -0.014), rx: 0.0225, ry: 0.0230, fold: 0.04, ao: 0.96 }, // structured elbow near armrest
    { pos: new THREE.Vector3( 0.091, 0.301,  0.017), rx: 0.0215, ry: 0.0220, fold: 0.02, ao: 0.98 }, // proximal forearm curving up
    { pos: new THREE.Vector3( 0.075, 0.318,  0.046), rx: 0.0172, ry: 0.0168, fold: 0.00, ao: 0.97 }, // mid forearm
    { pos: new THREE.Vector3( 0.062, 0.334,  0.068), rx: 0.0138, ry: 0.0132, fold: 0.00, ao: 0.90 }, // slim oval wrist cleanly inside cuff
  ];
  const rSleeve = buildHumanoidSleeveGeo(rightArmNodes, 1);
  const rSleeveMesh = new THREE.Mesh(track(rSleeve.sleeveGeo), mats.cardiganLoftMat);
  rSleeveMesh.name = 'villagerRightSleeve';
  rSleeveMesh.castShadow = true;
  rSleeveMesh.receiveShadow = true;
  upperGrp.add(rSleeveMesh);
  upperGrp.add(new THREE.Mesh(track(rSleeve.elbowPatchGeo), suedeMat));

  // Crisp Fitted Tapered Ribbed Knit Wrist Cuffs aligned 100% collinearly with sleeve wrist tangent!
  const cuffLathePts = [
    new THREE.Vector2(0.0138, -0.010),
    new THREE.Vector2(0.0168, -0.008),
    new THREE.Vector2(0.0166,  0.008),
    new THREE.Vector2(0.0136,  0.010),
  ];
  const sleekCuffGeo = track(new THREE.LatheGeometry(cuffLathePts, 18));

  const lCuff = new THREE.Mesh(sleekCuffGeo, mats.cardiganTrimMat);
  lCuff.position.set(-0.110, 0.283, 0.066);
  lCuff.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), lSleeve.endDir);
  lCuff.castShadow = true;
  upperGrp.add(lCuff);

  const rCuff = new THREE.Mesh(sleekCuffGeo, mats.cardiganTrimMat);
  rCuff.position.set(0.062, 0.334, 0.066);
  rCuff.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), rSleeve.endDir);
  rCuff.castShadow = true;
  upperGrp.add(rCuff);

  // 8. Proper 3D Softly Pleated & Wrapped Hand-Knitted Winter Scarf (ZERO flat bookmark, ZERO shoulder clipping!)
  const scW = 128, scH = 512;
  const scCan = document.createElement('canvas'); scCan.width = scW; scCan.height = scH;
  const scCtx = scCan.getContext('2d')!;
  scCtx.fillStyle = '#8b2921';
  scCtx.fillRect(0, 0, scW, scH);
  // Rich chunky fisherman's rib knit wales running lengthwise along the scarf
  for (let x = 0; x < scW; x += 8) {
    scCtx.fillStyle = 'rgba(30, 7, 5, 0.30)';
    scCtx.fillRect(x, 0, 2.6, scH);
    scCtx.fillStyle = 'rgba(224, 102, 86, 0.16)';
    scCtx.fillRect(x + 3, 0, 2.2, scH);
  }
  for (let y = 0; y < scH; y += 5) {
    scCtx.fillStyle = 'rgba(24, 6, 4, 0.13)';
    scCtx.fillRect(0, y, scW, 1.4);
  }
  // Crisp woven golden-ochre heritage stripe bands near the fringed ends (canvas bottom y = 0.80..0.93 -> UV v = 0.07..0.20)
  scCtx.fillStyle = '#cc953d';
  scCtx.fillRect(0, scH * 0.80, scW, scH * 0.050);
  scCtx.fillRect(0, scH * 0.875, scW, scH * 0.032);
  // Subtle dark knit ribs over the gold stripes so they look woven in, not pasted!
  scCtx.fillStyle = 'rgba(42, 18, 8, 0.24)';
  for (let x = 0; x < scW; x += 8) {
    scCtx.fillRect(x, scH * 0.80, 2.2, scH * 0.115);
  }
  const scarfTex = track(new THREE.CanvasTexture(scCan));
  scarfTex.colorSpace = THREE.SRGBColorSpace;
  scarfTex.anisotropy = 4;
  const scarfPleatedMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: scarfTex,
    bumpMap: mats.scarfMat.bumpMap,
    bumpScale: 0.0095,
    roughness: 0.91,
    metalness: 0.01,
  }));

  // 8a. Cozy Full 360-degree + Front Crossover Neck Wrap sitting cleanly ON TOP of trapezius & shoulders!
  // Parametric path wrapping behind neck -> right side -> crossing snugly across front throat -> tucking left!
  const wrapFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number; pleatAmp: number; ao: number }> = [];
  const wrapSteps = 36;
  for (let i = 0; i <= wrapSteps; i++) {
    const t = i / wrapSteps;
    // Angle sweeps 410 deg: from left-front (-110 deg) -> back (270/-90 deg) -> right (0 deg) -> front crossover (+90 -> +155 deg)
    const ang = (-0.78 + t * 2.18) * Math.PI;
    const ca = Math.cos(ang), sa = Math.sin(ang); // +sa = front (+Z), -sa = back (-Z), +ca = right (+X)
    const isFrontOverlay = Math.max(0, (t - 0.65) / 0.35);
    const rx = 0.044 + isFrontOverlay * 0.004;
    const rz = 0.039 + isFrontOverlay * 0.010;
    const px = ca * rx;
    const pz = -0.036 + sa * rz;
    // Sits cleanly ABOVE trapezius/collar (y = 0.402..0.410 behind/sides, dipping softly to 0.391 under beard in front!)
    const py = 0.407 - Math.max(0, sa) * 0.014 - isFrontOverlay * 0.006;
    const out = new THREE.Vector3(ca, 0.24, sa).normalize();
    const tan = new THREE.Vector3(-sa * rx, -Math.max(0, ca) * 0.005, ca * rz).normalize();
    const right = new THREE.Vector3().crossVectors(tan, out).normalize();
    wrapFrames.push({
      pos: new THREE.Vector3(px, py, pz),
      out,
      right,
      hw: 0.0155 + isFrontOverlay * 0.0020, // plush 3.2cm tall cozy knit neck fold!
      ht: 0.0072 + isFrontOverlay * 0.0014, // genuinely thick plush winter wool, never paper!
      v: 0.36 + t * 0.42, // rich solid burgundy rib section around the neck
      pleatAmp: 0.32,
      ao: 0.90 + 0.10 * Math.max(0, sa * 0.5 + 0.5),
    });
  }
  const wrapMesh = new THREE.Mesh(track(buildPleatedScarfLoftGeo(wrapFrames)), scarfPleatedMat);
  wrapMesh.name = 'villagerScarfWrap';
  wrapMesh.castShadow = true;
  wrapMesh.receiveShadow = true;
  upperGrp.add(wrapMesh);

  // 8b. Long Softly Pleated & Billowing Left Front Scarf Drape emerging naturally from under the crossover fold!
  const leftTailFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number; pleatAmp: number; ao: number }> = [];
  const lTailSteps = 26;
  for (let i = 0; i <= lTailSteps; i++) {
    const t = i / lTailSteps;
    const y = 0.390 - t * 0.152; // 0.390 tucked into left throat wrap -> drapes softly to 0.238!
    // Organic gentle cloth S-curve draping over left pectoral & lower cardigan without crossing buttons
    const x = -0.030 - Math.sin(t * Math.PI * 0.92) * 0.009 + Math.sin(t * Math.PI * 2.0) * 0.0025;
    const fr = sampleTorsoFrontFrame(x, y, false);
    const tuck = Math.max(0, 1.0 - t / 0.14);
    // Natural gravity drape billow over chest contour (ZERO flat pasted look, ZERO cardigan clipping!)
    const lift = 0.0082 + Math.sin(t * Math.PI) * 0.0042 - tuck * 0.0032;
    // Slight natural cloth twist across the drape so it catches warm directional light organically!
    const twist = Math.sin(t * Math.PI * 1.35) * 0.14;
    const right = fr.right.clone().addScaledVector(fr.out, twist).normalize();
    const out = fr.out.clone().addScaledVector(fr.right, -twist * 0.5).normalize();
    leftTailFrames.push({
      pos: new THREE.Vector3(x, y, fr.z + lift),
      out,
      right,
      hw: (0.0155 + t * 0.0052) * (1.0 - tuck * 0.18), // flares softly from 3.1cm to 4.1cm wide!
      ht: 0.0056 - t * 0.0008 + tuck * 0.0014,
      v: 1.0 - t, // flipY CanvasTexture: v=1 top -> v=0 bottom so gold stripes sit right above the fringe!
      pleatAmp: 0.38,
      ao: 0.92 + 0.08 * (1.0 - tuck),
    });
  }
  const leftTailMesh = new THREE.Mesh(track(buildPleatedScarfLoftGeo(leftTailFrames)), scarfPleatedMat);
  leftTailMesh.name = 'villagerScarfLeftTail';
  leftTailMesh.castShadow = true;
  leftTailMesh.receiveShadow = true;
  upperGrp.add(leftTailMesh);

  // 8c. Natural Asymmetrical Scarf End Draped Casually Over His Right Shoulder (NO stiff suspender symmetry, clean pipe silhouette!)
  const shoulderTailFrames: Array<{ pos: THREE.Vector3; out: THREE.Vector3; right: THREE.Vector3; hw: number; ht: number; v: number; pleatAmp: number; ao: number }> = [];
  const sTailSteps = 16;
  for (let i = 0; i <= sTailSteps; i++) {
    const t = i / sTailSteps;
    // Curves smoothly from right side of neck wrap (0.036, 0.402, -0.018) UP over the right trapezius -> down upper back!
    const px = 0.036 + Math.sin(t * Math.PI * 0.72) * 0.020;
    const py = 0.404 + Math.sin(t * Math.PI * 0.55) * 0.006 - Math.pow(t, 1.8) * 0.068;
    const pz = -0.018 - t * 0.072;
    const out = new THREE.Vector3(0.32, 0.85 * (1.0 - t) - 0.15 * t, -0.45 - t * 0.55).normalize();
    const right = new THREE.Vector3(0.92, -0.18, 0.22).normalize();
    const tuck = Math.max(0, 1.0 - t / 0.18);
    shoulderTailFrames.push({
      pos: new THREE.Vector3(px, py, pz),
      out,
      right,
      hw: (0.0150 + t * 0.0038) * (1.0 - tuck * 0.16),
      ht: 0.0056 - t * 0.0006,
      v: 0.50 - t * 0.50,
      pleatAmp: 0.34,
      ao: 0.86 + 0.10 * (1.0 - t),
    });
  }
  const shoulderTailMesh = new THREE.Mesh(track(buildPleatedScarfLoftGeo(shoulderTailFrames)), scarfPleatedMat);
  shoulderTailMesh.name = 'villagerScarfShoulderTail';
  shoulderTailMesh.castShadow = true;
  shoulderTailMesh.receiveShadow = true;
  upperGrp.add(shoulderTailMesh);

  // Softly splayed twisted yarn fringe tassels hanging cleanly along BOTH draped scarf ends!
  const fringeGeo = track(new THREE.CylinderGeometry(0.0012, 0.0008, 0.016, 5));
  const addFringe = (endF: typeof leftTailFrames[number], count: number) => {
    for (let f = 0; f < count; f++) {
      const u = (f / (count - 1)) * 2 - 1;
      const tas = new THREE.Mesh(fringeGeo, f % 2 === 0 ? mats.scarfStripeMat : mats.scarfMat);
      const waveOut = Math.sin(u * Math.PI * 2.5) * 0.0016;
      tas.position.set(
        endF.pos.x + endF.right.x * (u * endF.hw * 0.86) + endF.out.x * waveOut,
        endF.pos.y - 0.009,
        endF.pos.z + endF.right.z * (u * endF.hw * 0.86) + endF.out.z * waveOut
      );
      tas.rotation.set(0.06, 0, u * 0.11);
      upperGrp.add(tas);
    }
  };
  addFringe(leftTailFrames[leftTailFrames.length - 1], 9);
  addFringe(shoulderTailFrames[shoulderTailFrames.length - 1], 7);

  // 9. Proper Articulated Polygonal Humanoid Hands!
  // 9a. Left hand resting naturally on the curved wooden Windsor armrest with articulated fingers draping forward!
  const lHand = buildArticulatedHumanoidHand('armrest', mats.handSkinMat, track);
  lHand.position.set(-0.110, 0.283, 0.072);
  lHand.rotation.set(0.06, 0.05, -0.04);
  upperGrp.add(lHand);

  // 9b. Right hand emerging smoothly from right cuff & gripping the carved briarwood pipe cleanly!
  const rHand = buildArticulatedHumanoidHand('pipe', mats.handSkinMat, track);
  rHand.position.set(0.060, 0.335, 0.072);
  rHand.rotation.set(-0.22, -0.34, 0.10);
  upperGrp.add(rHand);

  // 10. Well-Proportioned Carved Briarwood Smoking Pipe Parented Directly Inside the Articulated Right Hand's Cradle!
  // Passes dead-center through the curled fingers at (-0.005, 0.002, 0.030) and directly under the thumb!
  const pipeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.006,  0.005, 0.012), // bit end curving gently toward mouth
    new THREE.Vector3(-0.005,  0.002, 0.030), // shank seated dead-center inside curled fingers & thumb!
    new THREE.Vector3(-0.002, -0.004, 0.049), // graceful bent-billiard drop
    new THREE.Vector3( 0.002,  0.001, 0.060), // bowl heel turn-up
  ]);
  const pipeStem = new THREE.Mesh(track(new THREE.TubeGeometry(pipeCurve, 12, 0.0028, 7, false)), matPipe);
  pipeStem.castShadow = true;
  rHand.add(pipeStem);

  const bowlProfile = [
    new THREE.Vector2(0.001,  -0.0095),
    new THREE.Vector2(0.0068, -0.0085),
    new THREE.Vector2(0.0092, -0.0015),
    new THREE.Vector2(0.0088,  0.0098),
    new THREE.Vector2(0.0064,  0.0098),
    new THREE.Vector2(0.0062,  0.0055),
    new THREE.Vector2(0.001,   0.0055),
  ];
  const pipeBowl = new THREE.Mesh(track(new THREE.LatheGeometry(bowlProfile, 14)), matPipe);
  pipeBowl.position.set(0.003, 0.010, 0.062);
  pipeBowl.rotation.set(0.24, 0.25, -0.10);
  pipeBowl.castShadow = true;
  rHand.add(pipeBowl);

  const emberGeo = track(new THREE.CircleGeometry(0.0059, 10));
  emberGeo.rotateX(-Math.PI / 2);
  const pipeEmber = new THREE.Mesh(emberGeo, matPipeEmber);
  pipeEmber.position.set(0.003, 0.017, 0.063);
  pipeEmber.rotation.set(0.24, 0.25, -0.10);
  rHand.add(pipeEmber);

  return pipeEmber;
}
