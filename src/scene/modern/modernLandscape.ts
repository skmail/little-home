// Modern house landscape: sedum green-roof meadows, botanical ivy drapes, spotlights, raven, and stepping stones.
import * as THREE from 'three';
import { mulberry32 } from '../noise';
import { getTerrainHeight } from '../terrain';
import type { ProceduralTextureSet } from '../textures';
import { createCrossedLeafGeo } from '../architecture';
import { buildCastleBotanicalIvy } from '../botanicalIvy';
import { createFracturedRockGeo } from '../triplanarPBR';
import { buildHouseRaven, type RavenPerch } from '../raven';
import { PlantColors } from '../plantColors';
import { lambertMaterial, triplanarMaterial } from '../../look/material';
import { lampLight } from '../../look/glow';
import type { LampId } from '../../look/atlas/light';
import { mergeStaticGroupByMaterial } from './modernMaterials';
import type { GreenRoofBed, Pt2 } from './modernHelpers';

export interface ModernLandscapeCtx {
  scene: THREE.Object3D;
  group: THREE.Group;
  textures: ProceduralTextureSet;
  track: <T extends { dispose: () => void }>(obj: T) => T;
  greenBeds: GreenRoofBed[];
  pointInPoly2D: (px: number, pz: number, poly: Pt2[]) => boolean;
  stepPositions: Array<{ sx: number; sy: number; sz: number; sw: number }>;
  waterExcl: Set<THREE.Object3D>;
}

export interface ModernLandscapeResult {
  houseRaven: ReturnType<typeof buildHouseRaven>;
  livingLight: ReturnType<typeof lampLight>;
  rightWingLight: ReturnType<typeof lampLight>;
  foyerLight: ReturnType<typeof lampLight>;
}

export function* buildModernLandscape(ctx: ModernLandscapeCtx): Generator<void, ModernLandscapeResult, void> {
  const { scene, group, textures, track, greenBeds, pointInPoly2D, stepPositions, waterExcl } = ctx;
  // =========================================================================
  // 7. FINE VELVETY GREEN ROOF MEADOWS + 3D SCULPTED VEINED BOTANICAL IVY DRAPES!
  // =========================================================================
  const rng = mulberry32(44091);
  const foliageGeo = track(createCrossedLeafGeo(0.115));
  // The green-roof tufts: their green is the leaf map times the instance colours below (measured
  // 2026-12-05); the look entry (matte.sedum) can pull the map to grey and set the hue.
  const foliageMat = track(lambertMaterial('modern.roofGarden', { map: textures.leafCluster }));
  foliageMat.alphaTest = 0.30;
  foliageMat.alphaToCoverage = true;
  foliageMat.side = THREE.FrontSide;

  const tuftMatrices: THREE.Matrix4[] = [];
  const tuftColors: THREE.Color[] = [];
  const sedumColors = new PlantColors('foliage.sedumTuft');
  const dummy = new THREE.Object3D();

  // Dense fine low-pile sedum, moss & meadow herbs strictly bounded inside every curved organic green-roof parapet!
  for (const bed of greenBeds) {
    const area = (bed.x1 - bed.x0) * (bed.z1 - bed.z0);
    const count = Math.round(area * 195 * bed.density);
    for (let i = 0; i < count; i++) {
      const gx = bed.x0 + rng() * (bed.x1 - bed.x0);
      const gz = bed.z0 + rng() * (bed.z1 - bed.z0);
      if (!pointInPoly2D(gx, gz, bed.poly)) continue;
      const edgeDist = Math.min(gx - bed.x0, bed.x1 - gx, gz - bed.z0, bed.z1 - gz);
      const isAccent = rng() < 0.10;
      const sc = isAccent ? 0.95 + rng() * 0.65 : 0.52 + rng() * 0.45;
      const yOff = isAccent ? 0.052 : 0.020 + Math.min(0.026, edgeDist * 0.05);
      dummy.position.set(gx, bed.y + yOff, gz);
      dummy.rotation.set((rng() - 0.5) * 0.32, rng() * Math.PI * 2, (rng() - 0.5) * 0.32);
      dummy.scale.set(sc * 1.15, sc * (isAccent ? 1.08 : 0.54), sc * 1.15);
      dummy.updateMatrix();
      tuftMatrices.push(dummy.matrix.clone());

      // Sedum green-roof palette (olive-sage, the accents lighter): foliage.sedumTuft
      const rH = rng();
      const rS = rng();
      const rL = rng();
      tuftColors.push(sedumColors.add(({ bed: b }, c) => c.setHSL(
        b.hue[0] + rH * b.hue[1],
        b.sat[0] + rS * b.sat[1],
        (isAccent ? b.accentLight : b.light[0]) + rL * b.light[1]
      )));
    }
  }
  // Small moss/grass tufts tucked organically along the sides of the floating concrete garden steps
  for (const st of stepPositions) {
    for (const side of [-1, 1]) {
      dummy.position.set(st.sx + side * (st.sw * 0.52 + rng() * 0.08), st.sy - 0.05, st.sz + (rng() - 0.5) * 0.10);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      const sc = 0.56 + rng() * 0.38;
      dummy.scale.set(sc, sc * 0.68, sc);
      dummy.updateMatrix();
      tuftMatrices.push(dummy.matrix.clone());
      const rH = rng();
      const rL = rng();
      tuftColors.push(sedumColors.add(({ step: t }, c) => c.setHSL(t.hue[0] + rH * t.hue[1], t.sat, t.light[0] + rL * t.light[1])));
    }
  }

  const greenRoofInst = new THREE.InstancedMesh(foliageGeo, foliageMat, tuftMatrices.length);
  greenRoofInst.name = 'modernGreenRoofFoliage';
  greenRoofInst.castShadow = true;
  greenRoofInst.receiveShadow = true;
  for (let i = 0; i < tuftMatrices.length; i++) {
    greenRoofInst.setMatrixAt(i, tuftMatrices[i]);
    greenRoofInst.setColorAt(i, tuftColors[i]);
  }
  greenRoofInst.instanceMatrix.needsUpdate = true;
  if (greenRoofInst.instanceColor) greenRoofInst.instanceColor.needsUpdate = true;
  if (import.meta.hot) sedumColors.watch(greenRoofInst);
  group.add(greenRoofInst);

  // REAL 3D sculpted veined botanical ivy cascades spilling over the concrete parapets & planter box!
  const modernIvy = buildCastleBotanicalIvy(
    [
      // Curtain A: Lush cascade draping over Level-2 front-right green roof parapet
      { x0: -0.08, yTop: 2.86, yBot: 1.84, z0: 1.22, nx: 0, nz: 1, spreadX: 1.48, spreadZ: 0.06, stems: 14, spillTop: true },
      // Curtain B: Lush cascade spilling out of the Level-2 concrete planter box onto lower glazing
      { x0: -0.66, yTop: 1.80, yBot: 1.06, z0: 1.20, nx: 0, nz: 1, spreadX: 1.48, spreadZ: 0.05, stems: 12, spillTop: true },
      // Curtain C: Trailing vines spilling over the inner cheek wall of the Right Wing green roof
      { x0: 0.94, yTop: 2.98, yBot: 2.22, z0: 0.85, nx: -1, nz: 0, spreadX: 0.05, spreadZ: 1.35, stems: 10, spillTop: true },
    ],
    track,
    55201
  );
  modernIvy.name = 'modernBuildingBotanicalIvy';
  group.add(modernIvy);
  waterExcl.add(modernIvy);

  // =========================================================================
  // 8. DIRECTIONAL DOWNWARD ARCHITECTURAL SPOTLIGHTS (SOFT WARM POOLS, ZERO GLASS GLARE ORBS!)
  // =========================================================================
  const addArchDownSpot = (
    px: number,
    py: number,
    pz: number,
    tx: number,
    ty: number,
    tz: number,
    lamp: LampId,
    angle: number
  ) => {
    const sp = new THREE.SpotLight(0xffffff, 0, 0, angle, 0.94, 1.7); // colour, level and reach: the lamp entry
    sp.position.set(px, py, pz);
    sp.target.position.set(tx, ty, tz);
    group.add(sp);
    group.add(sp.target);
    return lampLight(lamp, sp);
  };

  // Level-2 recessed ceiling wash aimed softly down onto the oak lounge & wrap-around terrace (2900K soft warm white!)
  const livingLight = addArchDownSpot(-0.98, 2.38, -0.25, -0.98, 1.52, 0.25, 'light.modernLounge', 1.12);
  // Right-wing ceiling wash aimed down onto oak floor & balcony deck (never blasting sideways into balustrade glass!)
  const rightWingLight = addArchDownSpot(1.80, 2.54, 1.10, 1.80, 1.70, 1.72, 'light.modernWing', 1.05);
  // Entry soffit architectural downlight aimed gently down across the walnut pivot door & single concrete step
  const foyerLight = addArchDownSpot(0.76, 1.38, 1.06, 0.76, 0.05, 1.65, 'light.modernFoyer', 0.96);

  yield;

  scene.add(group);
  group.updateMatrixWorld(true);
  mergeStaticGroupByMaterial(group, track, waterExcl);
  yield; // a repaint point for slow CPUs (~130 ms tasks on a 4x throttled CPU, measured 2026-12-04)

  // =========================================================================
  // 8a. ARTICULATED 3D RAVEN WALKING LEDGES & SOARING ACROSS THE ISLAND
  // =========================================================================
  const ravenPerches: RavenPerch[] = [
    // 0: Level-2 front-left green-roof concrete coping (sunlit walkable strip clear of ivy!)
    { start: [-1.62, 2.84, 1.165], end: [-0.94, 2.84, 1.165], initT: 0.44, yaw: 0.22, outward: [-0.20, 0.98], name: 'L2_front_coping' },
    // 1: Right-Wing cantilevered green-roof front coping overlooking the river & stone bridge
    { start: [1.38, 2.98, 2.39], end: [1.94, 2.98, 2.39], initT: 0.50, yaw: -0.25, outward: [0.28, 0.96], name: 'RW_roof_coping' },
    // 2: Penthouse highest crown green-roof front coping surveying the entire island
    { start: [0.34, 3.72, -0.215], end: [1.24, 3.72, -0.215], initT: 0.45, yaw: 0.16, outward: [0.15, 0.99], name: 'Penthouse_coping' },
    // 3: Level-2 west green-roof concrete coping (long walkable west parapet overlooking the pines!)
    { start: [-2.305, 2.84, -1.25], end: [-2.305, 2.84, 0.42], initT: 0.55, yaw: -Math.PI * 0.48, outward: [-0.98, 0.18], name: 'L2_west_coping' },
    // 4: Level-2 west curved balcony steel handrail (playful little hops along the rail!)
    { start: [-2.30, 1.922, -0.92], end: [-2.30, 1.922, 0.25], initT: 0.56, yaw: -Math.PI * 0.46, outward: [-0.98, 0.20], isRail: true, name: 'L2_west_rail' },
  ];
  const houseRaven = buildHouseRaven(group, ravenPerches, track, 7331);

  // =========================================================================
  // 8b. SCULPTED NATURAL STEPPING STONES & MOSS PEBBLES LEADING TO STONE BRIDGE
  // =========================================================================
  {
    const stoneWalkMat = track(triplanarMaterial('modern.steppingStone', textures));

    const makeFlagstoneGeo = (rx: number, rz: number, seed: number): THREE.BufferGeometry => {
      const pts: THREE.Vector2[] = [];
      const verts = 9;
      for (let k = 0; k < verts; k++) {
        const a = (k / verts) * Math.PI * 2;
        const wob = 0.86 + Math.sin(a * 3.0 + seed) * 0.10 + Math.cos(a * 2.0 - seed * 1.7) * 0.08;
        pts.push(new THREE.Vector2(Math.cos(a) * rx * wob, Math.sin(a) * rz * wob));
      }
      const sh = new THREE.Shape(pts);
      const geo = new THREE.ExtrudeGeometry(sh, {
        depth: 0.12,
        curveSegments: 6,
        bevelEnabled: true,
        bevelSize: 0.024,
        bevelThickness: 0.018,
        bevelSegments: 2,
      });
      geo.rotateX(Math.PI * 0.5);
      geo.translate(0, 0.036, 0); // top sits cleanly ~3.6cm above local terrain, 10cm embedded into soil!
      return geo;
    };

    const walkGroup = new THREE.Group();
    walkGroup.name = 'modernBridgeSteppingStones';

    // 9 organically scattered flat-topped limestone stepping stones with clean mossy grass joints,
    // flowing straight from the single concrete entry step (-1.68, -0.06) to the stone arch bridge mouth (-0.10, +1.96)!
    const steppingSpecs: Array<[number, number, number, number, number]> = [
      // [worldX, worldZ, rx, rz, yaw]
      [-1.50, 0.06, 0.24, 0.17,  0.48],
      [-1.24, 0.24, 0.21, 0.16, -0.18],
      [-1.08, 0.48, 0.23, 0.17,  0.34],
      [-0.86, 0.72, 0.20, 0.15, -0.28],
      [-0.68, 0.98, 0.23, 0.16,  0.22],
      [-0.54, 1.24, 0.21, 0.15, -0.24],
      [-0.42, 1.50, 0.22, 0.16,  0.14],
      [-0.24, 1.74, 0.22, 0.16, -0.20],
      [-0.08, 1.98, 0.21, 0.15,  0.16],
    ];
    steppingSpecs.forEach(([sx, sz, rx, rz, yaw], idx) => {
      const fGeo = track(makeFlagstoneGeo(rx, rz, 14.3 + idx * 5.7));
      const fMesh = new THREE.Mesh(fGeo, stoneWalkMat);
      const gy = getTerrainHeight(sx, sz);
      // Match local terrain slope gently so stones nestle naturally without floating corners!
      const gx = (getTerrainHeight(sx + 0.15, sz) - getTerrainHeight(sx - 0.15, sz)) / 0.30;
      const gz = (getTerrainHeight(sx, sz + 0.15) - getTerrainHeight(sx, sz - 0.15)) / 0.30;
      fMesh.position.set(sx, gy, sz);
      fMesh.rotation.order = 'YXZ';
      fMesh.rotation.set(Math.atan(gz) * 0.72, yaw, -Math.atan(gx) * 0.72);
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      walkGroup.add(fMesh);
    });

    // 10 small natural mossy accent stones tucked organically along the stepping-stone path edges
    const pebbleSpecs: Array<[number, number, number, number, number]> = [
      [-1.72, 0.28, 0.13, 0.07, 0.11],
      [-1.26, -0.02, 0.14, 0.08, 0.12],
      [-1.42, 0.48, 0.14, 0.08, 0.12],
      [-0.90, 0.36, 0.12, 0.07, 0.10],
      [-1.14, 0.78, 0.14, 0.08, 0.12],
      [-0.58, 0.76, 0.13, 0.07, 0.11],
      [-0.86, 1.24, 0.15, 0.09, 0.13],
      [-0.32, 1.18, 0.12, 0.07, 0.11],
      [-0.64, 1.58, 0.14, 0.08, 0.12],
      [-0.12, 1.50, 0.13, 0.07, 0.11],
    ];
    pebbleSpecs.forEach(([px, pz, sx, sy, sz], idx) => {
      const pGeo = track(createFracturedRockGeo(1.0, 4420 + idx * 29, 3, 0.56));
      const pMesh = new THREE.Mesh(pGeo, stoneWalkMat);
      const gy = getTerrainHeight(px, pz);
      pMesh.position.set(px, gy + sy * 0.18, pz);
      pMesh.scale.set(sx, sy, sz);
      pMesh.rotation.set(0.08 * (idx % 3 - 1), idx * 1.4, 0.06 * ((idx + 1) % 3 - 1));
      pMesh.castShadow = true;
      pMesh.receiveShadow = true;
      walkGroup.add(pMesh);
    });

    scene.add(walkGroup);
    walkGroup.updateMatrixWorld(true);
    mergeStaticGroupByMaterial(walkGroup, track, waterExcl);
  }
  return { houseRaven, livingLight, rightWingLight, foyerLight };
}
