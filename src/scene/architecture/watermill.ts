// Watermill, spoked wooden waterwheel, mill race / garden brook, sluice gate, and village yard props.
import * as THREE from 'three';
import { distanceToPolyline, mulberry32, smoothstep } from '../noise';
import { getHeadraceWaterY, getModernBrookWaterY, getTailraceWaterY, getTerrainHeight } from '../terrain';
import {
  HEADRACE,
  HEADRACE_HALF_WIDTH,
  LAYOUT,
  MILL_POND,
  MODERN_BROOK,
  MODERN_BROOK_HALF_WIDTH,
  TAILRACE,
  TAILRACE_HALF_WIDTH,
} from '../layout';
import { addWaterAttributes } from '../water';
import type { SplashSink } from '../../dev/hotSection';
import { createFracturedRockGeo } from '../triplanarPBR';
import { createSculptedMasonryBox } from '../masonrySculpt';
import { mergeIndexed } from '../mergeParts';
import { triplanarMaterial } from '../../look/material';
import { look } from '../../look/layer';
import type { ArchContext } from './materials';
import { addCornerQuoins, addDoor, addWindow, buildPitchedRoof } from './cottageParts';

export interface WatermillResult {
  mill: THREE.Group | null;
  wheelGroup: THREE.Group;
  flumeWater: THREE.Mesh | null;
  pourMesh: THREE.Mesh | null;
  villageGlow: THREE.PointLight | null;
  hearth: ReturnType<typeof look<'light.hearthGlow'>>;
}

export function buildWatermillAndRace(
  ctx: ArchContext,
  root: THREE.Group,
  particles: SplashSink,
  isNonClassic: boolean
): WatermillResult {
  const {
    textures, track, pondWaterY, millWaterMat,
    stoneMat, darkRoofMat, woodMat, frameWoodMat,
    ironMat, streamRockMat, sculptedMasonryMat, unitBoxGeo,
  } = ctx;
  const dummy = new THREE.Object3D();
  let mill: THREE.Group | null = null;
  let wheelGroup: THREE.Group = new THREE.Group();
  let flumeWater: THREE.Mesh | null = null;
  let pourMesh: THREE.Mesh | null = null;
  let wheelCenterW: THREE.Vector3 | null = null;
  const wmW = 1.70;

  if (!isNonClassic) {
  // =========================================================================
  // 3. WATERMILL + DETAILED SPOKED WOODEN WATERWHEEL
  // =========================================================================
  mill = new THREE.Group();
  mill.name = 'mill';
  const wmX = LAYOUT.mill.x, wmZ = LAYOUT.mill.z;
  const wmY = getTerrainHeight(wmX, wmZ) - 0.12;
  mill.position.set(wmX, wmY, wmZ);
  mill.rotation.y = LAYOUT.mill.rotY;

  const wmH = 0.94, wmD = 1.22;
  const wmBody = new THREE.Mesh(track(new THREE.BoxGeometry(wmW, wmH, wmD)), stoneMat);
  wmBody.name = 'stoneWalls';
  wmBody.position.y = wmH * 0.5;
  wmBody.castShadow = true;
  wmBody.receiveShadow = true;
  mill.add(wmBody);

  // Continuous stone masonry gable + mitered weathered oak bargeboards + 3D emerald roof moss blanket!
  const wmRoof = buildPitchedRoof(ctx, wmW, wmD, 0.76, darkRoofMat, stoneMat, 'emerald', 633);
  wmRoof.position.y = wmH;
  mill.add(wmRoof);

  addWindow(ctx, mill, 0.18, 0.42, wmD * 0.5, 0, 0.22, 0.23);
  addDoor(ctx, mill, -0.42, 0.31, wmD * 0.5, 0, 0.28, 0.52);
  addCornerQuoins(ctx, mill, wmW, wmH, wmD, 303);

  // Waterwheel on right (+X) gable wall (cleanly aligned with overshot flume, clear of roof bargeboard!)
  wheelGroup = new THREE.Group();
  wheelGroup.name = 'millWaterwheel';
  wheelGroup.position.set(wmW * 0.5 + 0.195, 0.52, 0.06);
  const wheelR = 0.52;
  const wheelRimGeo = track(new THREE.TorusGeometry(wheelR, 0.036, 7, 20));
  wheelRimGeo.rotateY(Math.PI / 2);
  const rim1 = new THREE.Mesh(wheelRimGeo, woodMat);
  rim1.name = 'wheelRim';
  rim1.position.x = -0.07;
  rim1.castShadow = true;
  const rim2 = new THREE.Mesh(wheelRimGeo, woodMat);
  rim2.name = 'wheelRim';
  rim2.position.x = 0.07;
  rim2.castShadow = true;
  wheelGroup.add(rim1, rim2);

  // Instanced spokes + paddles + axle in 1 draw call!
  const wheelBits: THREE.Matrix4[] = [];
  dummy.position.set(0, 0, 0);
  dummy.rotation.set(0, 0, 0);
  dummy.scale.set(0.42, 0.11, 0.11);
  dummy.updateMatrix();
  wheelBits.push(dummy.matrix.clone());
  for (let i = 0; i < 4; i++) {
    dummy.position.set(0, 0, 0);
    dummy.rotation.set((i / 4) * Math.PI, 0, 0);
    dummy.scale.set(0.035, wheelR * 1.94, 0.035);
    dummy.updateMatrix();
    wheelBits.push(dummy.matrix.clone());
  }
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    dummy.position.set(0, Math.cos(a) * wheelR, Math.sin(a) * wheelR);
    dummy.rotation.set(-a, 0, 0);
    dummy.scale.set(0.18, 0.028, 0.11);
    dummy.updateMatrix();
    wheelBits.push(dummy.matrix.clone());
  }
  const wheelInst = new THREE.InstancedMesh(unitBoxGeo, frameWoodMat, wheelBits.length);
  wheelInst.castShadow = true;
  wheelBits.forEach((m, i) => wheelInst.setMatrixAt(i, m));
  wheelInst.instanceMatrix.needsUpdate = true;
  wheelGroup.add(wheelInst);
  mill.add(wheelGroup);

  // =========================================================================
  // 3b. PLAUSIBLE BREASTSHOT MILLRACE: UPPER-RIVER LEAT -> LOW TIMBER SLUICE CHUTE -> WHEEL -> MILLPOND -> LOWER RIVER!
  // =========================================================================
  // 100% physically believable hydrology (ZERO magic freestanding stone tower!):
  // Water diverts from the upper river above the waterfall (Y ~1.15m) through a rustic oak sluice headgate,
  // flows downhill along a mossy stone-lined earthen mill leat (1.15m -> 1.055m), enters a low weathered
  // oak breastshot chute embedded in the grassy bank, pours onto the lower-rear wheel paddles (pushing the
  // wheel forward in its exact -rotation.x direction!), splashes into the millpond (~0.85m), and returns to
  // the lower river (~0.79m) via the tailrace!
  const flumeX = wmW * 0.5 + 0.195;
  const chuteStartY = getHeadraceWaterY(1.0) - wmY; // exact mill-local Y matching end of carved headrace (~0.14m)!
  const chuteEndY = chuteStartY - 0.045;            // gentle downhill breastshot drop right onto rear wheel paddles!
  const chuteZBack = -0.98;                         // meets HEADRACE end [-0.39, -1.13] cleanly inside grassy bank!
  const chuteZFront = -0.34;                        // stops just clear of spinning wheel paddles (wheelR=0.52 at z=0.06)!
  const chuteLen = chuteZFront - chuteZBack;        // 0.64 m
  const chuteZMid = (chuteZBack + chuteZFront) * 0.5;
  const chuteYMid = (chuteStartY + chuteEndY) * 0.5;
  const chuteTilt = Math.atan2(chuteStartY - chuteEndY, chuteLen);

  // Low weathered oak U-shaped breastshot sluice chute (using frameWoodMat for exact lengthwise grain!)
  const chuteFloor = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteFloor.name = 'chuteFloor';
  chuteFloor.scale.set(0.26, 0.036, chuteLen);
  chuteFloor.position.set(flumeX, chuteYMid - 0.035, chuteZMid);
  chuteFloor.rotation.x = chuteTilt;
  chuteFloor.castShadow = true;
  chuteFloor.receiveShadow = true;

  const chuteWallL = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteWallL.name = 'chuteWall';
  chuteWallL.scale.set(0.036, 0.145, chuteLen + 0.04);
  chuteWallL.position.set(flumeX - 0.112, chuteYMid + 0.025, chuteZMid);
  chuteWallL.rotation.x = chuteTilt;
  chuteWallL.castShadow = true;
  chuteWallL.receiveShadow = true;

  const chuteWallR = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteWallR.name = 'chuteWall';
  chuteWallR.scale.set(0.036, 0.145, chuteLen + 0.04);
  chuteWallR.position.set(flumeX + 0.112, chuteYMid + 0.025, chuteZMid);
  chuteWallR.rotation.x = chuteTilt;
  chuteWallR.castShadow = true;
  chuteWallR.receiveShadow = true;

  // Low weathered timber yoke & sluice control paddle framing the chute entry in the mossy embankment
  const chutePostL = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chutePostL.name = 'chutePost';
  chutePostL.scale.set(0.048, 0.42, 0.048);
  chutePostL.position.set(flumeX - 0.135, chuteStartY + 0.12, chuteZBack + 0.10);
  chutePostL.castShadow = true;
  const chutePostR = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chutePostR.name = 'chutePost';
  chutePostR.scale.set(0.048, 0.42, 0.048);
  chutePostR.position.set(flumeX + 0.135, chuteStartY + 0.12, chuteZBack + 0.10);
  chutePostR.castShadow = true;
  const chuteTopBar = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteTopBar.name = 'chuteTopBar';
  chuteTopBar.scale.set(0.35, 0.044, 0.056);
  chuteTopBar.position.set(flumeX, chuteStartY + 0.32, chuteZBack + 0.10);
  chuteTopBar.castShadow = true;
  // Low timber support sill resting solidly across the wheel-pit rim under the chute spout
  const chuteBearer = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteBearer.name = 'chuteBearer';
  chuteBearer.scale.set(0.32, 0.052, 0.068);
  chuteBearer.position.set(flumeX, chuteEndY - 0.065, chuteZFront - 0.12);
  chuteBearer.castShadow = true;

  // Two low dark wet mossy granite culvert boulders embedding the wooden chute mouth naturally into the grassy bank!
  const culvertStoneGeo = track(createFracturedRockGeo(0.14, 809, 2, 0.36));
  const culvertL = new THREE.Mesh(culvertStoneGeo, streamRockMat);
  culvertL.name = 'culvertStone';
  culvertL.scale.set(0.86, 0.92, 1.32);
  culvertL.position.set(flumeX - 0.19, chuteStartY - 0.045, chuteZBack + 0.04);
  culvertL.castShadow = true;
  culvertL.receiveShadow = true;
  const culvertR = new THREE.Mesh(culvertStoneGeo, streamRockMat);
  culvertR.name = 'culvertStone';
  culvertR.scale.set(0.86, 0.92, 1.32);
  culvertR.position.set(flumeX + 0.19, chuteStartY - 0.045, chuteZBack + 0.04);
  culvertR.castShadow = true;
  culvertR.receiveShadow = true;

  mill.add(chuteFloor, chuteWallL, chuteWallR, chutePostL, chutePostR, chuteTopBar, chuteBearer, culvertL, culvertR);

  // Flowing rushing water inside the low timber breastshot chute (built in mill-local space so normals point +Y!)
  const flumeWaterGeo = track(new THREE.PlaneGeometry(0.194, chuteLen + 0.04, 4, 16));
  {
    const fp = flumeWaterGeo.attributes.position;
    const halfFLen = (chuteLen + 0.04) * 0.5;
    for (let i = 0; i < fp.count; i++) {
      const py = fp.getY(i); // +halfFLen back -> -halfFLen front
      const t = (halfFLen - py) / (chuteLen + 0.04); // 0 at chute mouth -> 1 at chute spout lip
      const z = (chuteZBack - 0.02) + t * (chuteLen + 0.04);
      const y = (chuteStartY + 0.014) * (1 - t) + (chuteEndY + 0.026) * t;
      fp.setXYZ(i, fp.getX(i), y, z);
    }
    flumeWaterGeo.computeVertexNormals();
  }
  addWaterAttributes(flumeWaterGeo, {
    turb: (along) => 0.14 + 0.26 * along,
    depth: 0.28,
    width: 0.24,
    length: chuteLen + 0.04,
    reversed: true,
  });
  // Feather entry edge seamlessly into the turquoise headrace stream so ZERO rectangular seam appears!
  {
    const fUv = flumeWaterGeo.attributes.uv;
    const fDepth = flumeWaterGeo.attributes.aDepth as THREE.BufferAttribute;
    for (let k = 0; k < fUv.count; k++) {
      const along = 1.0 - fUv.getY(k); // 0 at chute mouth -> 1 at spout
      fDepth.setX(k, fDepth.getX(k) * smoothstep(0.0, 0.18, along));
    }
    fDepth.needsUpdate = true;
  }
  flumeWater = new THREE.Mesh(flumeWaterGeo, millWaterMat);
  flumeWater.name = 'millChuteWater';
  flumeWater.position.set(flumeX, 0.0, 0.0);
  flumeWater.renderOrder = 1;
  mill.add(flumeWater);

  // Curved frothy breastshot waterfall pour spilling from chute lip onto lower-rear wheel paddles -> millpond!
  const pourGeo = track(new THREE.PlaneGeometry(0.190, 0.38, 6, 14));
  const pp = pourGeo.attributes.position;
  const pondLocalY = pondWaterY - wmY;
  for (let i = 0; i < pp.count; i++) {
    const py = pp.getY(i); // +0.19 top -> -0.19 bottom
    const t = (0.19 - py) / 0.38; // 0 at chute lip -> 1 at millpond surface
    const arcZ = (chuteZFront + 0.01) + t * 0.24;
    const arcY = (chuteEndY + 0.026) - t * t * Math.max(0.16, (chuteEndY + 0.028) - pondLocalY + 0.01);
    pp.setXYZ(i, pp.getX(i), arcY, arcZ);
  }
  pourGeo.computeVertexNormals();
  addWaterAttributes(pourGeo, {
    turb: (along) => 0.24 + 0.42 * along,
    fall: 1,
    depth: 0.28,
    width: 0.32,
    length: 0.40,
    reversed: true,
  });
  // Feather bottom splash edge smoothly into the millpond surface (ZERO sharp corner peeking below the wheel!)
  {
    const pUv = pourGeo.attributes.uv;
    const pDepth = pourGeo.attributes.aDepth as THREE.BufferAttribute;
    for (let k = 0; k < pUv.count; k++) {
      const along = 1.0 - pUv.getY(k); // 0 at chute lip -> 1 at millpond
      pDepth.setX(k, pDepth.getX(k) * (1.0 - smoothstep(0.74, 1.0, along)));
    }
    pDepth.needsUpdate = true;
  }
  pourMesh = new THREE.Mesh(pourGeo, millWaterMat);
  pourMesh.name = 'millracePourCurtain';
  pourMesh.position.set(flumeX, 0.0, 0.0);
  pourMesh.renderOrder = 1;
  mill.add(pourMesh);

  // Mossy stone wheel-pit foundation curb extending solidly down into the millpond floor!
  const pitWallGeo = track(createSculptedMasonryBox(0.10, 0.44, 1.24, { courseH: 0.06, stoneW: 0.11, relief: 0.012, mossTop: 0.55, seed: 641 }));
  const pitWallL = new THREE.Mesh(pitWallGeo, sculptedMasonryMat);
  pitWallL.name = 'wheelPitWall';
  pitWallL.position.set(flumeX - 0.18, -0.06, 0.06);
  mill.add(pitWallL);

  root.add(mill);
  mill.updateMatrixWorld(true);

  // Fine physical water spray across 3 natural wheel zones (0 extra draw calls via shared GPU ParticleField!):
  // 1) Breastshot chute impact on lower-rear paddles, 2) Millpond churn under dipping paddles, 3) Front rising-paddle drips!
  {
    const out = new THREE.Vector3(TAILRACE[1][0] - TAILRACE[0][0], 0, TAILRACE[1][1] - TAILRACE[0][1]).normalize();
    const hitRear = mill.localToWorld(new THREE.Vector3(flumeX, pondLocalY + 0.14, -0.22));
    const pitMid  = mill.localToWorld(new THREE.Vector3(flumeX, pondLocalY + 0.04,  0.12));
    const riseFrt = mill.localToWorld(new THREE.Vector3(flumeX, pondLocalY + 0.18,  0.40));
    particles.addSplash(hitRear.x, hitRear.y, hitRear.z, 0.16, 48, 0.58, out.x, out.z);
    particles.addSplash(pitMid.x,  pitMid.y,  pitMid.z,  0.28, 56, 0.64, out.x, out.z);
    particles.addSplash(riseFrt.x, riseFrt.y, riseFrt.z, 0.18, 28, 0.36, out.x * 0.5, out.z * 0.5);
    particles.addMist(pitMid.x + out.x * 0.15, pitMid.y + 0.02, pitMid.z + out.z * 0.15, 0.24, 5, out.x, out.z);
  }
  wheelCenterW = mill.localToWorld(new THREE.Vector3(wmW * 0.5 + 0.195, 0.52, 0.06));
  } // end if (!isModern) village cottages & watermill

  const tp = new THREE.Vector3();
  const tt = new THREE.Vector3();
  const ts = new THREE.Vector3();
  const tailStoneGeo = track(createFracturedRockGeo(0.11, 653, 3, 0.62));
  const tailStoneMats: THREE.Matrix4[] = [];

  if (isNonClassic) {
    // === SINGLE CONTINUOUS NATURAL GARDEN BROOK FOR `?scene=modern` & `?scene=train` ===
    // Flows uninterrupted from the upper river past the wooden sluice gate, curving smoothly clear of the
    // modern building's front steps and rejoining the lower river above the stone arch bridge (ZERO dry gap!).
    const brookCurve = new THREE.CatmullRomCurve3(MODERN_BROOK.map(([px, pz]) => new THREE.Vector3(px, 0, pz)));
    const brookSegs = 68;
    const brookCols = 10;
    const bPos: number[] = [];
    const bUvs: number[] = [];
    const bIdx: number[] = [];

    for (let i = 0; i <= brookSegs; i++) {
      const t = i / brookSegs;
      brookCurve.getPoint(t, tp);
      brookCurve.getTangent(t, tt).normalize();
      ts.set(-tt.z, 0, tt.x);
      const mbS = distanceToPolyline(tp.x, tp.z, MODERN_BROOK);
      const wy = getModernBrookWaterY(mbS.t);
      // Tuck outer ribbon edges cleanly inside the mossy carved banks so zero hard quad edge ever appears
      const halfW = MODERN_BROOK_HALF_WIDTH * 1.44;
      for (let j = 0; j <= brookCols; j++) {
        const f = j / brookCols;
        const lat = (f - 0.5) * 2 * halfW;
        bPos.push(tp.x + ts.x * lat, wy + 0.002, tp.z + ts.z * lat);
        bUvs.push(f, t * 7.2);
      }
      if (i < brookSegs) {
        for (let j = 0; j < brookCols; j++) {
          const a = i * (brookCols + 1) + j;
          const b = a + 1;
          const c = a + (brookCols + 1);
          const d = c + 1;
          bIdx.push(a, b, c, b, d, c);
        }
      }
      // Natural mossy stream granite pebbles framing BOTH banks all the way around the bend!
      if (i >= 5 && i <= brookSegs - 4 && i % 3 === 0) {
        for (const sgn of [-1, 1]) {
          const jitt = Math.sin(i * 4.3 + sgn * 1.9) * 0.03;
          const sx = tp.x + ts.x * sgn * (MODERN_BROOK_HALF_WIDTH * 1.08 + jitt);
          const sz = tp.z + ts.z * sgn * (MODERN_BROOK_HALF_WIDTH * 1.08 + jitt);
          const sy = getTerrainHeight(sx, sz);
          dummy.position.set(sx, sy - 0.018, sz);
          dummy.rotation.set(0.14 * Math.sin(i * 1.9 + sgn), i * 1.3 + sgn, 0.10 * Math.cos(i * 2.3));
          const sc = 0.72 + ((i * 5 + (sgn > 0 ? 2 : 0)) % 4) * 0.16;
          dummy.scale.set(sc * 1.12, sc * 0.64, sc * 0.94);
          dummy.updateMatrix();
          tailStoneMats.push(dummy.matrix.clone());
        }
      }
    }

    const brookGeo = track(new THREE.BufferGeometry());
    brookGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
    brookGeo.setAttribute('uv', new THREE.Float32BufferAttribute(bUvs, 2));
    brookGeo.setIndex(bIdx);
    brookGeo.computeVertexNormals();
    addWaterAttributes(brookGeo, {
      turb: (along) => {
        const f = along / 7.2;
        const riffle = 0.18 * Math.exp(-Math.pow((f - 0.62) / 0.14, 2));
        return 0.11 + riffle;
      },
      depth: 0.22,
      width: MODERN_BROOK_HALF_WIDTH * 2.1,
      length: brookCurve.getLength() / 7.2,
    });
    {
      const pAttr = brookGeo.attributes.position;
      const uAttr = brookGeo.attributes.uv;
      const dAttr = brookGeo.attributes.aDepth as THREE.BufferAttribute;
      for (let k = 0; k < pAttr.count; k++) {
        const bx = pAttr.getX(k);
        const by = pAttr.getY(k);
        const bz = pAttr.getZ(k);
        const along = uAttr.getY(k) / 7.2;
        const bed = getTerrainHeight(bx, bz);
        const dRaw = Math.max(-0.18, by - bed);
        const intakeFade = smoothstep(0.0, 0.09, along);
        const outletFade = 1.0 - smoothstep(0.89, 1.0, along);
        const endMask = intakeFade * outletFade;
        const dOut = dRaw > 0 ? (-0.06 * (1 - endMask) + dRaw * endMask) : dRaw;
        dAttr.setX(k, dOut);
      }
      dAttr.needsUpdate = true;
    }
    const brookMesh = new THREE.Mesh(brookGeo, millWaterMat);
    brookMesh.name = 'modernGardenBrook';
    brookMesh.receiveShadow = true;
    brookMesh.renderOrder = 0;
    root.add(brookMesh);

    // Rustic weathered oak sluice headgate straddling the upper intake just past the upper river junction
    const gt = 0.115;
    brookCurve.getPoint(gt, tp);
    brookCurve.getTangent(gt, tt).normalize();
    ts.set(-tt.z, 0, tt.x);
    const gAng = Math.atan2(tt.x, tt.z);
    const gY = getModernBrookWaterY(gt);
    const gateGroup = new THREE.Group();
    gateGroup.name = 'millRiverIntakeGate';
    gateGroup.position.set(tp.x, gY, tp.z);
    gateGroup.rotation.y = gAng;
    const gateWoodParts: Array<[number, number, number, number, number, number]> = [
      [-0.24, 0.10, 0, 0.056, 0.44, 0.056],
      [ 0.24, 0.10, 0, 0.056, 0.44, 0.056],
      [ 0.00, 0.30, 0, 0.58,  0.052, 0.064],
      [ 0.00, 0.14, 0, 0.42,  0.16,  0.028],
    ];
    const gWoodGeos = gateWoodParts.map(([px, py, pz, sx, sy, sz]) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      g.translate(px, py, pz);
      return g;
    });
    const gWoodMerged = track(mergeIndexed(gWoodGeos, false)!);
    gWoodGeos.forEach((g) => g.dispose());
    const gWoodMesh = new THREE.Mesh(gWoodMerged, frameWoodMat);
    gWoodMesh.castShadow = true;
    const gRod = new THREE.Mesh(unitBoxGeo, ironMat);
    gRod.scale.set(0.016, 0.24, 0.016);
    gRod.position.set(0, 0.30, 0);
    gateGroup.add(gWoodMesh, gRod);
    root.add(gateGroup);

    for (const sgn of [-1, 1]) {
      const gx = tp.x + ts.x * sgn * 0.31;
      const gz = tp.z + ts.z * sgn * 0.31;
      dummy.position.set(gx, getTerrainHeight(gx, gz) - 0.01, gz);
      dummy.rotation.set(0.12 * sgn, gAng + sgn * 0.8, 0.08);
      dummy.scale.set(1.05, 0.72, 0.96);
      dummy.updateMatrix();
      tailStoneMats.push(dummy.matrix.clone());
    }
  } else {
  // Unified seamless MILLPOND BASIN (under the spinning waterwheel) -> TAILRACE STREAM -> RIVER!
  // Built as ONE continuous subdivided water mesh so pond & stream fuse with ZERO seam and ZERO z-fighting!
  const tailPts = [
    ...TAILRACE.map(([px, pz]) => new THREE.Vector3(px, 0, pz)),
  ];
  const tailCurve = new THREE.CatmullRomCurve3(tailPts);
  const tailSegs = 36;
  const tailCols = 10;
  const tailPos: number[] = [];
  const tailUvs: number[] = [];
  const tailIdx: number[] = [];

  for (let i = 0; i <= tailSegs; i++) {
    const f = i / tailSegs;
    tailCurve.getPoint(f, tp);
    tailCurve.getTangent(f, tt);
    tt.y = 0;
    tt.normalize();
    ts.set(-tt.z, 0, tt.x);
    // Smooth Gaussian rounded millpond basin directly under the spinning waterwheel, tapering organically into the tailrace!
    const pondBulge = Math.exp(-Math.pow((f - 0.13) / 0.17, 2));
    const hw = TAILRACE_HALF_WIDTH + pondBulge * 0.46;
    const trS = distanceToPolyline(tp.x, tp.z, TAILRACE);
    const wy = getTailraceWaterY(trS.t);
    const stoneOff = TAILRACE_HALF_WIDTH + 0.04 + f * 0.06;
    for (let j = 0; j <= tailCols; j++) {
      const u = j / tailCols;
      const across = u * 2 - 1;
      tailPos.push(tp.x + ts.x * across * hw, wy, tp.z + ts.z * across * hw);
      tailUvs.push(u, f * 3.2);
    }
    if (i < tailSegs) {
      const st = tailCols + 1;
      for (let j = 0; j < tailCols; j++) {
        const a = i * st + j;
        tailIdx.push(a, a + 1, a + st, a + 1, a + st + 1, a + st);
      }
    }
    // Tailrace bank stones start cleanly past the millpond exit (i >= 9) so ZERO rock collides with the waterwheel!
    if (i >= 9 && i % 2 === 1 && i < tailSegs - 2) {
      for (const sSign of [-1, 1]) {
        const jitt = Math.sin(i * 4.7 + sSign * 2.1) * 0.04;
        const sx = tp.x + ts.x * sSign * (stoneOff + jitt);
        const sz = tp.z + ts.z * sSign * (stoneOff + jitt);
        if (Math.hypot(sx - MILL_POND.x, sz - MILL_POND.z) < MILL_POND.r * 0.90) continue;
        dummy.position.set(sx, getTerrainHeight(sx, sz) - 0.015, sz);
        dummy.rotation.set(0.18 * sSign, i * 1.37 + sSign * 2.1, 0.15);
        const scR = 0.72 + ((i * 7 + (sSign > 0 ? 3 : 0)) % 5) * 0.15;
        dummy.scale.set(scR * 1.05, scR * 0.62, scR * 0.92);
        dummy.updateMatrix();
        tailStoneMats.push(dummy.matrix.clone());
      }
    }
  }

  // Natural mossy stone rim framing the outer shoreline of the millpond (strictly clear of wheel, mill wall & tailrace outlet!)
  const pondRimCount = 16;
  for (let k = 0; k < pondRimCount; k++) {
    const ang = (k / pondRimCount) * Math.PI * 2 + 0.18;
    const rad = MILL_POND.r * (0.94 + Math.sin(k * 3.7) * 0.07);
    const rx = MILL_POND.x + Math.cos(ang) * rad;
    const rz = MILL_POND.z + Math.sin(ang) * rad;
    // Leave tailrace outlet & headrace intake channels wide open
    const trCheck = distanceToPolyline(rx, rz, TAILRACE);
    if (trCheck.t > 0.14 && trCheck.dist < TAILRACE_HALF_WIDTH * 1.25) continue;
    const hrCheck = distanceToPolyline(rx, rz, HEADRACE);
    if (hrCheck.dist < HEADRACE_HALF_WIDTH * 1.35) continue;
    // Keep strictly clear of the spinning wooden waterwheel & mill stone wall!
    if (mill && wheelCenterW) {
      const locP = mill.worldToLocal(new THREE.Vector3(rx, 0, rz));
      if (locP.x < wmW * 0.5 + 0.06) continue; // inside mill wall
      if (Math.abs(locP.x - (wmW * 0.5 + 0.195)) < 0.24 && Math.abs(locP.z - 0.06) < 0.62) continue; // wheel clearance!
      if (Math.hypot(rx - wheelCenterW.x, rz - wheelCenterW.z) < 0.54) continue;
    }
    const ry = getTerrainHeight(rx, rz);
    dummy.position.set(rx, ry - 0.02, rz);
    dummy.rotation.set(0.12 * Math.sin(k * 2.1), ang + k * 0.9, 0.10 * Math.cos(k * 1.7));
    const sc = 0.82 + (k % 4) * 0.18;
    dummy.scale.set(sc * 1.12, sc * 0.68, sc * 0.95);
    dummy.updateMatrix();
    tailStoneMats.push(dummy.matrix.clone());
  }

  const tailGeo = track(new THREE.BufferGeometry());
  tailGeo.setAttribute('position', new THREE.Float32BufferAttribute(tailPos, 3));
  tailGeo.setAttribute('uv', new THREE.Float32BufferAttribute(tailUvs, 2));
  tailGeo.setIndex(tailIdx);
  tailGeo.computeVertexNormals();
  // Crystal-clear turquoise/emerald millpond with delicate lacy whitewater ONLY right around the spinning paddles!
  addWaterAttributes(tailGeo, {
    turb: (along) => {
      const f = along / 3.2;
      const wheelChurn = isNonClassic ? 0 : 0.20 * Math.exp(-Math.pow((f - 0.10) / 0.14, 2));
      const streamFlow = 0.11 * (1 - smoothstep(0.55, 0.85, f));
      return wheelChurn + streamFlow;
    },
    depth: 0.26,
    width: TAILRACE_HALF_WIDTH * 2.4,
    length: tailCurve.getLength() / 3.2,
  });
  // Exact signed depth above carved millpond & tailrace bed so crystal-clear water reveals the wet pebble pit floor
  // and feathers seamlessly at the mossy boulder shoreline and river confluence!
  {
    const tPosAttr = tailGeo.attributes.position;
    const tUvAttr = tailGeo.attributes.uv;
    const tDepthAttr = tailGeo.attributes.aDepth as THREE.BufferAttribute;
    for (let k = 0; k < tPosAttr.count; k++) {
      const tx = tPosAttr.getX(k);
      const ty = tPosAttr.getY(k);
      const tz = tPosAttr.getZ(k);
      const along = tUvAttr.getY(k) / 3.2;
      const bed = getTerrainHeight(tx, tz);
      const dRaw = Math.max(-0.18, ty - bed);
      const mouthFade = 1.0 - smoothstep(0.86, 1.0, along);
      tDepthAttr.setX(k, dRaw > 0 ? dRaw * mouthFade : dRaw);
    }
    tDepthAttr.needsUpdate = true;
  }
  const tailMesh = new THREE.Mesh(tailGeo, millWaterMat);
  tailMesh.name = 'millTailraceStream';
  tailMesh.receiveShadow = true;
  tailMesh.renderOrder = 0;
  root.add(tailMesh);

  // === CARVED UPPER-RIVER MILL HEADRACE LEAT STREAM + RUSTIC WOODEN SLUICE HEADGATE ===
  // Flows cleanly downhill from the upper river above the waterfall straight into the mill's breastshot chute!
  const headCurve = new THREE.CatmullRomCurve3(HEADRACE.map(([px, pz]) => new THREE.Vector3(px, 0, pz)));
  const headSegs = 32;
  const headCols = 8;
  const headPos: number[] = [];
  const headUvs: number[] = [];
  const headIdx: number[] = [];
  for (let i = 0; i <= headSegs; i++) {
    const t = i / headSegs;
    headCurve.getPoint(t, tp);
    headCurve.getTangent(t, tt).normalize();
    ts.set(-tt.z, 0, tt.x);
    const wy = getHeadraceWaterY(t);
    // Extend ribbon wider than carved channel so outer edges tuck cleanly under mossy embankments (ZERO hard quad edge!)
    const halfW = HEADRACE_HALF_WIDTH * (t > 0.86 ? 1.48 - (t - 0.86) * 5.2 : 1.48);
    for (let j = 0; j <= headCols; j++) {
      const f = j / headCols;
      const lat = (f - 0.5) * 2 * halfW;
      headPos.push(tp.x + ts.x * lat, wy + 0.002, tp.z + ts.z * lat);
      headUvs.push(f, t * 4.2);
    }
    if (i < headSegs) {
      for (let j = 0; j < headCols; j++) {
        const a = i * (headCols + 1) + j;
        const b = a + 1;
        const c = a + (headCols + 1);
        const d = c + 1;
        // Outward +Y upward-facing winding order!
        headIdx.push(a, b, c, b, d, c);
      }
    }
    // Scattered natural mossy stream granite pebbles along both banks of the curving headrace leat!
    if (i >= 4 && i <= headSegs - 3 && i % 2 === 0) {
      for (const sgn of [-1, 1]) {
        const sx = tp.x + ts.x * sgn * (HEADRACE_HALF_WIDTH * 1.06 + (i % 3) * 0.025);
        const sz = tp.z + ts.z * sgn * (HEADRACE_HALF_WIDTH * 1.06 + (i % 3) * 0.025);
        const sy = getTerrainHeight(sx, sz);
        dummy.position.set(sx, sy - 0.018, sz);
        dummy.rotation.set(0.14 * Math.sin(i * 1.9 + sgn), i * 1.3 + sgn, 0.10 * Math.cos(i * 2.3));
        const sc = 0.72 + ((i * 5 + (sgn > 0 ? 1 : 0)) % 4) * 0.16;
        dummy.scale.set(sc * 1.10, sc * 0.66, sc * 0.92);
        dummy.updateMatrix();
        tailStoneMats.push(dummy.matrix.clone());
      }
    }
  }
  const headGeo = track(new THREE.BufferGeometry());
  headGeo.setAttribute('position', new THREE.Float32BufferAttribute(headPos, 3));
  headGeo.setAttribute('uv', new THREE.Float32BufferAttribute(headUvs, 2));
  headGeo.setIndex(headIdx);
  headGeo.computeVertexNormals();
  addWaterAttributes(headGeo, {
    turb: (along) => 0.12 + 0.16 * smoothstep(0.65, 1.0, along / 4.2),
    depth: 0.18,
    width: HEADRACE_HALF_WIDTH * 2.0,
    length: headCurve.getLength() / 4.2,
  });
  // Exact signed depth above carved headrace bed + invisible feather into the calm upper river pool!
  {
    const hPosAttr = headGeo.attributes.position;
    const hUvAttr = headGeo.attributes.uv;
    const hDepthAttr = headGeo.attributes.aDepth as THREE.BufferAttribute;
    for (let k = 0; k < hPosAttr.count; k++) {
      const hx = hPosAttr.getX(k);
      const hy = hPosAttr.getY(k);
      const hz = hPosAttr.getZ(k);
      const along = hUvAttr.getY(k) / 4.2;
      const bed = getTerrainHeight(hx, hz);
      const dRaw = Math.max(-0.18, hy - bed);
      // Seamless feathered overlap right inside the calm upper river pool (matches riverSurface's feathered wing!)
      const intakeFade = smoothstep(0.0, 0.14, along);
      const dOut = dRaw > 0 ? (-0.06 * (1 - intakeFade) + dRaw * intakeFade) : dRaw;
      hDepthAttr.setX(k, dOut);
    }
    hDepthAttr.needsUpdate = true;
  }
  const headMesh = new THREE.Mesh(headGeo, millWaterMat);
  headMesh.name = 'millHeadraceStream';
  headMesh.receiveShadow = true;
  headMesh.renderOrder = 0;
  root.add(headMesh);

  // Rustic weathered oak sluice headgate cleanly straddling the carved headrace banks just past the upper river intake!
  {
    const gt = 0.22;
    headCurve.getPoint(gt, tp);
    headCurve.getTangent(gt, tt).normalize();
    ts.set(-tt.z, 0, tt.x);
    const gAng = Math.atan2(tt.x, tt.z);
    const gY = getHeadraceWaterY(gt);
    const gateGroup = new THREE.Group();
    gateGroup.name = 'millRiverIntakeGate';
    gateGroup.position.set(tp.x, gY, tp.z);
    gateGroup.rotation.y = gAng;
    const gPostL = new THREE.Mesh(unitBoxGeo, frameWoodMat);
    gPostL.scale.set(0.056, 0.44, 0.056);
    gPostL.position.set(-0.24, 0.10, 0);
    gPostL.castShadow = true;
    const gPostR = new THREE.Mesh(unitBoxGeo, frameWoodMat);
    gPostR.scale.set(0.056, 0.44, 0.056);
    gPostR.position.set(0.24, 0.10, 0);
    gPostR.castShadow = true;
    const gBeam = new THREE.Mesh(unitBoxGeo, frameWoodMat);
    gBeam.scale.set(0.58, 0.052, 0.064);
    gBeam.position.set(0, 0.30, 0);
    gBeam.castShadow = true;
    // Slightly raised wooden sluice board & iron lift rod regulating river flow into the mill leat!
    const gBoard = new THREE.Mesh(unitBoxGeo, frameWoodMat);
    gBoard.scale.set(0.42, 0.16, 0.028);
    gBoard.position.set(0, 0.14, 0);
    const gRod = new THREE.Mesh(unitBoxGeo, ironMat);
    gRod.scale.set(0.016, 0.24, 0.016);
    gRod.position.set(0, 0.30, 0);
    gateGroup.add(gPostL, gPostR, gBeam, gBoard, gRod);
    root.add(gateGroup);

    // Anchor both headgate posts organically with mossy wet riverbank stones!
    for (const sgn of [-1, 1]) {
      const gx = tp.x + ts.x * sgn * 0.31;
      const gz = tp.z + ts.z * sgn * 0.31;
      dummy.position.set(gx, getTerrainHeight(gx, gz) - 0.01, gz);
      dummy.rotation.set(0.12 * sgn, gAng + sgn * 0.8, 0.08);
      dummy.scale.set(1.05, 0.72, 0.96);
      dummy.updateMatrix();
      tailStoneMats.push(dummy.matrix.clone());
    }
  }
  } // end if (isModern) continuous garden brook else classic millrace

  const tailStonesInst = new THREE.InstancedMesh(tailStoneGeo, streamRockMat, tailStoneMats.length);
  tailStonesInst.name = 'millTailraceRocks';
  tailStonesInst.castShadow = false;
  tailStonesInst.receiveShadow = true;
  tailStoneMats.forEach((m, idx) => tailStonesInst.setMatrixAt(idx, m));
  tailStonesInst.instanceMatrix.needsUpdate = true;
  root.add(tailStonesInst);

  let villageGlow: THREE.PointLight | null = null;
  const hearth = look('light.hearthGlow');
  if (!isNonClassic) {
  // True bulged coopered wooden barrels (LatheGeometry curved stave belly + recessed top lid + 3 forged iron hoops!)
  const barrelProfile = [
    new THREE.Vector2(0.001, -0.115),
    new THREE.Vector2(0.082, -0.115),
    new THREE.Vector2(0.098, -0.065),
    new THREE.Vector2(0.106, 0.0),
    new THREE.Vector2(0.098, 0.065),
    new THREE.Vector2(0.084, 0.115),
    new THREE.Vector2(0.075, 0.115),
    new THREE.Vector2(0.075, 0.098),
    new THREE.Vector2(0.001, 0.098),
  ];
  const barrelGeo = track(new THREE.LatheGeometry(barrelProfile, 16));
  const hoopGeo = track(new THREE.TorusGeometry(1.0, 0.048, 6, 18));
  hoopGeo.rotateX(Math.PI / 2);

  const barrelSpots: Array<[number, number]> = [
    [-2.45, -0.05],
    [-2.3, -0.16],
    [-1.25, 0.32],
    [-3.3, 2.75],
  ];
  const barrelInst = new THREE.InstancedMesh(barrelGeo, woodMat, barrelSpots.length);
  barrelInst.name = 'cooperedBarrels';
  barrelInst.castShadow = true;
  barrelInst.receiveShadow = true;
  const hoopMatrices: THREE.Matrix4[] = [];
  barrelSpots.forEach(([bx, bz], i) => {
    const by = getTerrainHeight(bx, bz) + 0.11;
    dummy.position.set(bx, by, bz);
    dummy.rotation.set(0, i * 1.1, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    barrelInst.setMatrixAt(i, dummy.matrix);
    // 3 forged dark iron hoops hugging each barrel's curved stave profile!
    for (const [hy, hr] of [[-0.082, 0.093], [0.0, 0.106], [0.082, 0.093]]) {
      dummy.position.set(bx, by + hy, bz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(hr, 0.095, hr);
      dummy.updateMatrix();
      hoopMatrices.push(dummy.matrix.clone());
    }
  });
  barrelInst.instanceMatrix.needsUpdate = true;
  const hoopInst = new THREE.InstancedMesh(hoopGeo, ironMat, hoopMatrices.length);
  hoopInst.name = 'barrelIronHoops';
  hoopMatrices.forEach((m, i) => hoopInst.setMatrixAt(i, m));
  hoopInst.instanceMatrix.needsUpdate = true;
  root.add(barrelInst, hoopInst);

  // Village courtyard detail: scattered natural weathered stepping stones (world-space monolithic stone PBR + dirt rim blend, ZERO mortar crosses!)
  const yardRng = mulberry32(3319);
  const flagstoneGeo = track(createFracturedRockGeo(0.14, 3321, 2, 0.24));
  const steppingStoneMat = track(triplanarMaterial('yard.steppingStone', textures));
  const flagstonePts: Array<[number, number, number]> = [];
  for (let i = 0; i < 28; i++) {
    const fx = -2.9 + yardRng() * 2.75;
    const fz = -0.1 + yardRng() * 1.9;
    const sc = 0.55 + yardRng() * 0.65;
    if (Math.hypot(fx + 2.6, fz - 0.3) < 0.35) continue; // keep rocking chair area clear
    let nearBarrel = false;
    for (const [bx, bz] of barrelSpots) {
      if (Math.hypot(fx - bx, fz - bz) < 0.24) { nearBarrel = true; break; }
    }
    if (nearBarrel) continue;
    flagstonePts.push([fx, fz, sc]);
  }
  const flagInst = new THREE.InstancedMesh(flagstoneGeo, steppingStoneMat, flagstonePts.length);
  flagInst.name = 'villageYardFlagstones';
  flagInst.receiveShadow = true;
  const stepCol = new THREE.Color();
  flagstonePts.forEach(([fx, fz, sc], i) => {
    dummy.position.set(fx, getTerrainHeight(fx, fz) + 0.008, fz);
    dummy.rotation.set((yardRng() - 0.5) * 0.07, yardRng() * Math.PI * 2, (yardRng() - 0.5) * 0.07);
    dummy.scale.set(sc * 1.15, sc * 0.62, sc * 0.92);
    dummy.updateMatrix();
    flagInst.setMatrixAt(i, dummy.matrix);
    // Natural stone-to-stone mineral variation (warm buff sandstone to cool weathered field limestone)
    const warm = yardRng();
    const shade = 0.74 + yardRng() * 0.22;
    stepCol.setHSL(0.09 + warm * 0.04, 0.07 + warm * 0.09, shade);
    flagInst.setColorAt(i, stepCol);
  });
  flagInst.instanceMatrix.needsUpdate = true;
  if (flagInst.instanceColor) flagInst.instanceColor.needsUpdate = true;
  root.add(flagInst);

  // Neat stacked split firewood logs tucked beside the front cottage wall!
  const logGeo = track(new THREE.CylinderGeometry(0.026, 0.028, 0.24, 7));
  logGeo.rotateZ(Math.PI / 2);
  const logCount = 12;
  const logInst = new THREE.InstancedMesh(logGeo, woodMat, logCount);
  logInst.name = 'firewoodStack';
  logInst.castShadow = false;
  const lwX = -3.62, lwZ = 1.55;
  const lwY = getTerrainHeight(lwX, lwZ) + 0.025;
  let li = 0;
  for (let row = 0; row < 3 && li < logCount; row++) {
    const nInRow = 5 - row;
    for (let k = 0; k < nInRow && li < logCount; k++) {
      dummy.position.set(lwX + (k - (nInRow - 1) * 0.5) * 0.052, lwY + row * 0.044, lwZ);
      dummy.rotation.set(0, 0.45 + (yardRng() - 0.5) * 0.06, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      logInst.setMatrixAt(li++, dummy.matrix);
    }
  }
  logInst.instanceMatrix.needsUpdate = true;
  root.add(logInst);

  // Subtle warm village courtyard hearth spill (strictly off/whisper-soft in Day so rocking-chair villager never glows; cozy at night!)
  villageGlow = new THREE.PointLight(hearth.color, hearth.intensity, hearth.distance, 2);
  villageGlow.position.set(-2.15, 1.88, 0.95);
  root.add(villageGlow);
  } // end if (!isModern) village props & yard

  return { mill, wheelGroup, flumeWater, pourMesh, villageGlow, hearth };
}
