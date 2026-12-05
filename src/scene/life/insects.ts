import * as THREE from 'three';
import { getTerrainHeight } from '../terrain';
import { type Track, detRand } from './shared';

export function buildButterflies(root: THREE.Group, track: Track, birdTimeUniform: { value: number }) {
  const bRotM = new THREE.Matrix4();
  const bScaleV = new THREE.Vector3();
  const bMat4 = new THREE.Matrix4();
  // =========================================================================
  // 6. FLUTTERING MEADOW BUTTERFLIES (16 vivid swallowtail/morpho butterflies, 1 draw call!)
  // =========================================================================
  function createButterflyGeo(): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const wing: number[] = [];
    const idx: number[] = [];

    const pushV = (x: number, y: number, z: number, r: number, g: number, b: number, w: number) => {
      pos.push(x, y, z);
      col.push(r, g, b);
      wing.push(w);
    };

    // Tiny dark thorax/body along Z
    const b0 = pos.length / 3;
    pushV(0, 0.004,  0.022, 0.08, 0.07, 0.06, 0);
    pushV(-0.004, 0,  0.000, 0.08, 0.07, 0.06, 0);
    pushV( 0.004, 0,  0.000, 0.08, 0.07, 0.06, 0);
    pushV(0, -0.002, -0.024, 0.08, 0.07, 0.06, 0);
    idx.push(b0, b0 + 1, b0 + 2, b0 + 1, b0 + 3, b0 + 2);

    // Sculpted 4-wing swallowtail silhouette (explicit FrontSide top & underside -> vivid from every angle!)
    for (const side of [-1, 1]) {
      for (const flip of [false, true]) {
        const wb = pos.length / 3;
        const yo = flip ? -0.0012 : 0.0012;
        const sh = flip ? 0.84 : 1.0;
        // Forewing (swept forward-outward)
        pushV(side * 0.004, yo,  0.012, 0.14 * sh, 0.12 * sh, 0.10 * sh, 0.0);
        pushV(side * 0.056, yo + 0.006,  0.034, 0.98 * sh, 0.98 * sh, 0.98 * sh, 1.0);
        pushV(side * 0.050, yo + 0.003, -0.002, 0.88 * sh, 0.86 * sh, 0.84 * sh, 0.92);
        pushV(side * 0.004, yo, -0.004, 0.16 * sh, 0.14 * sh, 0.12 * sh, 0.0);
        // Hindwing (rounded scalloped lower wing)
        pushV(side * 0.042, yo + 0.001, -0.028, 0.92 * sh, 0.92 * sh, 0.92 * sh, 0.82);
        pushV(side * 0.016, yo,         -0.036, 0.72 * sh, 0.70 * sh, 0.68 * sh, 0.40);
        const ccw = (side === 1) ? !flip : flip;
        if (ccw) {
          idx.push(wb, wb + 1, wb + 2, wb, wb + 2, wb + 3);
          idx.push(wb + 3, wb + 2, wb + 4, wb + 3, wb + 4, wb + 5);
        } else {
          idx.push(wb, wb + 2, wb + 1, wb, wb + 3, wb + 2);
          idx.push(wb + 3, wb + 4, wb + 2, wb + 3, wb + 5, wb + 4);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  const BUTTERFLY_COUNT = 5;
  const bflyGeo = track(createButterflyGeo());
  const bflyPhases = new Float32Array(BUTTERFLY_COUNT * 2);
  for (let i = 0; i < BUTTERFLY_COUNT; i++) {
    bflyPhases[i * 2] = detRand(i * 29.3) * Math.PI * 2;
    bflyPhases[i * 2 + 1] = 13.5 + detRand(i * 17.9) * 5.0;
  }
  bflyGeo.setAttribute('aBflyAnim', new THREE.InstancedBufferAttribute(bflyPhases, 2));

  const bflyMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.45,
    metalness: 0.05,
    side: THREE.FrontSide,
  }));
  bflyMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBirdTime = birdTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uBirdTime;
        attribute float aWing;
        attribute vec2 aBflyAnim;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // Rapid delicate butterfly wing clap rotating around body axis X!
          float ang = sin(uBirdTime * aBflyAnim.y + aBflyAnim.x) * 1.05 + 0.18;
          float sx = sign(transformed.x);
          float r = abs(transformed.x);
          float c = cos(ang * aWing);
          float s = sin(ang * aWing);
          transformed.x = sx * r * c;
          transformed.y += r * s;
        }`
      );
  };
  bflyMat.customProgramCacheKey = () => 'butterfly_clap_v1';

  const bflyInst = new THREE.InstancedMesh(bflyGeo, bflyMat, BUTTERFLY_COUNT);
  bflyInst.name = 'meadowButterflies';
  bflyInst.castShadow = false;
  bflyInst.receiveShadow = false;
  bflyInst.frustumCulled = false;

  // [homeX, homeZ, radius, altBase, speed, paletteHex]
  const bflyHomes: Array<[number, number, number, number, number, number]> = [
    [ 3.4,  5.5, 1.15, 0.42, 0.72, 0xffa61c], // Monarch amber over front-right wildflowers
    [ 4.4,  4.2, 1.05, 0.46, 0.68, 0xffe436], // Brimstone yellow
    [-2.6,  2.8, 1.05, 0.42, 0.76, 0x45c2ff], // Blue Morpho over cottage garden
    [-3.6,  4.3, 1.00, 0.42, 0.72, 0xfff2d2], // Cream-white over cove wildflowers
    [ 4.9,  1.4, 0.95, 0.46, 0.74, 0xff9620], // Monarch below castle path
  ];
  for (let i = 0; i < BUTTERFLY_COUNT; i++) {
    bflyInst.setColorAt(i, new THREE.Color(bflyHomes[i][5]));
  }
  if (bflyInst.instanceColor) bflyInst.instanceColor.needsUpdate = true;
  root.add(bflyInst);

  const bflyEuler = new THREE.Euler();
  function updateButterflies(time: number) {
    for (let i = 0; i < BUTTERFLY_COUNT; i++) {
      const [hx, hz, rad, alt, spd] = bflyHomes[i];
      const ph = i * 2.13;
      const t = time * spd + ph;
      const x = hx + Math.sin(t) * rad + Math.cos(t * 2.3 + ph) * (rad * 0.28);
      const z = hz + Math.sin(t * 1.45 + 0.8) * (rad * 0.85);
      const y = getTerrainHeight(x, z) + alt + Math.sin(t * 3.1 + ph) * 0.14 + Math.cos(t * 1.9) * 0.08;
      // Forward direction from analytical derivative
      const dx = Math.cos(t) * rad - Math.sin(t * 2.3 + ph) * (rad * 0.28 * 2.3);
      const dz = Math.cos(t * 1.45 + 0.8) * (rad * 0.85 * 1.45);
      const yaw = Math.atan2(dx, dz);
      const pitch = -Math.cos(t * 3.1 + ph) * 0.22;
      bflyEuler.set(pitch, yaw, Math.sin(t * 2.2) * 0.22);
      bRotM.makeRotationFromEuler(bflyEuler);
      const sc = 1.05 + (i % 3) * 0.16;
      bScaleV.setScalar(sc);
      bMat4.copy(bRotM).scale(bScaleV).setPosition(x, y, z);
      bflyInst.setMatrixAt(i, bMat4);
    }
    bflyInst.instanceMatrix.needsUpdate = true;
    // The picker's raycast tests three's stored bounds first, made once at the first pick: drop them
    // so a pick (also while paused) tests where the butterflies are now.
    bflyInst.boundingSphere = null;
  }
  updateButterflies(0);

  return { update: updateButterflies };
}

export function buildDragonflies(root: THREE.Group, track: Track, birdTimeUniform: { value: number }) {
  const bRotM = new THREE.Matrix4();
  const bScaleV = new THREE.Vector3();
  const bMat4 = new THREE.Matrix4();
  // =========================================================================
  // 7. SKIMMING IRIDESCENT RIVER DRAGONFLIES (9 hovering/darting dragonflies, 1 draw call!)
  // =========================================================================
  function createDragonflyGeo(): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const wing: number[] = [];
    const idx: number[] = [];

    const pushV = (x: number, y: number, z: number, r: number, g: number, b: number, w: number) => {
      pos.push(x, y, z);
      col.push(r, g, b);
      wing.push(w);
    };

    // Slender iridescent turquoise-emerald needle body along Z
    const segs: Array<[number, number, [number, number, number]]> = [
      [ 0.042, 0.008, [0.06, 0.42, 0.56]], // head
      [ 0.022, 0.010, [0.08, 0.58, 0.64]], // thorax
      [-0.010, 0.005, [0.06, 0.52, 0.68]], // mid abdomen
      [-0.086, 0.003, [0.04, 0.36, 0.58]], // tail tip
    ];
    const sides = 4;
    for (const [z, rad, c] of segs) {
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        pushV(Math.cos(a) * rad, Math.sin(a) * rad, z, c[0], c[1], c[2], 0);
      }
    }
    for (let s = 0; s < segs.length - 1; s++) {
      const a0 = s * sides, b0 = (s + 1) * sides;
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        idx.push(a0 + k, a0 + kn, b0 + k, a0 + kn, b0 + kn, b0 + k);
      }
    }

    // 4 gossamer iridescent swept wings (fore & hind pair on both sides, explicit FrontSide!)
    const wingPairs: Array<[number, number, number]> = [
      [ 0.020, 0.072,  0.006], // forewings
      [ 0.006, 0.064, -0.004], // hindwings
    ];
    for (const [zBase, span, sweepZ] of wingPairs) {
      for (const side of [-1, 1]) {
        for (const flip of [false, true]) {
          const wb = pos.length / 3;
          const yo = flip ? -0.001 : 0.004;
          pushV(side * 0.006, yo, zBase + 0.004, 0.78, 0.94, 0.98, 0.0);
          pushV(side * span,  yo + 0.003, zBase + sweepZ + 0.007, 0.88, 0.98, 1.00, 1.0);
          pushV(side * span,  yo + 0.002, zBase + sweepZ - 0.005, 0.82, 0.95, 0.98, 1.0);
          pushV(side * 0.006, yo, zBase - 0.004, 0.78, 0.94, 0.98, 0.0);
          const ccw = (side === 1) ? !flip : flip;
          if (ccw) idx.push(wb, wb + 1, wb + 2, wb, wb + 2, wb + 3);
          else idx.push(wb, wb + 2, wb + 1, wb, wb + 3, wb + 2);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  const DRAGONFLY_COUNT = 3;
  const dflyGeo = track(createDragonflyGeo());
  const dflyPhases = new Float32Array(DRAGONFLY_COUNT);
  for (let i = 0; i < DRAGONFLY_COUNT; i++) dflyPhases[i] = i * 1.73;
  dflyGeo.setAttribute('aDflyPhase', new THREE.InstancedBufferAttribute(dflyPhases, 1));

  const dflyMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.24,
    metalness: 0.35,
    side: THREE.FrontSide,
  }));
  dflyMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBirdTime = birdTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uBirdTime;
        attribute float aWing;
        attribute float aDflyPhase;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float buzz = sin(uBirdTime * 36.0 + aDflyPhase) * 0.018 * aWing;
          transformed.y += buzz;
        }`
      );
  };
  dflyMat.customProgramCacheKey = () => 'dragonfly_buzz_v1';

  const dflyInst = new THREE.InstancedMesh(dflyGeo, dflyMat, DRAGONFLY_COUNT);
  dflyInst.name = 'riverDragonflies';
  dflyInst.castShadow = false;
  dflyInst.receiveShadow = false;
  dflyInst.frustumCulled = false;
  root.add(dflyInst);

  // [cx, cz, rx, rz, waterY, speed] hovering & zipping along the river & still rock pool!
  const dflyZones: Array<[number, number, number, number, number, number]> = [
    [-1.65,  5.45, 0.55, 0.45, 0.78, 0.85], // Still rock cove pool
    [ 1.35,  3.15, 0.65, 0.48, 1.05, 0.82], // Near stone bridge arch
    [ 2.55, -1.95, 0.72, 0.55, 1.18, 0.86], // Upper river pool
  ];
  const dflyEuler = new THREE.Euler();
  function updateDragonflies(time: number) {
    for (let i = 0; i < DRAGONFLY_COUNT; i++) {
      const [cx, cz, rx, rz, wy, spd] = dflyZones[i];
      const ph = i * 1.97;
      // Nonlinear time warp creates authentic dragonfly hover pauses + quick darting bursts!
      const rawT = time * spd + ph;
      const dartT = rawT + Math.sin(rawT * 2.0) * 0.36;
      const x = cx + Math.sin(dartT) * rx;
      const z = cz + Math.sin(dartT * 1.6 + 1.1) * rz;
      const y = wy + Math.sin(time * 2.8 + ph) * 0.08;
      const dx = Math.cos(dartT) * rx;
      const dz = Math.cos(dartT * 1.6 + 1.1) * rz * 1.6;
      dflyEuler.set(0.05, Math.atan2(dx, dz), 0);
      bRotM.makeRotationFromEuler(dflyEuler);
      bScaleV.setScalar(1.05 + (i % 3) * 0.14);
      bMat4.copy(bRotM).scale(bScaleV).setPosition(x, y, z);
      dflyInst.setMatrixAt(i, bMat4);
    }
    dflyInst.instanceMatrix.needsUpdate = true;
    // The picker's raycast tests three's stored bounds first, made once at the first pick: drop them
    // so a pick (also while paused) tests where the dragonflies are now.
    dflyInst.boundingSphere = null;
  }
  updateDragonflies(0);

  return { update: updateDragonflies };
}
