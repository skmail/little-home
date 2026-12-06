import * as THREE from 'three';
import { buildGroundFloraPlacement } from './vegetation/groundFloraPlacement';
import { distanceToPolyline, mulberry32 } from './noise';
import type { PaintCanvas } from './paintCanvas';
import { takePaint } from './paintBake';
import { HEADRACE, LAYOUT, MILL_POND, MODERN_BROOK, TAILRACE, insideFootprint } from './layout';
import { getIslandRadiusAtAngle, getPathMask, getRiverSample, getTerrainHeight, getTurfLipPoint } from './terrain';
import { applyWindSway } from './wind';
import { PlantColors } from './plantColors';
import { isInsideTrainMountain2D, isNearTrainTrack2D } from './trainTrack';
import type { ProceduralTextureSet } from './textures';
import type { SceneVariant } from './params';
import { hotSection, sliced } from '../dev/hotSection';
import {
  createBotanicalLeafClusterGeo,
  createBroadleafCanopyBoughGeo,
  createModernPineWhorlGeo,
  createModernTrunkGeo,
  createOakBarkTextures,
  createSculptedBroadleafSkeleton,
  ringRimOf,
} from './vegetation/treeGeos';

// Tiers per unit height of the removed classic pine; only its random-stream draw count still uses it.
const OLD_CLASSIC_PINE_TIERS_PER_UNIT = 6.4;

type Track = <T extends { dispose: () => void }>(obj: T) => T;

/** The vegetation with a repaint between sections: one ~130 ms task on a 4x throttled CPU before
 * (measured 2026-12-04). */
export async function buildVegetationAsync(
  yieldFrame: () => Promise<void>,
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: Track,
  variant: SceneVariant = 'classic'
): Promise<void> {
  // Dev: a save to this file builds the section again in place (dev/hotSection.ts); the walk grid
  // follows. Its shader patches come from wind.ts and terrain.ts (a reload), so the new materials
  // share the old programs.
  const section = import.meta.hot ? hotSection<typeof import('./vegetation')>('vegetation', track, true, false) : undefined;
  // Worker paint (paintJobs.ts, a reload): a rebuild takes the load's pixels and does not paint the
  // bark again on the main thread (20-41 ms in one task, measured 2026-12-05).
  const bark = takePaint({ type: 'oakBark' });
  const steps = buildVegetationSection(textures, section ? section.track : track, variant, bark);
  let r = steps.next();
  for (; !r.done; r = steps.next()) await yieldFrame();
  scene.add(r.value);
  // Nothing outside the root holds a plant: the walker's colliders and plant springs, the shadow and
  // water passes and the walk grid take the new root in the commit (main.ts, dev/hotSection.ts).
  if (import.meta.hot) section!.built(r.value, async (mod, t) => ({ root: await sliced(mod.buildVegetationSection(textures, t, variant, bark)), apply() {} }));
}

/** What this module builds, under one root: the section that a save to this file builds again (dev). */
export function* buildVegetationSection(
  textures: ProceduralTextureSet,
  track: Track,
  variant: SceneVariant,
  bark: PaintCanvas[]
): Generator<void, THREE.Group, void> {
  const group = new THREE.Group();
  group.name = 'vegetation';
  yield* buildVegetationSteps(group, textures, track, variant, bark);
  return group;
}

/** Each `yield` sits between sections; the sections draw from one random stream in the same order. */
function* buildVegetationSteps(
  group: THREE.Group,
  textures: ProceduralTextureSet,
  track: Track,
  variant: SceneVariant,
  bark: PaintCanvas[]
): Generator<void, void, void> {
  const isModern = variant === 'modern';
  const isTrain = variant === 'train';
  const rng = mulberry32(90210);
  const dummy = new THREE.Object3D();

  // =========================================================================
  // 1. FEATHERY LAYERED CONIFERS (Spruce/Pine matched to exact skyline!)
  // =========================================================================
  // [x, z, height, radius, hueShift, lightness]
  // Hero forest skyline peaks (iter17 optimal IoU 0.767, dxPx=0.0, dyPx=0.0!)
  const rawConiferSpecs: Array<[number, number, number, number, number, number]> = [
    [-4.95, -5.65, 3.55, 1.10, 0.00, 0.24],
    [-5.85, -4.75, 2.95, 1.02, 0.03, 0.23],
    [-6.55, -3.45, 2.85, 0.98, -0.01, 0.22],
    [-7.35, -2.05, 3.05, 0.96, 0.02, 0.22],
    [-7.65, -0.65, 2.55, 0.92, 0.04, 0.22],
    [-7.55, 0.85, 2.25, 0.88, 0.02, 0.23],
    [-4.35, -4.55, 2.68, 0.92, 0.02, 0.21],
    [-5.25, -3.15, 2.65, 0.94, 0.05, 0.25],
    [-2.55, -6.55, 2.88, 0.98, 0.01, 0.22],
    [-1.65, -6.45, 3.22, 1.02, 0.00, 0.23],
    [-0.75, -6.15, 2.85, 0.96, 0.02, 0.22],
    [0.05, -5.95, 2.52, 0.88, 0.03, 0.21],
    [-0.55, -4.65, 2.55, 0.94, 0.06, 0.26],
    [-1.45, -5.15, 2.48, 0.88, 0.01, 0.20],
    [-3.65, -5.25, 2.62, 0.90, -0.01, 0.19],
    [-6.05, -1.65, 2.35, 0.86, 0.02, 0.20],
    [-5.55, 2.15, 2.35, 0.98, 0.06, 0.27],
    [-6.85, 1.55, 2.00, 0.88, 0.03, 0.23],
    [-4.95, 3.25, 1.48, 0.72, -0.02, 0.27],
  ];
  const trainConiferExtras: Array<[number, number, number, number, number, number]> = [
    // Dense skyline & inner-horseshoe alpine spruce forest cleanly tucked between unified track coils!
    [-4.85, -6.05, 4.15, 1.12, 0.00, 0.20],
    [-5.85, -5.25, 3.70, 1.04, 0.02, 0.19],
    [-6.95, -3.55, 3.40, 1.00, -0.01, 0.19],
    [-7.35, -2.35, 3.15, 0.94, 0.01, 0.19],
    [-6.78,  0.65, 2.65, 0.90, 0.02, 0.20],
    [-6.62,  2.15, 2.55, 0.90, 0.02, 0.20],
    [-3.85, -1.85, 3.05, 0.94, 0.01, 0.19],
    [-4.55, -0.55, 2.65, 0.84, 0.02, 0.20],
    // Back-center evergreen screen behind the viaduct & locomotive smoke (tucked between Leg 5 and Leg 2!)
    [-2.55, -5.78, 3.45, 1.02, 0.01, 0.20],
    [-1.45, -5.65, 3.55, 1.04, 0.00, 0.19],
    [-0.45, -5.52, 3.15, 0.96, 0.02, 0.20],
    [-2.45, -3.55, 2.85, 0.90, 0.01, 0.19],
    // Tall dark alpine spruce hugging the mountain's left shoulder beside the viaduct bend!
    [ 4.48, -1.25, 3.35, 0.68, -0.01, 0.16],
  ];
  const coniferSpecs: Array<[number, number, number, number, number, number]> = isTrain
    ? [
        ...rawConiferSpecs.filter(([tx, tz]) => !isNearTrainTrack2D(tx, tz, 0.78) && !isInsideTrainMountain2D(tx, tz, 2.3)),
        ...trainConiferExtras.filter(([tx, tz]) => !isNearTrainTrack2D(tx, tz, 0.72)),
      ]
    : rawConiferSpecs;

  // Every variant grows the same volumetric spruce (classic had its own flat-card pine with a filler cone).
  const pineGeo = track(createModernPineWhorlGeo());
  const pineMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      map: textures.spruceWhorl,
      alphaTest: 0.36,
      side: THREE.FrontSide,
    })),
    'foliage.spruceNeedles',
    { amplitude: 0.085, flutter: 0.9, canopyMode: true, pushScale: 0.85, crownPivot: 'ring', ringRim: ringRimOf(pineGeo) }
  );


  const trunkGeo = track(createModernTrunkGeo());
  const trunkMat = applyWindSway(
    track(
      new THREE.MeshLambertMaterial({
        map: textures.woodColor,
      })
    ),
    'foliage.spruceBark',
    { amplitude: 0.048, flutter: 0.55, anchorY: 0.0, heightSpan: 1.0, pushScale: 0.0 }
  );

  const pineList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const pineColors = new PlantColors('foliage.spruceNeedles');
  const trunkList: Array<THREE.Matrix4> = [];

  {
    const mRng = mulberry32(48271);
    for (const [tx, tz, h, r, hueShift, light] of coniferSpecs) {
      const ty = getTerrainHeight(tx, tz) - 0.08;
      const leanX = (mRng() - 0.5) * 0.045;
      const leanZ = (mRng() - 0.5) * 0.045;

      // Real tapered furrowed conifer trunk reaching 93% of tree height (visible naturally between lower boughs)
      dummy.position.set(tx, ty, tz);
      dummy.rotation.set(leanX, mRng() * Math.PI * 2, leanZ);
      dummy.scale.set(r * 0.82, h * 0.93, r * 0.82);
      dummy.updateMatrix();
      trunkList.push(dummy.matrix.clone());

      // Dense, organic volumetric spruce boughs — zero primitive filler cone!
      const isBlueSpruce = hueShift >= 0.045;
      const tree = pineColors.plant();
      const tiers = Math.max(22, Math.round(h * 10.6));

      for (let t = 0; t < tiers; t++) {
        const u = t / (tiers - 1);
        // Slightly denser spacing near the upper spire so crown tips blend seamlessly
        const f = Math.pow(u, 0.94);
        const tierY = ty + h * (0.12 + f * 0.84);
        // Natural conifer silhouette: lush wide skirt at base, smooth organic taper to feathery tip
        const env = Math.pow(1.0 - f * 0.87, 0.92);
        const tierR = r * env * (0.86 + mRng() * 0.28);
        // Generous vertical drape so adjacent bough tiers overlap tightly from eye level too
        const tierH = (h / tiers) * (4.1 + f * 1.6) * (0.88 + mRng() * 0.24);

        const swayX = Math.sin(f * Math.PI * 1.1) * 0.022 * r + (mRng() - 0.5) * 0.04;
        const swayZ = (Math.cos(f * Math.PI * 0.85) - 1) * 0.016 * r + (mRng() - 0.5) * 0.04;
        dummy.position.set(tx + swayX, tierY, tz + swayZ);
        // Golden-angle spiral rotation (~2.399 rad) breaks any aligned vertical seam between whorls
        dummy.rotation.set(
          leanX + (mRng() - 0.5) * 0.22,
          t * 2.39996 + mRng() * 0.45,
          leanZ + (mRng() - 0.5) * 0.22
        );
        dummy.scale.set(tierR * 1.56, tierH, tierR * 1.56);
        dummy.updateMatrix();

        const rH = mRng();
        const rS = mRng();
        const rL = mRng();
        const col = pineColors.add((p, c) => {
          const base = isBlueSpruce ? p.blue : p.green;
          c.setHSL(
            (isBlueSpruce ? base.hue : base.hue + hueShift * 0.45) - f * 0.022 + (rH - 0.5) * p.jitter.hue,
            base.sat + rS * p.jitter.sat,
            light * (p.tierLight.bottom + f * f * (p.tierLight.top - p.tierLight.bottom)) + (rL - 0.5) * p.jitter.light
          );
        }, tree);
        pineList.push({ mat: dummy.matrix.clone(), col });
      }

      // Feathery apical leader spire: 4 tightly nested steep bough tufts capping the very tip cleanly
      for (let s = 0; s < 4; s++) {
        const sf = s / 3;
        const tipY = ty + h * (0.89 + sf * 0.095);
        const tipR = r * (0.24 - sf * 0.145);
        const tipH = h * (0.17 - sf * 0.055);
        dummy.position.set(tx, tipY, tz);
        dummy.rotation.set(
          leanX + (mRng() - 0.5) * 0.12,
          s * 1.57 + mRng() * 0.4,
          leanZ + (mRng() - 0.5) * 0.12
        );
        dummy.scale.set(tipR * 1.48, tipH, tipR * 1.48);
        dummy.updateMatrix();
        const rH = mRng();
        const col = pineColors.add((p, c) => {
          const base = isBlueSpruce ? p.blue : p.green;
          c.setHSL(
            (isBlueSpruce ? base.hue : base.hue + hueShift * 0.45) + p.tip.hue + (rH - 0.5) * p.tip.hueJitter,
            base.sat + p.tip.sat,
            light * (0.86 + sf * 0.18)
          );
        }, tree);
        pineList.push({ mat: dummy.matrix.clone(), col });
      }
    }
  }
  // The old classic pine drew 3 + 10 per tier values from the shared stream. Draw the same count so
  // every tree, shrub, fern and flower placed after the conifers keeps its place in classic.
  if (!isModern && !isTrain) {
    for (const [, , h] of coniferSpecs) {
      const draws = 3 + Math.max(14, Math.round(h * OLD_CLASSIC_PINE_TIERS_PER_UNIT)) * 10;
      for (let k = 0; k < draws; k++) rng();
    }
  }

  yield;

  // =========================================================================
  // 2. FEATHERY DECIDUOUS TREES (Crossed leaf-cluster alpha sprigs!)
  // =========================================================================
  // [x, z, trunkH, crownR, crownH, hue, light, airy, baseYOverride?]
  const rawDecSpecs: Array<[number, number, number, number, number, number, number, boolean, number?]> = [
    [-3.55, -6.15, 1.15, 1.18, 1.75, 0.22, 0.31, false],
    [0.88, -5.85, 1.48, 0.75, 1.55, 0.22, 0.34, true],
    [-2.45, -4.65, 0.95, 0.95, 1.42, 0.22, 0.31, false],
    [-5.95, -2.55, 0.82, 0.98, 1.48, 0.23, 0.33, false],
    [-6.65, -0.35, 0.75, 0.92, 1.32, 0.22, 0.34, false],
    [-5.95, 0.45, 0.62, 0.75, 1.02, 0.24, 0.30, false],
    [-4.35, -3.55, 0.82, 0.82, 1.15, 0.25, 0.26, false],
    [-1.15, -4.25, 0.78, 0.82, 1.15, 0.22, 0.30, false],
    [-0.15, -4.95, 0.75, 0.74, 1.08, 0.23, 0.29, false],
  ];
  const decSpecs: Array<[number, number, number, number, number, number, number, boolean, number?]> = isTrain
    ? [
        ...rawDecSpecs.filter(([tx, tz]) => !isNearTrainTrack2D(tx, tz, 0.85) && !isInsideTrainMountain2D(tx, tz, 2.3)),
        // Broadleaf tree crowning the mountain summit ridge (u=0.80, v=0.16 in reference!)
        [ 6.18, -1.18, 0.62, 0.82, 1.18, 0.22, 0.31, false, 3.60],
        // Tall leafy tree standing on the rocky promontory cleanly right of the tunnel portal & rails!
        [ 8.32,  0.42, 1.52, 0.84, 1.24, 0.22, 0.30, false, 1.48],
        // Warm olive broadleaf trees tucked cleanly inside the forest clearings between unified track coils!
        [-6.68,  1.15, 1.45, 0.94, 1.36, 0.22, 0.31, false],
        [-6.25, -1.48, 1.55, 0.88, 1.32, 0.22, 0.30, false],
        [ 0.40, -5.45, 1.55, 0.82, 1.38, 0.22, 0.32, true],
        [-1.35, -3.55, 1.25, 0.95, 1.35, 0.22, 0.29, false],
      ]
    : rawDecSpecs;
  if (isModern) {
    // Leafy framing tree standing on the crag shoulder cleanly outside the rocket's right spiral staircase
    decSpecs.push([8.62, 0.35, 1.38, 0.94, 1.54, 0.22, 0.28, true]);
  }

  // 100% TRUE 3D SCULPTED INDIVIDUAL-LEAF WOODY SHRUBS (ground bushes & meadow shrubs only!)
  const leafSprigGeo = track(createBotanicalLeafClusterGeo(0.50));
  const leafSprigMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      vertexColors: true,
      map: textures.foliage3DAtlas,
      alphaTest: 0.34,
      side: THREE.DoubleSide,
    })),
    'foliage.leafSprig',
    { amplitude: 0.068, flutter: 1.35, canopyMode: true, crownPivot: 'ground' }
  );

  // Dedicated AAA Broadleaf Tree Canopy Bough Clouds (fine 3.5-5.5cm serrated oak/beech leaves on 3D domed curved boughs!)
  // Neutral warm-taupe material tint counteracts textures.leafCluster's baked green so leaves read natural & earthy like the pines!
  const treeCanopyGeo = track(createBroadleafCanopyBoughGeo(0.56));
  const treeCanopyMat = applyWindSway(
    track(new THREE.MeshLambertMaterial({
      vertexColors: true,
      map: textures.leafCluster,
      alphaTest: 0.36,
      side: THREE.FrontSide,
    })),
    'foliage.broadleafCanopy',
    { amplitude: 0.072, flutter: 1.18, canopyMode: true, crownPivot: 'ground' }
  );

  // Deeply-furrowed weathered mossy oak/beech bark material + 2 distinct gnarled 3-order species skeletons!
  const oakBarkTex = createOakBarkTextures(bark);
  track(oakBarkTex.map);
  track(oakBarkTex.bump);
  const decTreeMat = applyWindSway(
    track(new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: oakBarkTex.map,
      bumpMap: oakBarkTex.bump,
      bumpScale: 0.036,
      roughness: 0.94,
      metalness: 0.0,
    })),
    'foliage.oakBark',
    { amplitude: 0.044, flutter: 0.50, anchorY: 0.0, heightSpan: 1.0, pushScale: 0.0 }
  );
  const oakSkel = createSculptedBroadleafSkeleton('oak');
  const beechSkel = createSculptedBroadleafSkeleton('beech');
  track(oakSkel.geo);
  track(beechSkel.geo);
  const oakTreeList: Array<THREE.Matrix4> = [];
  const beechTreeList: Array<THREE.Matrix4> = [];
  const treeCanopyList: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const canopyColors = new PlantColors('foliage.broadleafCanopy');

  const foliageSprigs: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  const sprigColors = new PlantColors('foliage.leafSprig');

  for (let dIdx = 0; dIdx < decSpecs.length; dIdx++) {
    const [tx, tz, trunkH, crownR, crownH, hue, light, airy, baseYOverride] = decSpecs[dIdx];
    const ty = baseYOverride !== undefined ? baseYOverride : (getTerrainHeight(tx, tz) - 0.08);
    const useBeech = airy || (dIdx % 2 === 1);
    const skel = useBeech ? beechSkel : oakSkel;
    const tree = canopyColors.plant();
    const treeYaw = rng() * Math.PI * 2;
    const treeTotalH = trunkH + crownH * 0.84;
    const limbScaleXZ = Math.max(0.68, crownR * (useBeech ? 1.12 : 1.24));

    dummy.position.set(tx, ty, tz);
    dummy.rotation.set((rng() - 0.5) * 0.05, treeYaw, (rng() - 0.5) * 0.05);
    dummy.scale.set(limbScaleXZ, treeTotalH, limbScaleXZ);
    dummy.updateMatrix();
    if (useBeech) beechTreeList.push(dummy.matrix.clone());
    else oakTreeList.push(dummy.matrix.clone());

    const cosY = Math.cos(treeYaw);
    const sinY = Math.sin(treeYaw);

    // Anchor lush, overlapping 3D domed leafy bough pads directly to the real 3-order curved branch tips!
    // Each anchor spawns 2-3 layered offset bough clouds (core shade -> drooping skirt -> sunlit asymmetric crown!).
    const perAnchor = airy ? 2 : 3;
    for (let aIdx = 0; aIdx < skel.anchors.length; aIdx++) {
      const anc = skel.anchors[aIdx];
      // Transform skeleton-space anchor into exact world coordinates matching the rotated & scaled skeleton!
      const lx = anc.x * limbScaleXZ;
      const ly = anc.y * treeTotalH;
      const lz = anc.z * limbScaleXZ;
      const ax = tx + lx * cosY + lz * sinY;
      const ay = ty + ly;
      const az = tz - lx * sinY + lz * cosY;

      const count = anc.tier === 'core' ? 2 : perAnchor;
      for (let k = 0; k < count; k++) {
        const ang = (k / count) * Math.PI * 2 + rng() * 1.4;
        const jRad = (k === 0 ? 0.06 : (0.14 + rng() * 0.16)) * crownR;
        const jY = (anc.tier === 'skirt' ? -0.06 : anc.tier === 'crown' ? 0.06 : 0.0) * crownH + (rng() - 0.5) * 0.14 * crownH;
        const px = ax + Math.cos(ang) * jRad;
        const py = ay + jY;
        const pz = az + Math.sin(ang) * jRad;

        const baseSc = (0.72 + rng() * 0.36) * anc.rScale * (crownR / 0.85);
        const flatY = anc.tier === 'skirt' ? 0.78 : anc.tier === 'crown' ? 0.94 : 0.86;
        dummy.position.set(px, py, pz);
        // Keep canopy boughs naturally upright-to-gently-tilted so dome normals always catch sunlight cleanly from above!
        dummy.rotation.set((rng() - 0.5) * 0.28, rng() * Math.PI * 2, (rng() - 0.5) * 0.28);
        dummy.scale.set(baseSc, baseSc * flatY * (0.90 + rng() * 0.22), baseSc);
        dummy.updateMatrix();

        // Natural muted woodland oak/beech palette (low instance saturation so we never double-saturate textures.leafCluster!)
        // Harmonizes directly with the muted dusty alpine spruce pines: deep cool forest shade -> warm earthy olive sunlit tips!
        const heightShade = Math.max(0, Math.min(1, (py - (ty + trunkH * 0.55)) / Math.max(0.25, crownH * 1.05)));
        const sunSide = Math.max(0, Math.min(1, ((px - tx) * 0.72 - (pz - tz) * 0.52) / Math.max(0.25, crownR) * 0.5 + 0.5));
        // The shadow map already darkens the inner/lower canopy; keep the floor lifted so it never doubles into black.
        const tierAO = anc.tier === 'core' ? 0.78 : anc.tier === 'skirt' ? 0.88 : anc.tier === 'crown' ? 1.04 : 0.94;
        const ao = (0.54 + Math.pow(heightShade, 1.25) * 0.28 + Math.pow(sunSide, 1.25) * 0.18) * tierAO;
        // Per-tree natural woodland variety (dusty sage beech vs slightly warmer golden-olive oak)
        const rH = rng();
        const rS = rng();
        const rL = rng();
        const col = canopyColors.add((p, c) => c.setHSL(
          (useBeech ? p.hue.beech : p.hue.oak) + (hue - 0.24) * 0.35 - sunSide * 0.018 + (rH - 0.5) * p.hueJitter,
          p.sat[0] + sunSide * 0.06 + rS * p.sat[1],
          Math.min(p.maxLight, light * ao * 1.26 + (rL - 0.5) * p.lightJitter)
        ), tree);
        treeCanopyList.push({ mat: dummy.matrix.clone(), col });
      }
    }
  }

  yield;

  // =========================================================================
  // 3. LUSH GROUND SHRUBS & MOSS (added to the SAME foliageSprigs InstancedMesh -> 0 extra draw calls!)
  // =========================================================================
  function isClearGround(x: number, z: number, allowNearPath = false): boolean {
    const maxR = getIslandRadiusAtAngle(Math.atan2(z, x)) - 0.18;
    if (Math.hypot(x, z) > maxR) return false;
    const riv = getRiverSample(x, z);
    if (riv.dist < riv.halfWidth * 1.08 || riv.inEddy > 0.06) return false;
    if (Math.hypot(x - LAYOUT.eddy.x, z - LAYOUT.eddy.z) < 1.08) return false;
    if (insideFootprint(x, z, LAYOUT.bridge, 2.05, 0.78)) return false;
    if (isModern) {
      if (insideFootprint(x, z, LAYOUT.modernBuilding, 2.85, 2.62)) return false;
      if (insideFootprint(x, z, LAYOUT.rocket, 1.85, 1.85)) return false;
      // Keep the rocket's curved fieldstone entry stairway & bottom landing pad cleanly free of shrubs, ferns & flowers!
      if (x > 4.90 && x < 6.45 && z > 1.05 && z < 3.55) return false;
      if (distanceToPolyline(x, z, MODERN_BROOK).dist < 0.46) return false;
    } else if (isTrain) {
      if (isInsideTrainMountain2D(x, z, 2.35)) return false;
      if (isNearTrainTrack2D(x, z, 0.56)) return false;
      if (distanceToPolyline(x, z, MODERN_BROOK).dist < 0.46) return false;
    } else {
      if (insideFootprint(x, z, LAYOUT.mainHouse, 1.2, 0.88)) return false;
      if (insideFootprint(x, z, LAYOUT.cottage, 0.95, 0.75)) return false;
      if (insideFootprint(x, z, LAYOUT.mill, 1.5, 0.8)) return false;
      if (Math.hypot(x - MILL_POND.x, z - MILL_POND.z) < MILL_POND.r * 0.96) return false;
      if (distanceToPolyline(x, z, TAILRACE).dist < 0.42) return false;
      if (distanceToPolyline(x, z, HEADRACE).dist < 0.46) return false;
      if (Math.hypot(x + 2.6, z - 0.3) < 0.62) return false; // keep rocking-chair doorstep clear of clipping ferns!
    }
    // Keep tall shrubs, ferns & tall wildflowers out of the sheep pastures so sheep stand cleanly on short grass!
    if (Math.hypot(x - 3.7, z - 5.3) < 0.82) return false;
    if (Math.hypot(x - 6.2, z - 2.4) < 0.96) return false;
    if (Math.hypot(x - 0.65, z + 5.6) < 0.64) return false;
    if (Math.hypot(x + 0.45, z + 3.5) < 0.64) return false;
    if (!isModern && !isTrain && insideFootprint(x, z, LAYOUT.castle, 1.75, 1.65)) return false;
    if (!allowNearPath && getPathMask(x, z) > 0.45) return false;
    return true;
  }

  for (let i = 0; i < 950; i++) {
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * 8.46;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    if (isTrain && isNearTrainTrack2D(x, z, 0.86)) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.42 + rng() * 0.56;
    dummy.position.set(x, y + sc * 0.06, z);
    dummy.rotation.set((rng() - 0.5) * 0.24, rng() * Math.PI * 2, (rng() - 0.5) * 0.24);
    dummy.scale.set(sc * (0.95 + rng() * 0.32), sc * (0.88 + rng() * 0.36), sc * (0.95 + rng() * 0.32));
    dummy.updateMatrix();

    // Rich shaded forest greens + warm sunlit golden-olive woody shrubs carpeting ALL meadows & garden borders!
    const isFront = z > 1.5 ? 1 : 0;
    const isFrontLeft = x < -0.5 && z > 1.2 ? 1 : 0;
    const isForestShade = x < -2.0 && z < 1.2 ? 1 : 0;
    const isCastleHill = x > 4.2 && z < 0.8 ? 1 : 0;
    const patchAO = 0.50 + 0.50 * Math.sin(x * 1.15 + z * 0.85) * Math.cos(x * 0.75 - z * 1.25);
    const rH = rng();
    const rS = rng();
    const rL = rng();
    const col = sprigColors.add(({ meadow: m }, c) => c.setHSL(
      m.hue[0] + rH * m.hue[1] - isFront * 0.012,
      m.sat[0] + rS * m.sat[1],
      (m.light[0] + rL * m.light[1] + isFront * 0.028) * (0.64 + patchAO * 0.52) * (isForestShade ? 0.64 : isCastleHill ? 0.64 : isFrontLeft ? 0.88 : 1.0)
    ));
    foliageSprigs.push({ mat: dummy.matrix.clone(), col });
  }

  // Extra lush velvety moss cushions covering the castle hill flanks!
  for (let i = 0; i < 95; i++) {
    const a = rng() * Math.PI * 2;
    const d = 1.15 + rng() * 2.1;
    const x = LAYOUT.crag.x + Math.cos(a) * d * 1.3;
    const z = LAYOUT.crag.z + Math.sin(a) * d * 1.3;
    if (Math.hypot(x, z) > 8.1) continue;
    if (isTrain && (isNearTrainTrack2D(x, z, 0.86) || isInsideTrainMountain2D(x, z, 2.35))) continue;
    const riv = getRiverSample(x, z);
    if (riv.dist < riv.halfWidth * 1.05) continue;
    if (getPathMask(x, z) > 0.55) continue;
    const y = getTerrainHeight(x, z);
    const sc = 0.48 + rng() * 0.62;
    dummy.position.set(x, y + sc * 0.14, z);
    dummy.rotation.set((rng() - 0.5) * 0.4, rng() * Math.PI * 2, (rng() - 0.5) * 0.4);
    dummy.scale.set(sc * 1.1, sc * 0.65, sc * 1.1);
    dummy.updateMatrix();
    const rH = rng();
    const rS = rng();
    const rL = rng();
    const col = sprigColors.add(({ moss: m }, c) => c.setHSL(m.hue[0] + rH * m.hue[1], m.sat[0] + rS * m.sat[1], m.light[0] + rL * m.light[1]));
    foliageSprigs.push({ mat: dummy.matrix.clone(), col });
  }

  // Lush 3D SHRUB & BUSH MOUNDS (175 multi-sprig volumetric bushes creating deep 3D meadow relief & overhanging rim!)
  // Uses the SAME foliageInst InstancedMesh -> ZERO extra draw calls!!
  const shrubCenters: Array<[number, number, number, number]> = [
    // Prominent right-meadow, wildflower bed & overhanging front-right rim bushes!
    [6.4, 2.0, 0.72, 0.28], [7.1, 1.2, 0.68, 0.26], [7.4, 2.4, 0.68, 0.29],
    [6.8, 3.2, 0.72, 0.28], [6.2, 4.2, 0.74, 0.30], [5.8, 3.6, 0.70, 0.30],
    [5.1, 4.6, 0.78, 0.32], [4.3, 5.3, 0.80, 0.33], [3.5, 5.9, 0.78, 0.32],
    [2.6, 6.4, 0.76, 0.31], [1.7, 6.8, 0.74, 0.30], [1.1, 7.2, 0.68, 0.28],
    [3.8, 4.2, 0.72, 0.31], [2.8, 4.9, 0.74, 0.30], [2.1, 5.5, 0.70, 0.29],
    [3.6, 2.4, 0.66, 0.26], [4.4, 2.8, 0.64, 0.28], [5.5, 5.6, 0.74, 0.30],
    // Front-left meadow & bridge bank lush bush mounds
    [-2.8, 5.4, 0.72, 0.27], [-3.8, 5.2, 0.74, 0.28], [-4.8, 4.6, 0.72, 0.26],
    [-5.8, 3.8, 0.68, 0.25], [-6.6, 2.8, 0.66, 0.24], [-3.3, 3.3, 0.65, 0.27],
    [-2.4, 2.1, 0.62, 0.28], [-1.3, 1.8, 0.60, 0.29], [-0.4, 1.5, 0.58, 0.26],
    // Village cottage garden borders right beside doors & millrace!
    [-3.6, -1.2, 0.50, 0.27], [-2.1, -1.7, 0.48, 0.28], [-0.9, -1.5, 0.55, 0.28],
    [-4.8, 1.8, 0.58, 0.26], [-3.2, 2.0, 0.56, 0.28],
    // Lush mossy cushions clothing the rocky eddy cove upper bank (matching cove reference crop!)
    [-2.45, 3.18, 0.54, 0.25], [-1.72, 3.05, 0.52, 0.27], [-3.15, 3.72, 0.58, 0.26],
    [-3.38, 4.55, 0.62, 0.25], [-2.95, 5.42, 0.58, 0.26], [-2.75, 6.25, 0.50, 0.26],
  ];
  // Add 130 procedural meadow & rim bush mounds around the diorama
  for (let i = 0; i < 130; i++) {
    const a = rng() * Math.PI * 2;
    const r = i < 55 ? (7.45 + rng() * 1.05) : (2.2 + Math.sqrt(rng()) * 6.1);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isClearGround(x, z, false)) continue;
    shrubCenters.push([x, z, 0.42 + rng() * 0.36, 0.22 + rng() * 0.10]);
  }
  for (const [bx, bz, bRad, bLight] of shrubCenters) {
    const bush = sprigColors.plant();
    const by = getTerrainHeight(bx, bz);
    const puffsPerBush = 5;
    for (let k = 0; k < puffsPerBush; k++) {
      // Draw all rng() values upfront to keep the downstream random stream untouched!
      const rAng = rng();
      const rDist = k === 0 ? 0 : rng();
      const rH = k === 0 ? 0 : rng();
      const rSc = rng();
      const rRx = rng();
      const rRy = rng();
      const rRz = rng();
      const rHue = rng();
      const rSat = rng();
      const rVal = rng();

      const ka = (k / puffsPerBush) * Math.PI * 2 + rAng * 0.6;
      const kd = k === 0 ? 0 : (0.24 + rDist * 0.42) * bRad;
      const px = bx + Math.cos(ka) * kd;
      const pz = bz + Math.sin(ka) * kd;

      // Reject any outer puff that falls off the island rim, over the river/cove water, or over the millpond!
      const pRad = Math.hypot(px, pz);
      if (pRad > getIslandRadiusAtAngle(Math.atan2(pz, px)) - 0.16) continue;
      const pRiv = getRiverSample(px, pz);
      if (pRiv.dist < pRiv.halfWidth * 1.06 || pRiv.inEddy > 0.06) continue;
      if (Math.hypot(px - LAYOUT.eddy.x, pz - LAYOUT.eddy.z) < 1.02) continue;
      if (isModern || isTrain) {
        if (distanceToPolyline(px, pz, MODERN_BROOK).dist < 0.44) continue;
        if (isTrain && (isInsideTrainMountain2D(px, pz, 2.25) || isNearTrainTrack2D(px, pz, 0.82))) continue;
      } else {
        if (Math.hypot(px - MILL_POND.x, pz - MILL_POND.z) < MILL_POND.r * 0.94) continue;
      }

      // Ground every individual puff to the EXACT terrain height at (px, pz) -> ZERO floating bushes over banks!
      const puffGroundY = getTerrainHeight(px, pz);
      if (Math.abs(puffGroundY - by) > 0.36) continue;
      const py = k === 0
        ? puffGroundY + bRad * 0.30
        : puffGroundY + bRad * (0.05 + rH * 0.14);

      const sc = bRad * (0.85 + rSc * 0.55);
      dummy.position.set(px, py, pz);
      dummy.rotation.set((rRx - 0.5) * 0.5, rRy * Math.PI * 2, (rRz - 0.5) * 0.5);
      dummy.scale.set(sc, sc * 0.82, sc);
      dummy.updateMatrix();
      const topSun = k === 0 ? 1.26 : (0.64 + (Math.cos(ka) * 0.5 + 0.5) * 0.48);
      const isRightSun = bx > 1.2 && bz > 1.5 ? 1.12 : (bx < -0.5 && bz > 1.2 ? 0.82 : 1.0);
      const col = sprigColors.add(({ bush: b }, c) => c.setHSL(
        b.hue[0] + rHue * b.hue[1],
        b.sat[0] + rSat * b.sat[1],
        bLight * topSun * isRightSun * (b.light[0] + rVal * b.light[1])
      ), bush);
      foliageSprigs.push({ mat: dummy.matrix.clone(), col });
    }
  }

  // Moss and leaf clumps that grow on the turf lip and hang over the cut soil edge. Each clump sits
  // on the lip surface (terrain.ts); the lower it sits on the lip, the more it leans out and down.
  // The ground cover below (grass, ferns, flowers) was laid out with the shared random stream as it
  // stood after the old edge-sprig loop. These draws keep the stream at that position, so the
  // accepted layout does not move. The clumps use their own stream.
  for (let i = 0; i < 240; i++) {
    const a = (i / 240) * Math.PI * 2 + (rng() - 0.5) * 0.025;
    const r = 8.26 + rng() * 0.36;
    const riv = getRiverSample(Math.cos(a) * r, Math.sin(a) * r);
    if (riv.dist < riv.halfWidth * 1.05) continue;
    for (let k = 0; k < 9; k++) rng();
  }
  const lipRng = mulberry32(51877);
  const lipPt = new THREE.Vector3();
  const hangDir = new THREE.Vector3();
  const sprigUp = new THREE.Vector3(0, 1, 0);
  const twistQ = new THREE.Quaternion();
  const LIP_CLUMPS = 520;
  for (let i = 0; i < LIP_CLUMPS; i++) {
    const a = (i / LIP_CLUMPS) * Math.PI * 2 + (lipRng() - 0.5) * 0.02;
    const along = 2.5 + lipRng() * 4.4;
    const sc = 0.34 + lipRng() * 0.38;
    const twist = lipRng() * Math.PI * 2;
    const lean = 0.25 + lipRng() * 0.3;
    const hue = lipRng();
    const light = lipRng();
    const keep = lipRng();
    const presence = getTurfLipPoint(a, along, lipPt);
    if (keep > presence) continue; // thin where the turf is thin, none at the river mouth
    const hang = Math.min(1, Math.max(0, (along - 3) / 3));
    const tilt = lean + hang * 1.1; // radians from upright toward outward-and-down
    hangDir.set(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt));
    dummy.position.copy(lipPt).addScaledVector(hangDir, 0.42 * sc * 0.22);
    dummy.quaternion.setFromUnitVectors(sprigUp, hangDir).multiply(twistQ.setFromAxisAngle(sprigUp, twist));
    dummy.scale.set(sc, sc * (0.7 + hang * 0.5), sc);
    dummy.updateMatrix();
    const isFrontRight = lipPt.x > 0.6 && lipPt.z > 2.2;
    // The hanging clumps are in the shade of the lip: darker than the turf on top.
    const col = sprigColors.add(({ lip: l }, c) => c.setHSL(
      (isFrontRight ? l.frontRight.hue : l.hue[0]) + hue * l.hue[1],
      l.sat[0] + hue * l.sat[1],
      ((isFrontRight ? l.frontRight.light : l.light[0]) + light * l.light[1]) * (1 - 0.3 * hang)
    ));
    foliageSprigs.push({ mat: dummy.matrix.clone(), col });
  }
  dummy.rotation.set(0, 0, 0);

  // Create InstancedMeshes for conifer trunks, branching broadleaf trees, conifer whorls, and ALL foliage clusters!
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, trunkList.length);
  trunkInst.name = 'treeTrunks';
  trunkInst.castShadow = true;
  trunkInst.receiveShadow = true;
  trunkList.forEach((m, i) => trunkInst.setMatrixAt(i, m));
  trunkInst.instanceMatrix.needsUpdate = true;
  group.add(trunkInst);

  if (oakTreeList.length > 0) {
    const oakInst = new THREE.InstancedMesh(oakSkel.geo, decTreeMat, oakTreeList.length);
    oakInst.name = 'deciduousTreeSkeletonsOak';
    oakInst.castShadow = true;
    oakInst.receiveShadow = true;
    oakTreeList.forEach((m, i) => oakInst.setMatrixAt(i, m));
    oakInst.instanceMatrix.needsUpdate = true;
    group.add(oakInst);
  }
  if (beechTreeList.length > 0) {
    const beechInst = new THREE.InstancedMesh(beechSkel.geo, decTreeMat, beechTreeList.length);
    beechInst.name = 'deciduousTreeSkeletonsBeech';
    beechInst.castShadow = true;
    beechInst.receiveShadow = true;
    beechTreeList.forEach((m, i) => beechInst.setMatrixAt(i, m));
    beechInst.instanceMatrix.needsUpdate = true;
    group.add(beechInst);
  }
  if (treeCanopyList.length > 0) {
    const treeCanopyInst = new THREE.InstancedMesh(treeCanopyGeo, treeCanopyMat, treeCanopyList.length);
    treeCanopyInst.name = 'deciduousCanopyFoliage';
    treeCanopyInst.castShadow = true;
    treeCanopyInst.receiveShadow = true;
    treeCanopyList.forEach((c, i) => {
      treeCanopyInst.setMatrixAt(i, c.mat);
      treeCanopyInst.setColorAt(i, c.col);
    });
    treeCanopyInst.instanceMatrix.needsUpdate = true;
    if (treeCanopyInst.instanceColor) treeCanopyInst.instanceColor.needsUpdate = true;
    if (import.meta.hot) canopyColors.watch(treeCanopyInst);
    group.add(treeCanopyInst);
  }

  const pineInst = new THREE.InstancedMesh(pineGeo, pineMat, pineList.length);
  pineInst.name = 'pineBoughs';
  pineInst.castShadow = true;
  pineInst.receiveShadow = true;
  pineList.forEach((b, i) => {
    pineInst.setMatrixAt(i, b.mat);
    pineInst.setColorAt(i, b.col);
  });
  pineInst.instanceMatrix.needsUpdate = true;
  if (pineInst.instanceColor) pineInst.instanceColor.needsUpdate = true;
  if (import.meta.hot) pineColors.watch(pineInst);
  group.add(pineInst);

  const foliageInst = new THREE.InstancedMesh(leafSprigGeo, leafSprigMat, foliageSprigs.length);
  foliageInst.name = 'bushFoliage';
  foliageInst.castShadow = true;
  foliageInst.receiveShadow = true;
  foliageSprigs.forEach((c, i) => {
    foliageInst.setMatrixAt(i, c.mat);
    foliageInst.setColorAt(i, c.col);
  });
  foliageInst.instanceMatrix.needsUpdate = true;
  if (foliageInst.instanceColor) foliageInst.instanceColor.needsUpdate = true;
  if (import.meta.hot) sprigColors.watch(foliageInst);
  group.add(foliageInst);

  yield;

  yield* buildGroundFloraPlacement({ group, textures, track, isModern, isTrain, rng, dummy, isClearGround });
}

if (import.meta.hot) {
  // Dev (docs/plan.md 13b): a save to this file rebuilds its section in the running page
  // (dev/hotSection.ts). Other modules import only the wiring, and it runs once, at load: a change to
  // it reloads the page, found by comparing its source, as text, with the new module's. The build
  // draws only from streams it makes itself (mulberry32 with a fixed seed), so a rebuild gives the
  // layout of a fresh load.
  const loadReads = String(buildVegetationAsync);
  const hot = import.meta.hot;
  // hot.data outlives the module: the new module writes its reads here before Vite calls the old one's accept.
  hot.data.loadReads = loadReads;
  // Written out in full: Vite finds a module that accepts itself by this text.
  import.meta.hot.accept((next) => {
    const same = hot.data.loadReads === loadReads;
    void import('../dev/hotSection').then((s) => s.updateSection('vegetation', next, same, (why) => hot.invalidate(why)));
  });
}
