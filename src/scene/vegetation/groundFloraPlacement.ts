// Ground flora placement: grass tufts, ferns, hostas, wildflowers, spires, river reeds, mushrooms, and cutaway cliff clods.
import * as THREE from 'three';
import { distanceToPolyline, mulberry32 } from '../noise';
import { HEADRACE, LAYOUT, MILL_POND, MODERN_BROOK, TAILRACE, insideFootprint } from '../layout';
import { createSoilMaterial, getPathMask, getRiverSample, getSoilWallPoint, getTerrainHeight } from '../terrain';
import { applyWindSway } from '../wind';
import { PlantColors } from '../plantColors';
import { isInsideTrainMountain2D, isNearTrainTrack2D } from '../trainTrack';
import type { ProceduralTextureSet } from '../textures';
import { BACKDROP_RENDER_ORDER } from '../drawOrder';
import {
  createFernRosetteGeo,
  createGrassTuftGeo,
  createMushroomClusterGeo,
  createRiverReedGeo,
  createWoodlandHostaGeo,
} from './groundFloraGeos';
import { createBotanicalFlowerGeos, createFloralSpireGeos } from './flowerGeos';

export interface GroundFloraCtx {
  group: THREE.Group;
  textures: ProceduralTextureSet;
  track: <T extends { dispose: () => void }>(obj: T) => T;
  isModern: boolean;
  isTrain: boolean;
  rng: () => number;
  dummy: THREE.Object3D;
  isClearGround: (x: number, z: number, allowNearPath?: boolean) => boolean;
}

export function* buildGroundFloraPlacement(ctx: GroundFloraCtx): Generator<void, void, void> {
  const { group, textures, track, isModern, isTrain, rng, dummy, isClearGround } = ctx;
  // =========================================================================
  // 4. FINE GRASS TUFTS, LUSH FERNS & VIVID WILDFLOWERS
  // =========================================================================
  const grassGeo = track(createGrassTuftGeo());
  const grassMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.bladeDetail,
      vertexColors: true,
      side: THREE.DoubleSide,
    })),
    'foliage.grassBlade',
    { amplitude: 0.052, flutter: 1.55, anchorY: 0.0, heightSpan: 0.22, pushScale: 1.08 }
  );
  const grassList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const grassColors = new PlantColors('foliage.grassBlade');
  for (let i = 0; i < 950; i++) {
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * 8.15;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    if (isTrain && isNearTrainTrack2D(x, z, 0.86)) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.72 + rng() * 0.85;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    const rH = rng();
    const rS = rng();
    const rL = rng();
    grassList.push({
      mat: dummy.matrix.clone(),
      col: grassColors.add(({ meadow: m }, c) => c.setHSL(m.hue[0] + rH * m.hue[1], m.sat[0] + rS * m.sat[1], m.light[0] + rL * m.light[1])),
    });
  }
  // Extra dense fine grass cushions framing the rocky eddy cove bank!
  for (let i = 0; i < 140; i++) {
    const a = rng() * Math.PI * 2;
    const rad = 1.24 + rng() * 1.15;
    const x = LAYOUT.eddy.x + Math.cos(a) * rad;
    const z = LAYOUT.eddy.z + Math.sin(a) * rad * 0.92;
    if (!isClearGround(x, z, false)) continue;
    if (isTrain && isNearTrainTrack2D(x, z, 0.86)) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.78 + rng() * 0.75;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    const rH = rng();
    const rS = rng();
    const rL = rng();
    grassList.push({
      mat: dummy.matrix.clone(),
      col: grassColors.add(({ cove: m }, c) => c.setHSL(m.hue[0] + rH * m.hue[1], m.sat[0] + rS * m.sat[1], m.light[0] + rL * m.light[1])),
    });
  }
  const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, grassList.length);
  grassInst.name = 'grassTufts';
  grassList.forEach((g, i) => {
    grassInst.setMatrixAt(i, g.mat);
    grassInst.setColorAt(i, g.col);
  });
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  if (import.meta.hot) grassColors.watch(grassInst);
  group.add(grassInst);

  // 100% TRUE 3D SCULPTED BIPINNATE WOODLAND FERNS (3D arched stems + 14 pairs of 3D angled feathered pinnae!)
  const fernGeo = track(createFernRosetteGeo());
  const fernMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.foliage3DAtlas,
      vertexColors: true,
      alphaTest: 0.32,
      side: THREE.DoubleSide,
    })),
    'foliage.fernFrond',
    { amplitude: 0.048, flutter: 1.15, anchorY: 0.0, heightSpan: 0.28, pushScale: 1.15, radialPush: true }
  );
  const fernList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const fernColors = new PlantColors('foliage.fernFrond');
  const heroFerns: Array<[number, number, number, number]> = [
    // Natural lush foreground-right fern rosettes (balanced scale & rich olive-emerald green!)
    [1.35, 6.75, 1.18, 0.27],
    [1.82, 6.20, 1.05, 0.26],
    [1.15, 5.55, 1.02, 0.25],
    [4.45, 5.25, 1.24, 0.28],
    [5.15, 4.65, 1.10, 0.26],
    [3.55, 4.65, 1.02, 0.25],
    [2.65, 3.65, 1.04, 0.25],
    [3.85, 3.15, 1.02, 0.24],
    [6.15, 4.05, 0.98, 0.24],
    // Prominent foreground-left, rocky eddy cove & bridge-bank ferns (matching cove reference crop!)
    [-2.05, 2.75, 1.14, 0.26],
    [-2.25, 3.22, 1.24, 0.27],
    [-2.85, 3.55, 1.12, 0.25],
    [-3.28, 4.35, 1.22, 0.26],
    [-3.45, 5.05, 1.16, 0.25],
    [-2.95, 5.52, 1.04, 0.24],
    [-4.75, 4.15, 1.02, 0.24],
    [-2.85, 6.05, 0.96, 0.25],
    [-1.05, 1.25, 0.88, 0.23],
    [3.85, -0.45, 0.92, 0.23],
  ];
  for (const [fx, fz, sc, lum] of heroFerns) {
    if (isTrain && isNearTrainTrack2D(fx, fz, 0.56)) continue;
    const fy = getTerrainHeight(fx, fz);
    dummy.position.set(fx, fy - 0.01, fz);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc * 0.92, sc);
    dummy.updateMatrix();
    const rH = rng();
    const rL = rng();
    fernList.push({
      mat: dummy.matrix.clone(),
      col: fernColors.add(({ hero: h }, c) => c.setHSL(h.hue[0] + rH * h.hue[1], h.sat, lum + rL * h.lightSpread)),
    });
  }
  for (let i = 0; i < 240; i++) {
    const a = rng() * Math.PI * 2;
    const r = 1.5 + rng() * 6.7;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    if (isTrain && isNearTrainTrack2D(x, z, 0.86)) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.6 + rng() * 0.62;
    dummy.position.set(x, y - 0.01, z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc * 0.88, sc);
    dummy.updateMatrix();
    const isFrontSun = z > 2.2;
    const rH = rng();
    const rS = rng();
    const rL = rng();
    fernList.push({
      mat: dummy.matrix.clone(),
      col: fernColors.add(({ meadow: m }, c) => c.setHSL(
        m.hue[0] + rH * m.hue[1],
        m.sat[0] + rS * m.sat[1],
        (isFrontSun ? m.sunnyLight : m.light[0]) + rL * m.light[1]
      )),
    });
  }
  const fernInst = new THREE.InstancedMesh(fernGeo, fernMat, fernList.length);
  fernInst.name = 'fernRosettes';
  fernInst.castShadow = false; // GTAO contact shadows ground low ferns cleanly without alpha-tested shadow-map cost!
  fernInst.receiveShadow = true;
  fernList.forEach((f, i) => {
    fernInst.setMatrixAt(i, f.mat);
    fernInst.setColorAt(i, f.col);
  });
  fernInst.instanceMatrix.needsUpdate = true;
  if (fernInst.instanceColor) fernInst.instanceColor.needsUpdate = true;
  if (import.meta.hot) fernColors.watch(fernInst);
  group.add(fernInst);

  // 100% TRUE 3D RIBBED BROADLEAF WOODLAND HOSTA / STREAMSIDE PLANT ROSETTES (1 draw call, rich deep woodland green!)
  const hostaGeo = track(createWoodlandHostaGeo());
  const hostaMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.foliage3DAtlas,
      vertexColors: true,
      alphaTest: 0.32,
      side: THREE.DoubleSide,
    })),
    'foliage.hostaLeaf',
    { amplitude: 0.036, flutter: 0.95, anchorY: 0.0, heightSpan: 0.16, pushScale: 1.08, radialPush: true }
  );
  const hostaList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const hostaColors = new PlantColors('foliage.hostaLeaf');
  const hostaRng = mulberry32(73915);
  for (let i = 0; i < 420 && hostaList.length < 78; i++) {
    const a = hostaRng() * Math.PI * 2;
    const r = 0.6 + Math.sqrt(hostaRng()) * 7.6;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    if (isTrain && isNearTrainTrack2D(x, z, 0.78)) continue;
    // Prefer damp riverbanks, shady forest edges, eddy cove & mossy woodland margins!
    const riv = getRiverSample(x, z);
    const nearBank = riv.dist < riv.halfWidth * 2.4;
    const inWoodland = x < -0.5 && z < 3.5;
    if (!nearBank && !inWoodland && hostaRng() > 0.25) continue;
    const y = getTerrainHeight(x, z) - 0.010;
    const sc = 0.68 + hostaRng() * 0.48;
    dummy.position.set(x, y, z);
    dummy.rotation.set((hostaRng() - 0.5) * 0.14, hostaRng() * Math.PI * 2, (hostaRng() - 0.5) * 0.14);
    dummy.scale.set(sc, sc * (0.88 + hostaRng() * 0.26), sc);
    dummy.updateMatrix();
    const rH = hostaRng();
    const rS = hostaRng();
    const rL = hostaRng();
    hostaList.push({
      mat: dummy.matrix.clone(),
      col: hostaColors.add((p, c) => c.setHSL(p.hue[0] + rH * p.hue[1], p.sat[0] + rS * p.sat[1], p.light[0] + rL * p.light[1])),
    });
  }
  const hostaInst = new THREE.InstancedMesh(hostaGeo, hostaMat, hostaList.length);
  hostaInst.name = 'woodlandHostas';
  hostaInst.castShadow = false;
  hostaInst.receiveShadow = true;
  hostaList.forEach((h, i) => {
    hostaInst.setMatrixAt(i, h.mat);
    hostaInst.setColorAt(i, h.col);
  });
  hostaInst.instanceMatrix.needsUpdate = true;
  if (hostaInst.instanceColor) hostaInst.instanceColor.needsUpdate = true;
  if (import.meta.hot) hostaColors.watch(hostaInst);
  group.add(hostaInst);

  // Photorealistic 3D multi-species wildflower sprays (veined stems/calyxes + pure golden pollen anthers + silk-veined ruffled petals!)
  const { stemGeo: flowerStemGeo, centerGeo: flowerCenterGeo, blossomGeo: flowerBlossomGeo } = createBotanicalFlowerGeos();
  track(flowerStemGeo);
  track(flowerCenterGeo);
  track(flowerBlossomGeo);

  const flowerStemMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.bladeDetail,
      vertexColors: true,
      side: THREE.DoubleSide,
    })),
    'foliage.flowerStem',
    { amplitude: 0.046, flutter: 1.45, anchorY: 0.0, heightSpan: 0.26, pushScale: 1.15 }
  );

  const flowerCenterMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.flowerPetal,
      vertexColors: true,
      side: THREE.DoubleSide,
    })),
    'foliage.flowerHeart',
    { amplitude: 0.046, flutter: 1.45, anchorY: 0.0, heightSpan: 0.26, pushScale: 1.15 }
  );

  const flowerPetalMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.flowerPetal,
      vertexColors: true,
      alphaTest: 0.30,
      side: THREE.DoubleSide,
    })),
    'foliage.petal',
    { amplitude: 0.046, flutter: 1.45, anchorY: 0.0, heightSpan: 0.26, pushScale: 1.15 }
  );

  const flowerList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const flowerColors = new PlantColors('foliage.petal');

  // [cx, cz, radius, sprayClusterCount]; bed i takes colour list i of foliage.petal.
  const flowerZones: Array<[number, number, number, number]> = [
    [3.35, 5.75, 1.85, 62],
    [2.25, 6.20, 0.98, 22],
    [4.85, 4.95, 1.45, 32],
    [3.85, 3.65, 1.35, 20],
    // White, golden-yellow & deep violet wildflower bank above the rocky eddy cove
    [-2.35, 2.55, 1.25, 40],
    [-3.42, 3.65, 1.15, 34],
    // Foreground-left & bridge-bank wildflowers
    [-3.6, 4.6, 2.0, 26],
    [-5.8, 3.2, 1.4, 16],
    [-1.6, 1.4, 1.5, 22],
    [4.6, -2.5, 1.4, 18],
    [4.3, 0.2, 1.2, 12],
  ];

  for (let bed = 0; bed < flowerZones.length; bed++) {
    const [cx, cz, rad, clusters] = flowerZones[bed];
    for (let b = 0; b < clusters; b++) {
      const a = rng() * Math.PI * 2;
      const d = Math.sqrt(rng()) * rad;
      const bx = cx + Math.cos(a) * d;
      const bz = cz + Math.sin(a) * d;
      if (!isClearGround(bx, bz, true)) continue;
      if (getPathMask(bx, bz) > 0.62) continue;
      const rPick = rng();
      const cluster = flowerColors.plant();
      const spraysInCluster = 2 + Math.floor(rng() * 2);

      for (let f = 0; f < spraysInCluster; f++) {
        const fa = rng() * Math.PI * 2;
        const fd = rng() * 0.14;
        const fx = bx + Math.cos(fa) * fd;
        const fz = bz + Math.sin(fa) * fd;
        const fy = getTerrainHeight(fx, fz) - 0.01;
        const sc = 0.45 + rng() * 0.30;
        dummy.position.set(fx, fy, fz);
        dummy.rotation.set((rng() - 0.5) * 0.24, rng() * Math.PI * 2, (rng() - 0.5) * 0.24);
        dummy.scale.set(sc, sc * (0.9 + rng() * 0.35), sc);
        dummy.updateMatrix();
        const rH = rng();
        const rL = rng();
        const c = flowerColors.add((p, out) => {
          const list = p.beds[bed % p.beds.length];
          out.setHex(list[Math.floor(rPick * list.length)]).offsetHSL((rH - 0.5) * p.jitter.hue, 0, (rL - 0.5) * p.jitter.light);
        }, cluster);
        flowerList.push({ mat: dummy.matrix.clone(), col: c });
      }
    }
  }

  const stemInst = new THREE.InstancedMesh(flowerStemGeo, flowerStemMat, flowerList.length);
  stemInst.name = 'wildflowerStems';
  stemInst.receiveShadow = false; // tiny stems grounded by GTAO & Contact Shadows -> avoids PCF shadow cost!
  const centerInst = new THREE.InstancedMesh(flowerCenterGeo, flowerCenterMat, flowerList.length);
  centerInst.name = 'wildflowerCenters';
  centerInst.castShadow = false;
  centerInst.receiveShadow = false;
  const flowerInst = new THREE.InstancedMesh(flowerBlossomGeo, flowerPetalMat, flowerList.length);
  flowerInst.name = 'wildflowerBlossoms3D';
  flowerInst.castShadow = false; // avoids blotchy shadow-acne dots across sunlit wildflower beds!
  flowerInst.receiveShadow = false;
  flowerList.forEach((fl, i) => {
    stemInst.setMatrixAt(i, fl.mat);
    centerInst.setMatrixAt(i, fl.mat);
    flowerInst.setMatrixAt(i, fl.mat);
    flowerInst.setColorAt(i, fl.col);
  });
  stemInst.instanceMatrix.needsUpdate = true;
  centerInst.instanceMatrix.needsUpdate = true;
  flowerInst.instanceMatrix.needsUpdate = true;
  if (flowerInst.instanceColor) flowerInst.instanceColor.needsUpdate = true;
  if (import.meta.hot) flowerColors.watch(flowerInst);
  group.add(stemInst, centerInst, flowerInst);

  yield;

  // =========================================================================
  // 4b. BOTANICAL DIVERSITY: WILDFLOWER SPIRES, RIVERBANK REEDS/CATTAILS & WOODLAND MUSHROOMS
  // =========================================================================
  const botRng = mulberry32(61423);

  // A) Wild Foxglove / Lavender / Lupine Botanical Spires (true green veined stalks + open speckled bell florets!)
  const { stemGeo: spireStemGeo, floretGeo: spireFloretGeo } = createFloralSpireGeos();
  track(spireStemGeo);
  track(spireFloretGeo);
  const spireStemMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.bladeDetail,
      vertexColors: true,
      side: THREE.DoubleSide,
    })),
    'foliage.spireStem',
    { amplitude: 0.056, flutter: 1.4, anchorY: 0.0, heightSpan: 0.34, pushScale: 1.18 }
  );
  const spireFloretMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.flowerPetal,
      vertexColors: true,
      alphaTest: 0.30,
      side: THREE.DoubleSide,
    })),
    'foliage.spireFloret',
    { amplitude: 0.056, flutter: 1.4, anchorY: 0.0, heightSpan: 0.34, pushScale: 1.18 }
  );
  const spireList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const spireColors = new PlantColors('foliage.spireFloret');
  // [cx, cz, radius, count]; bed i takes colour list i of foliage.spireFloret.
  const spireZones: Array<[number, number, number, number]> = [
    [3.2, 5.4, 1.85, 34],
    [4.9, 4.5, 1.55, 22],
    [-2.5, 2.7, 1.45, 28],
    [-3.7, 4.3, 1.85, 26],
    [-1.4, 1.35, 1.35, 18],
    [4.5, 1.4, 1.35, 16],
    [4.4, -2.4, 1.25, 14],
  ];
  for (let bed = 0; bed < spireZones.length; bed++) {
    const [cx, cz, rad, cnt] = spireZones[bed];
    for (let i = 0; i < cnt; i++) {
      const a = botRng() * Math.PI * 2;
      const d = Math.sqrt(botRng()) * rad;
      const x = cx + Math.cos(a) * d;
      const z = cz + Math.sin(a) * d;
      if (!isClearGround(x, z, true) || getPathMask(x, z) > 0.56) continue;
      if (Math.hypot(x + 2.6, z - 0.3) < 0.68) continue; // keep cottage rocking chair clear!
      const y = getTerrainHeight(x, z) - 0.012;
      const sc = 0.72 + botRng() * 0.58;
      dummy.position.set(x, y, z);
      dummy.rotation.set((botRng() - 0.5) * 0.20, botRng() * Math.PI * 2, (botRng() - 0.5) * 0.20);
      dummy.scale.set(sc, sc * (0.88 + botRng() * 0.36), sc);
      dummy.updateMatrix();
      const rPick = botRng();
      const rH = botRng();
      const rL = botRng();
      const col = spireColors.add((p, c) => {
        const list = p.beds[bed % p.beds.length];
        c.setHex(list[Math.floor(rPick * list.length)]).offsetHSL((rH - 0.5) * p.jitter.hue, 0, (rL - 0.5) * p.jitter.light);
      });
      spireList.push({ mat: dummy.matrix.clone(), col });
    }
  }
  const spireStemInst = new THREE.InstancedMesh(spireStemGeo, spireStemMat, spireList.length);
  spireStemInst.name = 'wildflowerSpireStems';
  spireStemInst.castShadow = false;
  spireStemInst.receiveShadow = false;
  const spireInst = new THREE.InstancedMesh(spireFloretGeo, spireFloretMat, spireList.length);
  spireInst.name = 'wildflowerSpires';
  spireInst.castShadow = false;
  spireInst.receiveShadow = false;
  spireList.forEach((s, i) => {
    spireStemInst.setMatrixAt(i, s.mat);
    spireInst.setMatrixAt(i, s.mat);
    spireInst.setColorAt(i, s.col);
  });
  spireStemInst.instanceMatrix.needsUpdate = true;
  spireInst.instanceMatrix.needsUpdate = true;
  if (spireInst.instanceColor) spireInst.instanceColor.needsUpdate = true;
  if (import.meta.hot) spireColors.watch(spireInst);
  group.add(spireStemInst, spireInst);

  // B) Riverbank Sedge Reeds & Velvet Cattails hugging the river edges, eddy cove & tailrace!
  const reedGeo = track(createRiverReedGeo());
  const reedMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.bladeDetail,
      vertexColors: true,
      side: THREE.FrontSide,
    })),
    'foliage.reed',
    { amplitude: 0.064, flutter: 1.35, anchorY: 0.0, heightSpan: 0.45, pushScale: 1.24 }
  );
  const reedList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const reedColors = new PlantColors('foliage.reed');
  for (let i = 0; i < 420 && reedList.length < 92; i++) {
    const a = botRng() * Math.PI * 2;
    const r = Math.sqrt(botRng()) * 8.25;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const riv = getRiverSample(x, z);
    const nearRiverBank = riv.dist >= riv.halfWidth * 0.92 && riv.dist <= riv.halfWidth * 1.34;
    const dEddy = Math.hypot(x - LAYOUT.eddy.x, z - LAYOUT.eddy.z);
    const nearEddyRim = dEddy >= 1.24 && dEddy <= 1.58;
    const nearTailrace = (isModern || isTrain)
      ? (distanceToPolyline(x, z, MODERN_BROOK).dist >= 0.34 && distanceToPolyline(x, z, MODERN_BROOK).dist <= 0.66)
      : (distanceToPolyline(x, z, TAILRACE).dist >= 0.28 && distanceToPolyline(x, z, TAILRACE).dist <= 0.62);
    if (!nearRiverBank && !nearEddyRim && !nearTailrace) continue;
    if (riv.dist < riv.halfWidth * 0.90 || riv.inEddy > 0.06 || dEddy < 1.22) continue;
    if (insideFootprint(x, z, LAYOUT.bridge, 2.15, 0.92)) continue;
    if (isModern) {
      if (insideFootprint(x, z, LAYOUT.modernBuilding, 2.85, 2.25)) continue;
      if (distanceToPolyline(x, z, MODERN_BROOK).dist < 0.34) continue;
    } else if (isTrain) {
      if (isInsideTrainMountain2D(x, z, 2.30)) continue;
      if (isNearTrainTrack2D(x, z, 0.72)) continue;
      if (distanceToPolyline(x, z, MODERN_BROOK).dist < 0.34) continue;
    } else {
      if (insideFootprint(x, z, LAYOUT.mill, 1.55, 0.85)) continue;
      if (Math.hypot(x - MILL_POND.x, z - MILL_POND.z) < MILL_POND.r * 0.92) continue;
      if (distanceToPolyline(x, z, HEADRACE).dist < 0.56) continue;
    }
    if (getPathMask(x, z) > 0.48) continue;
    const y = getTerrainHeight(x, z) - 0.02;
    const sc = 0.68 + botRng() * 0.56;
    dummy.position.set(x, y, z);
    dummy.rotation.set((botRng() - 0.5) * 0.14, botRng() * Math.PI * 2, (botRng() - 0.5) * 0.14);
    dummy.scale.set(sc, sc * (0.85 + botRng() * 0.38), sc);
    dummy.updateMatrix();
    // Neutral subtle tint multiplier preserves both emerald sedge blades and chestnut cattail heads!
    const rV = botRng();
    const col = reedColors.add(({ value, tint }, c) => {
      const v = value[0] + rV * value[1];
      c.setRGB(v * tint[0], v * tint[1], v * tint[2]);
    });
    reedList.push({ mat: dummy.matrix.clone(), col });
  }
  const reedInst = new THREE.InstancedMesh(reedGeo, reedMat, reedList.length);
  reedInst.name = 'riverbankReedsAndCattails';
  reedInst.castShadow = false; // GTAO contact shadows ground reeds cleanly at 0 shadow-map cost!
  reedInst.receiveShadow = false;
  reedList.forEach((rd, i) => {
    reedInst.setMatrixAt(i, rd.mat);
    reedInst.setColorAt(i, rd.col);
  });
  reedInst.instanceMatrix.needsUpdate = true;
  if (reedInst.instanceColor) reedInst.instanceColor.needsUpdate = true;
  if (import.meta.hot) reedColors.watch(reedInst);
  group.add(reedInst);

  // C) Woodland Mushrooms / Toadstools tucked into shady mossy forest roots & damp stones!
  const mushGeo = track(createMushroomClusterGeo());
  const mushMat = track(new THREE.MeshLambertMaterial({
    color: 0xffffff,
    map: textures.mushroomAtlas,
    vertexColors: true,
  }));
  const mushList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  for (let i = 0; i < 260 && mushList.length < 72; i++) {
    const a = botRng() * Math.PI * 2;
    const r = 1.4 + Math.sqrt(botRng()) * 6.6;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    // Prefer mossy forest shade, damp creek margins, and village garden borders
    const inForestOrDamp = (x < -1.0 && z < 3.6) || getRiverSample(x, z).dist < 2.2 || (x > 3.5 && z < 1.8);
    if (!inForestOrDamp) continue;
    const y = getTerrainHeight(x, z) - 0.008;
    const sc = 0.78 + botRng() * 0.78;
    dummy.position.set(x, y, z);
    dummy.rotation.set((botRng() - 0.5) * 0.18, botRng() * Math.PI * 2, (botRng() - 0.5) * 0.18);
    dummy.scale.set(sc, sc * (0.85 + botRng() * 0.35), sc);
    dummy.updateMatrix();
    const v = 0.82 + botRng() * 0.30;
    mushList.push({ mat: dummy.matrix.clone(), col: new THREE.Color(v, v * 0.98, v * 0.94) });
  }
  const mushInst = new THREE.InstancedMesh(mushGeo, mushMat, mushList.length);
  mushInst.name = 'woodlandMushrooms';
  mushInst.castShadow = false;
  mushInst.receiveShadow = false;
  mushList.forEach((m, i) => {
    mushInst.setMatrixAt(i, m.mat);
    mushInst.setColorAt(i, m.col);
  });
  mushInst.instanceMatrix.needsUpdate = true;
  if (mushInst.instanceColor) mushInst.instanceColor.needsUpdate = true;
  group.add(mushInst);

  yield;

  // =========================================================================
  // 5. CHUNKY 3D EARTH CLODS, ROOTS & EMBEDDED STONES ALONG CUTAWAY CLIFF (1 draw call!)
  // =========================================================================
  const clodGeo = track(new THREE.IcosahedronGeometry(0.1, 1));
  const cPos = clodGeo.attributes.position;
  for (let i = 0; i < cPos.count; i++) {
    const vx = cPos.getX(i), vy = cPos.getY(i), vz = cPos.getZ(i);
    // Low-frequency lobes: a rounded lump with a few dents, not a faceted ball.
    const k = 0.82 + 0.2 * Math.sin(vx * 23 + 1.3) * Math.sin(vz * 19 + 0.4) + 0.14 * Math.sin(vy * 31 + vx * 17);
    cPos.setXYZ(i, vx * k, vy * k, vz * k);
  }
  clodGeo.computeVertexNormals();
  // The top quarter of the soil map (v near 1) is painted moss: keep the clods below it.
  const cUv = clodGeo.attributes.uv;
  for (let i = 0; i < cUv.count; i++) cUv.setY(i, cUv.getY(i) * 0.7);
  const clodMat = track(createSoilMaterial(textures, false));
  const clods: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const wallPt = new THREE.Vector3();
  const CLODS = 300;
  for (let i = 0; i < CLODS; i++) {
    const a = (i / CLODS) * Math.PI * 2 + (rng() - 0.5) * 0.02;
    // More clods low on the wall, where fallen soil collects.
    const fy = 0.22 + Math.pow(rng(), 0.6) * 0.72;
    const sc = 0.45 + rng() * 0.75;
    const flat = 0.6 + rng() * 0.3;
    const rx = rng() * 3, ry = rng() * 6, rz = rng() * 3;
    const tone = rng();
    getSoilWallPoint(a, fy, wallPt);
    if (wallPt.z < -1.8) continue; // the back of the island is behind the forest
    const riv = getRiverSample(wallPt.x, wallPt.z);
    if (riv.dist < riv.halfWidth * 1.15) continue;
    // Sunk into the wall by 40% of the radius: the clod sticks out and breaks the outline.
    const sink = 0.1 * sc * 0.4;
    dummy.position.set(wallPt.x - Math.cos(a) * sink, wallPt.y, wallPt.z - Math.sin(a) * sink);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(sc * 1.15, sc * flat, sc);
    dummy.updateMatrix();
    // Neutral multipliers on the soil map, in the range of the wall vertex colours.
    const col = new THREE.Color().setHSL(0.09, 0.1 + tone * 0.08, 0.5 + tone * 0.3);
    clods.push({ mat: dummy.matrix.clone(), col });
  }
  const clodInst = new THREE.InstancedMesh(clodGeo, clodMat, clods.length);
  clodInst.name = 'soilCutawayClods';
  // Small soil clods seated along the cutaway wall are grounded by GTAO & Contact Shadows (saves 12.2k shadow tris)
  clodInst.castShadow = false;
  clodInst.receiveShadow = true;
  clods.forEach((c, i) => {
    clodInst.setMatrixAt(i, c.mat);
    clodInst.setColorAt(i, c.col);
  });
  clodInst.instanceMatrix.needsUpdate = true;
  if (clodInst.instanceColor) clodInst.instanceColor.needsUpdate = true;
  group.add(clodInst);

  // --- Stones embedded in the wall: pale cobbles, more than half sunk into the soil (1 draw call) ---
  const stoneGeo = track(new THREE.IcosahedronGeometry(0.1, 1));
  const stPos = stoneGeo.attributes.position;
  for (let i = 0; i < stPos.count; i++) {
    const vx = stPos.getX(i), vy = stPos.getY(i), vz = stPos.getZ(i);
    // Broad flats and soft corners: a water-worn cobble.
    const k = 0.9 + 0.13 * Math.sin(vx * 14 + 0.7) * Math.cos(vz * 12 - 0.5) + 0.07 * Math.sin(vy * 21 + vz * 9);
    stPos.setXYZ(i, vx * k, vy * k * 0.78, vz * k);
  }
  stoneGeo.computeVertexNormals();
  const stoneMat = track(new THREE.MeshStandardMaterial({
    map: textures.rockColor,
    bumpMap: textures.rockBump,
    bumpScale: 0.12,
    roughness: 0.92,
    metalness: 0.0,
  }));
  const stoneRng = mulberry32(73301);
  const stones: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const STONES = 150;
  for (let i = 0; i < STONES; i++) {
    const a = (i / STONES) * Math.PI * 2 + (stoneRng() - 0.5) * 0.03;
    const fy = 0.16 + stoneRng() * 0.74;
    // Many small stones, few large ones.
    const sc = 0.28 + Math.pow(stoneRng(), 2.6) * 0.8;
    const rx = stoneRng() * 6, ry = stoneRng() * 6, rz = stoneRng() * 6;
    const wide = 0.85 + stoneRng() * 0.5;
    const tone = stoneRng();
    const warm = stoneRng();
    getSoilWallPoint(a, fy, wallPt);
    if (wallPt.z < -1.8) continue;
    const riv = getRiverSample(wallPt.x, wallPt.z);
    if (riv.dist < riv.halfWidth * 1.15) continue;
    // The centre lies 45% of the radius inside the wall: about a quarter of the stone shows.
    const sink = 0.1 * sc * 0.45;
    dummy.position.set(wallPt.x - Math.cos(a) * sink, wallPt.y, wallPt.z - Math.sin(a) * sink);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(sc * wide, sc * 0.8, sc);
    dummy.updateMatrix();
    // Grey limestone to warm sandstone, a little lighter than the soil round it.
    const col = new THREE.Color().setHSL(0.08 + warm * 0.05, 0.05 + warm * 0.12, 0.34 + tone * 0.26);
    stones.push({ mat: dummy.matrix.clone(), col });
  }
  const stoneInst = new THREE.InstancedMesh(stoneGeo, stoneMat, stones.length);
  stoneInst.name = 'soilWallStones';
  stoneInst.castShadow = false; // small and mostly buried: the wall shades them
  stoneInst.receiveShadow = true;
  stones.forEach((c, i) => {
    stoneInst.setMatrixAt(i, c.mat);
    stoneInst.setColorAt(i, c.col);
  });
  stoneInst.instanceMatrix.needsUpdate = true;
  if (stoneInst.instanceColor) stoneInst.instanceColor.needsUpdate = true;
  group.add(stoneInst);

  // --- Roots that come out of the soil below the turf and hang down the wall (1 merged mesh) ---
  // Each root is a tapered tube along a curve that follows the wall relief. About a third go back
  // into the soil lower down; the rest end free. A root is at least 0.02 thick at its base (more
  // than one pixel from the hero camera).
  const rootRng = mulberry32(88213);
  const ROOT_SEGS = 8;
  const ROOT_SIDES = 5;
  const rPos: number[] = [];
  const rCol: number[] = [];
  const rUv: number[] = [];
  const rIdx: number[] = [];
  const cRootBark = new THREE.Color(0x3d2f20);
  const cRootPale = new THREE.Color(0x7d6648);
  const rootCol = new THREE.Color();
  const ringPt = new THREE.Vector3();
  const addRoot = (a0: number, fy0: number, length: number, radius: number, drift: number, reenter: boolean): void => {
    const wallH = 0.78;
    const out = 0.015 + rootRng() * 0.04;
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k < 5; k++) {
      const t = k / 4;
      const a = a0 + drift * t + (rootRng() - 0.5) * 0.004;
      const fy = Math.min(0.97, fy0 + (length * t) / wallH);
      getSoilWallPoint(a, fy, wallPt);
      // In the soil at the start, clear of the wall in the middle, back in (or free) at the end.
      const lift = k === 0 ? -0.03 : k === 4 ? (reenter ? -0.03 : out * 0.4) : out * Math.sin(t * Math.PI) + 0.012;
      pts.push(new THREE.Vector3(wallPt.x + Math.cos(a) * lift, wallPt.y, wallPt.z + Math.sin(a) * lift));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const frames = curve.computeFrenetFrames(ROOT_SEGS, false);
    const pale = rootRng();
    const base = rPos.length / 3;
    for (let k = 0; k <= ROOT_SEGS; k++) {
      const t = k / ROOT_SEGS;
      const centre = curve.getPointAt(t);
      const rad = radius * (1 - 0.65 * t);
      rootCol.copy(cRootBark).lerp(cRootPale, pale * 0.6 + t * 0.3);
      for (let j = 0; j < ROOT_SIDES; j++) {
        const th = (j / ROOT_SIDES) * Math.PI * 2;
        ringPt.copy(centre)
          .addScaledVector(frames.normals[k], Math.cos(th) * rad)
          .addScaledVector(frames.binormals[k], Math.sin(th) * rad);
        rPos.push(ringPt.x, ringPt.y, ringPt.z);
        rCol.push(rootCol.r, rootCol.g, rootCol.b);
        rUv.push(j / ROOT_SIDES, t * length * 6);
      }
    }
    for (let k = 0; k < ROOT_SEGS; k++) {
      for (let j = 0; j < ROOT_SIDES; j++) {
        const p0 = base + k * ROOT_SIDES + j;
        const p1 = base + k * ROOT_SIDES + ((j + 1) % ROOT_SIDES);
        const q0 = p0 + ROOT_SIDES;
        const q1 = p1 + ROOT_SIDES;
        rIdx.push(p0, q0, p1, p1, q0, q1);
      }
    }
  };
  const ROOTS = 110;
  for (let i = 0; i < ROOTS; i++) {
    const a = (i / ROOTS) * Math.PI * 2 + (rootRng() - 0.5) * 0.04;
    const fy0 = 0.08 + rootRng() * 0.22;
    const length = 0.2 + rootRng() * 0.36;
    const radius = 0.01 + Math.pow(rootRng(), 2) * 0.012;
    const drift = (rootRng() - 0.5) * 0.02;
    const reenter = rootRng() < 0.35;
    const branch = rootRng() < 0.4;
    getSoilWallPoint(a, fy0, wallPt);
    if (wallPt.z < -1.8) continue;
    const riv = getRiverSample(wallPt.x, wallPt.z);
    if (riv.dist < riv.halfWidth * 1.3) continue;
    addRoot(a, fy0, length, radius, drift, reenter);
    // A side root leaves the main root part of the way down.
    if (branch) addRoot(a + drift * 0.4, fy0 + (length * 0.4) / 0.78, length * 0.55, Math.max(0.01, radius * 0.7), -drift * 1.6 + 0.012, false);
  }
  const rootGeo = track(new THREE.BufferGeometry());
  rootGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  rootGeo.setAttribute('color', new THREE.Float32BufferAttribute(rCol, 3));
  rootGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
  rootGeo.setIndex(rIdx);
  rootGeo.computeVertexNormals();
  const rootMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: textures.soilBump,
    bumpScale: 0.1,
    roughness: 0.9,
    metalness: 0.0,
  }));
  const rootMesh = new THREE.Mesh(rootGeo, rootMat);
  rootMesh.name = 'soilWallRoots';
  rootMesh.renderOrder = BACKDROP_RENDER_ORDER;
  rootMesh.receiveShadow = true;
  group.add(rootMesh);
}
