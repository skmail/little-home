// Rocket tower landscape: granite crag boulders, curved flagstone steps, botanical ivy, and path bollards.
import * as THREE from 'three';
import { fbm2D, mulberry32 } from '../noise';
import { getTerrainHeight } from '../terrain';
import { createFracturedRockGeo } from '../triplanarPBR';
import type { ProceduralTextureSet } from '../textures';
import { createBotanicalIvyLeafMaterial, createBotanicalIvySprigGeo } from '../botanicalIvy';
import { rocketRadiusAtY } from '../rocketPaint';
import { mergeIndexed } from '../mergeParts';
import { standardMaterial, triplanarMaterial } from '../../look/material';
import { glowMaterial, lampLight } from '../../look/glow';
import { mergeStaticRocketMeshes } from './rocketAssets';

export interface RocketLandscapeCtx {
  scene: THREE.Object3D;
  group: THREE.Group;
  textures: ProceduralTextureSet;
  track: <T extends { dispose: () => void }>(obj: T) => T;
  cragRockMat: THREE.Material;
  baseY: number;
}

export function* buildRocketLandscape(ctx: RocketLandscapeCtx): Generator<
  void,
  {
    cragGroup: THREE.Group;
    bollardLights: Array<ReturnType<typeof lampLight>>;
    bollardLamp: ReturnType<typeof glowMaterial>;
  },
  void
> {
  const { scene, group, textures, track, cragRockMat, baseY } = ctx;
  // =========================================================================
  // 7. MULTI-SCALE ANGULAR CRAG BOULDERS & WORN CURVED FLAGSTONE ENTRY STEPS
  // =========================================================================
  scene.add(group);
  group.updateMatrixWorld(true);

  const cragGroup = new THREE.Group();
  cragGroup.name = 'rocketCragAndSteps';
  const rng = mulberry32(77319);

  // Tightly clustered multi-scale jagged granite crag boulders hugging the rocket base & fins
  const boulderSpecs: Array<[number, number, number, number, number, number]> = [
    // Prominent rocky bluff flanking left side of rocket base & left fin
    [5.18,  0.32, 0.68, 0.96, 0.62, 0.16],
    [5.40, -0.52, 0.72, 1.08, 0.68, 0.14],
    [4.88,  0.96, 0.48, 0.56, 0.46, 0.14],
    [5.42,  1.22, 0.34, 0.34, 0.32, 0.10],
    // Crag outcrops on front-right & right flank (under smoke drift, framing stove chimney cleanly!)
    [7.52,  0.92, 0.72, 0.86, 0.64, 0.14],
    [7.52,  1.86, 0.50, 0.56, 0.48, 0.12],
    [7.78,  0.08, 0.74, 0.94, 0.64, 0.12],
    [7.88,  1.45, 0.46, 0.52, 0.44, 0.10],
    [6.94, -1.16, 0.78, 0.96, 0.70, 0.12],
    [5.86, -1.24, 0.66, 0.84, 0.62, 0.14],
    // Smaller tumbled crag stones flanking BOTH sides of the stone stairway (strictly clear of the steps!)
    [5.22,  1.62, 0.30, 0.28, 0.28, 0.08],
    [7.46,  2.16, 0.36, 0.34, 0.34, 0.08],
    [6.82,  2.05, 0.28, 0.24, 0.26, 0.08],
    [5.08,  2.18, 0.28, 0.24, 0.26, 0.08],
  ];
  boulderSpecs.forEach(([bx, bz, sx, sy, sz, sink], i) => {
    const bGeo = track(createFracturedRockGeo(1.0, 9100 + i * 37, 3, 0.64));
    const bMesh = new THREE.Mesh(bGeo, cragRockMat);
    const by = getTerrainHeight(bx, bz) - sink;
    bMesh.position.set(bx, by + sy * 0.34, bz);
    bMesh.scale.set(sx, sy, sz);
    bMesh.rotation.set((rng() - 0.5) * 0.32, rng() * Math.PI * 2, (rng() - 0.5) * 0.32);
    bMesh.castShadow = true;
    bMesh.receiveShadow = true;
    cragGroup.add(bMesh);
  });

  // 8 weathered mossy fieldstone steps curving organically down from rocket engine base to meadow path!
  const stepMat = track(triplanarMaterial('rocket.step', textures));
  // 7 worn, rounded, hand-hewn mossy fieldstone steps (some naturally cracked/split into two fitted stones!)
  // bedded organically into a mossy rocky hillside bank right up to the lowered rocket entry door!
  const makeWornStepStoneGeo = (w: number, d: number, thick: number, seed: number): THREE.BufferGeometry => {
    const hw = w * 0.5;
    const hd = d * 0.5;
    const pts: THREE.Vector2[] = [];
    const nPts = 28;
    for (let i = 0; i < nPts; i++) {
      const a = (i / nPts) * Math.PI * 2;
      // Softly rounded superellipse contour (n = 3.2 -> worn rounded stone pillow, ZERO sharp 90° corners!)
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 0.62) * hw;
      const sz = Math.sign(sa) * Math.pow(Math.abs(sa), 0.62) * hd;
      const wob =
        1.0 +
        Math.sin(a * 3.0 + seed) * 0.045 +
        Math.cos(a * 5.0 - seed * 1.3) * 0.028 +
        Math.sin(a * 7.0 + seed * 2.1) * 0.016;
      pts.push(new THREE.Vector2(sx * wob, sz * wob));
    }
    const sh = new THREE.Shape(pts);
    const geo = new THREE.ExtrudeGeometry(sh, {
      depth: thick,
      curveSegments: 6,
      bevelEnabled: true,
      bevelSize: 0.036,
      bevelThickness: 0.034,
      bevelSegments: 4,
    });
    geo.rotateX(Math.PI * 0.5);
    geo.translate(0, thick * 0.5, 0);
    // Gentle organic hand-hewn surface undulation & slight foot-worn concavity across top tread
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      const n = (fbm2D(px * 4.5 + seed, pz * 4.5 - seed * 0.7, 3, 409) - 0.5) * 0.022;
      // Subtle center foot-wear dip on top face
      const centerWear = py > 0 ? -Math.exp(-((px / Math.max(0.15, hw)) ** 2) * 2.4) * 0.010 : 0;
      pos.setY(i, py + n + centerWear);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    return geo;
  };

  const stepCount = 7;
  const topStepY = baseY + 0.565; // meets the bottom of the lower front bulkhead door frame flush!
  const botStepY = getTerrainHeight(5.46, 2.86) + 0.035;
  // Split steps: index 2, 3, 5 are naturally cracked/split into two uneven fitted weathered stone halves!
  const splitRatios: Record<number, number> = { 2: 0.58, 3: 0.42, 5: 0.54 };

  for (let s = 0; s < stepCount; s++) {
    const f = s / (stepCount - 1);
    const sx = 6.02 - f * 0.56 + Math.sin(f * Math.PI) * 0.08;
    const sz = 1.28 + f * 1.58;
    const terrainY = getTerrainHeight(sx, sz);
    const syTop = Math.max(terrainY + 0.045, topStepY + (botStepY - topStepY) * f);
    const sw = 0.78 + f * 0.24 + (rng() - 0.5) * 0.05;
    const sd = 0.24 + (rng() - 0.5) * 0.03;
    const yaw = -0.42 + f * 0.16 + (rng() - 0.5) * 0.05;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // Bedded mossy crag-stone rubble pillow tucked organically underneath each step (eliminates boxy stair sides!)
    const riseGap = syTop - terrainY;
    if (riseGap > 0.06) {
      for (const sideOff of [-sw * 0.28, 0, sw * 0.28]) {
        const bx = sx + cosY * sideOff;
        const bz = sz - sinY * sideOff;
        const subGeo = track(createFracturedRockGeo(1.0, 7400 + s * 31 + Math.round(sideOff * 20), 3, 0.52));
        const subMesh = new THREE.Mesh(subGeo, cragRockMat);
        const subH = Math.max(0.14, riseGap * 0.82);
        subMesh.position.set(bx, syTop - 0.08 - subH * 0.34, bz);
        subMesh.scale.set(sw * 0.34, subH * 0.72, sd * 0.84);
        subMesh.rotation.set(0.06 * (rng() - 0.5), yaw + (rng() - 0.5) * 0.5, 0.06 * (rng() - 0.5));
        subMesh.castShadow = true;
        subMesh.receiveShadow = true;
        cragGroup.add(subMesh);
      }
    }

    const slabThick = 0.072; // total visual thickness ~0.14m with 0.034m smooth top & bottom bevels!
    const split = splitRatios[s];
    if (split !== undefined) {
      // Naturally cracked/broken step: two organically fitted worn fieldstone pieces with a narrow mossy crack!
      const crackGap = 0.042;
      const leftW = sw * split - crackGap * 0.5;
      const rightW = sw * (1 - split) - crackGap * 0.5;
      const leftOff = -sw * 0.5 + leftW * 0.5;
      const rightOff = sw * 0.5 - rightW * 0.5;
      const pieces: Array<[number, number, number, number]> = [
        [leftOff, leftW, 0.008, -0.025],
        [rightOff, rightW, -0.010, 0.032],
      ];
      pieces.forEach(([latOff, pw, zShift, tiltZ], pi) => {
        const pGeo = track(makeWornStepStoneGeo(pw, sd * (0.94 + pi * 0.08), slabThick, 12.7 + s * 6.3 + pi * 3.9));
        const pMesh = new THREE.Mesh(pGeo, stepMat);
        const px = sx + cosY * latOff + sinY * zShift;
        const pz = sz - sinY * latOff + cosY * zShift;
        pMesh.position.set(px, syTop - slabThick * 0.5 - 0.022 + (pi === 0 ? 0.006 : -0.004), pz);
        pMesh.rotation.order = 'YXZ';
        pMesh.rotation.set((rng() - 0.5) * 0.035, yaw + (pi === 0 ? -0.03 : 0.04), tiltZ);
        pMesh.castShadow = true;
        pMesh.receiveShadow = true;
        cragGroup.add(pMesh);
      });
    } else {
      // Single wide worn, rounded weathered fieldstone step slab
      const stGeo = track(makeWornStepStoneGeo(sw, sd, slabThick, 5.1 + s * 7.4));
      const stMesh = new THREE.Mesh(stGeo, stepMat);
      stMesh.position.set(sx, syTop - slabThick * 0.5 - 0.022, sz);
      stMesh.rotation.order = 'YXZ';
      stMesh.rotation.set((rng() - 0.5) * 0.03, yaw, (rng() - 0.5) * 0.035);
      stMesh.castShadow = true;
      stMesh.receiveShadow = true;
      cragGroup.add(stMesh);
    }

    // Tuck subtle mossy flanking stones along the exposed right bank of the upper steps
    if (s >= 1 && s <= 5 && s % 2 === 1) {
      const fx = sx + cosY * (sw * 0.52 + 0.10);
      const fz = sz - sinY * (sw * 0.52 + 0.10);
      const fGeo = track(createFracturedRockGeo(1.0, 8810 + s * 43, 3, 0.56));
      const fMesh = new THREE.Mesh(fGeo, cragRockMat);
      const fy = getTerrainHeight(fx, fz);
      const fH = Math.max(0.14, (syTop - fy) * 0.72);
      fMesh.position.set(fx, fy + fH * 0.34, fz);
      fMesh.scale.set(0.24, fH, 0.24);
      fMesh.rotation.set(0.1, rng() * Math.PI * 2, 0.1);
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      cragGroup.add(fMesh);
    }
  }
  scene.add(cragGroup);

  yield; // a repaint point for slow CPUs (~130 ms tasks on a 4x throttled CPU, measured 2026-12-04)
  // =========================================================================
  // 8. REAL 3D SCULPTED VEINED BOTANICAL IVY OVERGROWTH (2 draw calls: stems + 3-lobed veined sprigs!)
  // =========================================================================
  {
    const ivyRng = mulberry32(61423);
    const stemMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x3b3324,
        roughness: 0.92,
        metalness: 0.0,
      })
    );
    const ivySprigGeo = track(createBotanicalIvySprigGeo());
    const ivyLeafMat = createBotanicalIvyLeafMaterial(track);

    const ivyMats: THREE.Matrix4[] = [];
    const ivyCols: THREE.Color[] = [];
    const stemGeos: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const outN = new THREE.Vector3();
    const tmpQ = new THREE.Quaternion();
    const jitE = new THREE.Euler();
    const jitQ = new THREE.Quaternion();

    // Keep glowing window panes, bulkhead doors & bolted nose hatch cleanly unobstructed by ivy!
    const nearWindow = (y: number, th: number): boolean => {
      const wrapD = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
      if (Math.abs(y - 4.46) < 0.30 && wrapD(th, -0.05) < 0.38) return true; // upper glowing window
      if (Math.abs(y - 3.58) < 0.32 && wrapD(th, -0.16) < 0.36) return true; // mid glowing window
      if (Math.abs(y - 0.94) < 0.46 && wrapD(th, -0.18) < 0.34) return true; // lowered front door
      if (Math.abs(y - 4.32) < 0.44 && wrapD(th, 1.18) < 0.40) return true;  // upper-right awning door
      if (Math.abs(y - 2.40) < 0.44 && wrapD(th, 0.42) < 0.36) return true;  // mid-right hatch door
      if (Math.abs(y - 4.34) < 0.44 && wrapD(th, -1.46) < 0.42) return true; // upper-left balcony door
      if (Math.abs(y - 5.14) < 0.28 && wrapD(th, -1.80) < 0.36) return true; // nose service hatch
      return false;
    };

    interface IvyZone {
      yTop: number;
      yBot: number;
      thMin: number;
      thMax: number;
      stems: number;
      hanging?: boolean;
      outOffset?: number;
      sprigsPerStep?: number;
    }

    // Five natural English ivy overgrowth curtains tuned tightly to crop_rocket.png:
    const zones: IvyZone[] = [
      // Zone A: Delicate thin ivy runner climbing along the far-left edge of the nose cone
      { yTop: 5.56, yBot: 4.66, thMin: -1.32, thMax: -0.78, stems: 3, sprigsPerStep: 2 },
      // Zone B: Lush emerald cascade draping between upper window & upper-right door down over spiral stairs
      { yTop: 4.24, yBot: 2.94, thMin: 0.14, thMax: 0.72, stems: 10, sprigsPerStep: 3 },
      // Zone C: Restrained left-flank tendrils creeping down below the viewing balcony onto the left fin
      { yTop: 3.62, yBot: 1.40, thMin: -1.26, thMax: -0.58, stems: 6, sprigsPerStep: 2 },
      // Zone D: Dense hanging ivy curtain spilling below mid-right landing behind the front-right fin
      { yTop: 2.04, yBot: 0.50, thMin: 0.24, thMax: 0.90, stems: 9, hanging: true, outOffset: 0.08, sprigsPerStep: 3 },
      // Zone E: Rear-flank climbing vines for 360° visual richness
      { yTop: 4.35, yBot: 1.55, thMin: 2.10, thMax: 3.40, stems: 5, sprigsPerStep: 2 },
    ];

    for (const z of zones) {
      for (let s = 0; s < z.stems; s++) {
        const frac = z.stems === 1 ? 0.5 : s / (z.stems - 1);
        const thBase = z.thMin + (z.thMax - z.thMin) * frac + (ivyRng() - 0.5) * 0.08;
        const y0 = z.yTop - ivyRng() * 0.18;
        const y1 = z.yBot + ivyRng() * 0.28;
        const pts: THREE.Vector3[] = [];
        const segs = 13;
        const swayPhase = ivyRng() * Math.PI * 2;
        const perStep = z.sprigsPerStep ?? 3;

        for (let k = 0; k <= segs; k++) {
          const t = k / segs;
          const y = y0 + (y1 - y0) * t;
          const th = thBase + Math.sin(t * 5.0 + swayPhase) * 0.10;
          const rHull = rocketRadiusAtY(y);
          const rOut = z.hanging
            ? rHull + (z.outOffset ?? 0.05) + Math.sin(t * Math.PI) * 0.12
            : rHull + 0.024 + (ivyRng() - 0.5) * 0.012;
          pts.push(new THREE.Vector3(Math.sin(th) * rOut, y, Math.cos(th) * rOut));

          if (!nearWindow(y, th)) {
            for (let c = 0; c < perStep; c++) {
              const jTh = th + (ivyRng() - 0.5) * 0.11;
              const jY = y + (ivyRng() - 0.5) * 0.09;
              const jR = rOut + 0.015 + ivyRng() * 0.038;
              outN.set(Math.sin(jTh), 0.12, Math.cos(jTh)).normalize();
              tmpQ.setFromUnitVectors(zAxis, outN);
              jitE.set((ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 1.1);
              jitQ.setFromEuler(jitE);
              tmpQ.multiply(jitQ);

              dummy.position.set(Math.sin(jTh) * jR, jY, Math.cos(jTh) * jR);
              dummy.quaternion.copy(tmpQ);
              const sc = (0.95 + ivyRng() * 0.58) * (1.0 - t * 0.18);
              dummy.scale.set(sc, sc * (0.95 + ivyRng() * 0.25), sc);
              dummy.updateMatrix();
              ivyMats.push(dummy.matrix.clone());
              // Restrained dark English-ivy forest-olive tones matching crop_rocket.png
              ivyCols.push(
                new THREE.Color().setHSL(
                  0.235 + ivyRng() * 0.042,
                  0.42 + ivyRng() * 0.14,
                  0.15 + (1 - t) * 0.08 + ivyRng() * 0.05
                )
              );
            }
          }
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        stemGeos.push(new THREE.TubeGeometry(curve, 14, 0.012, 4, false));
      }
    }

    if (stemGeos.length > 0) {
      const mergedStems = mergeIndexed(stemGeos, false);
      for (const g of stemGeos) g.dispose();
      if (mergedStems) {
        track(mergedStems);
        const stemMesh = new THREE.Mesh(mergedStems, stemMat);
        stemMesh.name = 'rocketIvyStems';
        group.add(stemMesh);
      }
    }

    const ivyInst = new THREE.InstancedMesh(ivySprigGeo, ivyLeafMat, ivyMats.length);
    ivyInst.name = 'rocketIvySculptedLeaves';
    ivyInst.castShadow = false;
    ivyInst.receiveShadow = true;
    for (let i = 0; i < ivyMats.length; i++) {
      ivyInst.setMatrixAt(i, ivyMats[i]);
      ivyInst.setColorAt(i, ivyCols[i]);
    }
    ivyInst.instanceMatrix.needsUpdate = true;
    if (ivyInst.instanceColor) ivyInst.instanceColor.needsUpdate = true;
    group.add(ivyInst);
  }

  // =========================================================================
  // 9. WARM MODERN GARDEN PATH BOLLARD LIGHTS
  // =========================================================================
  const bollardLamp = glowMaterial('glow.bollard');
  const bollardLampMat = track(bollardLamp.material);
  const bollardBodyMat = track(standardMaterial('rocket.bollard'));
  const bollardSpots: Array<[number, number]> = [
    [4.65, 2.38],
    [5.35, 3.68],
    // On the path's edge, ~0.4 inside the island rim: at 7.25, 4.92 it stood past the rim, over the plate.
    [6.70, 4.75],
    [-0.52, 2.15],
  ];
  const bollardLights: Array<(e: number) => void> = [];
  const bollardGroup = new THREE.Group();
  bollardGroup.name = 'modernPathBollards';
  for (let i = 0; i < bollardSpots.length; i++) {
    const [bx, bz] = bollardSpots[i];
    const by = getTerrainHeight(bx, bz);
    const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.040, 0.046, 0.34, 8)), bollardBodyMat);
    post.position.set(bx, by + 0.14, bz);
    post.castShadow = true;
    bollardGroup.add(post);
    const glow = new THREE.Mesh(track(new THREE.CylinderGeometry(0.042, 0.042, 0.092, 8)), bollardLampMat);
    glow.position.set(bx, by + 0.33, bz);
    bollardGroup.add(glow);
    const cap = new THREE.Mesh(track(new THREE.CylinderGeometry(0.050, 0.050, 0.026, 8)), bollardBodyMat);
    cap.position.set(bx, by + 0.39, bz);
    bollardGroup.add(cap);
    if (i === 0 || i === 1) {
      const pt = new THREE.PointLight(0xffffff, 0, 0, 2.0); // colour and level: light.bollard
      pt.position.set(bx, by + 0.42, bz);
      bollardGroup.add(pt);
      bollardLights.push(lampLight('light.bollard', pt));
    }
  }
  scene.add(bollardGroup);
  mergeStaticRocketMeshes(bollardGroup, track);
  return { cragGroup, bollardLights, bollardLamp };
}
