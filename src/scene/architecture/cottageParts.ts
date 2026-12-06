// Reusable cottage architectural components: pitched roofs, windows, doors, quoins, and stone chimneys.
import * as THREE from 'three';
import { fbm2D, mulberry32 } from '../noise';
import { createSculptedMasonryBox, createShingledMossRoofSlab } from '../masonrySculpt';
import type { ArchContext } from './materials';

function pushLocalBox(
  ctx: ArchContext,
  list: THREE.Matrix4[],
  parent: THREE.Group,
  lx: number, ly: number, lz: number,
  rotY: number,
  offX: number, offY: number, offZ: number,
  sx: number, sy: number, sz: number,
  rotZ = 0
): void {
  const c = Math.cos(rotY), s = Math.sin(rotY);
  ctx.helperObj.position.set(
    lx + offX * c + offZ * s,
    ly + offY,
    lz - offX * s + offZ * c
  );
  ctx.helperObj.rotation.set(0, rotY, rotZ);
  ctx.helperObj.scale.set(sx, sy, sz);
  ctx.helperObj.updateMatrix();
  list.push(new THREE.Matrix4().multiplyMatrices(parent.matrixWorld, ctx.helperObj.matrix));
}

export function buildPitchedRoof(
  ctx: ArchContext,
  width: number,
  depth: number,
  ridgeH: number,
  mat: THREE.Material,
  gableMat: THREE.Material = ctx.stoneMat,
  mossStyle: 'golden' | 'emerald' | 'none' = 'none',
  mossSeed = 101
): THREE.Group {
  const { track, woodMat, roofFlockGeo, roofFlockMat } = ctx;
  const g = new THREE.Group();
  const halfD = depth * 0.5 + 0.14;
  const slopeLen = Math.hypot(halfD, ridgeH) + 0.14;
  const slopeAng = Math.atan2(ridgeH, halfD);
  const thickness = 0.078;
  const mStyle: 'golden' | 'emerald' = mossStyle === 'golden' ? 'golden' : 'emerald';

  const roofW = width + 0.20;
  const slabGeo1 = track(createShingledMossRoofSlab(roofW, thickness, slopeLen, mStyle, mossSeed));
  const slabGeo2 = track(createShingledMossRoofSlab(roofW - 0.012, thickness, slopeLen, mStyle, mossSeed + 41));
  const s1 = new THREE.Mesh(slabGeo1, mat);
  s1.name = 'roofSlab';
  s1.position.set(0, ridgeH * 0.5, halfD * 0.5);
  s1.rotation.x = slopeAng;
  s1.castShadow = true;
  s1.receiveShadow = true;

  const s2 = new THREE.Mesh(slabGeo2, mat);
  s2.name = 'roofSlab';
  s2.position.set(0, ridgeH * 0.5, -halfD * 0.5);
  s2.rotation.x = -slopeAng;
  s2.castShadow = true;
  s2.receiveShadow = true;

  if (mossStyle !== 'none') {
    const mRng = mulberry32(mossSeed + 99);
    const isGolden = mossStyle === 'golden';
    const attachFlock = (slab: THREE.Mesh, slabW: number, seedOff: number) => {
      const fDummy = new THREE.Object3D();
      const pts: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
      for (let i = 0; i < 160; i++) {
        const u = 0.05 + mRng() * 0.90;
        const v = 0.06 + mRng() * 0.88;
        const mBroad = fbm2D(u * 3.8 + (mossSeed + seedOff) * 0.13, v * 3.2 - (mossSeed + seedOff) * 0.07, 4, mossSeed + seedOff);
        const eaveBoost = isGolden ? (0.14 - Math.abs(v - 0.48) * 0.18) : (0.12 * v + 0.04);
        if (mBroad * 0.85 + eaveBoost < (isGolden ? 0.44 : 0.50)) continue;
        const lx = (u - 0.5) * slabW;
        const lz = (v - 0.5) * slopeLen;
        const sc = 0.72 + mRng() * 0.58;
        fDummy.position.set(lx, thickness * 0.5 + 0.022, lz);
        fDummy.rotation.set((mRng() - 0.5) * 0.25, mRng() * Math.PI * 2, (mRng() - 0.5) * 0.25);
        fDummy.scale.set(sc, sc * 0.42, sc);
        fDummy.updateMatrix();
        const hue = isGolden ? (0.21 + mRng() * 0.04) : (0.24 + mRng() * 0.05);
        const sat = 0.38 + mRng() * 0.14;
        const lum = isGolden ? (0.14 + mRng() * 0.09) : (0.12 + mRng() * 0.09);
        pts.push({ mat: fDummy.matrix.clone(), col: new THREE.Color().setHSL(hue, sat, lum) });
      }
      if (pts.length > 0) {
        const inst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, pts.length);
        inst.receiveShadow = true;
        pts.forEach((p, idx) => {
          inst.setMatrixAt(idx, p.mat);
          inst.setColorAt(idx, p.col);
        });
        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        slab.add(inst);
      }
    };
    attachFlock(s1, roofW, 0);
    attachFlock(s2, roofW - 0.014, 41);
  }

  const gableW = Math.max(0.1, width - 0.016);
  const gableHalfD = depth * 0.5 - 0.012;
  const wallRoofY = ridgeH * (1 - gableHalfD / halfD);
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-gableHalfD, -0.035);
  gableShape.lineTo(gableHalfD, -0.035);
  gableShape.lineTo(gableHalfD, wallRoofY + 0.038);
  gableShape.lineTo(0, ridgeH + 0.038);
  gableShape.lineTo(-gableHalfD, wallRoofY + 0.038);
  gableShape.closePath();
  const gableGeo = track(new THREE.ExtrudeGeometry(gableShape, { depth: gableW, bevelEnabled: false }));
  gableGeo.rotateY(Math.PI / 2);
  gableGeo.translate(-gableW * 0.5, 0, 0);
  const gableMesh = new THREE.Mesh(gableGeo, gableMat);
  gableMesh.name = 'gableWall';
  gableMesh.castShadow = true;
  gableMesh.receiveShadow = true;

  const eaveReach = halfD + 0.048;
  const eaveY = ridgeH - (ridgeH / halfD) * eaveReach;
  const bargeTopOff = (thickness * 0.5) / Math.cos(slopeAng) - 0.002;
  const bargeH = 0.076;
  const tz = Math.cos(slopeAng);
  const ty = -Math.sin(slopeAng);
  const nz = -Math.sin(slopeAng);
  const ny = -Math.cos(slopeAng);
  const ridgeTopY = ridgeH + bargeTopOff;
  const eaveTopY = eaveY + bargeTopOff;
  const innerApexY = ridgeTopY - bargeH / Math.cos(slopeAng);
  const bargeThick = 0.068;

  const makeBargeLegGeo = (legSign: 1 | -1) => {
    const sh = new THREE.Shape();
    if (legSign === 1) {
      sh.moveTo(0, ridgeTopY);
      sh.lineTo(eaveReach, eaveTopY);
      sh.lineTo(eaveReach + nz * bargeH, eaveTopY + ny * bargeH);
      sh.lineTo(0, innerApexY);
    } else {
      sh.moveTo(0, ridgeTopY);
      sh.lineTo(0, innerApexY);
      sh.lineTo(-(eaveReach + nz * bargeH), eaveTopY + ny * bargeH);
      sh.lineTo(-eaveReach, eaveTopY);
    }
    sh.closePath();
    const geo = track(new THREE.ExtrudeGeometry(sh, { depth: bargeThick, bevelEnabled: false }));
    geo.rotateY(Math.PI / 2);
    geo.translate(-bargeThick * 0.5, 0, 0);
    geo.computeVertexNormals();
    const bPos = geo.attributes.position;
    const bNrm = geo.attributes.normal;
    const bUv = geo.attributes.uv;
    for (let i = 0; i < bPos.count; i++) {
      const bx = bPos.getX(i);
      const by = bPos.getY(i);
      const bz = bPos.getZ(i);
      const bnx = Math.abs(bNrm.getX(i));
      const sZ = bz * legSign;
      const along = sZ * tz + (by - ridgeTopY) * ty;
      const across = sZ * nz + (by - ridgeTopY) * ny;
      const vCoord = bnx > 0.5 ? across : bx;
      bUv.setXY(i, along * 1.45 + (legSign > 0 ? 0.13 : 0.61), vCoord * 2.4);
    }
    bUv.needsUpdate = true;
    return geo;
  };

  const bargeLegRight = makeBargeLegGeo(1);
  const bargeLegLeft = makeBargeLegGeo(-1);
  for (const sign of [-1, 1]) {
    const gx = sign * (roofW * 0.5 - 0.002);
    const bR = new THREE.Mesh(bargeLegRight, woodMat);
    bR.name = 'bargeboard';
    bR.position.set(gx, 0, 0);
    bR.castShadow = true;
    bR.receiveShadow = true;
    const bL = new THREE.Mesh(bargeLegLeft, woodMat);
    bL.name = 'bargeboard';
    bL.position.set(gx, 0, 0);
    bL.castShadow = true;
    bL.receiveShadow = true;
    g.add(bR, bL);
  }

  const ridgeBeamLen = roofW + 0.096;
  const ridgeBeamGeo = track(new THREE.BoxGeometry(ridgeBeamLen, 0.070, 0.074));
  {
    const rPos = ridgeBeamGeo.attributes.position;
    const rNrm = ridgeBeamGeo.attributes.normal;
    const rUv = ridgeBeamGeo.attributes.uv;
    for (let i = 0; i < rPos.count; i++) {
      const rx = rPos.getX(i), ry = rPos.getY(i), rz = rPos.getZ(i);
      if (Math.abs(rNrm.getX(i)) > 0.5) {
        rUv.setXY(i, rz * 2.4, ry * 2.4);
      } else if (Math.abs(rNrm.getY(i)) > 0.5) {
        rUv.setXY(i, rx * 1.45, rz * 2.4);
      } else {
        rUv.setXY(i, rx * 1.45, ry * 2.4);
      }
    }
    rUv.needsUpdate = true;
  }
  const ridgeBeam = new THREE.Mesh(ridgeBeamGeo, woodMat);
  ridgeBeam.name = 'ridgeBeam';
  ridgeBeam.position.set(0, ridgeH + bargeTopOff + 0.008, 0);
  ridgeBeam.castShadow = true;
  ridgeBeam.receiveShadow = true;
  g.add(ridgeBeam);

  g.add(gableMesh, s1, s2);
  return g;
}

export function addWindow(
  ctx: ArchContext,
  parent: THREE.Group,
  x: number, y: number, z: number,
  rotY: number,
  w = 0.22, h = 0.24,
  shutters = false
): void {
  const { woodFrameMats, glowPaneMats, ironMats, sillMossMats } = ctx;
  parent.updateMatrixWorld(true);
  const frameT = 0.030;
  const frameD = 0.088;
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.5 - 0.028, 0.036, w + 0.115, 0.038, 0.116);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, h * 0.5 + 0.030, 0.028, w + 0.125, 0.046, 0.098);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, -w * 0.5, 0, 0.020, frameT, h + 0.024, frameD);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, w * 0.5, 0, 0.020, frameT, h + 0.024, frameD);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, h * 0.5, 0.016, w, 0.020, frameD * 0.86);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.5, 0.016, w, 0.020, frameD * 0.86);
  pushLocalBox(ctx, glowPaneMats, parent, x, y, z, rotY, 0, 0, 0.006, w - 0.022, h - 0.022, 0.014);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, 0, 0.019, 0.015, h - 0.014, 0.022);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, 0, 0.019, w - 0.014, 0.014, 0.022);
  for (const mOff of [-w * 0.30, w * 0.24]) {
    pushLocalBox(ctx, sillMossMats, parent, x, y, z, rotY, mOff, -h * 0.5 - 0.004, 0.064, 0.65, 0.36, 0.52);
  }
  if (shutters) {
    const shW = w * 0.48;
    const shH = h + 0.024;
    for (const sSide of [-1, 1]) {
      const sx = sSide * (w * 0.5 + frameT * 0.42 + shW * 0.50);
      pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, sx, 0, 0.008, shW, shH, 0.028);
      pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, sx, shH * 0.42, 0.024, shW, 0.026, 0.016);
      pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, sx, -shH * 0.42, 0.024, shW, 0.026, 0.016);
      pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, sx - shW * 0.38, 0, 0.024, 0.020, shH * 0.76, 0.016);
      pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, sx + shW * 0.38, 0, 0.024, 0.020, shH * 0.76, 0.016);
      pushLocalBox(ctx, ironMats, parent, x, y, z, rotY, sSide * (w * 0.5 + 0.024), shH * 0.30, 0.034, 0.044, 0.011, 0.010);
      pushLocalBox(ctx, ironMats, parent, x, y, z, rotY, sSide * (w * 0.5 + 0.024), -shH * 0.30, 0.034, 0.044, 0.011, 0.010);
    }
  }
}

export function addDoor(
  ctx: ArchContext,
  parent: THREE.Group,
  x: number, y: number, z: number,
  rotY: number,
  w = 0.32, h = 0.56
): void {
  const { stoneTrimMats, woodFrameMats, ironMats } = ctx;
  parent.updateMatrixWorld(true);
  const jambW = 0.055;
  pushLocalBox(ctx, stoneTrimMats, parent, x, y, z, rotY, -w * 0.5 - jambW * 0.48, 0, 0.016, jambW, h + 0.04, 0.078);
  pushLocalBox(ctx, stoneTrimMats, parent, x, y, z, rotY, w * 0.5 + jambW * 0.48, 0, 0.016, jambW, h + 0.04, 0.078);
  pushLocalBox(ctx, stoneTrimMats, parent, x, y, z, rotY, 0, h * 0.5 + 0.038, 0.020, w + jambW * 2.2, 0.068, 0.092);
  pushLocalBox(ctx, stoneTrimMats, parent, x, y, z, rotY, 0, -h * 0.5 - 0.022, 0.052, w + 0.14, 0.048, 0.14);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, 0, 0.012, w, h, 0.036);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, h * 0.30, 0.034, w * 0.92, 0.038, 0.022);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.28, 0.034, w * 0.92, 0.038, 0.022);
  pushLocalBox(ctx, woodFrameMats, parent, x, y, z, rotY, 0, 0.01, 0.032, 0.032, h * 0.62, 0.018, 0.46);
  pushLocalBox(ctx, ironMats, parent, x, y, z, rotY, -w * 0.26, h * 0.30, 0.048, w * 0.42, 0.018, 0.012);
  pushLocalBox(ctx, ironMats, parent, x, y, z, rotY, -w * 0.26, -h * 0.28, 0.048, w * 0.42, 0.018, 0.012);
  pushLocalBox(ctx, ironMats, parent, x, y, z, rotY, w * 0.32, -0.02, 0.046, 0.032, 0.044, 0.022);
}

export function addCornerQuoins(
  ctx: ArchContext,
  parent: THREE.Group,
  w: number, h: number, d: number,
  seed: number
): void {
  const { helperObj, stoneTrimMats } = ctx;
  parent.updateMatrixWorld(true);
  const qRng = mulberry32(seed);
  const rows = Math.max(4, Math.round(h / 0.13));
  const rowH = h / rows;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      for (let r = 0; r < rows; r++) {
        const longX = r % 2 === 0;
        const qW = longX ? 0.17 : 0.10;
        const qD = longX ? 0.10 : 0.17;
        const qH = rowH * (0.86 + qRng() * 0.10);
        helperObj.position.set(
          sx * (w * 0.5 - qW * 0.42 + 0.014),
          (r + 0.5) * rowH,
          sz * (d * 0.5 - qD * 0.42 + 0.014)
        );
        helperObj.rotation.set(0, (qRng() - 0.5) * 0.04, 0);
        helperObj.scale.set(qW, qH, qD);
        helperObj.updateMatrix();
        stoneTrimMats.push(new THREE.Matrix4().multiplyMatrices(parent.matrixWorld, helperObj.matrix));
      }
    }
  }
}

export function addStoneChimneyTier(
  ctx: ArchContext,
  parent: THREE.Group,
  cx: number, cy: number, cz: number,
  w: number, h: number, d: number,
  seed: number,
  addFlueTop = false
): void {
  const { track, sculptedMasonryMat, castleStoneMat, darkRecessMat } = ctx;
  const bodyGeo = track(createSculptedMasonryBox(w, h, d, {
    courseH: 0.044,
    stoneW: 0.075,
    relief: 0.015,
    mossTop: 0.24,
    seed,
    stepDens: 0.032,
  }));
  const body = new THREE.Mesh(bodyGeo, sculptedMasonryMat);
  body.name = 'chimneyStack';
  body.position.set(cx, cy, cz);
  body.castShadow = true;
  body.receiveShadow = true;
  parent.add(body);

  if (addFlueTop) {
    const ow = (w + 0.068) * 0.5;
    const od = (d + 0.068) * 0.5;
    const iw = Math.max(0.055, w * 0.5 - 0.055);
    const id = Math.max(0.055, d * 0.5 - 0.055);
    const rimShape = new THREE.Shape();
    rimShape.moveTo(-ow, -od);
    rimShape.lineTo(ow, -od);
    rimShape.lineTo(ow, od);
    rimShape.lineTo(-ow, od);
    rimShape.closePath();
    const hole = new THREE.Path();
    hole.moveTo(-iw, -id);
    hole.lineTo(-iw, id);
    hole.lineTo(iw, id);
    hole.lineTo(iw, -id);
    hole.closePath();
    rimShape.holes.push(hole);

    const rimH = 0.095;
    const rimGeo = track(new THREE.ExtrudeGeometry(rimShape, {
      depth: rimH,
      bevelEnabled: true,
      bevelThickness: 0.010,
      bevelSize: 0.008,
      bevelSegments: 2,
    }));
    rimGeo.rotateX(-Math.PI / 2);
    const rim = new THREE.Mesh(rimGeo, castleStoneMat);
    rim.name = 'chimneyCrown';
    rim.position.set(cx, cy + h * 0.5 - 0.018, cz);
    rim.castShadow = true;
    rim.receiveShadow = true;
    parent.add(rim);

    const flue = new THREE.Mesh(
      track(new THREE.BoxGeometry(iw * 1.92, 0.024, id * 1.92)),
      darkRecessMat
    );
    flue.name = 'chimneyFlue';
    flue.position.set(cx, cy + h * 0.5 + 0.016, cz);
    parent.add(flue);
  }
}
