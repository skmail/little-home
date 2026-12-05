import * as THREE from 'three';
import { type Track, detRand } from './shared';

export function buildBirds(root: THREE.Group, track: Track) {
  // =========================================================================
  // 5. SOARING & FLAPPING 3D BIRD FLOCKS (2 flocks = 18 articulated birds, 1 draw call, GPU wingbeats!)
  // =========================================================================
  function createBirdGeo(): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const wing: number[] = []; // 0 on body/tail, >0 along wing span for GPU figure-8 flapping!
    const idx: number[] = [];

    const pushV = (x: number, y: number, z: number, r: number, g: number, b: number, w: number) => {
      pos.push(x, y, z);
      col.push(r, g, b);
      wing.push(w);
    };

    // Streamlined aerodynamic swallow body along +Z (beak at +0.115, forked tail at -0.145)
    // Rings: [z, rx, ry, yOff, topRGB, botRGB]
    const rings: Array<[number, number, number, number, [number, number, number], [number, number, number]]> = [
      [ 0.118, 0.002, 0.002,  0.006, [0.18, 0.16, 0.14], [0.18, 0.16, 0.14]], // beak tip
      [ 0.092, 0.015, 0.015,  0.010, [0.14, 0.18, 0.28], [0.76, 0.62, 0.48]], // head
      [ 0.056, 0.022, 0.021,  0.004, [0.12, 0.16, 0.26], [0.88, 0.84, 0.74]], // chest
      [ 0.000, 0.025, 0.022,  0.000, [0.13, 0.17, 0.27], [0.92, 0.88, 0.80]], // mid torso
      [-0.062, 0.014, 0.012,  0.002, [0.14, 0.18, 0.26], [0.82, 0.78, 0.70]], // rump
    ];
    const sides = 6;
    for (const [z, rx, ry, yo, cTop, cBot] of rings) {
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        const sa = Math.sin(a), ca = Math.cos(a);
        const topW = Math.max(0, Math.min(1, sa * 0.65 + 0.5));
        pushV(
          ca * rx,
          yo + sa * ry,
          z,
          cBot[0] + (cTop[0] - cBot[0]) * topW,
          cBot[1] + (cTop[1] - cBot[1]) * topW,
          cBot[2] + (cTop[2] - cBot[2]) * topW,
          0
        );
      }
    }
    for (let r = 0; r < rings.length - 1; r++) {
      const a0 = r * sides, b0 = (r + 1) * sides;
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        idx.push(a0 + k, a0 + kn, b0 + k, a0 + kn, b0 + kn, b0 + k);
      }
    }

    // Forked swallow tail (explicit FrontSide top & underside!)
    for (const flip of [false, true]) {
      const tb = pos.length / 3;
      const yo = flip ? -0.002 : 0.002;
      const sh = flip ? 0.78 : 1.0;
      pushV( 0.000, 0.002 + yo, -0.056, 0.14 * sh, 0.18 * sh, 0.26 * sh, 0);
      pushV(-0.044, 0.004 + yo, -0.148, 0.10 * sh, 0.13 * sh, 0.20 * sh, 0);
      pushV( 0.000, 0.002 + yo, -0.102, 0.13 * sh, 0.17 * sh, 0.25 * sh, 0);
      pushV( 0.044, 0.004 + yo, -0.148, 0.10 * sh, 0.13 * sh, 0.20 * sh, 0);
      if (!flip) idx.push(tb, tb + 2, tb + 1, tb, tb + 3, tb + 2);
      else idx.push(tb, tb + 1, tb + 2, tb, tb + 2, tb + 3);
    }

    // Swept-back cambered gull wings on left (-X) and right (+X), 4 spanwise stations for smooth GPU flex!
    const wingStations: Array<[number, number, number, number, number]> = [
      // [spanX, archY, leadZ, trailZ, wingCoord]
      [0.018, 0.008,  0.046, -0.036, 0.00],
      [0.078, 0.022,  0.036, -0.048, 0.36],
      [0.142, 0.012,  0.012, -0.054, 0.72],
      [0.192, -0.006, -0.026, -0.056, 1.00],
    ];
    for (const side of [-1, 1]) {
      for (const flip of [false, true]) {
        const wb = pos.length / 3;
        const yo = flip ? -0.0025 : 0.0025;
        const isTop = !flip;
        for (const [sx, ay, lz, tz, wc] of wingStations) {
          const rLead = isTop ? (0.14 - wc * 0.05) : 0.72;
          const gLead = isTop ? (0.18 - wc * 0.06) : 0.70;
          const bLead = isTop ? (0.28 - wc * 0.06) : 0.64;
          const rTrail = isTop ? (0.20 - wc * 0.08) : 0.56;
          const gTrail = isTop ? (0.24 - wc * 0.08) : 0.56;
          const bTrail = isTop ? (0.32 - wc * 0.08) : 0.54;
          pushV(side * sx, ay + yo, lz, rLead, gLead, bLead, wc);
          pushV(side * sx, ay - 0.004 + yo, tz, rTrail, gTrail, bTrail, wc);
        }
        for (let i = 0; i < wingStations.length - 1; i++) {
          const a = wb + i * 2;
          const b = a + 2;
          const ccw = (side === 1) ? !flip : flip;
          if (ccw) idx.push(a, b, a + 1, a + 1, b, b + 1);
          else idx.push(a, a + 1, b, a + 1, b + 1, b);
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

  const BIRD_COUNT = 8; // Flock A: 5 high soaring swallows, Flock B: 3 nimble castle/valley martins
  const birdGeo = track(createBirdGeo());
  const birdPhases = new Float32Array(BIRD_COUNT * 3); // [phase, flapFreq, glideBias]
  for (let i = 0; i < BIRD_COUNT; i++) {
    birdPhases[i * 3] = i * 1.37 + detRand(i * 19.3) * 3.1;
    birdPhases[i * 3 + 1] = (i < 5 ? 7.8 : 9.4) + detRand(i * 7.7) * 2.2;
    birdPhases[i * 3 + 2] = detRand(i * 31.1);
  }
  birdGeo.setAttribute('aBirdAnim', new THREE.InstancedBufferAttribute(birdPhases, 3));

  const birdTimeUniform = { value: 1.35 };
  const birdMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.74,
    metalness: 0.04,
    side: THREE.FrontSide,
  }));
  birdMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBirdTime = birdTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uBirdTime;
        attribute float aWing;
        attribute vec3 aBirdAnim;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // Realistic alternating flap-burst + serene soaring glide cycle!
          float t = uBirdTime;
          float glideWave = sin(t * 0.65 + aBirdAnim.z * 6.2831);
          float flapEnv = mix(0.18, 1.0, smoothstep(-0.35, 0.35, glideWave));
          float beat = sin(t * aBirdAnim.y + aBirdAnim.x - aWing * 0.95);
          float upGlide = 0.018 * aWing * (1.0 - flapEnv);
          transformed.y += (beat * 0.105 * pow(aWing, 1.12) * flapEnv + upGlide);
          // Slight inward wing-span pull at peak stroke so wings never stretch unnaturally
          transformed.x *= (1.0 - abs(beat) * 0.14 * aWing * flapEnv);
          // Subtle body counter-bob opposing wing downstroke
          transformed.y -= beat * 0.012 * (1.0 - aWing) * flapEnv;
        }`
      );
  };
  birdMat.customProgramCacheKey = () => 'bird_flap_v1';

  const birdInst = new THREE.InstancedMesh(birdGeo, birdMat, BIRD_COUNT);
  birdInst.name = 'soaringBirdFlocks';
  birdInst.castShadow = false; // tiny high-flying birds don't waste shadow-map draw calls
  birdInst.receiveShadow = false;
  birdInst.frustumCulled = false;

  interface BirdSpec {
    flock: 0 | 1;
    lag: number;
    latOff: number;
    altOff: number;
    scale: number;
    weavePhase: number;
  }
  const birdSpecs: BirdSpec[] = [];
  for (let i = 0; i < BIRD_COUNT; i++) {
    const isFlockA = i < 5;
    const rank = isFlockA ? i : (i - 5);
    const sideSign = (rank % 2 === 0 ? 1 : -1) * (rank === 0 ? 0 : 1);
    const vSpread = Math.ceil(rank * 0.5);
    birdSpecs.push({
      flock: isFlockA ? 0 : 1,
      lag: rank * (isFlockA ? 0.105 : 0.125) + (detRand(i * 11.7) - 0.5) * 0.03,
      latOff: sideSign * vSpread * (isFlockA ? 0.42 : 0.34) + (detRand(i * 23.1) - 0.5) * 0.24,
      altOff: (detRand(i * 41.3) - 0.5) * (isFlockA ? 0.54 : 0.42) + vSpread * 0.05,
      scale: (isFlockA ? 0.78 : 0.74) + detRand(i * 13.7) * 0.20,
      weavePhase: detRand(i * 53.9) * Math.PI * 2,
    });
    // Subtle natural plumage variation across swallows (slate-indigo) & martins (warm umber-slate)
    const tint = isFlockA
      ? new THREE.Color().setHSL(0.58 + (detRand(i * 5.3) - 0.5) * 0.06, 0.14, 0.90 + detRand(i * 9.1) * 0.12)
      : new THREE.Color().setHSL(0.08 + (detRand(i * 5.3) - 0.5) * 0.06, 0.18, 0.88 + detRand(i * 9.1) * 0.14);
    birdInst.setColorAt(i, tint);
  }
  if (birdInst.instanceColor) birdInst.instanceColor.needsUpdate = true;
  root.add(birdInst);

  // Zero-allocation flight math helpers
  const bPos0 = new THREE.Vector3();
  const bPos1 = new THREE.Vector3();
  const bPos2 = new THREE.Vector3();
  const bFwd = new THREE.Vector3();
  const bAcc = new THREE.Vector3();
  const bRight = new THREE.Vector3();
  const bUp = new THREE.Vector3();
  const bWorldUp = new THREE.Vector3(0, 1, 0);
  const bMat4 = new THREE.Matrix4();
  const bScaleV = new THREE.Vector3();
  const bRotM = new THREE.Matrix4();

  function sampleFlockPos(flock: 0 | 1, u: number, latOff: number, altOff: number, weavePhase: number, out: THREE.Vector3) {
    if (flock === 0) {
      // High sweeping sky oval crossing over the forest pines, village chimney smoke, river valley & castle!
      // At u=0 (capture pose), flock glides prominently across upper-mid sky above village/river/castle!
      const ang = u * 0.24 - 0.82;
      const rx = 5.6 + Math.sin(ang * 2.0) * 0.55;
      const rz = 3.6 + Math.cos(ang * 1.5) * 0.45;
      const cx = -0.2 + Math.cos(ang) * rx;
      const cz = -1.6 + Math.sin(ang) * rz;
      const cy = 5.15 + Math.sin(ang * 2.0 + 0.5) * 0.52 + altOff + Math.sin(u * 1.4 + weavePhase) * 0.10;
      const rad = Math.hypot(cx + 0.2, cz + 1.6) || 1;
      const outX = (cx + 0.2) / rad;
      const outZ = (cz + 1.6) / rad;
      out.set(cx + outX * latOff, cy, cz + outZ * latOff);
    } else {
      // Nimble valley/castle patrol soaring cleanly ABOVE the ruined castle battlements & sunlit bridge!
      const ang = u * 0.34 + 0.85;
      const cx = 3.15 + Math.sin(ang) * 3.55;
      const cz = -0.35 + Math.sin(ang * 2.0) * 1.95;
      const cy = 4.55 + Math.cos(ang * 1.5) * 0.38 + altOff + Math.sin(u * 1.8 + weavePhase) * 0.08;
      const nx = Math.cos(ang) * 0.45;
      const nz = -Math.sin(ang) * 0.45;
      out.set(cx + nx * latOff, cy, cz + nz * latOff);
    }
  }

  function updateBirds(time: number) {
    birdTimeUniform.value = 1.35 + time;
    const eps = 0.05;
    for (let i = 0; i < BIRD_COUNT; i++) {
      const s = birdSpecs[i];
      const u = time - s.lag;
      sampleFlockPos(s.flock, u - eps, s.latOff, s.altOff, s.weavePhase, bPos0);
      sampleFlockPos(s.flock, u,       s.latOff, s.altOff, s.weavePhase, bPos1);
      sampleFlockPos(s.flock, u + eps, s.latOff, s.altOff, s.weavePhase, bPos2);

      bFwd.subVectors(bPos2, bPos0).normalize();
      // Centripetal acceleration -> authentic aerodynamic roll/bank into turns!
      bAcc.copy(bPos2).add(bPos0).addScaledVector(bPos1, -2.0).multiplyScalar(1 / (eps * eps));
      bRight.crossVectors(bWorldUp, bFwd).normalize();
      const bank = Math.max(-0.58, Math.min(0.58, -bAcc.dot(bRight) * 0.24));
      bUp.copy(bWorldUp).addScaledVector(bRight, Math.sin(bank)).normalize();
      bRight.crossVectors(bUp, bFwd).normalize();
      bUp.crossVectors(bFwd, bRight).normalize();

      bRotM.makeBasis(bRight, bUp, bFwd);
      bScaleV.setScalar(s.scale);
      bMat4.copy(bRotM).scale(bScaleV).setPosition(bPos1);
      birdInst.setMatrixAt(i, bMat4);
    }
    birdInst.instanceMatrix.needsUpdate = true;
    // The picker's raycast tests three's stored bounds first, made once at the first pick: drop them
    // so a pick (also while paused) tests where the birds are now.
    birdInst.boundingSphere = null;
  }
  updateBirds(0);

  return { update: updateBirds, timeUniform: birdTimeUniform };
}
