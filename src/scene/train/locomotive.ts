// Hero 4-6-0 steam locomotive: boiler, 12-spoke drivers, valve gear, pilot, and Victorian engineer's cab.
import * as THREE from 'three';
import { look, watchLook } from '../../look/layer';
import { TRACK_GAUGE } from '../trainTrack';
import { buildTrainEngineerGrandfather } from '../life';
import type { ProceduralTextureSet } from '../textures';
import type { TrainCarRig } from '../steamTrain';
import { MaterialBatcher } from './brushedPbr';
import { createArchedRoofGeo, createWindowArchHoodGeo, createWindowedSideWallGeo } from './wheelsAndBody';
import {
  addSculptedCoupler,
  addSculptedHeadlamp,
  createSculptedBellGeo,
  createSculptedSandDomeGeo,
  createSculptedSmokeboxDoorGeo,
  createSculptedSmokestackGeo,
  createSculptedSteamCylGeo,
  createSculptedSteamDomeGeo,
  latheProfile,
  makeBentTubeGeo,
} from './sculptedParts';

export interface TrainSharedCtx {
  group: THREE.Group;
  textures: ProceduralTextureSet;
  track: <T extends { dispose: () => void }>(obj: T) => T;
  getLightState: () => { nightLevel: number; tunnelDarkness: number };
  cars: TrainCarRig[];
  bogieAxleBindings: Array<{ carIndex: number; zLocal: number }>;
  trainMetalMat: THREE.Material;
  trainBrightMetalMat: THREE.Material;
  trainWoodMat: THREE.Material;
  trainMatteMat: THREE.Material;
  boilerIronMat: THREE.Material;
  smokeboxMat: THREE.Material;
  brassMat: THREE.Material;
  copperPipeMat: THREE.Material;
  steelRodMat: THREE.Material;
  crimsonBeamMat: THREE.Material;
  tenderMetalMat: THREE.Material;
  coalMat: THREE.Material;
  cabWoodMat: THREE.Material;
  boxcarWoodMat: THREE.Material;
  coachWoodMat: THREE.Material;
  darkTrimWoodMat: THREE.Material;
  interiorWoodMat: THREE.Material;
  seatVelvetMat: THREE.Material;
  curtainMat: THREE.Material;
  roofCanvasMat: THREE.Material;
  windowGlassMat: THREE.Material;
  interiorLampMat: THREE.Material;
  fireboxMat: THREE.Material;
  headlampMat: THREE.Material;
  tailLampMat: THREE.Material;
  softBox: THREE.BufferGeometry;
  subtleBevelBox: THREE.BufferGeometry;
  unitBox: THREE.BufferGeometry;
  unitCyl: THREE.BufferGeometry;
  unitSphere: THREE.BufferGeometry;
  coilRingGeo: THREE.BufferGeometry;
  shouldCastTrainShadow: (mat: THREE.Material) => boolean;
  driveR: number;
  crankR: number;
  halfGauge: number;
  drivePairUnifiedGeo: THREE.BufferGeometry;
  pilotPairUnifiedGeo: THREE.BufferGeometry;
  bogiePairUnifiedGeo: THREE.BufferGeometry;
}

export function buildLocomotive(ctx: TrainSharedCtx) {
  const {
    group, textures: _textures, track, cars, trainBrightMetalMat,
    boilerIronMat, smokeboxMat, brassMat, copperPipeMat, steelRodMat,
    crimsonBeamMat, cabWoodMat, darkTrimWoodMat, interiorWoodMat, roofCanvasMat,
    windowGlassMat, interiorLampMat, fireboxMat, headlampMat,
    softBox, subtleBevelBox, unitBox, unitCyl, unitSphere,
    shouldCastTrainShadow, driveR, crankR,
    drivePairUnifiedGeo, pilotPairUnifiedGeo,
  } = ctx;
  // =========================================================================
  // 2. HERO 4-6-0 STEAM LOCOMOTIVE (12-SPOKE DRIVERS, ARTICULATED VALVE GEAR, SPOKED PILOT!)
  // =========================================================================
  const locoRoot = new THREE.Group();
  locoRoot.name = 'steamLocomotive';
  const locoWheels: THREE.Object3D[] = [];
  const sideRods: THREE.Object3D[] = [];
  const mainRods: THREE.Object3D[] = [];
  const crossheads: THREE.Object3D[] = [];
  const locoBatch = new MaterialBatcher();

  // Beveled underframe chassis, crimson front buffer beam, bolted end-plates & sculpted Janney knuckle couplers!
  locoBatch.add(subtleBevelBox, smokeboxMat, [0, 0.16, 0.02], [0, 0, 0], [0.32, 0.09, 1.38]);
  locoBatch.add(softBox, crimsonBeamMat, [0, 0.155, 0.72], [0, 0, 0], [0.52, 0.092, 0.082]);
  for (const side of [-1, 1]) {
    // Forged end-caps & turned brass classification flag stanchions on front buffer beam!
    locoBatch.add(softBox, smokeboxMat, [side * 0.258, 0.155, 0.72], [0, 0, 0], [0.016, 0.096, 0.086]);
    const flagPost = latheProfile([[0.011, 0], [0.008, 0.012], [0.006, 0.082], [0.011, 0.092], [0.001, 0.104]], 10);
    locoBatch.add(flagPost, brassMat, [side * 0.225, 0.200, 0.72]);
    flagPost.dispose();
  }
  addSculptedCoupler(locoBatch, smokeboxMat, brassMat, 0.77, 1, 0.152);
  addSculptedCoupler(locoBatch, smokeboxMat, brassMat, -0.71, -1, 0.148);

  // Authentic Open-Frame Slatted Forged-Iron V-Pilot Cowcatcher (ZERO solid cone primitive!)
  {
    const apexZ = 0.995, baseZ = 0.745, topY = 0.148, botY = 0.026, halfW = 0.245;
    // Lower V-shaped forged iron rim & upper deck beam
    for (const side of [-1, 1]) {
      const botRim = makeBentTubeGeo([
        [0, botY, apexZ],
        [side * halfW * 0.52, botY + 0.002, (apexZ + baseZ) * 0.5 + 0.015],
        [side * halfW, botY + 0.004, baseZ],
      ], 0.010, 8, 6);
      locoBatch.add(botRim, smokeboxMat);
      botRim.dispose();
      const topRim = makeBentTubeGeo([
        [0, topY - 0.012, baseZ + 0.075],
        [side * halfW, topY - 0.012, baseZ],
      ], 0.010, 6, 6);
      locoBatch.add(topRim, crimsonBeamMat);
      topRim.dispose();
      // Rear vertical side brace connecting lower rim cleanly back to buffer beam
      const rearBrace = makeBentTubeGeo([
        [side * halfW, botY + 0.004, baseZ],
        [side * halfW, topY - 0.010, baseZ],
      ], 0.009, 4, 6);
      locoBatch.add(rearBrace, smokeboxMat);
      rearBrace.dispose();
    }
    // Central spine & 10 angled forged-iron slatted pilot bars converging to the V-nose!
    for (let i = -5; i <= 5; i++) {
      const f = i / 5;
      const af = Math.abs(f);
      const bx = f * halfW * 0.96;
      const bz = apexZ - af * (apexZ - baseZ);
      const tx = f * halfW * 0.92;
      const tz = (baseZ + 0.075) - af * 0.075;
      const bar = makeBentTubeGeo([
        [bx, botY + 0.004, bz],
        [(bx + tx) * 0.5, (botY + topY) * 0.5, (bz + tz) * 0.5],
        [tx, topY - 0.010, tz],
      ], i === 0 ? 0.011 : 0.0068, 6, 6);
      locoBatch.add(bar, boilerIronMat);
      bar.dispose();
    }
  }

  // Twin beveled running boards, brass handrails, smooth bent copper piping & Lathe-turned steam cylinders!
  const sculptedSteamCylGeo = createSculptedSteamCylGeo();
  const cylHeadBoltGeo = latheProfile([[0.068, 0], [0.064, 0.010], [0.048, 0.016], [0.018, 0.020], [0.001, 0.022]], 18);
  cylHeadBoltGeo.rotateX(Math.PI * 0.5);

  for (const side of [-1, 1]) {
    locoBatch.add(softBox, smokeboxMat, [side * 0.225, 0.29, 0.18], [0, 0, 0], [0.080, 0.024, 0.92]);
    // Brass handrail with curved drop ends & turned stanchion collars (NO floating spheres!)
    const hRailGeo = makeBentTubeGeo([
      [side * 0.215, 0.48, -0.24],
      [side * 0.215, 0.48,  0.18],
      [side * 0.215, 0.48,  0.60],
      [side * 0.195, 0.44,  0.65],
    ], 0.0075, 16, 8);
    locoBatch.add(hRailGeo, brassMat);
    hRailGeo.dispose();
    for (const hz of [-0.18, 0.08, 0.34, 0.56]) {
      const stGeo = latheProfile([[0.012, 0], [0.007, 0.012], [0.006, 0.036], [0.012, 0.044], [0.010, 0.052]], 10);
      stGeo.rotateZ(-side * Math.PI * 0.5);
      locoBatch.add(stGeo, brassMat, [side * 0.172, 0.48, hz]);
      stGeo.dispose();
    }

    // Smoothly bent hammered copper feedwater pipe + brass boiler check-valve clackbox (ZERO intersecting sticks!)
    const feedPipe = makeBentTubeGeo([
      [side * 0.205, 0.335, -0.25],
      [side * 0.205, 0.335,  0.22],
      [side * 0.208, 0.352,  0.34],
      [side * 0.192, 0.398,  0.37],
      [side * 0.172, 0.408,  0.37],
    ], 0.0095, 16, 8);
    locoBatch.add(feedPipe, copperPipeMat);
    feedPipe.dispose();
    // Turned brass boiler check-valve clackbox where feedwater enters the boiler!
    const clackGeo = latheProfile([[0.018, 0], [0.022, 0.012], [0.015, 0.028], [0.020, 0.036], [0.001, 0.044]], 12);
    clackGeo.rotateZ(-side * Math.PI * 0.5);
    locoBatch.add(clackGeo, brassMat, [side * 0.174, 0.408, 0.37]);
    clackGeo.dispose();

    // Secondary copper air-brake equalizer line running cleanly underneath the running board
    const airPipe = makeBentTubeGeo([
      [side * 0.200, 0.312, -0.24],
      [side * 0.200, 0.312,  0.36],
      [side * 0.195, 0.270,  0.42],
    ], 0.0065, 12, 6);
    locoBatch.add(airPipe, copperPipeMat);
    airPipe.dispose();

    // Smoothly curved copper sand pipe sweeping out of the sand dome skirt down toward the front driver!
    const sandPipe = makeBentTubeGeo([
      [side * 0.072, 0.575, 0.14],
      [side * 0.158, 0.520, 0.14],
      [side * 0.198, 0.395, 0.15],
      [side * 0.188, 0.275, 0.19],
      [side * 0.175, 0.195, 0.23],
    ], 0.0058, 14, 6);
    locoBatch.add(sandPipe, copperPipeMat);
    sandPipe.dispose();

    // Sculpted Lathe-turned ribbed steam cylinder + dished brass head + arched cast valve chest + drain cocks!
    locoBatch.add(sculptedSteamCylGeo, smokeboxMat, [side * 0.23, 0.145, 0.52]);
    locoBatch.add(cylHeadBoltGeo, brassMat, [side * 0.23, 0.145, 0.646]);
    locoBatch.add(cylHeadBoltGeo, brassMat, [side * 0.23, 0.145, 0.394], [Math.PI, 0, 0]);
    // Arched beveled cast-iron valve chest atop the cylinder + brass drain cocks underneath!
    const vcGeo = createArchedRoofGeo(0.098, 0.20, 0.024, 0.056);
    locoBatch.add(vcGeo, smokeboxMat, [side * 0.22, 0.188, 0.52]);
    vcGeo.dispose();
    for (const dcz of [0.46, 0.58]) {
      locoBatch.add(unitCyl, brassMat, [side * 0.23, 0.056, dcz], [0, 0, 0], [0.006, 0.024, 0.006]);
    }
  }
  sculptedSteamCylGeo.dispose();
  cylHeadBoltGeo.dispose();

  // Sculpted Lathe-Turned Two-Stage Westinghouse Air-Brake Compressor Pump on left boiler side!
  const pumpGeo = latheProfile([
    [0.030, -0.080],
    [0.036, -0.072],
    [0.036, -0.016], // lower air cylinder
    [0.024, -0.008], // center neck
    [0.024,  0.010],
    [0.038,  0.018], // upper steam cylinder with cooling ribs
    [0.038,  0.068],
    [0.032,  0.078],
    [0.016,  0.088],
    [0.001,  0.092],
  ], 16);
  locoBatch.add(pumpGeo, smokeboxMat, [-0.218, 0.415, -0.02]);
  pumpGeo.dispose();
  locoBatch.add(unitCyl, brassMat, [-0.218, 0.415, -0.02], [0, 0, 0], [0.040, 0.014, 0.040]);

  // 3 pairs of TRUE 12-SPOKE Baldwin driving wheels GPU-instanced (1 single draw call total instead of 9!)
  const driveZ = [0.22, -0.04, -0.30];
  const midDriveZ = -0.04;
  const driveWheelsInst = new THREE.InstancedMesh(drivePairUnifiedGeo, trainBrightMetalMat, driveZ.length);
  driveWheelsInst.castShadow = true;
  driveWheelsInst.frustumCulled = false;
  locoRoot.add(driveWheelsInst);

  for (const dz of driveZ) {
    // Cast-iron curved brake shoes + hanger brackets hugging the rear edge of all 6 driving wheels!
    for (const side of [-1, 1]) {
      const bx = side * (TRACK_GAUGE * 0.5);
      locoBatch.add(unitBox, smokeboxMat, [bx, driveR - 0.015, dz - 0.125], [0.15, 0, 0], [0.030, 0.072, 0.018]);
      locoBatch.add(unitCyl, smokeboxMat, [bx, driveR + 0.042, dz - 0.122], [0, 0, 0], [0.007, 0.088, 0.007]);
    }
  }

  // Detailed Front Pilot Truck (1 single unified draw call instead of 5!)
  {
    const pilotZ = 0.56;
    const pAx = new THREE.Group();
    pAx.position.set(0, 0.068, pilotZ);

    const pw = new THREE.Mesh(pilotPairUnifiedGeo, trainBrightMetalMat);
    pw.castShadow = false;
    pAx.add(pw);

    locoRoot.add(pAx);
    locoWheels.push(pAx);

    // Pilot truck equalizer side frames & journal boxes
    for (const side of [-1, 1]) {
      const sx = side * (TRACK_GAUGE * 0.5 + 0.028);
      locoBatch.add(softBox, smokeboxMat, [sx, 0.076, pilotZ], [0, 0, 0], [0.024, 0.036, 0.14]);
      locoBatch.add(softBox, smokeboxMat, [sx + side * 0.008, 0.068, pilotZ], [0, 0, 0], [0.028, 0.042, 0.044]);
    }
  }

  // Sculpted I-Beam Coupling Side Rods, Main Rods & Crossheads (left+right pre-merged -> 6 draw calls instead of 16!)
  const mainRodLen = 0.37; // center crankpin (-0.04) -> reciprocating crosshead (+0.33)!
  {
    const sRodGrp = new THREE.Group();
    const srb = new MaterialBatcher();
    const mRodGrp = new THREE.Group();
    const mrb = new MaterialBatcher();
    const xHeadGrp = new THREE.Group();
    const xcb = new MaterialBatcher();

    for (const side of [-1, 1] as const) {
      const sideX = side * (TRACK_GAUGE * 0.5 + 0.024);
      const rodX = sideX + side * 0.018;

      srb.add(unitBox, steelRodMat, [sideX, 0, 0], [0, 0, 0], [0.011, 0.014, 0.54]);
      srb.add(unitBox, steelRodMat, [sideX,  0.009, 0], [0, 0, 0], [0.016, 0.007, 0.56]);
      srb.add(unitBox, steelRodMat, [sideX, -0.009, 0], [0, 0, 0], [0.016, 0.007, 0.56]);
      for (const rz of [-0.26, 0.0, 0.26]) {
        srb.add(unitCyl, steelRodMat, [sideX, 0, rz], [0, 0, Math.PI * 0.5], [0.021, 0.022, 0.021]);
        srb.add(unitCyl, brassMat, [sideX + side * 0.005, 0, rz], [0, 0, Math.PI * 0.5], [0.013, 0.024, 0.013]);
        srb.add(unitCyl, brassMat, [sideX, 0.023, rz], [0, 0, 0], [0.006, 0.012, 0.006]);
      }

      mrb.add(unitBox, steelRodMat, [rodX, 0, mainRodLen * 0.5], [0, 0, 0], [0.011, 0.015, mainRodLen - 0.02]);
      mrb.add(unitBox, steelRodMat, [rodX,  0.0095, mainRodLen * 0.5], [0, 0, 0], [0.016, 0.0075, mainRodLen]);
      mrb.add(unitBox, steelRodMat, [rodX, -0.0095, mainRodLen * 0.5], [0, 0, 0], [0.016, 0.0075, mainRodLen]);
      mrb.add(unitCyl, steelRodMat, [rodX, 0, 0], [0, 0, Math.PI * 0.5], [0.023, 0.024, 0.023]);
      mrb.add(unitCyl, brassMat, [rodX + side * 0.006, 0, 0], [0, 0, Math.PI * 0.5], [0.014, 0.025, 0.014]);
      mrb.add(unitCyl, brassMat, [rodX, 0, mainRodLen], [0, 0, Math.PI * 0.5], [0.015, 0.022, 0.015]);

      xcb.add(unitBox, steelRodMat, [rodX, 0, 0], [0, 0, 0], [0.024, 0.046, 0.056]);
      xcb.add(unitCyl, brassMat, [rodX, 0, 0], [0, 0, Math.PI * 0.5], [0.011, 0.032, 0.011]);
      xcb.add(unitCyl, steelRodMat, [rodX, 0, 0.095], [Math.PI * 0.5, 0, 0], [0.009, 0.17, 0.009]);

      locoBatch.add(unitBox, steelRodMat, [rodX, driveR + 0.024, 0.34], [0, 0, 0], [0.016, 0.010, 0.22]);
      locoBatch.add(unitBox, steelRodMat, [rodX, driveR - 0.024, 0.34], [0, 0, 0], [0.016, 0.010, 0.22]);
      locoBatch.add(unitBox, smokeboxMat, [rodX - side * 0.010, driveR + 0.02, 0.23], [0, 0, 0], [0.032, 0.11, 0.024]);
      locoBatch.add(unitCyl, steelRodMat, [side * 0.215, 0.22, 0.34], [Math.PI * 0.5, 0, 0], [0.006, 0.20, 0.006]);
    }

    srb.flush(sRodGrp, track, false);
    sRodGrp.position.set(0, driveR - crankR, midDriveZ);
    locoRoot.add(sRodGrp);
    sideRods.push(sRodGrp);

    mrb.flush(mRodGrp, track, false);
    mRodGrp.position.set(0, driveR - crankR, midDriveZ);
    locoRoot.add(mRodGrp);
    mainRods.push(mRodGrp);

    xcb.flush(xHeadGrp, track, false);
    xHeadGrp.position.set(0, driveR, midDriveZ + mainRodLen);
    locoRoot.add(xHeadGrp);
    crossheads.push(xHeadGrp);
  }

  // Hammered brushed metallic boiler + riveted smokebox + Lathe-turned smokebox door with locking dogs, hinges & dart handles!
  const boilerGeo = track(new THREE.CylinderGeometry(0.185, 0.185, 0.86, 28));
  locoBatch.add(boilerGeo, boilerIronMat, [0, 0.40, 0.16], [Math.PI * 0.5, 0, 0]);
  const smokeboxGeo = track(new THREE.CylinderGeometry(0.193, 0.193, 0.28, 28));
  locoBatch.add(smokeboxGeo, smokeboxMat, [0, 0.40, 0.54], [Math.PI * 0.5, 0, 0]);

  const sculptedDoorGeo = createSculptedSmokeboxDoorGeo();
  locoBatch.add(sculptedDoorGeo, smokeboxMat, [0, 0.40, 0.672]);
  sculptedDoorGeo.dispose();

  // 12 radial forged iron locking dogs around the smokebox door perimeter + twin side door hinges!
  for (let d = 0; d < 12; d++) {
    const a = (d / 12) * Math.PI * 2;
    locoBatch.add(
      unitBox,
      boilerIronMat,
      [Math.cos(a) * 0.172, 0.40 + Math.sin(a) * 0.172, 0.706],
      [0, 0, a],
      [0.024, 0.011, 0.018]
    );
  }
  for (const hy of [0.33, 0.47]) {
    locoBatch.add(softBox, boilerIronMat, [0.165, hy, 0.704], [0, 0, 0], [0.056, 0.018, 0.020]);
  }
  // Turned brass embossed front numberplate medallion + crossed forged steel smokebox locking dart handles!
  const medGeo = latheProfile([[0.048, 0], [0.052, 0.008], [0.045, 0.015], [0.036, 0.018], [0.001, 0.020]], 20);
  medGeo.rotateX(Math.PI * 0.5);
  locoBatch.add(medGeo, brassMat, [0, 0.40, 0.768]);
  medGeo.dispose();
  locoBatch.add(unitCyl, steelRodMat, [0, 0.40, 0.790], [0, 0, 0.42], [0.006, 0.11, 0.006]);
  locoBatch.add(unitCyl, steelRodMat, [0, 0.40, 0.795], [0, 0, -0.78], [0.005, 0.085, 0.005]);

  const bandGeo = track(new THREE.TorusGeometry(0.189, 0.011, 8, 28));
  for (const bz of [-0.14, 0.04, 0.24, 0.41]) {
    locoBatch.add(bandGeo, brassMat, [0, 0.40, bz]);
  }

  // Continuous Lathe-Turned Cast-Iron Baldwin Cap-Stack Smokestack (with recessed dark soot bore & rolled brass crown!)
  const sculptedStackGeo = createSculptedSmokestackGeo();
  locoBatch.add(sculptedStackGeo, smokeboxMat, [0, 0.562, 0.54]);
  sculptedStackGeo.dispose();
  const stackRimGeo = track(new THREE.TorusGeometry(0.088, 0.012, 10, 26));
  locoBatch.add(stackRimGeo, brassMat, [0, 0.882, 0.54], [Math.PI * 0.5, 0, 0]);

  const stackTipAnchor = new THREE.Object3D();
  stackTipAnchor.position.set(0, 0.895, 0.54);
  locoRoot.add(stackTipAnchor);

  const cylSteamAnchor = new THREE.Object3D();
  cylSteamAnchor.position.set(-0.26, 0.16, 0.50);
  locoRoot.add(cylSteamAnchor);

  // 3 DISTINCT Historical Boiler-Top Castings:
  // (a) Turned Cast-Brass Locomotive Bell suspended inside a curved wrought-iron harp yoke!
  {
    const bellZ = 0.335;
    const bellY = 0.585;
    const harpGeo = makeBentTubeGeo([
      [-0.062, bellY - 0.012, bellZ],
      [-0.056, bellY + 0.055, bellZ],
      [-0.048, bellY + 0.095, bellZ],
      [ 0.048, bellY + 0.095, bellZ],
      [ 0.056, bellY + 0.055, bellZ],
      [ 0.062, bellY - 0.012, bellZ],
    ], 0.0068, 16, 6);
    locoBatch.add(harpGeo, smokeboxMat);
    harpGeo.dispose();
    const bellGeo = createSculptedBellGeo();
    locoBatch.add(bellGeo, brassMat, [0, bellY + 0.012, bellZ], [0.06, 0, 0]);
    bellGeo.dispose();
    // Bell clapper ball + top yoke crossbar
    locoBatch.add(unitSphere, brassMat, [0, bellY + 0.012, bellZ], [0, 0, 0], [0.011, 0.011, 0.011]);
    locoBatch.add(unitCyl, smokeboxMat, [0, bellY + 0.096, bellZ], [0, 0, Math.PI * 0.5], [0.008, 0.11, 0.008]);
  }
  // (b) Lathe-Turned Fluted Victorian Brass Sand Dome!
  const sandDomeGeo = createSculptedSandDomeGeo();
  locoBatch.add(sandDomeGeo, brassMat, [0, 0.568, 0.14]);
  sandDomeGeo.dispose();

  // (c) Lathe-Turned Tall Molded Brass Steam Dome + Twin Pop-Safety Valves + Multi-Chime Brass Steam Whistle!
  const steamDomeGeo = createSculptedSteamDomeGeo();
  locoBatch.add(steamDomeGeo, brassMat, [0, 0.568, -0.07]);
  steamDomeGeo.dispose();
  const whistleGeo = latheProfile([[0.006, 0], [0.014, 0.012], [0.015, 0.072], [0.011, 0.088], [0.001, 0.098]], 12);
  locoBatch.add(whistleGeo, brassMat, [0.062, 0.615, -0.145]);
  whistleGeo.dispose();
  const safetyGeo = latheProfile([[0.010, 0], [0.014, 0.016], [0.009, 0.044], [0.015, 0.056], [0.001, 0.064]], 10);
  locoBatch.add(safetyGeo, brassMat, [-0.052, 0.620, -0.135]);
  safetyGeo.dispose();

  // Sculpted Arched Victorian Oil Headlamp Housing + Parabolic Brass Reflector + Scalloped Chimney + Convex Lens!
  addSculptedHeadlamp(locoBatch, smokeboxMat, brassMat, headlampMat, windowGlassMat, 0, 0.602, 0.678);
  let head = look('light.trainHeadlamp');
  const headlampLight = new THREE.PointLight(head.color, head.intensity, head.distance, 2.0);
  // Lit at night and in a tunnel, whichever is brighter.
  const setHeadlamp = () => {
    const { nightLevel, tunnelDarkness } = ctx.getLightState();
    headlampLight.intensity = Math.max(head.intensity + nightLevel * head.night, tunnelDarkness * head.tunnel);
  };
  if (import.meta.hot) {
    watchLook(
      () => look('light.trainHeadlamp'),
      (h) => {
        head = h;
        headlampLight.color.set(h.color);
        headlampLight.distance = h.distance;
        setHeadlamp();
      },
    );
  }
  headlampLight.position.set(0, 0.58, 0.98);
  locoRoot.add(headlampLight);

  // === SOFTLY BEVELED HOLLOW VICTORIAN ENGINEER'S CAB WITH ARCHED EYEBROW MOLDINGS ===
  const cabLen = 0.54;
  const cabW = 0.51;
  const cabBaseY = 0.21;
  const cabWallH = 0.52;
  const cabZ = -0.45;
  const cabSideWallGeo = createWindowedSideWallGeo(cabLen, cabWallH, 0.032, [-0.11, 0.12], 0.155, 0.20, 0.18, 0.045);
  const cabArchHoodGeo = createWindowArchHoodGeo(0.155, 0.045);

  for (const side of [-1, 1]) {
    locoBatch.add(cabSideWallGeo, cabWoodMat, [side * (cabW * 0.5 - 0.016), cabBaseY, cabZ], [0, Math.PI * 0.5, 0]);
    // Softly beveled mahogany belt rail & upper cornice trim
    locoBatch.add(softBox, darkTrimWoodMat, [side * (cabW * 0.5 + 0.005), cabBaseY + 0.195, cabZ], [0, 0, 0], [0.020, 0.024, cabLen + 0.014]);
    locoBatch.add(softBox, darkTrimWoodMat, [side * (cabW * 0.5 + 0.004), cabBaseY + cabWallH - 0.022, cabZ], [0, 0, 0], [0.018, 0.030, cabLen + 0.014]);
    for (const wz of [-0.11, 0.12]) {
      // Slide open the engineer's rear side window on the camera-facing (+X) side so the old man leans comfortably by the sill!
      if (!(side === 1 && wz < 0)) {
        locoBatch.add(subtleBevelBox, windowGlassMat, [side * (cabW * 0.5 - 0.016), cabBaseY + 0.31, cabZ + wz], [0, 0, 0], [0.008, 0.21, 0.15]);
        locoBatch.add(softBox, darkTrimWoodMat, [side * (cabW * 0.5 - 0.004), cabBaseY + 0.30, cabZ + wz], [0, 0, 0], [0.015, 0.013, 0.155]);
      }
      // Curved arched wooden eyebrow molding over each cab window!
      locoBatch.add(cabArchHoodGeo, darkTrimWoodMat, [side * (cabW * 0.5 + 0.004), cabBaseY + 0.38, cabZ + wz], [0, Math.PI * 0.5, 0]);
    }
    // Beveled brass builder plaque + gold pinstripe!
    locoBatch.add(softBox, brassMat, [side * (cabW * 0.5 + 0.006), cabBaseY + 0.105, cabZ], [0, 0, 0], [0.012, 0.056, 0.130]);
    locoBatch.add(unitCyl, brassMat, [side * (cabW * 0.5 + 0.024), cabBaseY + 0.24, cabZ - cabLen * 0.5 + 0.01], [0, 0, 0], [0.008, 0.35, 0.008]);
    locoBatch.add(softBox, smokeboxMat, [side * (cabW * 0.5 - 0.01), cabBaseY - 0.06, cabZ - cabLen * 0.5 + 0.05], [0, 0, 0], [0.026, 0.11, 0.08]);
  }
  cabSideWallGeo.dispose();
  cabArchHoodGeo.dispose();

  const cabFrontGeo = createWindowedSideWallGeo(cabW - 0.04, cabWallH, 0.032, [-0.145, 0.145], 0.088, 0.27, 0.05, 0.044);
  locoBatch.add(cabFrontGeo, cabWoodMat, [0, cabBaseY, cabZ + cabLen * 0.5 - 0.016]);
  cabFrontGeo.dispose();
  for (const side of [-1, 1]) {
    locoBatch.add(subtleBevelBox, windowGlassMat, [side * 0.145, cabBaseY + 0.32, cabZ + cabLen * 0.5 - 0.016], [0, 0, 0], [0.085, 0.095, 0.008]);
  }

  // Real Recessed Cab Interior (floor, backhead, live firebox, brass gauges, notched throttle quadrant & seats!)
  locoBatch.add(subtleBevelBox, interiorWoodMat, [0, cabBaseY + 0.015, cabZ], [0, 0, 0], [cabW - 0.04, 0.028, cabLen - 0.02]);
  locoBatch.add(unitCyl, smokeboxMat, [0, 0.40, cabZ + 0.16], [Math.PI * 0.5, 0, 0], [0.16, 0.14, 0.16]);
  locoBatch.add(softBox, fireboxMat, [0, 0.31, cabZ + 0.085], [0, 0, 0], [0.12, 0.11, 0.026]);
  locoBatch.add(unitCyl, brassMat, [0, 0.50, cabZ + 0.085], [Math.PI * 0.5, 0, 0], [0.032, 0.018, 0.032]);
  // Shiny brass steam regulator/throttle lever + T-grip positioned directly inside the old man's gripping hand!
  locoBatch.add(unitCyl, brassMat, [0.074, 0.415, cabZ - 0.005], [-0.36, 0, 0], [0.0085, 0.18, 0.0085]);
  locoBatch.add(unitCyl, brassMat, [0.074, 0.478, cabZ - 0.037], [0, 0, Math.PI * 0.5], [0.0095, 0.056, 0.0095]);
  locoBatch.add(unitCyl, smokeboxMat, [0.074, 0.355, cabZ + 0.020], [0, 0, Math.PI * 0.5], [0.036, 0.012, 0.036]);
  for (const side of [-1, 1]) {
    locoBatch.add(softBox, darkTrimWoodMat, [side * 0.16, cabBaseY + 0.075, cabZ - 0.13], [0, 0, 0], [0.12, 0.11, 0.18]);
  }
  locoBatch.add(unitSphere, interiorLampMat, [0, cabBaseY + cabWallH - 0.02, cabZ - 0.04], [0, 0, 0], [0.032, 0.026, 0.032]);

  // Add the beloved Grandfather Engineer seated at the controls, centered in the open +X cab window!
  const engineerRig = buildTrainEngineerGrandfather(_textures, track);
  const engBaseY = 0.214;
  engineerRig.group.position.set(0.144, engBaseY, cabZ - 0.142);
  engineerRig.group.rotation.y = 0.10;
  engineerRig.group.scale.setScalar(0.72);
  engineerRig.headGroup.rotation.set(0.04, 0.30, 0.02);
  locoRoot.add(engineerRig.group);

  // Smoothly Beveled Brushed-Canvas Barrel-Vault Overhanging Cab Roof + Rolled Gutter Eaves + Soft Hatch!
  const cabRoofGeo = createArchedRoofGeo(cabW + 0.12, cabLen + 0.18, 0.082, 0.026);
  locoBatch.add(cabRoofGeo, roofCanvasMat, [0, cabBaseY + cabWallH - 0.005, cabZ - 0.02]);
  cabRoofGeo.dispose();
  for (const side of [-1, 1]) {
    // Rolled half-round rain gutter tube along cab roof eaves!
    locoBatch.add(unitCyl, darkTrimWoodMat, [side * (cabW * 0.5 + 0.062), cabBaseY + cabWallH + 0.006, cabZ - 0.02], [Math.PI * 0.5, 0, 0], [0.012, cabLen + 0.18, 0.012]);
  }
  // Sculpted arched-roof louvered sliding ventilator cupola on cab roof with brass slide rails (NO flat box!)
  const cabHatchRoof = createArchedRoofGeo(0.22, 0.24, 0.028, 0.014);
  locoBatch.add(cabHatchRoof, darkTrimWoodMat, [0, cabBaseY + cabWallH + 0.118, cabZ - 0.02]);
  cabHatchRoof.dispose();
  locoBatch.add(subtleBevelBox, cabWoodMat, [0, cabBaseY + cabWallH + 0.106, cabZ - 0.02], [0, 0, 0], [0.175, 0.028, 0.19]);
  for (const side of [-1, 1]) {
    locoBatch.add(unitCyl, brassMat, [side * 0.105, cabBaseY + cabWallH + 0.098, cabZ - 0.02], [Math.PI * 0.5, 0, 0], [0.005, 0.30, 0.005]);
  }

  locoBatch.flush(locoRoot, track, shouldCastTrainShadow);
  group.add(locoRoot);
  cars.push({
    root: locoRoot,
    arcOffset: 0.0,
    halfWheelbase: 0.48,
    wheels: locoWheels,
    wheelRadius: driveR,
  });

  return {
    locoRoot,
    sideRods,
    mainRods,
    crossheads,
    driveZ,
    midDriveZ,
    mainRodLen,
    driveWheelsInst,
    stackTipAnchor,
    cylSteamAnchor,
    setHeadlamp,
    engBaseY,
    engineerRig,
  };
}
