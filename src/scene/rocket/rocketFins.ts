// Rocket fuselage, nose collar, ribbed thruster bell, three sculpted tail fins, and stove exhaust stack.
import * as THREE from 'three';
import { ROCKET_TOTAL_HEIGHT, rocketRadiusAtY } from '../rocketPaint';

export interface RocketFinsCtx {
  group: THREE.Group;
  track: <T extends { dispose: () => void }>(obj: T) => T;
  hullMat: THREE.Material;
  deckRustMat: THREE.Material;
  weatheredSteelMat: THREE.Material;
  rustFinMat: THREE.Material;
}

export interface RocketFinsResult {
  hullGeo: THREE.LatheGeometry;
  hullMesh: THREE.Mesh;
  HULL_SEGMENTS: number;
  stackX: number;
  stackTopY: number;
  stackZ: number;
}

export function* buildRocketHullAndFins(ctx: RocketFinsCtx): Generator<void, RocketFinsResult, void> {
  const { group, track, hullMat, deckRustMat, weatheredSteelMat, rustFinMat } = ctx;
  // =========================================================================
  // 2. RETRO OGIVE FUSELAGE + SUBTLE NOSE COLLAR + RIBBED THRUSTER BELL
  // =========================================================================
  const profilePts: THREE.Vector2[] = [];
  const profileSteps = 48;
  profilePts.push(new THREE.Vector2(0.01, -0.04));
  profilePts.push(new THREE.Vector2(0.76, -0.04));
  // The dome turns faster than the hull. With uniform steps its last 0.37 units were three straight
  // segments, and the tip read as a cone cap. Above tipFromY the rings are spaced evenly in radius.
  const tipFromStep = profileSteps - 4;
  for (let i = 0; i <= tipFromStep; i++) {
    const y = (i / profileSteps) * ROCKET_TOTAL_HEIGHT;
    profilePts.push(new THREE.Vector2(rocketRadiusAtY(y), y));
  }
  const tipFromY = (tipFromStep / profileSteps) * ROCKET_TOTAL_HEIGHT;
  const tipRings = 14;
  for (let j = 1; j <= tipRings; j++) {
    const y = ROCKET_TOTAL_HEIGHT - (ROCKET_TOTAL_HEIGHT - tipFromY) * Math.pow(1 - j / tipRings, 1.8);
    // The last ring closes on the axis: rocketRadiusAtY stops at 0.008, which left a hole in the tip.
    profilePts.push(new THREE.Vector2(j === tipRings ? 0 : rocketRadiusAtY(y), y));
  }
  const HULL_SEGMENTS = 44;
  const hullGeo = track(new THREE.LatheGeometry(profilePts, HULL_SEGMENTS));
  {
    const pos = hullGeo.attributes.position;
    const uv = hullGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      uv.setY(i, Math.max(0, Math.min(1, pos.getY(i) / ROCKET_TOTAL_HEIGHT)));
    }
    uv.needsUpdate = true;
  }
  const hullMesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(hullGeo, hullMat);
  hullMesh.name = 'rocketFuselage';
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  group.add(hullMesh);

  // Whisper-thin weathered seam collar at the nose-cone transition (blends seamlessly into the painterly patina!)
  const noseCollarY = ROCKET_TOTAL_HEIGHT * 0.842;
  const noseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(noseCollarY) + 0.001, 0.008, 6, 40)),
    deckRustMat
  );
  noseCollar.rotation.x = Math.PI / 2;
  noseCollar.position.y = noseCollarY;
  group.add(noseCollar);

  // Subtle lower engine collar flange ring at y = 0.56
  const baseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(0.56) + 0.003, 0.016, 6, 40)),
    deckRustMat
  );
  baseCollar.rotation.x = Math.PI / 2;
  baseCollar.position.y = 0.56;
  group.add(baseCollar);

  // Ribbed rusty thruster engine nozzle skirt at base (y = -0.06..0.54)
  const ribCount = 20;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / ribCount) * Math.PI * 2;
    const rMid = 0.86;
    const rib = new THREE.Mesh(track(new THREE.BoxGeometry(0.052, 0.58, 0.095)), deckRustMat);
    rib.position.set(Math.sin(a) * rMid, 0.24, Math.cos(a) * rMid);
    rib.rotation.y = a;
    rib.rotation.x = -0.14;
    rib.castShadow = true;
    rib.receiveShadow = true;
    group.add(rib);
  }

  // =========================================================================
  // 3. THREE SCULPTED RETRO TAIL FINS (PAINTED + RUSTED) + STOVE EXHAUST STACK
  // =========================================================================
  // Fuller, gracefully curved retro rocket fin with smooth C1-continuous aerodynamic leading edge
  const finShape = new THREE.Shape();
  finShape.moveTo(0.86, 2.38);
  finShape.bezierCurveTo(1.24, 2.02, 1.56, 1.48, 1.65, 0.62);
  finShape.quadraticCurveTo(1.665, 0.12, 1.66, -0.46);
  finShape.lineTo(1.26, -0.46);
  finShape.quadraticCurveTo(1.20, 0.24, 0.88, 0.54);
  finShape.lineTo(0.72, 0.54);
  finShape.closePath();

  const finGeo = track(
    new THREE.ExtrudeGeometry(finShape, {
      depth: 0.16,
      curveSegments: 28,
      bevelEnabled: true,
      bevelSegments: 5,
      steps: 1,
      bevelSize: 0.036,
      bevelThickness: 0.044,
    })
  );
  finGeo.translate(0, 0, -0.08);
  // Sculpt true aerodynamic rocket-fin taper matching reference_modern.jpg:
  // sturdy base (~0.21m) tapering smoothly to a knife-sleek dorsal blade (~0.036m) at top & along outer edge!
  const finHalfZAt = (px: number, py: number): number => {
    const ty = Math.max(0, Math.min(1, (py + 0.46) / 2.84));
    const tx = Math.max(0, Math.min(1, (px - 0.72) / 0.96));
    const heightScale = 0.92 - 0.76 * Math.pow(ty, 0.78); // 0.92x at base -> 0.16x razor-sleek at top!
    const chordScale = 1.06 - 0.36 * Math.pow(tx, 1.25) * (0.35 + 0.65 * ty);
    return 0.124 * heightScale * chordScale;
  };
  {
    const fPos = finGeo.attributes.position;
    for (let i = 0; i < fPos.count; i++) {
      const px = fPos.getX(i);
      const py = fPos.getY(i);
      const pz = fPos.getZ(i);
      const scaleZ = finHalfZAt(px, py) / 0.124;
      fPos.setZ(i, pz * scaleZ);
    }
    fPos.needsUpdate = true;
  }
  finGeo.computeVertexNormals();
  // Exact 1:1 physical-meter UV projection on BOTH tapered side faces AND curved leading-edge bevels (ZERO stretching!)
  {
    const fPos = finGeo.attributes.position;
    const fUv = finGeo.attributes.uv;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const fn = new THREE.Vector3();
    for (let i = 0; i < fPos.count; i += 3) {
      a.fromBufferAttribute(fPos, i);
      b.fromBufferAttribute(fPos, i + 1);
      c.fromBufferAttribute(fPos, i + 2);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      fn.crossVectors(ab, ac).normalize();
      const isEdgeFace = Math.abs(fn.z) < 0.38;
      for (let k = 0; k < 3; k++) {
        const vi = i + k;
        const px = fPos.getX(vi);
        const py = fPos.getY(vi);
        const pz = fPos.getZ(vi);
        const halfZ = Math.max(0.025, finHalfZAt(px, py));
        const v = Math.max(0, Math.min(1, (py + 0.496) / 2.88));
        let u: number;
        if (isEdgeFace) {
          // Leading/trailing/bottom edge: span u proportionally across local tapered physical Z width!
          const uSpan = Math.min(0.24, (halfZ * 2) / 1.24);
          u = Math.max(0, Math.min(1, 0.99 - uSpan * 0.5 + (pz / halfZ) * (uSpan * 0.5)));
        } else {
          // Side face & smooth bevel shoulder: advance u continuously around local bevel thickness!
          const bevelArc = Math.max(0, halfZ - Math.abs(pz));
          u = Math.max(0, Math.min(1, (px - 0.72 + bevelArc * 1.15) / 1.24));
        }
        fUv.setXY(vi, u, v);
      }
    }
    fUv.needsUpdate = true;
  }

  // Front-left (-2.76), Front-right (-1.06), Rear-right (+1.04) matching crop_rocket.png
  const finAngles = [-2.76, -1.06, 1.04];
  for (const ang of finAngles) {
    const fin = new THREE.Mesh(finGeo, rustFinMat);
    fin.rotation.y = ang;
    fin.castShadow = true;
    fin.receiveShadow = true;
    group.add(fin);
  }

  // Cast-iron cabin stove exhaust chimney standing cleanly CLEAR of the front-right fin,
  // plumbed horizontally into the rocket fuselage with a bolted hull flange, T-junction collar,
  // deep soot-black hollow flue bore, and conical iron rain-cap hood!
  const frontRightAng = finAngles[1];
  const stackAng = frontRightAng + 0.25; // +0.25 rad clockwise clear of front-right fin (zero fin overlap!)
  const stackDirX = Math.cos(stackAng);
  const stackDirZ = -Math.sin(stackAng);
  const stackR = 1.56;
  const stackX = stackDirX * stackR;
  const stackZ = stackDirZ * stackR;
  const stackBaseY = -0.58;
  const stackH = 1.48;
  const stackTopY = stackBaseY + stackH;

  const sootBoreMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x0c0b0a,
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.04,
    })
  );

  // Tapered open-ended cast-iron vertical chimney stack + bolted base flange
  const stackMesh = new THREE.Mesh(track(new THREE.CylinderGeometry(0.088, 0.106, stackH, 16, 1, true)), deckRustMat);
  stackMesh.position.set(stackX, stackBaseY + stackH * 0.5, stackZ);
  stackMesh.castShadow = true;
  stackMesh.receiveShadow = true;
  group.add(stackMesh);

  const stackBaseCollar = new THREE.Mesh(track(new THREE.CylinderGeometry(0.132, 0.148, 0.14, 16)), weatheredSteelMat);
  stackBaseCollar.position.set(stackX, stackBaseY + 0.22, stackZ);
  stackBaseCollar.castShadow = true;
  stackBaseCollar.receiveShadow = true;
  group.add(stackBaseCollar);

  // Horizontal stove-pipe flue connecting cleanly from rocket cabin wall out into the vertical stack
  const flueY = 0.52;
  const hullRAtFlue = rocketRadiusAtY(flueY);
  const flueStartR = hullRAtFlue - 0.06;
  const flueLen = stackR - flueStartR;
  const flueMidR = (flueStartR + stackR) * 0.5;
  const fluePipe = new THREE.Mesh(track(new THREE.CylinderGeometry(0.066, 0.066, flueLen, 14)), deckRustMat);
  fluePipe.position.set(stackDirX * flueMidR, flueY, stackDirZ * flueMidR);
  fluePipe.rotation.set(0, stackAng, Math.PI / 2);
  fluePipe.castShadow = true;
  fluePipe.receiveShadow = true;
  group.add(fluePipe);

  // Bolted circular hull escutcheon collar where the flue exits the fuselage
  const hullFlueCollar = new THREE.Mesh(track(new THREE.CylinderGeometry(0.098, 0.108, 0.055, 14)), weatheredSteelMat);
  hullFlueCollar.position.set(stackDirX * (hullRAtFlue + 0.008), flueY, stackDirZ * (hullRAtFlue + 0.008));
  hullFlueCollar.rotation.set(0, stackAng, Math.PI / 2);
  hullFlueCollar.castShadow = true;
  group.add(hullFlueCollar);

  // Cast-iron T-junction coupling band around the vertical stack at the flue entry
  const stackTeeBand = new THREE.Mesh(track(new THREE.CylinderGeometry(0.108, 0.108, 0.165, 16)), weatheredSteelMat);
  stackTeeBand.position.set(stackX, flueY, stackZ);
  stackTeeBand.castShadow = true;
  group.add(stackTeeBand);

  // Rolled top rim + deep soot-black hollow interior bore (no flat light cap!)
  const stackRim = new THREE.Mesh(track(new THREE.TorusGeometry(0.092, 0.018, 8, 16)), weatheredSteelMat);
  stackRim.rotation.x = Math.PI / 2;
  stackRim.position.set(stackX, stackTopY, stackZ);
  stackRim.castShadow = true;
  group.add(stackRim);

  const stackThroat = new THREE.Mesh(track(new THREE.CylinderGeometry(0.082, 0.082, 0.03, 14)), sootBoreMat);
  stackThroat.position.set(stackX, stackTopY - 0.025, stackZ);
  group.add(stackThroat);

  // Pitched conical cast-iron rain cap suspended on 3 wrought-iron struts
  const capLift = 0.115;
  for (let si = 0; si < 3; si++) {
    const sa = (si / 3) * Math.PI * 2 + 0.4;
    const strut = new THREE.Mesh(track(new THREE.CylinderGeometry(0.007, 0.008, capLift + 0.02, 6)), weatheredSteelMat);
    strut.position.set(stackX + Math.cos(sa) * 0.082, stackTopY + capLift * 0.5, stackZ + Math.sin(sa) * 0.082);
    group.add(strut);
  }
  const stackCap = new THREE.Mesh(track(new THREE.ConeGeometry(0.155, 0.068, 16)), weatheredSteelMat);
  stackCap.position.set(stackX, stackTopY + capLift + 0.028, stackZ);
  stackCap.castShadow = true;
  stackCap.receiveShadow = true;
  group.add(stackCap);

  yield;
  return { hullGeo, hullMesh, HULL_SEGMENTS, stackX, stackTopY, stackZ };
}
