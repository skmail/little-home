// Front-left smaller cottage with emerald-moss roof, chimney, climbing ivy, and village fence.
import * as THREE from 'three';
import { LAYOUT } from '../layout';
import { getTerrainHeight } from '../terrain';
import { buildCastleBotanicalIvy } from '../botanicalIvy';
import type { ArchContext } from './materials';
import { addCornerQuoins, addDoor, addStoneChimneyTier, addWindow, buildPitchedRoof } from './cottageParts';
import type { CottageBuildResult } from './mainCottage';

export function buildFrontCottage(ctx: ArchContext, root: THREE.Group): CottageBuildResult {
  const { track, stoneMat, darkRoofMat, unitBoxGeo, frameWoodMat } = ctx;
  const dummy = new THREE.Object3D();

  const frontHouse = new THREE.Group();
  frontHouse.name = 'cottage';
  const fhX = LAYOUT.cottage.x, fhZ = LAYOUT.cottage.z;
  const fhY = getTerrainHeight(fhX, fhZ) - 0.10;
  frontHouse.position.set(fhX, fhY, fhZ);
  frontHouse.rotation.y = LAYOUT.cottage.rotY;

  const fhW = 1.54, fhH = 0.80, fhD = 1.14;
  const fhBody = new THREE.Mesh(track(new THREE.BoxGeometry(fhW, fhH, fhD)), stoneMat);
  fhBody.name = 'stoneWalls';
  fhBody.position.y = fhH * 0.5;
  fhBody.castShadow = true;
  fhBody.receiveShadow = true;
  frontHouse.add(fhBody);

  const fhRoof = buildPitchedRoof(ctx, fhW, fhD, 0.73, darkRoofMat, stoneMat, 'emerald', 522);
  fhRoof.position.y = fhH;
  frontHouse.add(fhRoof);

  addStoneChimneyTier(ctx, frontHouse, -fhW * 0.36, 0.86, -0.14, 0.28, 1.54, 0.30, 703, true);

  addDoor(ctx, frontHouse, fhW * 0.5, 0.31, 0.06, Math.PI / 2, 0.28, 0.52);
  addWindow(ctx, frontHouse, fhW * 0.5 - 0.008, fhH + 0.26, 0.0, Math.PI / 2, 0.20, 0.21, false);
  addWindow(ctx, frontHouse, -0.22, 0.40, fhD * 0.5, 0, 0.23, 0.25, false);
  addCornerQuoins(ctx, frontHouse, fhW, fhH, fhD, 202);

  const frontHouseIvy = buildCastleBotanicalIvy(
    [
      { x0: 0.16, yTop: fhH - 0.02, yBot: 0.06, z0: fhD * 0.5 + 0.006, nx: 0, nz: 1, spreadX: 0.22, spreadZ: 0, stems: 6, diagX: 0.08 },
      { x0: -0.56, yTop: fhH - 0.04, yBot: 0.08, z0: fhD * 0.5 + 0.006, nx: 0, nz: 1, spreadX: 0.18, spreadZ: 0, stems: 5, diagX: 0.06 },
      { x0: fhW * 0.5 + 0.004, yTop: fhH + 0.44, yBot: 0.10, z0: -0.34, nx: 1, nz: 0, spreadX: 0, spreadZ: 0.16, stems: 5, diagZ: 0.09 },
      { x0: fhW * 0.5 + 0.004, yTop: fhH + 0.38, yBot: 0.14, z0: 0.38, nx: 1, nz: 0, spreadX: 0, spreadZ: 0.16, stems: 5, diagZ: -0.07 },
    ],
    track,
    8237
  );
  frontHouse.add(frontHouseIvy);

  root.add(frontHouse);
  frontHouse.updateMatrixWorld(true);
  const chimneyTop = new THREE.Vector3(-fhW * 0.36, 1.66, -0.14).applyMatrix4(frontHouse.matrixWorld);

  // Instanced wooden fence posts & rails (1 draw call for all fence pieces!)
  const fencePts: Array<[number, number]> = [
    [-5.25, 3.25],
    [-4.35, 3.9],
    [-3.5, 4.05],
    [-2.95, 3.4],
    [-2.7, 2.75],
    // Millrace fence near waterwheel
    [-0.25, 0.55],
    [0.2, -0.75],
    [0.45, -1.5],
  ];
  const fenceMatrices: THREE.Matrix4[] = [];

  for (let i = 0; i < fencePts.length; i++) {
    const [fx, fz] = fencePts[i];
    const fy = getTerrainHeight(fx, fz);
    dummy.position.set(fx, fy + 0.18, fz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0.06, 0.42, 0.06);
    dummy.updateMatrix();
    fenceMatrices.push(dummy.matrix.clone());

    if (i < fencePts.length - 1 && i !== 4) {
      const [nx, nz] = fencePts[i + 1];
      const ny = getTerrainHeight(nx, nz);
      const len = Math.hypot(nx - fx, nz - fz);
      const ang = Math.atan2(nz - fz, nx - fx);
      for (const hOff of [0.15, 0.29]) {
        dummy.position.set((fx + nx) * 0.5, (fy + ny) * 0.5 + hOff, (fz + nz) * 0.5);
        dummy.rotation.set(0, -ang, 0);
        dummy.scale.set(len, 0.035, 0.032);
        dummy.updateMatrix();
        fenceMatrices.push(dummy.matrix.clone());
      }
    }
  }
  const fenceInst = new THREE.InstancedMesh(unitBoxGeo, frameWoodMat, fenceMatrices.length);
  fenceInst.castShadow = true;
  fenceMatrices.forEach((m, i) => fenceInst.setMatrixAt(i, m));
  fenceInst.instanceMatrix.needsUpdate = true;
  root.add(fenceInst);

  return { group: frontHouse, chimneyTop };
}
