import * as THREE from 'three';
import { buildLocomotive, type TrainSharedCtx } from './train/locomotive';
import { buildTrainConsist } from './train/trainConsist';
import { lambertMaterial, standardMaterial, tinted, type Tinted } from '../look/material';
import { glowMaterial } from '../look/glow';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

import { RAIL_TOP_OFFSET, TRACK_DECK, TRACK_GAUGE, type TrainTrackSystem } from './trainTrack';
import { TRAIN_EVENT, TRAIN_SOUND, pushTrainEvent } from './trainSoundEvents';
import { TRAIN_BODY, TRAIN_CAR_STRIDE, TRAIN_WALKER } from './trainContact';
import { WIND_UNIFORMS } from './wind';
import type { ProceduralTextureSet } from './textures';
import { mergeIndexed, mergePart } from './mergeParts';
import type { TrainReload } from '../dev/reloadState';
import {
  MaterialBatcher,
  createBrushedMetalPBR,
  createBrushedRoofPBR,
  createBrushedWoodPBR,
} from './train/brushedPbr';
import {
  createDrivingWheelAssets,
  createRibbedBogieWheelAssets,
  mergeWheelPairGeo,
  placeCarOnTrack,
} from './train/wheelsAndBody';

export interface SteamTrainSystem {
  group: THREE.Group;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

export interface TrainCarRig {
  root: THREE.Group;
  /** Arc-length offset behind the locomotive's center along upperCurve (positive = behind). */
  arcOffset: number;
  halfWheelbase: number;
  wheels: THREE.Object3D[];
  wheelRadius: number;
}

export function* buildSteamTrain(
  scene: THREE.Object3D,
  _textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  trackSys: TrainTrackSystem
): Generator<void, SteamTrainSystem, void> {
  const group = new THREE.Group();
  group.name = 'steamTrain';

  // =========================================================================
  // 1. HAND-BRUSHED PROCEDURAL PBR MATERIALS + VERTEX-COLOR DRAW-CALL CONSOLIDATION!
  //    Merges 14 distinct train materials into 4 shared vertex-colored materials (-34 draw calls!)
  // =========================================================================
  const coachWoodPBR = createBrushedWoodPBR('coach', track);
  const roofPBR = createBrushedRoofPBR(track);
  const boilerPBR = createBrushedMetalPBR('boiler', track);
  const brassPBR = createBrushedMetalPBR('brass', track);

  // Unified vertex-colored materials for batched train rendering (preserves exact hues & PBR textures!)
  const trainMetalMat = track(standardMaterial('train.metal', { map: boilerPBR.map, roughnessMap: boilerPBR.roughnessMap }));

  const trainBrightMetalMat = track(standardMaterial('train.brightMetal', { roughnessMap: brassPBR.roughnessMap }));

  // Matte/satin hand-brushed Victorian coach/cab/boxcar wood uses MeshLambertMaterial (keeps full wood grain map, zero IBL/GGX/3-tap bump overhead!)
  const trainWoodMat = track(lambertMaterial('train.wood', { map: coachWoodPBR.map }));

  const trainMatteMat = track(lambertMaterial('train.matte'));

  // Tag materials (keys into MaterialBatcher.redirects — never drawn directly!)
  const boilerIronMat = track(new THREE.MeshBasicMaterial());
  const smokeboxMat = track(new THREE.MeshBasicMaterial());
  const brassMat = track(new THREE.MeshBasicMaterial());
  const copperPipeMat = track(new THREE.MeshBasicMaterial());
  const steelRodMat = track(new THREE.MeshBasicMaterial());
  const crimsonBeamMat = track(new THREE.MeshBasicMaterial());
  const tenderMetalMat = track(new THREE.MeshBasicMaterial());
  const coalMat = track(new THREE.MeshBasicMaterial());
  const cabWoodMat = track(new THREE.MeshBasicMaterial());
  const boxcarWoodMat = track(new THREE.MeshBasicMaterial());
  const coachWoodMat = track(new THREE.MeshBasicMaterial());
  const darkTrimWoodMat = track(new THREE.MeshBasicMaterial());
  const interiorWoodMat = track(new THREE.MeshBasicMaterial());
  const seatVelvetMat = track(new THREE.MeshBasicMaterial());
  const curtainMat = track(new THREE.MeshBasicMaterial());

  const batches = {
    'train.metal': trainMetalMat,
    'train.brightMetal': trainBrightMetalMat,
    'train.wood': trainWoodMat,
    'train.matte': trainMatteMat,
  };
  MaterialBatcher.redirects = new Map<THREE.Material, Tinted>([
    [boilerIronMat,   tinted('train.boiler', batches)],
    [smokeboxMat,     tinted('train.smokebox', batches)],
    [tenderMetalMat,  tinted('train.tender', batches)],
    [crimsonBeamMat,  tinted('train.crimsonBeam', batches)],
    [brassMat,        tinted('train.brass', batches)],
    [copperPipeMat,   tinted('train.copperPipe', batches)],
    [steelRodMat,     tinted('train.steelRod', batches)],
    [cabWoodMat,      tinted('train.cabWood', batches)],
    [boxcarWoodMat,   tinted('train.boxcarWood', batches)],
    [coachWoodMat,    tinted('train.coachWood', batches)],
    [darkTrimWoodMat, tinted('train.darkTrim', batches)],
    [interiorWoodMat, tinted('train.interiorWood', batches)],
    [seatVelvetMat,   tinted('train.seatVelvet', batches)],
    [curtainMat,      tinted('train.curtain', batches)],
    [coalMat,         tinted('train.coal', batches)],
  ]);

  // Matte brushed tarred-canvas roof stays its own textured MeshLambertMaterial
  const roofCanvasMat = track(lambertMaterial('train.roof', { map: roofPBR.map }));

  const windowGlass = glowMaterial('glow.coachWindow', { transparent: true });
  const windowGlassMat = track(windowGlass.material);

  const interiorLamp = glowMaterial('glow.coachLamp');
  const interiorLampMat = track(interiorLamp.material);

  const fireboxMat = track(new THREE.MeshStandardMaterial({
    color: 0xff6a1a,
    emissive: new THREE.Color(0xff5510),
    emissiveIntensity: 1.85,
    roughness: 0.35,
  }));

  const headlampGlass = glowMaterial('glow.trainHeadlamp');
  const headlampMat = track(headlampGlass.material);

  const tailLamp = glowMaterial('glow.trainTailLamp');
  const tailLampMat = track(tailLamp.material);

  // SOFTLY BEVELED SHARED PRIMITIVES (segments=1 -> 108 tris) + crisp unitBox (12 tris) for tiny <2cm trim & interior parts!
  const softBox = track(new RoundedBoxGeometry(1, 1, 1, 1, 0.12));
  const subtleBevelBox = track(new RoundedBoxGeometry(1, 1, 1, 1, 0.055));
  const unitBox = track(new THREE.BoxGeometry(1, 1, 1));
  const unitCyl = track(new THREE.CylinderGeometry(1, 1, 1, 10));
  const unitSphere = track(new THREE.SphereGeometry(1, 10, 8));
  const bogieAxleGeo = new THREE.CylinderGeometry(0.017, 0.017, TRACK_GAUGE + 0.058, 8);
  const driveAxleGeo = new THREE.CylinderGeometry(0.024, 0.024, TRACK_GAUGE + 0.05, 8);
  const coilRingGeo = track(new THREE.TorusGeometry(0.012, 0.0034, 5, 10));

  // Only major exterior structural materials cast dynamic shadows into dynDepthRT every frame
  // (skips interior velvet/curtains/coal, glass, lamps & tiny brass/copper trim -> ~75% fewer dynShadow tris, identical look!)
  const noShadowMats = new Set<THREE.Material>([
    trainMatteMat,
    trainBrightMetalMat,
    windowGlassMat,
    interiorLampMat,
    fireboxMat,
    headlampMat,
    tailLampMat,
  ]);
  const shouldCastTrainShadow = (mat: THREE.Material): boolean => !noShadowMats.has(mat);

  const driveR = 0.125;
  const crankR = 0.045;
  const halfGauge = TRACK_GAUGE * 0.5;
  const driveRightAssets = createDrivingWheelAssets(driveR, 1, crankR, track);
  const driveLeftAssets = createDrivingWheelAssets(driveR, -1, crankR, track);
  const pilotRightAssets = createRibbedBogieWheelAssets(0.068, 1, true, track);
  const pilotLeftAssets = createRibbedBogieWheelAssets(0.068, -1, true, track);
  const bogieRightAssets = createRibbedBogieWheelAssets(0.068, 1, false, track);
  const bogieLeftAssets = createRibbedBogieWheelAssets(0.068, -1, false, track);

  // Merge multi-color wheel pair parts into ONE vertex-colored geometry per wheel type (cuts 7 wheel draw calls -> 3!)
  const mergeColoredParts = (entries: Array<{ geo: THREE.BufferGeometry; hex: number }>): THREE.BufferGeometry => {
    const parts: THREE.BufferGeometry[] = [];
    for (const e of entries) {
      const g = mergePart(e.geo);
      if (!g.attributes.normal) g.computeVertexNormals();
      const cnt = g.attributes.position.count;
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(cnt * 2), 2));
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
      const c = new THREE.Color(e.hex);
      const arr = new Float32Array(cnt * 3);
      for (let i = 0; i < cnt; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    }
    const merged = mergeIndexed(parts, false)!;
    for (const p of parts) p.dispose();
    return merged;
  };

  const drivePairTiresGeo = mergeWheelPairGeo(driveLeftAssets.steelGeo, driveRightAssets.steelGeo, halfGauge);
  const drivePairCentersGeo = mergeWheelPairGeo(driveLeftAssets.centerGeo, driveRightAssets.centerGeo, halfGauge, driveAxleGeo);
  const drivePairCapsGeo = mergeWheelPairGeo(driveLeftAssets.brassGeo, driveRightAssets.brassGeo, halfGauge);
  const drivePairUnifiedGeo = track(mergeColoredParts([
    { geo: drivePairTiresGeo, hex: 0xd0ccc4 },
    { geo: drivePairCentersGeo, hex: 0xa83226 },
    { geo: drivePairCapsGeo, hex: 0xdcb464 },
  ]));
  drivePairTiresGeo.dispose(); drivePairCentersGeo.dispose(); drivePairCapsGeo.dispose();

  const pilotPairTiresGeo = mergeWheelPairGeo(pilotLeftAssets.steelGeo, pilotRightAssets.steelGeo, halfGauge);
  const pilotPairCentersGeo = mergeWheelPairGeo(pilotLeftAssets.centerGeo, pilotRightAssets.centerGeo, halfGauge, bogieAxleGeo);
  const pilotPairUnifiedGeo = track(mergeColoredParts([
    { geo: pilotPairTiresGeo, hex: 0xd0ccc4 },
    { geo: pilotPairCentersGeo, hex: 0xa83226 },
  ]));
  pilotPairTiresGeo.dispose(); pilotPairCentersGeo.dispose();

  const bogiePairTiresGeo = mergeWheelPairGeo(bogieLeftAssets.steelGeo, bogieRightAssets.steelGeo, halfGauge);
  const bogiePairCentersGeo = mergeWheelPairGeo(bogieLeftAssets.centerGeo, bogieRightAssets.centerGeo, halfGauge, bogieAxleGeo);
  const bogiePairUnifiedGeo = track(mergeColoredParts([
    { geo: bogiePairTiresGeo, hex: 0xd0ccc4 },
    { geo: bogiePairCentersGeo, hex: 0x5c5752 },
  ]));
  bogiePairTiresGeo.dispose(); bogiePairCentersGeo.dispose();
  bogieAxleGeo.dispose();
  driveAxleGeo.dispose();

  const cars: TrainCarRig[] = [];
  const bogieAxleBindings: Array<{ carIndex: number; zLocal: number }> = [];

  yield;

  let nightLevel = 0;
  let tunnelDarkness = 0;
  const trainCtx: TrainSharedCtx = {
    group, textures: _textures, track, getLightState: () => ({ nightLevel, tunnelDarkness }),
    cars, bogieAxleBindings, trainMetalMat, trainBrightMetalMat, trainWoodMat, trainMatteMat,
    boilerIronMat, smokeboxMat, brassMat, copperPipeMat, steelRodMat, crimsonBeamMat, tenderMetalMat, coalMat,
    cabWoodMat, boxcarWoodMat, coachWoodMat, darkTrimWoodMat, interiorWoodMat, seatVelvetMat, curtainMat,
    roofCanvasMat, windowGlassMat, interiorLampMat, fireboxMat, headlampMat, tailLampMat,
    softBox, subtleBevelBox, unitBox, unitCyl, unitSphere, coilRingGeo,
    shouldCastTrainShadow, driveR, crankR, halfGauge,
    drivePairUnifiedGeo, pilotPairUnifiedGeo, bogiePairUnifiedGeo,
  };
  const {
    locoRoot, sideRods, mainRods, crossheads, driveZ, midDriveZ, mainRodLen,
    driveWheelsInst, stackTipAnchor, cylSteamAnchor, setHeadlamp, engBaseY, engineerRig,
  } = buildLocomotive(trainCtx);
  yield;
  const { coachCarIndices, coachBodyInsts, bogieWheelsInst } = buildTrainConsist(trainCtx);
  scene.add(group);

  // =========================================================================
  // 6. PLACE TRAIN AT EXACT HERO CAPTURE POSE (t = 0)
  // =========================================================================
  const pF = new THREE.Vector3();
  const pR = new THREE.Vector3();
  const vDir = new THREE.Vector3();
  const vRight = new THREE.Vector3();
  const vUp = new THREE.Vector3();
  const mBasis = new THREE.Matrix4();
  const mWheelSpin = new THREE.Matrix4();
  const mWheelLocal = new THREE.Matrix4();
  const mWheelWorld = new THREE.Matrix4();

  const updateCarTransforms = (leadU: number, distTraveled: number) => {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const uCar = (((leadU - c.arcOffset / trackSys.trackLength) % 1) + 1) % 1;
      placeCarOnTrack(
        trackSys.trackCurve,
        trackSys.trackLength,
        uCar,
        c.halfWheelbase,
        c.root,
        pF,
        pR,
        vDir,
        vRight,
        vUp,
        mBasis
      );
      c.root.updateMatrix();
      if (c.wheels.length > 0) {
        const ang = distTraveled / c.wheelRadius;
        for (let w = 0; w < c.wheels.length; w++) {
          c.wheels[w].rotation.x = ang;
        }
      }
    }
    // Sync GPU-instanced 3-coach bodies directly from their car transforms (zero allocations!)
    for (let ci = 0; ci < coachCarIndices.length; ci++) {
      const mat = cars[coachCarIndices[ci]].root.matrix;
      for (let m = 0; m < coachBodyInsts.length; m++) {
        coachBodyInsts[m].setMatrixAt(ci, mat);
      }
    }
    for (let m = 0; m < coachBodyInsts.length; m++) {
      coachBodyInsts[m].instanceMatrix.needsUpdate = true;
    }

    // Sync ALL 20 spinning bogie wheelsets in 1 single InstancedMesh (zero allocations!)
    mWheelSpin.makeRotationX(distTraveled / 0.068);
    for (let b = 0; b < bogieAxleBindings.length; b++) {
      const bind = bogieAxleBindings[b];
      mWheelLocal.copy(mWheelSpin);
      mWheelLocal.setPosition(0, 0.068, bind.zLocal);
      mWheelWorld.multiplyMatrices(cars[bind.carIndex].root.matrix, mWheelLocal);
      bogieWheelsInst.setMatrixAt(b, mWheelWorld);
    }
    bogieWheelsInst.instanceMatrix.needsUpdate = true;

    // Sync 3 GPU-instanced locomotive driving wheelsets in 1 single InstancedMesh (zero allocations!)
    const crank = distTraveled / driveR;
    mWheelSpin.makeRotationX(crank);
    for (let d = 0; d < driveZ.length; d++) {
      mWheelLocal.copy(mWheelSpin);
      mWheelLocal.setPosition(0, driveR, driveZ[d]);
      driveWheelsInst.setMatrixAt(d, mWheelLocal);
    }
    driveWheelsInst.instanceMatrix.needsUpdate = true;

    // Exact coupled wheel + slider-crank valve-gear kinematics!
    const pinY = driveR - crankR * Math.cos(crank);
    const pinZ = midDriveZ - crankR * Math.sin(crank);
    const dy = driveR - pinY;
    const crossZ = pinZ + Math.sqrt(Math.max(0.001, mainRodLen * mainRodLen - dy * dy));
    // Pitch angle of main rod extending along +Z from (pinY, pinZ) to (driveR, crossZ)
    const rodPitch = -Math.atan2(dy, crossZ - pinZ);

    for (let s = 0; s < sideRods.length; s++) {
      sideRods[s].position.y = pinY;
      sideRods[s].position.z = pinZ;
      mainRods[s].position.y = pinY;
      mainRods[s].position.z = pinZ;
      mainRods[s].rotation.x = rodPitch;
      crossheads[s].position.z = crossZ;
    }
  };

  // Optional ?trainOffset=0..1 URL parameter lets inspection views jump the train anywhere along the grand loop
  let startUOffset = 0;
  if (typeof window !== 'undefined') {
    const rawOff = new URLSearchParams(window.location.search).get('trainOffset');
    if (rawOff !== null) {
      const parsed = Number(rawOff);
      if (Number.isFinite(parsed)) startUOffset = parsed;
    }
  }
  const initialU = (((trackSys.heroLocomotiveU + startUOffset) % 1) + 1) % 1;
  updateCarTransforms(initialU, startUOffset * trackSys.trackLength);
  group.updateMatrixWorld(true);

  // Each car's solid body in its own frame (x across, y up from the rail top, z along the track),
  // from its opaque meshes; the coaches' bodies are the shared instanced batch.
  const carBodies = cars.map((c, i) => {
    const body = new THREE.Box3();
    const part = new THREE.Box3();
    const toCar = c.root.matrixWorld.clone().invert();
    const rel = new THREE.Matrix4();
    const add = (m: THREE.Mesh, local: THREE.Matrix4) => {
      const mat = Array.isArray(m.material) ? m.material[0] : m.material;
      if (mat.transparent) return;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      body.union(part.copy(m.geometry.boundingBox!).applyMatrix4(local));
    };
    c.root.traverse((o) => {
      if (o instanceof THREE.Mesh) add(o, rel.multiplyMatrices(toCar, o.matrixWorld));
    });
    if (coachCarIndices.includes(i)) for (const m of coachBodyInsts) add(m, m.matrix);
    return body;
  });
  TRAIN_BODY.count = Math.min(cars.length, TRAIN_BODY.car.length / TRAIN_CAR_STRIDE);

  // =========================================================================
  // 7. DYNAMIC VOLUMETRIC BILLOWING STEAM PLUME + CYLINDER STEAM WISPS
  // =========================================================================
  const STACK_PUFFS = 38;
  const CYL_PUFFS = 10;
  const TOTAL_PUFFS = STACK_PUFFS + CYL_PUFFS;

  const baseQuad = track(new THREE.PlaneGeometry(1, 1));
  const steamGeo = track(new THREE.InstancedBufferGeometry());
  steamGeo.index = baseQuad.index;
  steamGeo.attributes.position = baseQuad.attributes.position;
  steamGeo.attributes.uv = baseQuad.attributes.uv;
  steamGeo.instanceCount = TOTAL_PUFFS;

  const aPosAge = new Float32Array(TOTAL_PUFFS * 4);
  const aParam = new Float32Array(TOTAL_PUFFS * 4);
  const posAgeAttr = new THREE.InstancedBufferAttribute(aPosAge, 4);
  posAgeAttr.setUsage(THREE.DynamicDrawUsage);
  const paramAttr = new THREE.InstancedBufferAttribute(aParam, 4);
  paramAttr.setUsage(THREE.DynamicDrawUsage);
  steamGeo.setAttribute('aPosAge', posAgeAttr);
  steamGeo.setAttribute('aParam', paramAttr);
  steamGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 3.5, 0), 14.0);

  interface PuffState {
    isCyl: boolean;
    age: number;
    life: number;
    seed: number;
    x: number; y: number; z: number;
    vx: number; vy: number; vz: number;
    baseR: number;
    maxOp: number;
  }

  const stackWorld = new THREE.Vector3();
  const cylWorld = new THREE.Vector3();
  stackTipAnchor.getWorldPosition(stackWorld);
  cylSteamAnchor.getWorldPosition(cylWorld);

  const puffStates: PuffState[] = [];
  const det = (n: number) => {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  };

  const initialStackU = (((initialU + 0.54 / trackSys.trackLength) % 1) + 1) % 1;
  const startInTunnel = trackSys.isInsideTunnelU(initialStackU);

  for (let i = 0; i < TOTAL_PUFFS; i++) {
    const isCyl = i >= STACK_PUFFS;
    const localIdx = isCyl ? i - STACK_PUFFS : i;
    const count = isCyl ? CYL_PUFFS : STACK_PUFFS;
    const age = (localIdx + det(i * 3.1) * 0.45) / count;
    const life = isCyl ? (1.4 + det(i * 7.3) * 0.6) : (3.4 + det(i * 5.7) * 1.1);
    const seed = det(i * 11.9) * 100.0;
    const origin = isCyl ? cylWorld : stackWorld;

    const riseH = isCyl ? 0.56 : 2.02;
    const driftX = isCyl ? -0.32 : 1.46;
    const driftZ = isCyl ? 0.10 : -0.78;

    const curlX = Math.sin(age * 7.8 + seed) * 0.14 * Math.pow(age, 0.7);
    const curlZ = Math.cos(age * 6.4 + seed * 1.3) * 0.14 * Math.pow(age, 0.7);

    const x = origin.x + driftX * Math.pow(age, 1.15) + curlX;
    const y = origin.y + riseH * Math.pow(age, 0.84);
    const z = origin.z + driftZ * Math.pow(age, 1.15) + curlZ;

    puffStates.push({
      isCyl,
      age,
      life,
      seed,
      x, y, z,
      vx: driftX / life + (det(i * 13.7) - 0.5) * 0.16,
      vy: riseH / life + (det(i * 17.1) - 0.5) * 0.12,
      vz: driftZ / life + (det(i * 23.3) - 0.5) * 0.16,
      baseR: isCyl ? (0.14 + det(i * 19.3) * 0.08) : (0.16 + det(i * 29.1) * 0.10),
      maxOp: startInTunnel ? 0.0 : (isCyl ? 0.17 : (i % 3 === 0 ? 0.36 : 0.24)),
    });
  }

  const syncPuffBuffers = () => {
    for (let i = 0; i < TOTAL_PUFFS; i++) {
      const p = puffStates[i];
      const a = p.age;
      const rad = p.baseR * (0.48 + Math.pow(a, 0.72) * 2.55);
      const fadeIn = Math.min(1, a / 0.10);
      const fadeOut = Math.pow(Math.max(0, 1.0 - Math.max(0, (a - 0.18) / 0.82)), 1.55);
      const op = p.maxOp * fadeIn * fadeOut;

      const i4 = i * 4;
      aPosAge[i4] = p.x;
      aPosAge[i4 + 1] = p.y;
      aPosAge[i4 + 2] = p.z;
      aPosAge[i4 + 3] = a;
      aParam[i4] = rad;
      aParam[i4 + 1] = op;
      aParam[i4 + 2] = p.seed;
      aParam[i4 + 3] = p.seed + a * 1.4;
    }
    posAgeAttr.needsUpdate = true;
    paramAttr.needsUpdate = true;
  };
  syncPuffBuffers();

  const steamUniforms = {
    uSunDir: { value: new THREE.Vector3(16.4, 15.4, -2.4).normalize() },
    uNight: { value: 0.0 },
    uTime: { value: 0.0 },
    uWindDir: WIND_UNIFORMS.uWindDir,
  };

  const steamMat = track(new THREE.ShaderMaterial({
    uniforms: steamUniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aPosAge;
      attribute vec4 aParam;

      varying vec2 vUv;
      varying float vAge;
      varying float vAlpha;
      varying float vSeed;
      varying vec3 vRight;
      varying vec3 vUp;

      void main() {
        vec3 center = aPosAge.xyz;
        float rad = aParam.x;
        float rot = aParam.w;

        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float cr = cos(rot), sr = sin(rot);
        vec3 rDir = camRight * cr + camUp * sr;
        vec3 uDir = -camRight * sr + camUp * cr;

        vec3 worldPos = center + rDir * (position.x * rad * 2.0) + uDir * (position.y * rad * 2.0);

        vUv = uv * 2.0 - 1.0;
        vAge = aPosAge.w;
        vAlpha = aParam.y;
        vSeed = aParam.z;
        vRight = rDir;
        vUp = uDir;

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uNight;
      uniform float uTime;

      varying vec2 vUv;
      varying float vAge;
      varying float vAlpha;
      varying float vSeed;
      varying vec3 vRight;
      varying vec3 vUp;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 3; i++) {
          v += a * vnoise(p);
          p = p * 2.05 + vec2(17.1, 31.4);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        float r2 = dot(vUv, vUv);
        if (r2 > 1.0) discard;

        vec2 p = vUv * 2.7 + vec2(vSeed * 0.37, vAge * 1.8 - uTime * 0.14);
        float turb = fbm(p) - 0.48;
        float radial = 1.0 - smoothstep(0.10, 0.96, sqrt(r2) + turb * 0.56);
        float alpha = radial * radial * vAlpha;
        if (alpha < 0.004) discard;

        float nz = sqrt(max(0.0, 1.0 - r2));
        vec3 nWorld = normalize(vRight * vUv.x + vUp * vUv.y + vec3(0.0, 0.35, 0.25) * nz);
        float ndl = dot(nWorld, uSunDir) * 0.5 + 0.5;

        vec3 dayShadow = vec3(0.32, 0.34, 0.37);
        vec3 dayLit    = vec3(0.82, 0.80, 0.76);
        vec3 nightCol  = vec3(0.14, 0.18, 0.26);
        vec3 col = mix(dayShadow, dayLit, smoothstep(0.18, 0.85, ndl));
        col = mix(col, nightCol, uNight * 0.78);

        gl_FragColor = vec4(col, alpha);
      }
    `,
  }));

  const steamMesh = new THREE.Mesh(steamGeo, steamMat);
  steamMesh.name = 'steamTrainPlume';
  steamMesh.frustumCulled = false;
  steamMesh.renderOrder = 7;
  scene.add(steamMesh);

  // =========================================================================
  // 8. LIVE ANIMATION LOOP (Unified Grand Loop: Viaduct -> Horseshoe -> Mountain Tunnel -> River Trestle -> Forest Climb!)
  // =========================================================================
  let currentU = initialU;
  let distTraveled = startUOffset * trackSys.trackLength;
  tunnelDarkness = trackSys.isInsideTunnelU(currentU) ? 1 : 0;
  const CRUISE_SPEED_MPS = 1.45;

  // Driving. The train cruises, and stops for a walker close in front on the track: two short
  // peeps, brakes (with a hiss) to rest ~2 m short of them, two peeps again every 3 s while they
  // stay close. Once they step off or walk on ahead (out of its zone) it waits, peeps once and
  // pulls away slowly. 1 unit is ~3.2 m.
  const STOP_GAP = 0.62;
  // It reacts to a walker inside its zone: the room it needs to stop from its speed at the service
  // rate, plus CLOSE (~3 m) beyond the stop point. At rest the zone is ~5 m; at cruise ~20 m.
  // Leaving it needs ZONE_SLACK more, so the edge does not flicker.
  const SERVICE_DECEL = 0.22;
  const CLOSE = 0.9;
  const ZONE_SLACK = 0.3;
  // The look ahead along the line covers the zone at cruise.
  const SIGHT = 7.0;
  const MAX_DECEL = 0.6;
  const DEPART_ACCEL = 0.09;
  // Brake and regulator come on and off at this rate (units/s³), so no change of pull is a jolt.
  const JERK = 0.4;
  const PEEP_EVERY = 3.0;
  const PEEP_SPACING = 0.3;
  const DEPART_WAIT = 1.5;
  // The walker is on the track when the loco would strike them (its half width and their radius,
  // a little to spare); someone at the foot of the deck beside it does not hold the train.
  // Leaving needs a little more.
  const locoBody = carBodies[0];
  const onTrackHalf = (locoBody.max.x - locoBody.min.x) * 0.5 + TRAIN_WALKER.radius + 0.04;
  const offTrackHalf = onTrackHalf + 0.05;
  let speed = CRUISE_SPEED_MPS;
  let accel = 0;
  let driveClock = 0;
  let seen = false;
  let held = false;
  let braking = false;
  let nextPeepAt = 0;
  let clearSince = -1;
  let departPeeped = false;
  // Probe hook (scratch/train/stop_probe.mjs): the drive state, when each peep and brake sounded
  // on the drive clock, and the car bodies and line table the walker and driver use.
  const drive = {
    speed: 0, gap: Infinity, seen: false, held: false, clock: 0, sNose: 0, chuffs: 0, clacks: 0,
    peeps: [] as number[], brakes: [] as number[], body: TRAIN_BODY, line: null as unknown,
  };
  group.userData.drive = drive;
  const peep = (count: number) => {
    for (let k = 0; k < count; k++) {
      pushTrainEvent(TRAIN_EVENT.peep, -k * PEEP_SPACING, stackWorld.x, stackWorld.y, stackWorld.z, 0);
      if (drive.peeps.length < 256) drive.peeps.push(driveClock + k * PEEP_SPACING);
    }
  };
  // The line as a table for the driver's look ahead: rail-top points every ~5 cm of arc.
  const sightN = Math.ceil(trackSys.trackLength / 0.05);
  const sightStep = trackSys.trackLength / sightN;
  const sightX = new Float32Array(sightN);
  const sightY = new Float32Array(sightN);
  const sightZ = new Float32Array(sightN);
  {
    const p = new THREE.Vector3();
    for (let i = 0; i < sightN; i++) {
      trackSys.trackCurve.getPointAt(i / sightN, p);
      sightX[i] = p.x;
      sightY[i] = p.y + RAIL_TOP_OFFSET;
      sightZ[i] = p.z;
    }
  }
  drive.line = { x: sightX, y: sightY, z: sightZ, step: sightStep, length: trackSys.trackLength };
  /** Arc distance from the loco's buffer beam (at arc sNose) to the walker's body, if they stand
   *  on the track within sight ahead; Infinity otherwise. */
  const walkerGapAhead = (sNose: number, halfWidth: number): number => {
    const w = TRAIN_WALKER;
    if (!w.active) return Infinity;
    let best = halfWidth * halfWidth;
    let bestS = NaN;
    const i1 = Math.ceil((sNose + SIGHT) / sightStep);
    for (let i = Math.floor((sNose - w.radius) / sightStep); i <= i1; i++) {
      const k = ((i % sightN) + sightN) % sightN;
      if (Math.abs(w.y - sightY[k]) > 0.35) continue;
      const dx = w.x - sightX[k], dz = w.z - sightZ[k];
      const d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; bestS = i * sightStep; }
    }
    return Number.isNaN(bestS) ? Infinity : Math.max(0, bestS - sNose - w.radius);
  };

  // Sound: slow, hypnotic Ghibli steam-breathing cadence (~2.7 plush breaths/s at cruise) and wide
  // rail-joint spacing (~28 m / 8.5 units, one soft carriage sway per car) so it NEVER ticks!
  const railCount = Math.max(3, Math.round(trackSys.trackLength / 8.5));
  const railLen = trackSys.trackLength / railCount;
  const BEAT = Math.PI * 1.35;
  let lastBeat = Math.floor(distTraveled / driveR / BEAT);
  let lastHalfBeat = Math.floor(distTraveled / driveR / BEAT - 0.5);
  // Arc position of the lead car's centre, unwrapped so joint indices only ever count up.
  const arcBase = trackSys.heroLocomotiveU * trackSys.trackLength;
  const lastJoint = new Float64Array(cars.length * 2);
  for (let i = 0; i < cars.length; i++) {
    for (let k = 0; k < 2; k++) {
      lastJoint[i * 2 + k] = Math.floor((arcBase + distTraveled - cars[i].arcOffset + (k === 0 ? 1 : -1) * cars[i].halfWheelbase) / railLen);
    }
  }
  const jointPos = new THREE.Vector3();
  // Whistle: one blow as the engine comes up to the tunnel mouth, ~3 s (4.4 units) short of it.
  // The train runs with u increasing, so it enters by the rear portal.
  const whistleArc = trackSys.tunnelRearPortal.u * trackSys.trackLength - 4.4;
  let lastWhistleLap = Math.floor((arcBase + distTraveled - whistleArc) / trackSys.trackLength);
  // Squeal: horizontal curve radius along the loop. Flanges start to bind below ~3.2 units (~10 m)
  // and are pressed hardest at the horseshoe's ~2.2 (~7 m).
  const CURVE_BINS = 512;
  const curveTight = new Float32Array(CURVE_BINS);
  {
    const ta = new THREE.Vector3();
    const tb = new THREE.Vector3();
    const du = 0.6 / trackSys.trackLength;
    for (let i = 0; i < CURVE_BINS; i++) {
      const u = i / CURVE_BINS;
      trackSys.trackCurve.getTangentAt((u - du + 1) % 1, ta);
      trackSys.trackCurve.getTangentAt((u + du) % 1, tb);
      const cos = (ta.x * tb.x + ta.z * tb.z) / (Math.hypot(ta.x, ta.z) * Math.hypot(tb.x, tb.z));
      const ang = Math.acos(Math.min(1, cos));
      const radius = ang > 1e-6 ? 1.2 / ang : 1e9;
      curveTight[i] = Math.max(0, Math.min(1, (3.2 - radius) / 1.0));
    }
  }
  let tunnelSound = trackSys.isInsideTunnelU((((currentU + 0.54 / trackSys.trackLength) % 1) + 1) % 1) ? 1 : 0;

  if (import.meta.hot) {
    // Dev: a full reload puts the train back where it ran, at its speed (src/dev/reloadState.ts).
    const reload: TrainReload = {
      read: () => ({
        dist: distTraveled, speed, accel, seen, held, braking, departPeeped,
        clearFor: clearSince < 0 ? -1 : driveClock - clearSince,
        peepIn: nextPeepAt - driveClock,
      }),
      write: (d) => {
        ({ speed, accel, seen, held, braking, departPeeped } = d);
        distTraveled = d.dist;
        clearSince = d.clearFor < 0 ? -1 : driveClock - d.clearFor;
        nextPeepAt = driveClock + d.peepIn;
        currentU = ((((arcBase + distTraveled) / trackSys.trackLength) % 1) + 1) % 1;
        // The sound counters start from the new place, so the jump plays no burst of chuffs,
        // clacks or a whistle.
        lastBeat = Math.floor(distTraveled / driveR / BEAT);
        lastHalfBeat = Math.floor(distTraveled / driveR / BEAT - 0.5);
        for (let i = 0; i < cars.length; i++) {
          for (let k = 0; k < 2; k++) {
            lastJoint[i * 2 + k] = Math.floor((arcBase + distTraveled - cars[i].arcOffset + (k === 0 ? 1 : -1) * cars[i].halfWheelbase) / railLen);
          }
        }
        lastWhistleLap = Math.floor((arcBase + distTraveled - whistleArc) / trackSys.trackLength);
        const stackU = (((currentU + 0.54 / trackSys.trackLength) % 1) + 1) % 1;
        tunnelDarkness = trackSys.isInsideTunnelU(stackU) || trackSys.isInsideTunnelU(currentU) ? 1 : 0;
        tunnelSound = trackSys.isInsideTunnelU(stackU) ? 1 : 0;
        setHeadlamp();
        const fromStack = stackWorld.clone();
        const fromCyl = cylWorld.clone();
        updateCarTransforms(currentU, distTraveled);
        locoRoot.updateMatrixWorld(false);
        stackTipAnchor.updateMatrixWorld(false);
        cylSteamAnchor.updateMatrixWorld(false);
        stackTipAnchor.getWorldPosition(stackWorld);
        cylSteamAnchor.getWorldPosition(cylWorld);
        // Smoke in the air moves with the engine, so no plume hangs where the train started.
        fromStack.subVectors(stackWorld, fromStack);
        fromCyl.subVectors(cylWorld, fromCyl);
        for (const p of puffStates) {
          const by = p.isCyl ? fromCyl : fromStack;
          p.x += by.x;
          p.y += by.y;
          p.z += by.z;
        }
        syncPuffBuffers();
      },
    };
    group.userData.reload = reload;
  }

  return {
    group,
    setNight: (nightE: number) => {
      nightLevel = nightE;
      windowGlass.setNight(nightE);
      interiorLamp.setNight(nightE);
      headlampGlass.setNight(nightE);
      tailLamp.setNight(nightE);
      setHeadlamp();
      steamUniforms.uNight.value = nightE;
    },
    update: (time: number, dt: number) => {
      const clampedDt = Math.min(dt, 0.05);
      driveClock += clampedDt;
      const sNose = arcBase + distTraveled + locoBody.max.z;
      const gap = walkerGapAhead(sNose, seen ? offTrackHalf : onTrackHalf);
      drive.sNose = sNose;
      const wasSeen = seen;
      const zone = STOP_GAP + CLOSE + (speed * speed) / (2 * SERVICE_DECEL) + (seen ? ZONE_SLACK : 0);
      seen = gap < zone;
      let want = 0;
      if (seen) {
        if (!wasSeen || driveClock >= nextPeepAt) {
          peep(2);
          nextPeepAt = driveClock + PEEP_EVERY;
        }
        held = true;
        clearSince = -1;
        departPeeped = false;
        // The deceleration that comes to rest exactly at the stop point, from the speed now.
        const room = gap - STOP_GAP;
        if (speed > 0) want = room > 1e-3 ? -Math.min(MAX_DECEL, (speed * speed) / (2 * room)) : -MAX_DECEL;
        if (want < -0.02 && !braking) {
          braking = true;
          pushTrainEvent(TRAIN_EVENT.brake, 0, stackWorld.x, stackWorld.y, stackWorld.z, 0);
          if (drive.brakes.length < 64) drive.brakes.push(driveClock);
        }
      } else if (held) {
        // Clear: wait (holding the speed it has), one peep, then away slowly back to cruise.
        braking = false;
        if (clearSince < 0) clearSince = driveClock;
        if (driveClock - clearSince >= DEPART_WAIT) {
          if (!departPeeped) {
            peep(1);
            departPeeped = true;
          }
          // Eases off over the last ~0.25 units/s so it settles into cruise without a jolt.
          want = DEPART_ACCEL * Math.min(1, (CRUISE_SPEED_MPS - speed) / 0.25 + 0.05);
          if (speed >= CRUISE_SPEED_MPS) held = false;
        }
      }
      // Someone stepping in closer than a service stop gets the emergency brake, applied fast.
      const jerkStep = (want <= -MAX_DECEL ? 5 * JERK : JERK) * clampedDt;
      accel = want < accel ? Math.max(want, accel - jerkStep) : Math.min(want, accel + jerkStep);
      speed = Math.min(CRUISE_SPEED_MPS, Math.max(0, speed + accel * clampedDt));
      if (speed === 0 && accel < 0) accel = 0;
      TRAIN_BODY.speed = speed;
      TRAIN_SOUND.roll = speed / CRUISE_SPEED_MPS;
      drive.speed = speed;
      drive.gap = gap;
      drive.seen = seen;
      drive.held = held;
      drive.clock = driveClock;
      const stepDist = speed * clampedDt;
      // An event `over` units of travel past its point happened that long ago in this step.
      const agoOf = (over: number) => (speed > 1e-4 ? Math.min(clampedDt, over / speed) : 0);
      distTraveled += stepDist;
      currentU = (currentU + stepDist / trackSys.trackLength) % 1;

      const stackU = (((currentU + 0.54 / trackSys.trackLength) % 1) + 1) % 1;
      const inTunnel = trackSys.isInsideTunnelU(stackU) || trackSys.isInsideTunnelU(currentU);
      const targetDark = inTunnel ? 1 : 0;
      tunnelDarkness += (targetDark - tunnelDarkness) * Math.min(1, clampedDt * 8.0);
      setHeadlamp();

      updateCarTransforms(currentU, distTraveled);
      locoRoot.updateMatrixWorld(false);
      stackTipAnchor.updateMatrixWorld(false);
      cylSteamAnchor.updateMatrixWorld(false);
      stackTipAnchor.getWorldPosition(stackWorld);
      cylSteamAnchor.getWorldPosition(cylWorld);

      TRAIN_SOUND.stackX = stackWorld.x;
      TRAIN_SOUND.stackY = stackWorld.y;
      TRAIN_SOUND.stackZ = stackWorld.z;
      const stackIn = trackSys.isInsideTunnelU(stackU) ? 1 : 0;
      tunnelSound += (stackIn - tunnelSound) * Math.min(1, clampedDt * 3.0);
      TRAIN_SOUND.tunnel = tunnelSound;
      const beat = Math.floor(distTraveled / driveR / BEAT);
      if (beat !== lastBeat) {
        pushTrainEvent(TRAIN_EVENT.chuff, agoOf(distTraveled - beat * BEAT * driveR), stackWorld.x, stackWorld.y, stackWorld.z, ((beat % 4) + 4) % 4);
        drive.chuffs++;
        lastBeat = beat;
      }
      // The rods knock twice a turn, at the half beats between the exhausts (after odd beats).
      const halfBeat = Math.floor(distTraveled / driveR / BEAT - 0.5);
      if (halfBeat !== lastHalfBeat) {
        if ((halfBeat & 1) === 1) pushTrainEvent(TRAIN_EVENT.clank, agoOf(distTraveled - (halfBeat + 0.5) * BEAT * driveR), stackWorld.x, stackWorld.y, stackWorld.z, 0);
        lastHalfBeat = halfBeat;
      }
      const whistleLap = Math.floor((arcBase + distTraveled - whistleArc) / trackSys.trackLength);
      if (whistleLap !== lastWhistleLap) {
        pushTrainEvent(TRAIN_EVENT.whistle, 0, stackWorld.x, stackWorld.y, stackWorld.z, 0);
        lastWhistleLap = whistleLap;
      }
      TRAIN_SOUND.squeal = 0;
      TRAIN_SOUND.carCount = Math.min(cars.length, TRAIN_SOUND.carDeck.length);
      for (let i = 0; i < cars.length; i++) {
        // One soft, muffled carriage sway per car (instead of 2 axles rattling separately -> minimal percussion!)
        {
          const sAxle = arcBase + distTraveled - cars[i].arcOffset;
          const j = Math.floor(sAxle / railLen);
          if (j !== lastJoint[i * 2]) {
            lastJoint[i * 2] = j;
            const uJ = (((j % railCount) + railCount) % railCount) / railCount;
            trackSys.trackCurve.getPointAt(uJ, jointPos);
            drive.clacks++;
            pushTrainEvent(TRAIN_EVENT.clack, agoOf(sAxle - j * railLen), jointPos.x, jointPos.y + RAIL_TOP_OFFSET, jointPos.z, trackSys.deckAtU(uJ));
          }
        }
        if (i < TRAIN_BODY.count) {
          // The car's body box in the world: centre, heading, and its height range widened by any grade.
          const m = cars[i].root.matrix.elements;
          const b = carBodies[i];
          const o = i * TRAIN_CAR_STRIDE;
          const lx = (b.min.x + b.max.x) * 0.5, ly = (b.min.y + b.max.y) * 0.5, lz = (b.min.z + b.max.z) * 0.5;
          const fh = Math.hypot(m[8], m[10]) || 1;
          const halfLen = (b.max.z - b.min.z) * 0.5;
          const halfH = (b.max.y - b.min.y) * 0.5 + halfLen * Math.abs(m[9]);
          const cy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
          TRAIN_BODY.car[o] = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
          TRAIN_BODY.car[o + 1] = m[2] * lx + m[6] * ly + m[10] * lz + m[14];
          TRAIN_BODY.car[o + 2] = m[8] / fh;
          TRAIN_BODY.car[o + 3] = m[10] / fh;
          TRAIN_BODY.car[o + 4] = halfLen;
          TRAIN_BODY.car[o + 5] = (b.max.x - b.min.x) * 0.5;
          TRAIN_BODY.car[o + 6] = cy - halfH;
          TRAIN_BODY.car[o + 7] = cy + halfH;
        }
        if (i < TRAIN_SOUND.carCount) {
          const cm = cars[i].root.matrix.elements;
          TRAIN_SOUND.carPos[i * 3] = cm[12];
          TRAIN_SOUND.carPos[i * 3 + 1] = cm[13];
          TRAIN_SOUND.carPos[i * 3 + 2] = cm[14];
          const uCar = ((((arcBase + distTraveled - cars[i].arcOffset) / trackSys.trackLength) % 1) + 1) % 1;
          TRAIN_SOUND.carDeck[i] = trackSys.deckAtU(uCar);
        }
        // The car pressed hardest into a curve squeals (judged at its leading axle, heard from its centre).
        const sLead = arcBase + distTraveled - cars[i].arcOffset + cars[i].halfWheelbase;
        const uLead = (((sLead / trackSys.trackLength) % 1) + 1) % 1;
        const tight = curveTight[Math.floor(uLead * CURVE_BINS) % CURVE_BINS];
        if (tight > TRAIN_SOUND.squeal && trackSys.deckAtU(uLead) !== TRACK_DECK.tunnel) {
          TRAIN_SOUND.squeal = tight;
          const m = cars[i].root.matrix.elements;
          TRAIN_SOUND.squealX = m[12];
          TRAIN_SOUND.squealY = m[13];
          TRAIN_SOUND.squealZ = m[14];
        }
      }

      fireboxMat.emissiveIntensity = (1.85 + nightLevel * 1.6) * (0.92 + 0.08 * Math.sin(time * 9.3) + 0.05 * Math.cos(time * 14.7));

      // Live locomotive engineer animation: subtle cab chug bounce, scanning rails ahead & smiling out the open window!
      const chugCadence = distTraveled / driveR;
      engineerRig.group.position.y = engBaseY + Math.sin(chugCadence * 2.0) * 0.0028;
      engineerRig.group.rotation.z = Math.sin(time * 1.6) * 0.018;
      // Gently alternates between watching the rails straight ahead (+0.08) and glancing out the open window (+0.42)!
      const glanceWave = 0.5 + 0.5 * Math.sin(time * 0.55 - 0.6);
      engineerRig.headGroup.rotation.y = 0.06 + Math.pow(glanceWave, 2.2) * 0.42;
      engineerRig.headGroup.rotation.x = 0.04 + Math.sin(time * 1.15) * 0.045;
      engineerRig.headGroup.rotation.z = Math.sin(time * 0.85) * 0.035;
      engineerRig.pipeEmberMat.emissiveIntensity = (1.35 + nightLevel * 1.8) * (0.88 + 0.12 * Math.sin(time * 3.1));

      steamUniforms.uTime.value = time;
      const windX = 0.42 + WIND_UNIFORMS.uWindDir.value.x * 0.18;
      const windZ = -0.34 + WIND_UNIFORMS.uWindDir.value.y * 0.18;

      for (let i = 0; i < TOTAL_PUFFS; i++) {
        const p = puffStates[i];
        p.age += clampedDt / p.life;
        if (p.age >= 1.0) {
          p.age -= 1.0;
          const orig = p.isCyl ? cylWorld : stackWorld;
          p.x = orig.x + (Math.sin(time * 7.1 + p.seed) * 0.025);
          p.y = orig.y;
          p.z = orig.z + (Math.cos(time * 6.3 + p.seed) * 0.025);
          // Suppress fresh stack puffs while the smokestack is inside the mountain tunnel so smoke never pokes through solid rock!
          p.maxOp = inTunnel ? 0.0 : (p.isCyl ? 0.17 : (i % 3 === 0 ? 0.36 : 0.24));
          p.vx = (p.isCyl ? -0.18 : windX) + Math.sin(p.seed * 3.1 + time) * 0.09;
          p.vy = (inTunnel ? 0.08 : (p.isCyl ? 0.44 : 0.72)) + Math.cos(p.seed * 2.7) * 0.08;
          p.vz = (p.isCyl ? 0.08 : windZ) + Math.cos(p.seed * 4.3 + time) * 0.09;
        } else {
          const drag = Math.max(0.35, 1.0 - p.age * 0.55);
          p.x += (p.vx + Math.sin(time * 1.4 + p.seed + p.age * 5.0) * 0.08) * clampedDt;
          p.y += p.vy * drag * clampedDt;
          p.z += (p.vz + Math.cos(time * 1.2 + p.seed + p.age * 4.5) * 0.08) * clampedDt;
        }
      }
      syncPuffBuffers();
    },
  };
}

if (import.meta.hot) {
  const hot = import.meta.hot;
  import.meta.hot.accept((next) => {
    void import('../dev/hotSection').then((s) => s.updateSection('steamTrain', next, true, (why) => hot.invalidate(why)));
  });
}
