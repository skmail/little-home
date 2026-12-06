// Steam train consist: coal tender, freight boxcar, and three Victorian clerestory passenger coaches.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { TrainSharedCtx } from './locomotive';
import { MaterialBatcher } from './brushedPbr';
import {
  addDetailedBogieTruck,
  createArchedRoofGeo,
  createGableRoofGeo,
  createWindowArchHoodGeo,
  createWindowedSideWallGeo,
} from './wheelsAndBody';
import {
  addSculptedCoupler,
  addSculptedMarkerLantern,
  createIrregularCoalShardGeo,
  createOrganicCoalMoundGeo,
  createSculptedRoofVentGeo,
  createSpokedBrakeWheelGeo,
  latheProfile,
  makeBentTubeGeo,
} from './sculptedParts';

export function buildTrainConsist(ctx: TrainSharedCtx) {
  const {
    group, track, cars, bogieAxleBindings, trainBrightMetalMat,
    boilerIronMat, smokeboxMat, brassMat, steelRodMat, crimsonBeamMat, tenderMetalMat, coalMat,
    cabWoodMat, boxcarWoodMat, coachWoodMat, darkTrimWoodMat, interiorWoodMat,
    seatVelvetMat, curtainMat, roofCanvasMat, windowGlassMat,
    interiorLampMat, tailLampMat,
    softBox, subtleBevelBox, unitBox, unitCyl, unitSphere, coilRingGeo,
    shouldCastTrainShadow, bogiePairUnifiedGeo,
  } = ctx;
  // =========================================================================
  // 3. WEATHERED BRUSHED-IRON COAL TENDER (BEVELED COPING + MULTI-CHUNK COAL!)
  // =========================================================================
  {
    const tendRoot = new THREE.Group();
    tendRoot.name = 'steamTrainTender';
    const tWheels: THREE.Object3D[] = [];
    const tBatch = new MaterialBatcher();

    const tW = 0.46, tL = 0.82;
    tBatch.add(subtleBevelBox, smokeboxMat, [0, 0.15, 0], [0, 0, 0], [0.46, 0.068, 0.90]);
    tBatch.add(softBox, crimsonBeamMat, [0, 0.15, -0.455], [0, 0, 0], [0.48, 0.068, 0.028]);
    addSculptedCoupler(tBatch, smokeboxMat, brassMat, 0.465, 1, 0.148);
    addSculptedCoupler(tBatch, smokeboxMat, brassMat, -0.465, -1, 0.148);

    tBatch.add(subtleBevelBox, tenderMetalMat, [0, 0.24, -0.02], [0, 0, 0], [tW, 0.14, tL]);
    for (const side of [-1, 1]) {
      tBatch.add(subtleBevelBox, tenderMetalMat, [side * (tW * 0.5 - 0.018), 0.38, -0.02], [0, 0, 0], [0.038, 0.21, tL]);
      // Soft rolled tubular flared coping lip (eliminates sharp knife edge!)
      tBatch.add(softBox, tenderMetalMat, [side * (tW * 0.5 + 0.010), 0.495, -0.02], [0, 0, -side * 0.35], [0.048, 0.034, tL + 0.04]);
      tBatch.add(unitCyl, smokeboxMat, [side * (tW * 0.5 + 0.028), 0.506, -0.02], [Math.PI * 0.5, 0, 0], [0.011, tL + 0.05, 0.011]);
      for (const rz of [-0.36, -0.14, 0.08, 0.30]) {
        tBatch.add(softBox, smokeboxMat, [side * (tW * 0.5 + 0.005), 0.34, rz], [0, 0, 0], [0.014, 0.31, 0.020]);
      }
      tBatch.add(softBox, brassMat, [side * (tW * 0.5 + 0.005), 0.33, -0.02], [0, 0, 0], [0.007, 0.016, tL - 0.06]);
      // Curved bent brass grab-iron at front & rear corners of tender
      const tGrab = makeBentTubeGeo([
        [side * (tW * 0.5 + 0.002), 0.22, 0.38],
        [side * (tW * 0.5 + 0.024), 0.24, 0.39],
        [side * (tW * 0.5 + 0.024), 0.45, 0.39],
        [side * (tW * 0.5 + 0.002), 0.47, 0.38],
      ], 0.006, 10, 6);
      tBatch.add(tGrab, brassMat);
      tGrab.dispose();
    }
    tBatch.add(subtleBevelBox, tenderMetalMat, [0, 0.38, -0.415], [0, 0, 0], [tW, 0.21, 0.038]);
    tBatch.add(softBox, tenderMetalMat, [0, 0.495, -0.43], [0.35, 0, 0], [tW + 0.05, 0.034, 0.048]);
    tBatch.add(subtleBevelBox, tenderMetalMat, [0, 0.46, -0.31], [0, 0, 0], [tW - 0.06, 0.03, 0.20]);
    // Lathe-turned cast-iron water tank filler hatch dome with hinged lid & curved brass handle!
    const hatchGeo = latheProfile([[0.078, 0], [0.074, 0.018], [0.068, 0.022], [0.072, 0.038], [0.056, 0.048], [0.001, 0.052]], 18);
    tBatch.add(hatchGeo, smokeboxMat, [0, 0.472, -0.32]);
    hatchGeo.dispose();
    const hHandle = makeBentTubeGeo([
      [-0.036, 0.520, -0.32],
      [-0.026, 0.544, -0.32],
      [ 0.026, 0.544, -0.32],
      [ 0.036, 0.520, -0.32],
    ], 0.005, 8, 6);
    tBatch.add(hHandle, brassMat);
    hHandle.dispose();

    for (const lx of [0.10, 0.18]) {
      tBatch.add(unitCyl, smokeboxMat, [lx, 0.34, -0.445], [0, 0, 0], [0.007, 0.34, 0.007]);
    }
    for (let r = 0; r < 5; r++) {
      tBatch.add(unitCyl, smokeboxMat, [0.14, 0.20 + r * 0.068, -0.445], [0, 0, Math.PI * 0.5], [0.006, 0.085, 0.006]);
    }

    // Organic Fractured Anthracite Coal Mound + 4 Unique Sheared Irregular Coal Shard Archetypes (ZERO regular dice!)
    const coalMoundGeo = createOrganicCoalMoundGeo();
    tBatch.add(coalMoundGeo, coalMat, [0, 0.445, 0.08]);
    coalMoundGeo.dispose();
    const shardGeos = [0, 1, 2, 3].map((sd) => createIrregularCoalShardGeo(sd + 1.7));
    for (let k = 0; k < 48; k++) {
      const h1 = Math.sin(k * 12.9898 + 4.14) * 43758.5453;
      const h2 = Math.sin(k * 78.233 + 1.91) * 43758.5453;
      const h3 = Math.sin(k * 37.719 + 9.23) * 43758.5453;
      const r1 = h1 - Math.floor(h1);
      const r2 = h2 - Math.floor(h2);
      const r3 = h3 - Math.floor(h3);
      const lx = (r1 - 0.5) * 0.33;
      const lz = 0.08 + (r2 - 0.5) * 0.46;
      const nx = lx / 0.195, nz = (lz - 0.08) / 0.27;
      const dome = Math.max(0, 1 - (nx * nx + nz * nz) * 0.82);
      const ly = 0.455 + Math.pow(dome, 0.8) * 0.115 + (r3 - 0.5) * 0.022;
      const sc = 0.62 + r3 * 0.72;
      tBatch.add(
        shardGeos[k % shardGeos.length],
        coalMat,
        [lx, ly, lz],
        [r1 * 6.28, r2 * 6.28, r3 * 6.28],
        [sc, sc * (0.75 + r1 * 0.35), sc]
      );
    }
    for (const sg of shardGeos) sg.dispose();

    const tendCarIdx = cars.length;
    addDetailedBogieTruck(
      tendCarIdx, tBatch, 0.24,
      coilRingGeo, unitBox,
      boilerIronMat, steelRodMat, smokeboxMat, bogieAxleBindings
    );
    addDetailedBogieTruck(
      tendCarIdx, tBatch, -0.24,
      coilRingGeo, unitBox,
      boilerIronMat, steelRodMat, smokeboxMat, bogieAxleBindings
    );

    tBatch.flush(tendRoot, track, shouldCastTrainShadow);
    group.add(tendRoot);
    cars.push({
      root: tendRoot,
      arcOffset: 1.24,
      halfWheelbase: 0.28,
      wheels: tWheels,
      wheelRadius: 0.068,
    });
  }

  // =========================================================================
  // 4. WEATHERED HAND-BRUSHED WOODEN FREIGHT BOXCAR (BEVELED BODY + ROOF RIBS!)
  // =========================================================================
  {
    const boxRoot = new THREE.Group();
    boxRoot.name = 'steamTrainBoxcar';
    const bWheels: THREE.Object3D[] = [];
    const bBatch = new MaterialBatcher();

    const bW = 0.50, bH = 0.47, bL = 1.08;
    bBatch.add(subtleBevelBox, smokeboxMat, [0, 0.15, 0], [0, 0, 0], [bW - 0.02, 0.065, bL + 0.08]);
    // Underframe Westinghouse air-brake reservoir tank + queen-post truss rods & central turnbuckles!
    bBatch.add(unitCyl, smokeboxMat, [-0.09, 0.098, 0.02], [Math.PI * 0.5, 0, 0], [0.032, 0.24, 0.032]);
    for (const side of [-1, 1]) {
      bBatch.add(unitCyl, smokeboxMat, [side * 0.16, 0.095, 0], [Math.PI * 0.5, 0, 0], [0.007, 0.62, 0.007]);
      bBatch.add(unitCyl, brassMat, [side * 0.16, 0.095, 0], [Math.PI * 0.5, 0, 0], [0.012, 0.052, 0.012]); // turnbuckle!
      for (const qz of [-0.16, 0.16]) {
        bBatch.add(softBox, smokeboxMat, [side * 0.16, 0.12, qz], [0, 0, 0], [0.016, 0.055, 0.016]);
      }
    }
    addSculptedCoupler(bBatch, smokeboxMat, brassMat, 0.575, 1, 0.148);
    addSculptedCoupler(bBatch, smokeboxMat, brassMat, -0.575, -1, 0.148);

    // Softly beveled boxcar wooden body (zero razor-sharp box corners!)
    const bodyGeo = new RoundedBoxGeometry(bW, bH, bL, 2, 0.018);
    const bPos = bodyGeo.attributes.position;
    const bUv = bodyGeo.attributes.uv;
    for (let i = 0; i < bPos.count; i++) {
      bUv.setXY(i, (bPos.getZ(i) + bPos.getX(i)) * 1.45, bPos.getY(i) * 1.45);
    }
    bBatch.add(bodyGeo, boxcarWoodMat, [0, 0.415, 0]);
    bodyGeo.dispose();

    const rollerWheelGeo = latheProfile([[0.016, -0.005], [0.012, -0.002], [0.012, 0.002], [0.016, 0.005], [0.001, 0.005]], 14);
    rollerWheelGeo.rotateZ(Math.PI * 0.5);

    for (const side of [-1, 1]) {
      bBatch.add(softBox, darkTrimWoodMat, [side * (bW * 0.5 + 0.006), 0.195, 0], [0, 0, 0], [0.020, 0.036, bL + 0.01]);
      bBatch.add(softBox, darkTrimWoodMat, [side * (bW * 0.5 + 0.006), 0.635, 0], [0, 0, 0], [0.020, 0.032, bL + 0.01]);
      for (const rz of [-0.525, -0.34, -0.19, 0.19, 0.34, 0.525]) {
        bBatch.add(softBox, darkTrimWoodMat, [side * (bW * 0.5 + 0.007), 0.415, rz], [0, 0, 0], [0.018, bH, 0.028]);
      }
      // Sliding door with softly beveled stiles, flanged overhead iron hanger rollers & forged latch crank!
      const doorX = side * (bW * 0.5 + 0.016);
      bBatch.add(subtleBevelBox, cabWoodMat, [doorX, 0.41, 0], [0, 0, 0], [0.024, 0.41, 0.35]);
      bBatch.add(softBox, darkTrimWoodMat, [doorX + side * 0.009, 0.605, 0], [0, 0, 0], [0.012, 0.024, 0.35]);
      bBatch.add(softBox, darkTrimWoodMat, [doorX + side * 0.009, 0.215, 0], [0, 0, 0], [0.012, 0.024, 0.35]);
      bBatch.add(softBox, darkTrimWoodMat, [doorX + side * 0.009, 0.41, 0], [0, 0, 0], [0.012, 0.022, 0.35]);
      for (const dz of [-0.165, 0.165]) {
        bBatch.add(softBox, darkTrimWoodMat, [doorX + side * 0.009, 0.41, dz], [0, 0, 0], [0.012, 0.41, 0.024]);
      }
      // Overhead steel hanger track + twin flanged pulley rollers + forged hanger straps!
      bBatch.add(softBox, smokeboxMat, [doorX + side * 0.004, 0.628, 0.10], [0, 0, 0], [0.016, 0.014, 0.64]);
      bBatch.add(softBox, smokeboxMat, [doorX + side * 0.004, 0.195, 0.10], [0, 0, 0], [0.016, 0.014, 0.64]);
      for (const hz of [-0.12, 0.12]) {
        bBatch.add(rollerWheelGeo, steelRodMat, [doorX + side * 0.010, 0.638, hz]);
        bBatch.add(softBox, smokeboxMat, [doorX + side * 0.014, 0.608, hz], [0, 0, 0], [0.008, 0.068, 0.022]);
      }
      // Forged wrought-iron curved door-handle lever & locking hasp (replaces raw grey box!)
      const latchGeo = makeBentTubeGeo([
        [doorX + side * 0.010, 0.365, 0.132],
        [doorX + side * 0.026, 0.358, 0.132],
        [doorX + side * 0.028, 0.312, 0.132],
        [doorX + side * 0.012, 0.305, 0.132],
      ], 0.0055, 8, 6);
      bBatch.add(latchGeo, steelRodMat);
      latchGeo.dispose();
      bBatch.add(softBox, smokeboxMat, [doorX + side * 0.014, 0.335, 0.168], [0, 0, 0], [0.010, 0.044, 0.014]);

      for (const lz of [-0.47, -0.39]) {
        bBatch.add(unitCyl, smokeboxMat, [side * (bW * 0.5 + 0.022), 0.42, lz], [0, 0, 0], [0.006, 0.46, 0.006]);
      }
      for (let r = 0; r < 6; r++) {
        bBatch.add(unitCyl, smokeboxMat, [side * (bW * 0.5 + 0.022), 0.22 + r * 0.080, -0.43], [Math.PI * 0.5, 0, 0], [0.005, 0.088, 0.005]);
      }
      // Bent forged-iron U-shaped sill stirrup step beneath ladder (replaces flat block!)
      const stirrup = makeBentTubeGeo([
        [side * (bW * 0.5 + 0.012), 0.152, -0.468],
        [side * (bW * 0.5 + 0.018), 0.082, -0.462],
        [side * (bW * 0.5 + 0.018), 0.082, -0.398],
        [side * (bW * 0.5 + 0.012), 0.152, -0.392],
      ], 0.0055, 10, 6);
      bBatch.add(stirrup, smokeboxMat);
      stirrup.dispose();
    }
    rollerWheelGeo.dispose();

    // Softly beveled brushed-canvas gable roof + transverse standing-seam ribs + wooden roofwalk!
    const gableGeo = createGableRoofGeo(bW + 0.09, bL + 0.08, 0.070, 0.022);
    bBatch.add(gableGeo, roofCanvasMat, [0, 0.645, 0]);
    gableGeo.dispose();

    // Raised 3-plank wooden roofwalk on cross-cleats
    for (let c = -4; c <= 4; c++) {
      bBatch.add(unitBox, darkTrimWoodMat, [0, 0.730, c * 0.125], [0, 0, 0], [0.165, 0.015, 0.020]);
    }
    for (const px of [-0.048, 0, 0.048]) {
      bBatch.add(unitBox, cabWoodMat, [px, 0.744, 0], [0, 0, 0], [0.040, 0.014, bL + 0.12]);
    }
    bBatch.add(unitCyl, smokeboxMat, [0.12, 0.52, 0.565], [0, 0, 0], [0.009, 0.66, 0.009]);
    const bwGeo = createSpokedBrakeWheelGeo(0.052);
    bBatch.add(bwGeo, smokeboxMat, [0.12, 0.85, 0.565]);
    bwGeo.dispose();

    const boxCarIdx = cars.length;
    addDetailedBogieTruck(
      boxCarIdx, bBatch, 0.34,
      coilRingGeo, unitBox,
      boilerIronMat, steelRodMat, smokeboxMat, bogieAxleBindings
    );
    addDetailedBogieTruck(
      boxCarIdx, bBatch, -0.34,
      coilRingGeo, unitBox,
      boilerIronMat, steelRodMat, smokeboxMat, bogieAxleBindings
    );

    bBatch.flush(boxRoot, track, shouldCastTrainShadow);
    group.add(boxRoot);
    cars.push({
      root: boxRoot,
      arcOffset: 2.38,
      halfWheelbase: 0.36,
      wheels: bWheels,
      wheelRadius: 0.068,
    });
  }

  // =========================================================================
  // 5. THREE ULTRA-DETAILED VICTORIAN CLERESTORY PASSENGER COACHES
  //    (Softly Beveled Hollow Arched Walls, Eyebrow Drip-Hoods, Pleated Curtains,
  //     Brushed Canvas Curved Roofs + Rolled Gutters, Velvet Seats & Brass Trim!)
  // =========================================================================
  const coachBodyL = 0.96;
  const coachBodyW = 0.50;
  const coachBaseY = 0.185;
  const coachWallH = 0.455;
  const winCenters = [-0.365, -0.219, -0.073, 0.073, 0.219, 0.365];

  const coachSideWallGeo = track(
    createWindowedSideWallGeo(coachBodyL, coachWallH, 0.028, winCenters, 0.104, 0.175, 0.145, 0.034)
  );
  const coachEndWallGeo = track(
    createWindowedSideWallGeo(coachBodyW - 0.03, coachWallH, 0.028, [0], 0.155, 0.02, 0.31, 0.032)
  );
  const coachArchHoodGeo = track(createWindowArchHoodGeo(0.104, 0.034));
  const coachLowerRoofGeo = track(createArchedRoofGeo(coachBodyW + 0.10, coachBodyL + 0.25, 0.070, 0.024));
  const clerestoryCapGeo = track(createArchedRoofGeo(0.32, coachBodyL + 0.06, 0.042, 0.018));
  const coachBrakeWheelGeo = track(createSpokedBrakeWheelGeo(0.045));
  const coachRoofVentGeo = track(createSculptedRoofVentGeo());
  const scrollRingGeo = track(new THREE.TorusGeometry(0.018, 0.0035, 5, 10));

  const coachOffsets = [3.64, 4.92, 6.20];
  // Build ONE shared Victorian Clerestory Passenger Coach mesh batch and GPU-instance it across all 3 coaches!
  // (Cuts ~24 main-pass draw calls + ~12 dynamic shadow draw calls + 3x less coach geometry VRAM!)
  const sharedCoachBatch = new MaterialBatcher();
  {
    const cBatch = sharedCoachBatch;

    // 5a. Underframe Sills + Westinghouse Air-Brake Tank + Battery Box + Queen-Post Truss Rods + Sculpted Couplers!
    cBatch.add(unitBox, smokeboxMat, [0, 0.152, 0], [0, 0, 0], [coachBodyW - 0.03, 0.058, coachBodyL + 0.24]);
    cBatch.add(unitCyl, smokeboxMat, [-0.11, 0.095, 0.04], [Math.PI * 0.5, 0, 0], [0.036, 0.26, 0.036]);
    cBatch.add(unitBox, smokeboxMat, [0.12, 0.095, -0.04], [0, 0, 0], [0.09, 0.068, 0.20]);
    for (const side of [-1, 1]) {
      cBatch.add(unitCyl, smokeboxMat, [side * 0.19, 0.092, 0], [Math.PI * 0.5, 0, 0], [0.006, 0.72, 0.006]);
      cBatch.add(unitCyl, brassMat, [side * 0.19, 0.092, 0], [Math.PI * 0.5, 0, 0], [0.011, 0.048, 0.011]);
      for (const qz of [-0.18, 0.18]) {
        cBatch.add(unitBox, smokeboxMat, [side * 0.19, 0.118, qz], [0, 0, 0], [0.014, 0.052, 0.014]);
      }
    }
    addSculptedCoupler(cBatch, smokeboxMat, brassMat, 0.605, 1, 0.148);
    addSculptedCoupler(cBatch, smokeboxMat, brassMat, -0.605, -1, 0.148);

    // 5b. Hollow Extruded Coach Side Walls + Curved Eyebrow Drip-Hoods + Soft Moldings + Curtains!
    for (const side of [-1, 1]) {
      const wx = side * (coachBodyW * 0.5 - 0.014);
      cBatch.add(coachSideWallGeo, coachWoodMat, [wx, coachBaseY, 0], [0, Math.PI * 0.5, 0]);
      cBatch.add(unitBox, windowGlassMat, [wx, coachBaseY + 0.27, 0], [0, 0, 0], [0.007, 0.21, coachBodyL - 0.08]);

      cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.005), coachBaseY + 0.018, 0], [0, 0, 0], [0.020, 0.028, coachBodyL + 0.012]);
      cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.006), coachBaseY + 0.172, 0], [0, 0, 0], [0.022, 0.022, coachBodyL + 0.012]);
      cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.005), coachBaseY + coachWallH - 0.024, 0], [0, 0, 0], [0.020, 0.032, coachBodyL + 0.012]);
      cBatch.add(unitBox, brassMat, [side * (coachBodyW * 0.5 + 0.005), coachBaseY + 0.405, 0], [0, 0, 0], [0.007, 0.011, coachBodyL - 0.04]);
      cBatch.add(unitBox, brassMat, [side * (coachBodyW * 0.5 + 0.005), coachBaseY + 0.145, 0], [0, 0, 0], [0.007, 0.009, coachBodyL - 0.04]);
      for (const ez of [-coachBodyL * 0.5 + 0.01, coachBodyL * 0.5 - 0.01]) {
        cBatch.add(unitCyl, darkTrimWoodMat, [side * (coachBodyW * 0.5 - 0.002), coachBaseY + coachWallH * 0.5, ez], [0, 0, 0], [0.018, coachWallH, 0.018]);
      }

      for (const wz of winCenters) {
        cBatch.add(coachArchHoodGeo, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.004), coachBaseY + 0.320, wz], [0, Math.PI * 0.5, 0]);
        cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.004), coachBaseY + 0.305, wz], [0, 0, 0], [0.016, 0.011, 0.108]);
        cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.009), coachBaseY + 0.175, wz], [0, 0, 0], [0.026, 0.015, 0.120]);
        for (const cSide of [-1, 1]) {
          cBatch.add(
            unitBox,
            curtainMat,
            [side * (coachBodyW * 0.5 - 0.032), coachBaseY + 0.285, wz + cSide * 0.038],
            [cSide * 0.12, 0, 0],
            [0.014, 0.135, 0.024]
          );
        }
      }
    }

    // 5c. End Bulkhead Walls with Recessed Panelled Entry Doors + Glass + Brass Knobs!
    for (const endS of [-1, 1]) {
      const ez = endS * (coachBodyL * 0.5 - 0.014);
      cBatch.add(coachEndWallGeo, coachWoodMat, [0, coachBaseY, ez]);
      cBatch.add(unitBox, darkTrimWoodMat, [0, coachBaseY + 0.10, ez - endS * 0.012], [0, 0, 0], [0.15, 0.17, 0.020]);
      cBatch.add(unitBox, windowGlassMat, [0, coachBaseY + 0.27, ez - endS * 0.012], [0, 0, 0], [0.12, 0.15, 0.008]);
      cBatch.add(unitSphere, brassMat, [0.052, coachBaseY + 0.18, ez + endS * 0.004], [0, 0, 0], [0.011, 0.011, 0.011]);
    }

    // 5d. REAL RECESSED COACH INTERIOR (Oak Floor + Velvet Seats + 3 Brass Globe Lamps!)
    cBatch.add(unitBox, interiorWoodMat, [0, coachBaseY + 0.014, 0], [0, 0, 0], [coachBodyW - 0.05, 0.022, coachBodyL - 0.04]);
    for (let row = 0; row < 5; row++) {
      const sz = -0.34 + row * 0.17;
      for (const side of [-1, 1]) {
        const sx = side * 0.145;
        cBatch.add(unitBox, seatVelvetMat, [sx, coachBaseY + 0.095, sz], [0, 0, 0], [0.145, 0.044, 0.098]);
        cBatch.add(unitBox, seatVelvetMat, [sx, coachBaseY + 0.175, sz - 0.036], [0, 0, 0], [0.145, 0.138, 0.032]);
        cBatch.add(unitBox, darkTrimWoodMat, [side * 0.072, coachBaseY + 0.125, sz], [0, 0, 0], [0.015, 0.052, 0.098]);
      }
    }
    for (const lz of [-0.28, 0.0, 0.28]) {
      cBatch.add(unitCyl, brassMat, [0, coachBaseY + coachWallH - 0.02, lz], [0, 0, 0], [0.008, 0.055, 0.008]);
      cBatch.add(unitSphere, interiorLampMat, [0, coachBaseY + coachWallH - 0.052, lz], [0, 0, 0], [0.036, 0.032, 0.036]);
    }

    // 5e. Open End Vestibule Platforms + Brass Grab-Irons + Wrought-Iron Railings + 3-Step Stairs!
    for (const endS of [-1, 1]) {
      const deckZ = endS * (coachBodyL * 0.5 + 0.065);
      cBatch.add(unitBox, darkTrimWoodMat, [0, coachBaseY + 0.006, deckZ], [0, 0, 0], [coachBodyW - 0.02, 0.026, 0.135]);
      for (const side of [-1, 1]) {
        cBatch.add(unitCyl, smokeboxMat, [side * 0.215, coachBaseY + 0.225, endS * (coachBodyL * 0.5 + 0.105)], [0, 0, 0], [0.010, 0.45, 0.010]);
        cBatch.add(unitCyl, brassMat, [side * (coachBodyW * 0.5 + 0.012), coachBaseY + 0.18, endS * (coachBodyL * 0.5 + 0.015)], [0, 0, 0], [0.007, 0.30, 0.007]);
        for (let st = 0; st < 3; st++) {
          cBatch.add(
            unitBox,
            darkTrimWoodMat,
            [side * (0.215 + st * 0.010), coachBaseY - 0.032 - st * 0.034, deckZ],
            [0, 0, 0],
            [0.054, 0.014, 0.112]
          );
        }
        for (const dz of [-0.052, 0.052]) {
          cBatch.add(unitBox, smokeboxMat, [side * 0.225, coachBaseY - 0.065, deckZ + dz], [0, 0, 0], [0.068, 0.095, 0.010]);
        }
      }
      const railZ = endS * (coachBodyL * 0.5 + 0.118);
      for (const side of [-1, 1]) {
        cBatch.add(unitCyl, brassMat, [side * 0.145, coachBaseY + 0.175, railZ], [0, 0, Math.PI * 0.5], [0.008, 0.148, 0.008]);
        cBatch.add(unitCyl, smokeboxMat, [side * 0.145, coachBaseY + 0.088, railZ], [0, 0, Math.PI * 0.5], [0.006, 0.145, 0.006]);
        for (const bx of [0.085, 0.135, 0.185]) {
          cBatch.add(unitCyl, smokeboxMat, [side * bx, coachBaseY + 0.092, railZ], [0, 0, 0], [0.0055, 0.165, 0.0055]);
        }
        for (const rx of [0.110, 0.160]) {
          cBatch.add(scrollRingGeo, smokeboxMat, [side * rx, coachBaseY + 0.142, railZ]);
        }
      }
      if (endS === -1) {
        cBatch.add(unitCyl, smokeboxMat, [-0.14, coachBaseY + 0.14, railZ + 0.012], [0, 0, 0], [0.008, 0.24, 0.008]);
        cBatch.add(coachBrakeWheelGeo, smokeboxMat, [-0.14, coachBaseY + 0.26, railZ + 0.012]);
      }
    }

    // 5f. Softly Beveled Brushed-Canvas Curved Clerestory Roof + Rolled Gutter Eaves + Lathe Brass Ventilators!
    cBatch.add(coachLowerRoofGeo, roofCanvasMat, [0, coachBaseY + coachWallH - 0.012, 0]);
    for (const side of [-1, 1]) {
      cBatch.add(unitCyl, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.052), coachBaseY + coachWallH + 0.002, 0], [Math.PI * 0.5, 0, 0], [0.011, coachBodyL + 0.25, 0.011]);
    }
    cBatch.add(unitBox, darkTrimWoodMat, [0, coachBaseY + coachWallH + 0.082, 0], [0, 0, 0], [0.255, 0.068, coachBodyL - 0.02]);
    for (const side of [-1, 1]) {
      for (const wz of winCenters) {
        cBatch.add(unitBox, interiorLampMat, [side * 0.130, coachBaseY + coachWallH + 0.088, wz], [0, 0, 0], [0.009, 0.032, 0.095]);
      }
    }
    cBatch.add(clerestoryCapGeo, roofCanvasMat, [0, coachBaseY + coachWallH + 0.112, 0]);
    for (const vz of [-0.28, 0.28]) {
      cBatch.add(coachRoofVentGeo, brassMat, [0, coachBaseY + coachWallH + 0.156, vz]);
    }

    // Shared bogie frames/springs/brake-shoes baked once into the instanced coach body!
    const dummyBindings: Array<{ carIndex: number; zLocal: number }> = [];
    addDetailedBogieTruck(-1, cBatch, 0.35, coilRingGeo, unitBox, boilerIronMat, steelRodMat, smokeboxMat, dummyBindings);
    addDetailedBogieTruck(-1, cBatch, -0.35, coilRingGeo, unitBox, boilerIronMat, steelRodMat, smokeboxMat, dummyBindings);
  }

  const coachInstGroup = new THREE.Group();
  coachInstGroup.name = 'steamTrainCoachesInstanced';
  const coachBodyInsts = sharedCoachBatch.flushInstanced(coachInstGroup, coachOffsets.length, track, shouldCastTrainShadow);
  group.add(coachInstGroup);

  const coachCarIndices: number[] = [];
  for (let cIdx = 0; cIdx < coachOffsets.length; cIdx++) {
    const cRoot = new THREE.Group();
    cRoot.name = `steamTrainCoach_${cIdx + 1}`;
    const thisCarIdx = cars.length;
    coachCarIndices.push(thisCarIdx);

    // Register all 4 spinning bogie axles for this coach into the unified 20-axle InstancedMesh!
    for (const bz of [0.35, -0.35]) {
      for (const dz of [-0.118, 0.118]) {
        bogieAxleBindings.push({ carIndex: thisCarIdx, zLocal: bz + dz });
      }
    }

    // Miniature Victorian Cast-Iron & Brass Rear Marker Lanterns on the final tail coach only!
    if (cIdx === coachOffsets.length - 1) {
      const tailBatch = new MaterialBatcher();
      for (const side of [-1, 1] as const) {
        addSculptedMarkerLantern(
          tailBatch,
          smokeboxMat,
          brassMat,
          tailLampMat,
          side * 0.218,
          coachBaseY + 0.275,
          -(coachBodyL * 0.5 + 0.122),
          side
        );
      }
      tailBatch.flush(cRoot, track, false);
    }

    group.add(cRoot);
    cars.push({
      root: cRoot,
      arcOffset: coachOffsets[cIdx],
      halfWheelbase: 0.37,
      wheels: [],
      wheelRadius: 0.068,
    });
  }

  // Clear global material redirects now that all train car batches have been flushed
  MaterialBatcher.redirects = null;

  // Unified GPU InstancedMesh for ALL 20 spinning bogie wheelsets across Tender, Boxcar & 3 Coaches (1 draw call total!)
  const bogieWheelsInst = new THREE.InstancedMesh(bogiePairUnifiedGeo, trainBrightMetalMat, bogieAxleBindings.length);
  bogieWheelsInst.name = 'steamTrainBogieWheels';
  bogieWheelsInst.castShadow = false;
  bogieWheelsInst.frustumCulled = false;
  group.add(bogieWheelsInst);

  return { coachCarIndices, coachBodyInsts, bogieWheelsInst };
}
