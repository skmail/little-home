import * as THREE from 'three';
import { getTerrainHeight } from '../terrain';
import { standardMaterial } from '../../look/material';
import type { ProceduralTextureSet } from '../textures';
import type { SceneVariant } from '../params';
import { mergeIndexed, mergePart } from '../mergeParts';
import type { Sculpt, Track } from './shared';
import { buildSeatedGrandfather } from './villager';

function createTurnedSpindleGeo(
  height: number,
  baseR: number,
  topR: number,
  bulgeR: number
): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(baseR * 0.92, -height * 0.5),
    new THREE.Vector2(baseR, -height * 0.42),
    new THREE.Vector2(baseR * 0.78, -height * 0.28),
    new THREE.Vector2(bulgeR, -height * 0.08),
    new THREE.Vector2(bulgeR * 0.92, height * 0.08),
    new THREE.Vector2(topR * 0.80, height * 0.28),
    new THREE.Vector2(topR * 1.04, height * 0.40),
    new THREE.Vector2(topR * 0.90, height * 0.5),
  ];
  return new THREE.LatheGeometry(pts, 10);
}

/**
 * Handcrafted oiled-walnut Windsor rocking chair with beveled twin crescent rockers,
 * contoured saddle seat, tufted crimson wool cushion, turned baluster spindles,
 * steam-bent arched crest rail & scrolled armrests!
 */
function buildRockingChair(
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  sculpt: Sculpt
): THREE.Group {
  const g = new THREE.Group();
  g.name = 'woodenRockingChair';

  const chairWoodMat = track(standardMaterial('porch.rockingChair', {
    map: textures.woodColor,
    bumpMap: textures.woodBump,
  }));

  const woodGroup = new THREE.Group();

  // 1. Twin beveled crescent rockers with graceful upturned tips resting at y = 0
  const rockerShape = new THREE.Shape();
  const rSegs = 20;
  const rLen = 0.40;
  for (let i = 0; i <= rSegs; i++) {
    const t = (i / rSegs) * 2 - 1;
    const rz = t * rLen * 0.5;
    const ry = t * t * 0.072;
    if (i === 0) rockerShape.moveTo(rz, ry);
    else rockerShape.lineTo(rz, ry);
  }
  for (let i = rSegs; i >= 0; i--) {
    const t = (i / rSegs) * 2 - 1;
    const rz = t * rLen * 0.5;
    const thick = 0.024 - Math.pow(Math.abs(t), 2.5) * 0.008;
    const ry = t * t * 0.072 + thick;
    rockerShape.lineTo(rz, ry);
  }
  rockerShape.closePath();
  const rockerGeo = track(new THREE.ExtrudeGeometry(rockerShape, {
    depth: 0.016,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
  }));
  rockerGeo.rotateY(-Math.PI / 2);
  rockerGeo.translate(0.008, 0, 0);

  for (const sx of [-0.108, 0.108]) {
    const rocker = new THREE.Mesh(rockerGeo, chairWoodMat);
    rocker.position.set(sx, 0.0, 0.0);
    woodGroup.add(rocker);
  }

  // 2. Sculpted rounded wooden saddle seat (beveled ExtrudeGeometry, ZERO boxy sharp corners!)
  const seatShape = new THREE.Shape();
  const sw = 0.118, sd = 0.112, cr = 0.028;
  seatShape.moveTo(-sw + cr, -sd);
  seatShape.lineTo(sw - cr, -sd);
  seatShape.quadraticCurveTo(sw, -sd, sw, -sd + cr);
  seatShape.lineTo(sw, sd - cr);
  seatShape.quadraticCurveTo(sw, sd, sw - cr, sd);
  seatShape.lineTo(-sw + cr, sd);
  seatShape.quadraticCurveTo(-sw, sd, -sw, sd - cr);
  seatShape.lineTo(-sw, -sd + cr);
  seatShape.quadraticCurveTo(-sw, -sd, -sw + cr, -sd);
  const seatGeo = track(new THREE.ExtrudeGeometry(seatShape, {
    depth: 0.018,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.006,
    bevelSegments: 3,
  }));
  seatGeo.rotateX(Math.PI / 2);
  const seat = new THREE.Mesh(seatGeo, chairWoodMat);
  seat.position.set(0, 0.168, 0.005);
  seat.rotation.x = -0.07;
  woodGroup.add(seat);

  // 3. Turned baluster legs, stretchers, armrests & gracefully splayed Windsor backrest spindles!
  const addTurnedBar = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    r = 0.010,
    turned = true
  ) => {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    const geo = turned
      ? createTurnedSpindleGeo(len, r * 0.95, r * 0.88, r * 1.18)
      : new THREE.CylinderGeometry(r * 0.92, r, len, 8);
    const m = new THREE.Mesh(geo, chairWoodMat);
    m.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    woodGroup.add(m);
  };

  for (const sx of [-0.106, 0.106]) {
    const sSign = Math.sign(sx);
    // Turned legs from rockers into contoured saddle seat
    addTurnedBar(sx, 0.025, 0.098, sx * 0.92, 0.162, 0.092, 0.0115, true);
    addTurnedBar(sx, 0.025, -0.098, sx * 0.92, 0.162, -0.088, 0.0115, true);
    // Tall reclining turned backrest stiles flaring softly outward at top
    addTurnedBar(sx * 0.92, 0.162, -0.088, sx * 1.08, 0.482, -0.156, 0.0125, true);
    // Turned front arm support baluster
    addTurnedBar(sx * 0.94, 0.162, 0.084, sx * 1.04, 0.270, 0.090, 0.010, true);
    // Gracefully curved scrolled wooden armrest!
    const armCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(sx * 0.98, 0.274, -0.112),
      new THREE.Vector3(sx * 1.02, 0.270, -0.010),
      new THREE.Vector3(sx * 1.04, 0.268,  0.090),
      new THREE.Vector3(sx * 1.07 + sSign * 0.008, 0.262, 0.122),
    ]);
    const armGeo = new THREE.TubeGeometry(armCurve, 12, 0.014, 8, false);
    armGeo.scale(1.15, 0.62, 1.0);
    // Undo non-uniform position scaling by centering via matrix? Better: build in local space around x!
    armGeo.dispose();
    const armCurveLocal = new THREE.CatmullRomCurve3([
      new THREE.Vector3(sx * 0.98 - sx, 0.004, -0.112),
      new THREE.Vector3(sx * 1.02 - sx, 0.000, -0.010),
      new THREE.Vector3(sx * 1.04 - sx, -0.002, 0.090),
      new THREE.Vector3(sx * 1.07 + sSign * 0.008 - sx, -0.008, 0.120),
    ]);
    const armRailGeo = new THREE.TubeGeometry(armCurveLocal, 12, 0.015, 8, false);
    armRailGeo.scale(1.15, 0.58, 1.0);
    const armRail = new THREE.Mesh(armRailGeo, chairWoodMat);
    armRail.position.set(sx, 0.270, 0);
    woodGroup.add(armRail);
  }
  // Turned cross stretchers & H-brace
  addTurnedBar(-0.102, 0.078, 0.092, 0.102, 0.078, 0.092, 0.0085, true);
  addTurnedBar(-0.102, 0.078, -0.092, 0.102, 0.078, -0.092, 0.0085, true);
  addTurnedBar(0, 0.078, -0.092, 0, 0.078, 0.092, 0.0075, false);

  // 5 graceful splayed Windsor backrest spindles
  for (let i = 0; i < 5; i++) {
    const f = (i / 4) * 2 - 1; // -1..+1
    const archY = 0.486 + (1 - f * f) * 0.026;
    addTurnedBar(f * 0.072, 0.165, -0.090, f * 0.088, archY, -0.156, 0.0068, false);
  }

  // Steam-bent arched comb crest rail crowning the Windsor backrest (NO flat box plank!)
  const crestCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.132, 0.474, -0.146),
    new THREE.Vector3(-0.072, 0.498, -0.158),
    new THREE.Vector3( 0.000, 0.514, -0.162),
    new THREE.Vector3( 0.072, 0.498, -0.158),
    new THREE.Vector3( 0.132, 0.474, -0.146),
  ]);
  const crestGeo = new THREE.TubeGeometry(crestCurve, 18, 0.017, 8, false);
  const crest = new THREE.Mesh(crestGeo, chairWoodMat);
  woodGroup.add(crest);

    // Decorative turned lathe finials crowning the two backrest stiles (ZERO raw spheres!)
  const finialGeo = createTurnedSpindleGeo(0.038, 0.011, 0.004, 0.0145);
  for (const sx of [-0.115, 0.115]) {
    const finial = new THREE.Mesh(finialGeo.clone(), chairWoodMat);
    finial.position.set(sx, 0.494, -0.154);
    woodGroup.add(finial);
  }
  finialGeo.dispose();

  // Merge all wooden Windsor rocking-chair geometry into ONE single draw call!
  woodGroup.updateMatrixWorld(true);
  const chairParts: THREE.BufferGeometry[] = [];
  for (const child of [...woodGroup.children]) {
    if (child instanceof THREE.Mesh) {
      const part = mergePart(child.geometry);
      if (!part.attributes.normal) part.computeVertexNormals();
      part.applyMatrix4(child.matrix);
      chairParts.push(part);
      child.geometry.dispose();
    }
  }
  const mergedChairGeo = mergeIndexed(chairParts, false);
  for (const p of chairParts) p.dispose();
  if (mergedChairGeo) {
    track(mergedChairGeo);
    const mergedChair = new THREE.Mesh(mergedChairGeo, chairWoodMat);
    mergedChair.name = 'rockingChairMerged';
    mergedChair.castShadow = true;
    mergedChair.receiveShadow = true;
    g.add(mergedChair);
  }

  // 4. Sculpted tufted terracotta-crimson wool seat & lumbar cushion SDF (ZERO scaled spheres!)
  const cushionVertMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.01,
  }));
  const cushionMesh = new THREE.Mesh(track(sculpt({ type: 'chairCushion' })), cushionVertMat);
  cushionMesh.name = 'rockingChairCushionSDF';
  cushionMesh.castShadow = true;
  cushionMesh.receiveShadow = true;
  g.add(cushionMesh);

  return g;
}

export function buildSeatedVillager(
  root: THREE.Group,
  track: Track,
  sculpt: Sculpt,
  textures: ProceduralTextureSet,
  variant: SceneVariant,
  villagerSeat: THREE.Object3D | undefined
) {
  const isNonClassic = variant === 'modern' || variant === 'train';
  // =========================================================================
  // 2. HANDCRAFTED STORYBOOK GRANDFATHER IN WINDSOR ROCKING CHAIR!
  // =========================================================================
  let lifeNightAmt = 0;
  let updateRockingChair = (_time: number) => {};
  // Set when the villager sits on a given seat: the world position of his pipe bowl at rest.
  let pipeSmokeOrigin: THREE.Vector3 | null = null;
  if (!isNonClassic || villagerSeat) {
    const rockerRoot = new THREE.Group();
    rockerRoot.name = 'villagerRockingChair';
    if (villagerSeat) {
      // Under the section's root, not the seat, so that a rebuild (dev) swaps the chair with the rest
      // of the section. The seat (rocketTower.ts) does not move: its place at build time is the chair's.
      villagerSeat.updateWorldMatrix(true, false);
      villagerSeat.matrixWorld.decompose(rockerRoot.position, rockerRoot.quaternion, rockerRoot.scale);
    } else {
      const rcX = -2.6, rcZ = 0.3;
      const rcY = getTerrainHeight(rcX, rcZ) + 0.005;
      rockerRoot.position.set(rcX, rcY, rcZ);
      rockerRoot.rotation.y = 0.78; // facing warmly out toward the bridge, river & sunlit meadow!
    }

    const rockerPivot = new THREE.Group();
    const chair = buildRockingChair(textures, track, sculpt);
    rockerPivot.add(chair);

    const villagerRig = buildSeatedGrandfather(textures, track, sculpt);
    rockerPivot.add(villagerRig.group);

    rockerRoot.add(rockerPivot);
    root.add(rockerRoot);
    if (villagerSeat) {
      // The root stays at the origin, so this is his place in the world.
      rockerRoot.updateWorldMatrix(true, true);
      pipeSmokeOrigin = villagerRig.pipeEmber.getWorldPosition(new THREE.Vector3());
    }

    updateRockingChair = (time: number) => {
      // Natural soothing rocking motion with subtle roll-forward shift along the curved rockers!
      const rock = Math.sin(time * 1.48) * 0.095 + Math.sin(time * 0.50) * 0.020;
      rockerPivot.rotation.x = rock;
      rockerPivot.position.z = rock * 0.062;

      // Gentle living grandfather gaze (glancing slowly between the stone bridge and the watermill!) + subtle nod
      villagerRig.headGroup.rotation.y = Math.sin(time * 0.42) * 0.22 + Math.sin(time * 0.19 + 1.1) * 0.08;
      villagerRig.headGroup.rotation.x = 0.04 + Math.sin(time * 1.48 - 0.55) * 0.035;

      // Soft natural blinking every ~4.6 s (relaxed smiling lid resting at -0.34 rad -> gentle blink closure)
      const blinkCycle = (time + 1.3) % 4.6;
      const blinkT = blinkCycle < 0.16 ? Math.sin((blinkCycle / 0.16) * Math.PI) : 0.0;
      const lidAngle = -0.34 + blinkT * 0.96;
      for (let i = 0; i < villagerRig.upperLids.length; i++) {
        villagerRig.upperLids[i].rotation.x = lidAngle;
      }

      // Cozy warm pipe ember glow (subtle in day, extra warm at dusk & night!)
      villagerRig.pipeEmberMat.emissiveIntensity = (0.95 + lifeNightAmt * 2.4) + Math.sin(time * 3.8) * 0.40;
    };
  }

  return {
    update: updateRockingChair,
    setNight: (nightE: number) => {
      lifeNightAmt = nightE;
    },
    pipeSmokeOrigin,
  };
}
