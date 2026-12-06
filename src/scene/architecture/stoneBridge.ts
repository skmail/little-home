// Continuous sculpted 3D stone-arch bridge with abutment piers, ivy, moss, and deck height query.
import * as THREE from 'three';
import { LAYOUT } from '../layout';
import { mulberry32 } from '../noise';
import { getControlMode } from '../params';
import { createSculptedArchBridgeGeometry, createSculptedMasonryBox } from '../masonrySculpt';
import { buildCastleBotanicalIvy } from '../botanicalIvy';
import { triplanarMaterial } from '../../look/material';
import { createCrossedLeafGeo } from './leafGeo';
import type { ArchContext } from './materials';

export interface StoneBridgeResult {
  group: THREE.Group;
  getBridgeDeckY: (wx: number, wz: number) => number | null;
}

export function buildStoneBridge(ctx: ArchContext): StoneBridgeResult {
  const { textures, track, roofFlockMat } = ctx;
  const dummy = new THREE.Object3D();

  const bridge = new THREE.Group();
  bridge.name = 'bridge';
  const brX = LAYOUT.bridge.x, brZ = LAYOUT.bridge.z;
  const brBaseY = LAYOUT.bridge.baseY;
  bridge.position.set(brX, brBaseY, brZ);
  bridge.rotation.y = LAYOUT.bridge.rotY;

  const span = 3.74;
  const halfSpan = span * 0.5;
  const archW = 1.08;
  const archRise = 0.58;
  const deckBase = 0.22;
  const deckAt = (u: number) => deckBase + Math.pow(Math.sin(u * Math.PI), 1.05) * archRise;
  const archInnerW = 1.24;
  const soffitAt = (u: number) => -0.26 + Math.pow(Math.sin(u * Math.PI), 0.82) * (archRise + 0.24);
  const paraTopAt = (u: number) => {
    const endFlare = Math.pow(Math.abs(u - 0.5) * 2, 4.2) * 0.02;
    return deckAt(u) + 0.27 + endFlare;
  };

  const bridgeUse = getControlMode() === 'first' ? 'bridge.masonryWalk' : 'bridge.masonry';
  const bridgeMasonryMat = track(triplanarMaterial(bridgeUse, textures, { waterY: brBaseY }));

  const bridgeGeo = track(createSculptedArchBridgeGeometry({
    span,
    width: archW,
    archInnerW,
    deckAt,
    soffitAt,
    paraTopAt,
  }));
  const bridgeMesh = new THREE.Mesh(bridgeGeo, bridgeMasonryMat);
  bridgeMesh.name = 'sculptedArchBridge';
  bridgeMesh.castShadow = true;
  bridgeMesh.receiveShadow = true;
  bridge.add(bridgeMesh);

  const pierBot = -0.07;
  const pierTop = paraTopAt(0.09 / span) + 0.042;
  const pierGeo = track(createSculptedMasonryBox(0.24, pierTop - pierBot, 0.24, {
    courseH: 0.088,
    stoneW: 0.14,
    relief: 0.006,
    mossTop: 0.52,
    seed: 517,
    stepDens: 0.036,
  }));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pier = new THREE.Mesh(pierGeo, bridgeMasonryMat);
      pier.name = 'bridgePier';
      pier.position.set(sx * (halfSpan + 0.03), (pierBot + pierTop) * 0.5, sz * (archW * 0.5 - 0.075));
      pier.castShadow = true;
      pier.receiveShadow = true;
      bridge.add(pier);
    }
  }

  const bridgeIvy = buildCastleBotanicalIvy(
    [
      { x0: -halfSpan + 0.26, yTop: deckAt(0.08) + 0.10, yBot: -0.18, z0: archW * 0.5 + 0.008, nx: 0, nz: 1, spreadX: 0.34, spreadZ: 0, stems: 5, diagX: 0.10 },
      { x0: halfSpan - 0.28, yTop: deckAt(0.92) + 0.08, yBot: -0.16, z0: archW * 0.5 + 0.008, nx: 0, nz: 1, spreadX: 0.30, spreadZ: 0, stems: 5, diagX: -0.09 },
      { x0: -halfSpan + 0.38, yTop: deckAt(0.12) + 0.06, yBot: -0.15, z0: -(archW * 0.5 + 0.008), nx: 0, nz: -1, spreadX: 0.28, spreadZ: 0, stems: 4, diagX: 0.08 },
      { x0: halfSpan - 0.36, yTop: deckAt(0.90) + 0.05, yBot: -0.14, z0: -(archW * 0.5 + 0.008), nx: 0, nz: -1, spreadX: 0.26, spreadZ: 0, stems: 4, diagX: -0.08 },
    ],
    track,
    8451
  );
  bridge.add(bridgeIvy);

  const brRng = mulberry32(4412);
  const brMossGeo = track(createCrossedLeafGeo(0.068));
  const brMossPts: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  for (let i = 0; i < 72; i++) {
    const u = 0.04 + brRng() * 0.92;
    const x = -halfSpan + u * span;
    const onFront = brRng() > 0.38;
    const zMid = (onFront ? 1 : -1) * (archW * 0.5 - 0.085);
    const yBase = paraTopAt(u) + 0.016;
    const sc = 0.44 + brRng() * 0.46;
    dummy.position.set(x, yBase, zMid + (brRng() - 0.5) * 0.11);
    dummy.rotation.set((brRng() - 0.5) * 0.25, brRng() * Math.PI * 2, (brRng() - 0.5) * 0.25);
    dummy.scale.set(sc, sc * 0.36, sc);
    dummy.updateMatrix();
    brMossPts.push({
      mat: dummy.matrix.clone(),
      col: new THREE.Color().setHSL(0.22 + brRng() * 0.04, 0.44 + brRng() * 0.14, 0.18 + brRng() * 0.12),
    });
  }
  const brMossInst = new THREE.InstancedMesh(brMossGeo, roofFlockMat, brMossPts.length);
  brMossInst.name = 'bridgeCopingMoss';
  brMossInst.receiveShadow = true;
  brMossPts.forEach((mp, i) => {
    brMossInst.setMatrixAt(i, mp.mat);
    brMossInst.setColorAt(i, mp.col);
  });
  brMossInst.instanceMatrix.needsUpdate = true;
  if (brMossInst.instanceColor) brMossInst.instanceColor.needsUpdate = true;
  bridge.add(brMossInst);

  const brCos = Math.cos(0.32);
  const brSin = Math.sin(0.32);
  const getBridgeDeckY = (wx: number, wz: number): number | null => {
    const dx = wx - brX;
    const dz = wz - brZ;
    const lx = dx * brCos - dz * brSin;
    const lz = dx * brSin + dz * brCos;
    if (Math.abs(lx) <= halfSpan + 0.12 && Math.abs(lz) <= archW * 0.42) {
      const u = Math.max(0, Math.min(1, (lx + halfSpan) / span));
      return brBaseY + deckAt(u) + 0.01;
    }
    return null;
  };

  return { group: bridge, getBridgeDeckY };
}
