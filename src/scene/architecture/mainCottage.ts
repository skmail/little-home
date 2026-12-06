// Main two-story stone cottage with golden-moss roof, stepped stone chimney, and climbing ivy.
import * as THREE from 'three';
import { LAYOUT } from '../layout';
import { getTerrainHeight } from '../terrain';
import { buildCastleBotanicalIvy } from '../botanicalIvy';
import type { ArchContext } from './materials';
import { addCornerQuoins, addDoor, addStoneChimneyTier, addWindow, buildPitchedRoof } from './cottageParts';

export interface CottageBuildResult {
  group: THREE.Group;
  chimneyTop: THREE.Vector3;
}

export function* buildMainCottage(ctx: ArchContext): Generator<void, CottageBuildResult, void> {
  const { track, stoneMat, roofMat, unitBoxGeo, frameWoodMat } = ctx;

  const mainHouse = new THREE.Group();
  mainHouse.name = 'mainHouse';
  const mhX = LAYOUT.mainHouse.x, mhZ = LAYOUT.mainHouse.z;
  const mhY = getTerrainHeight(mhX, mhZ) - 0.12;
  mainHouse.position.set(mhX, mhY, mhZ);
  mainHouse.rotation.y = LAYOUT.mainHouse.rotY;

  const mhW = 2.02, mhH = 1.26, mhD = 1.36;
  const mhBody = new THREE.Mesh(track(new THREE.BoxGeometry(mhW, mhH, mhD)), stoneMat);
  mhBody.name = 'stoneWalls';
  mhBody.position.y = mhH * 0.5;
  mhBody.castShadow = true;
  mhBody.receiveShadow = true;
  mainHouse.add(mhBody);

  const mhRoof = buildPitchedRoof(ctx, mhW, mhD, 0.90, roofMat, stoneMat, 'golden', 411);
  mhRoof.position.y = mhH;
  mainHouse.add(mhRoof);

  const mhBand = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  mhBand.name = 'timberBand';
  mhBand.scale.set(mhW + 0.08, 0.068, 0.068);
  mhBand.position.set(0, 0.67, mhD * 0.5 + 0.018);
  mhBand.castShadow = true;
  mhBand.receiveShadow = true;
  mainHouse.add(mhBand);

  yield; // a repaint point (each half ~50 ms on a 4x throttled CPU)

  addStoneChimneyTier(ctx, mainHouse, -mhW * 0.5 - 0.04, 0.68, 0.0, 0.48, 1.38, 0.58, 701, false);
  addStoneChimneyTier(ctx, mainHouse, -mhW * 0.5 - 0.02, 1.80, 0.0, 0.36, 0.88, 0.40, 702, true);

  addWindow(ctx, mainHouse, -0.52, 0.91, mhD * 0.5, 0, 0.21, 0.22, true);
  addWindow(ctx, mainHouse, 0.12, 0.91, mhD * 0.5, 0, 0.21, 0.22, true);
  addWindow(ctx, mainHouse, 0.66, 0.91, mhD * 0.5, 0, 0.19, 0.20, true);
  addWindow(ctx, mainHouse, -0.52, 0.39, mhD * 0.5, 0, 0.20, 0.23, false);
  addDoor(ctx, mainHouse, 0.14, 0.33, mhD * 0.5, 0, 0.30, 0.56);
  addWindow(ctx, mainHouse, 0.66, 0.40, mhD * 0.5, 0, 0.19, 0.21, false);
  addWindow(ctx, mainHouse, mhW * 0.5 - 0.008, mhH + 0.32, 0.0, Math.PI / 2, 0.21, 0.22, false);
  addCornerQuoins(ctx, mainHouse, mhW, mhH, mhD, 101);

  const mainHouseIvy = buildCastleBotanicalIvy(
    [
      { x0: -mhW * 0.5 + 0.14, yTop: mhH - 0.06, yBot: 0.08, z0: mhD * 0.5 + 0.006, nx: 0, nz: 1, spreadX: 0.18, spreadZ: 0, stems: 5, diagX: 0.06 },
      { x0: mhW * 0.5 - 0.12, yTop: mhH - 0.06, yBot: 0.10, z0: mhD * 0.5 + 0.006, nx: 0, nz: 1, spreadX: 0.16, spreadZ: 0, stems: 4, diagX: -0.05 },
      { x0: mhW * 0.5 + 0.004, yTop: mhH + 0.52, yBot: 0.25, z0: 0.36, nx: 1, nz: 0, spreadX: 0, spreadZ: 0.18, stems: 5, diagZ: -0.08 },
    ],
    track,
    8121
  );
  mainHouse.add(mainHouseIvy);

  mainHouse.updateMatrixWorld(true);
  const chimneyTop = new THREE.Vector3(-mhW * 0.5 - 0.02, 2.25, 0.0).applyMatrix4(mainHouse.matrixWorld);

  return { group: mainHouse, chimneyTop };
}
