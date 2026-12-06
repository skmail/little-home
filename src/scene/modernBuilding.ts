import * as THREE from 'three';

import { LAYOUT } from './layout';
import { getTerrainHeight } from './terrain';
import { type WaterMaterial } from './water';
import type { ParticleField } from './particles';
import type { ProceduralTextureSet } from './textures';
import { standardMaterial } from '../look/material';
import { glowMaterial } from '../look/glow';

export interface ModernBuildingHandle {
  group: THREE.Group;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

import {
  applyConcreteWeathering,
  createBoardConcreteTextures,
  createInteriorWallTextures,
  createWarmOakInteriorTextures,
  createWeatherStreakTexture,
} from './modern/modernMaterials';
import { createModernGeometryHelpers, type Pt2 } from './modern/modernHelpers';
import { buildModernLandscape } from './modern/modernLandscape';

export function* buildModernBuilding(
  scene: THREE.Object3D,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  _water: WaterMaterial,
  _particles: ParticleField
): Generator<void, ModernBuildingHandle, void> {
  const group = new THREE.Group();
  group.name = 'modernBuilding';

  const mbX = LAYOUT.modernBuilding.x;
  const mbZ = LAYOUT.modernBuilding.z;
  const baseY = getTerrainHeight(mbX, mbZ) + 0.08;
  group.position.set(mbX, baseY, mbZ);
  group.rotation.y = LAYOUT.modernBuilding.rotY;

  // =========================================================================
  // 1. HIGH-DETAIL PROCEDURAL ARCHITECTURAL PBR MATERIALS
  // =========================================================================
  const concTex = createBoardConcreteTextures(track);
  const concreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xd0cbc2,
      map: concTex.map,
      normalMap: concTex.normalMap,
      normalScale: new THREE.Vector2(0.30, 0.30),
      roughnessMap: concTex.roughnessMap,
      roughness: 0.90,
      metalness: 0.02,
      envMapIntensity: 0.46,
    })
  );

  // Softly shaded architectural concrete for lower foundation piers, diagonal struts & culvert arch
  const darkConcreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xa29c92,
      map: concTex.map,
      normalMap: concTex.normalMap,
      normalScale: new THREE.Vector2(0.36, 0.36),
      roughnessMap: concTex.roughnessMap,
      roughness: 0.92,
      metalness: 0.02,
      envMapIntensity: 0.38,
    })
  );

  // The house is decades old. The shaded piers and struts sit in the wet, so they take more of both stains.
  const streakTex = createWeatherStreakTexture(track);
  applyConcreteWeathering(concreteMat, streakTex, 0.62, 0.60);
  applyConcreteWeathering(darkConcreteMat, streakTex, 0.60, 0.75);

  // Dark anodized architectural aluminum/steel fascia, door tracks, mullions & parapet coping flashings
  const steelMat = track(standardMaterial('modern.steel'));

  // Warm brushed-brass / satin-champagne architectural door pulls & entry hardware
  const brassHardwareMat = track(standardMaterial('modern.brass'));

  // Rich oiled walnut timber for the recessed main pivot front door & acoustic vertical slat feature walls
  const oakTex = createWarmOakInteriorTextures(track);
  const walnutDoorMat = track(
    standardMaterial('modern.door', { map: oakTex.map, normalMap: oakTex.normalMap, roughnessMap: oakTex.roughnessMap })
  );

  // Dark soil substrate inside each green roof parapet tray
  const roofSoilMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x2c2318,
      roughness: 0.96,
      metalness: 0.0,
    })
  );

  // Natural flat matte-satin oiled European oak plank flooring (zero wet-plastic sheen or bumpy brick depth!)
  const interiorWoodMat = track(
    standardMaterial('modern.floor', {
      map: oakTex.map,
      normalMap: oakTex.normalMap,
      roughnessMap: oakTex.roughnessMap,
      emissiveMap: oakTex.map,
    })
  );

  // Soft, warm creamy linen / sunlit limewash plaster walls with tactile normal relief (zero harsh yellow/orange!)
  const wallTex = createInteriorWallTextures(track);
  const interiorWallMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xf7eee0,
      map: wallTex.map,
      normalMap: wallTex.normalMap,
      normalScale: new THREE.Vector2(0.24, 0.24),
      emissive: new THREE.Color(0xf3dfc2),
      emissiveMap: wallTex.map,
      emissiveIntensity: 0.42,
      roughness: 0.88,
      metalness: 0.02,
    })
  );

  // Matte deep charcoal-taupe acoustic felt backing for luxury wood-slat feature walls
  const acousticFeltMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x262421,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.14,
    })
  );

  // Shaded architectural studio ground-floor interior (cool-warm limestone gallery plaster)
  const lowerInteriorMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x7a736a,
      map: wallTex.map,
      normalMap: wallTex.normalMap,
      normalScale: new THREE.Vector2(0.20, 0.20),
      emissive: new THREE.Color(0xb8aa96),
      emissiveMap: wallTex.map,
      emissiveIntensity: 0.12,
      roughness: 0.86,
      metalness: 0.03,
    })
  );

  // Recessed warm-white 2900K architectural ceiling downlight discs & linear cove LED strips
  const downlight = glowMaterial('glow.downlight');
  const downlightMat = track(downlight.material);

  // Architectural tinted reflective glazing (clear view into clean minimalist interiors + crisp sky reflection!)
  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x18262e,
      roughness: 0.08,
      metalness: 0.08,
      transparent: true,
      opacity: 0.22,
      reflectivity: 0.88,
      envMapIntensity: 1.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // Smoked architectural laminated glass balcony balustrades (refined satin reflection — zero harsh point-light glare orbs!)
  const balconyGlassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x3b4d56,
      roughness: 0.18,
      metalness: 0.08,
      transparent: true,
      opacity: 0.28,
      reflectivity: 0.72,
      envMapIntensity: 1.15,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // Helper: place an axis-aligned box with physical world-scale UVs (zero stretching on concrete/wood!)
  const addBox = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    mat: THREE.Material,
    castShadow = true,
    receiveShadow = true,
    uvScale = 0.68
  ): THREE.Mesh => {
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    const d = Math.abs(z1 - z0);
    const geo = track(new THREE.BoxGeometry(w, h, d));
    const uvAttr = geo.attributes.uv;
    const normAttr = geo.attributes.normal;
    const posAttr = geo.attributes.position;
    const cx = (x0 + x1) * 0.5;
    const cy = (y0 + y1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    for (let i = 0; i < posAttr.count; i++) {
      const nx = Math.abs(normAttr.getX(i));
      const ny = Math.abs(normAttr.getY(i));
      const px = posAttr.getX(i) + cx;
      const py = posAttr.getY(i) + cy;
      const pz = posAttr.getZ(i) + cz;
      if (ny > 0.5) {
        uvAttr.setXY(i, px * uvScale, pz * uvScale);
      } else if (nx > 0.5) {
        uvAttr.setXY(i, pz * uvScale, py * uvScale);
      } else {
        uvAttr.setXY(i, px * uvScale, py * uvScale);
      }
    }
    uvAttr.needsUpdate = true;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
    return mesh;
  };

  // Helper: luxury acoustic walnut slat feature wall backed by recessed charcoal felt & slim shadow trim (facing +Z)
  const addAcousticSlatsZ = (x0: number, x1: number, y0: number, y1: number, zFace: number, count: number) => {
    // Deep matte charcoal acoustic felt backing panel cleanly off the plaster wall (+0.003m, zero z-fighting!)
    addBox(x0, y0, zFace, x1, y1, zFace + 0.009, acousticFeltMat, false, true);
    // Slim top & bottom anodized shadow-reveal trim rails framing the feature wall
    addBox(x0, y0, zFace + 0.011, x1, y0 + 0.012, zFace + 0.024, steelMat, false, true);
    addBox(x0, y1 - 0.012, zFace + 0.011, x1, y1, zFace + 0.024, steelMat, false, true);
    const innerY0 = y0 + 0.014;
    const innerY1 = y1 - 0.014;
    const step = (x1 - x0) / count;
    const halfW = Math.min(0.015, step * 0.29);
    for (let i = 0; i < count; i++) {
      const sx = x0 + (i + 0.5) * step;
      addBox(sx - halfW, innerY0, zFace + 0.011, sx + halfW, innerY1, zFace + 0.031, walnutDoorMat, false, true);
    }
  };

  // Helper: luxury acoustic walnut slat feature wall backed by charcoal felt (facing +X)
  const addAcousticSlatsX = (z0: number, z1: number, y0: number, y1: number, xFace: number, count: number) => {
    addBox(xFace, y0, z0, xFace + 0.009, y1, z1, acousticFeltMat, false, true);
    addBox(xFace + 0.011, y0, z0, xFace + 0.024, y0 + 0.012, z1, steelMat, false, true);
    addBox(xFace + 0.011, y1 - 0.012, z0, xFace + 0.024, y1, z1, steelMat, false, true);
    const innerY0 = y0 + 0.014;
    const innerY1 = y1 - 0.014;
    const step = (z1 - z0) / count;
    const halfW = Math.min(0.015, step * 0.29);
    for (let i = 0; i < count; i++) {
      const sz = z0 + (i + 0.5) * step;
      addBox(xFace + 0.011, innerY0, sz - halfW, xFace + 0.031, innerY1, sz + halfW, walnutDoorMat, false, true);
    }
  };

  /**
   * Builds an interior wall along Z (`z0..z1`) with a REAL walk-through open passageway framed by crisp dark
   * anodized steel jambs & header (NO door slab, NO fake backing — true 3D pass-through, ZERO coplanar overlaps!).
   */
  const addWallWithOpenDoorFrameZ = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    wallMat: THREE.Material,
    doorXCenter: number,
    doorW: number,
    doorH: number,
    opts: { dirZ?: 1 | -1; floorY?: number; skipFrame?: boolean } = {}
  ) => {
    const dirZ = opts.dirZ ?? 1;
    const jW = 0.026;
    const hw = doorW * 0.5;
    const dx0 = doorXCenter - hw;
    const dx1 = doorXCenter + hw;
    const dBot = opts.floorY ?? y0;
    const dTop = dBot + doorH;
    // Wall split cleanly into Left, Right, Bottom sill (if dBot > y0), and Top lintel around the open passageway
    if (dx0 - jW - 0.002 > x0 + 0.005) {
      addBox(x0, y0, z0, dx0 - jW - 0.002, y1, z1, wallMat, false, true);
    }
    if (x1 > dx1 + jW + 0.007) {
      addBox(dx1 + jW + 0.002, y0, z0, x1, y1, z1, wallMat, false, true);
    }
    if (dBot > y0 + 0.005) {
      addBox(dx0 - jW, y0, z0, dx1 + jW, dBot - 0.002, z1, wallMat, false, true);
    }
    if (y1 > dTop + jW + 0.005) {
      addBox(dx0 - jW, dTop + jW + 0.002, z0, dx1 + jW, y1, z1, wallMat, false, true);
    }
    if (!opts.skipFrame) {
      const fz0 = dirZ === -1 ? z0 - 0.004 : z0 + 0.002;
      const fz1 = dirZ === 1 ? z1 + 0.004 : z1 - 0.002;
      addBox(dx0 - jW, dBot, fz0, dx0, dTop, fz1, steelMat, false, true);
      addBox(dx1, dBot, fz0, dx1 + jW, dTop, fz1, steelMat, false, true);
      addBox(dx0 - jW, dTop + 0.002, fz0, dx1 + jW, dTop + jW, fz1, steelMat, false, true);
    }
  };

  /**
   * Builds an interior/structural wall along X (`x0..x1`) with a REAL walk-through open passageway framed by crisp
   * dark anodized steel jambs & header (NO door slab, NO fake backing — true 3D pass-through, ZERO coplanar overlaps!).
   */
  const addWallWithOpenDoorFrameX = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    wallMat: THREE.Material,
    doorZCenter: number,
    doorW: number,
    doorH: number,
    opts: { dirX?: 1 | -1; floorY?: number; skipFrame?: boolean; frameX0?: number; frameX1?: number } = {}
  ) => {
    const dirX = opts.dirX ?? 1;
    const jW = 0.026;
    const hw = doorW * 0.5;
    const dz0 = doorZCenter - hw;
    const dz1 = doorZCenter + hw;
    const dBot = opts.floorY ?? y0;
    const dTop = dBot + doorH;
    if (dz0 - jW - 0.002 > z0 + 0.005) {
      addBox(x0, y0, z0, x1, y1, dz0 - jW - 0.002, wallMat, false, true);
    }
    if (z1 > dz1 + jW + 0.007) {
      addBox(x0, y0, dz1 + jW + 0.002, x1, y1, z1, wallMat, false, true);
    }
    if (dBot > y0 + 0.005) {
      addBox(x0, y0, dz0 - jW, x1, dBot - 0.002, dz1 + jW, wallMat, false, true);
    }
    if (y1 > dTop + jW + 0.005) {
      addBox(x0, dTop + jW + 0.002, dz0 - jW, x1, y1, dz1 + jW, wallMat, false, true);
    }
    if (!opts.skipFrame) {
      const fx0 = opts.frameX0 ?? (dirX === -1 ? x0 - 0.004 : x0 + 0.002);
      const fx1 = opts.frameX1 ?? (dirX === 1 ? x1 + 0.004 : x1 - 0.002);
      addBox(fx0, dBot, dz0 - jW, fx1, dTop, dz0, steelMat, false, true);
      addBox(fx0, dBot, dz1, fx1, dTop, dz1 + jW, steelMat, false, true);
      addBox(fx0, dTop + 0.002, dz0 - jW, fx1, dTop + jW, dz1 + jW, steelMat, false, true);
    }
  };

  const {
    greenBeds,
    makeRoundedRectPts,
    pointInPoly2D,
    applyWorldMeterUVs,
    addOrganicSlab,
    addCurvedGlassArc,
    addCurvedGlassBalustrade,
    addCurvedTimberLouvers,
    addOrganicGreenRoof,
    addSlidingCurtainWallZ,
    addSlidingCurtainWallX,
  } = createModernGeometryHelpers({
    group, track, concreteMat, steelMat, glassMat, balconyGlassMat, walnutDoorMat, roofSoilMat, brassHardwareMat, addBox,
  });
  // =========================================================================
  // 2. LOWER-LEFT GROUND COURTYARD PAVILION + SCULPTED CURVED PODIUM & ROUND COLUMN
  // =========================================================================
  // Recessed curved hillside foundation plinth
  addOrganicSlab(
    makeRoundedRectPts(-1.98, -1.48, 0.26, 0.88, [0.34, 0.06, 0.06, 0.46], 10),
    -0.85,
    0.156,
    darkConcreteMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  // Sweeping curved & beveled ground-floor concrete podium slab (ends cleanly at x=0.314 before entry landing at 0.320!)
  addOrganicSlab(
    makeRoundedRectPts(-2.14, -1.66, 0.314, 1.02, [0.40, 0.06, 0.06, 0.54], 12),
    0.16,
    0.34,
    concreteMat,
    { bevelSize: 0.020, bevelThick: 0.020 }
  );
  // Sculptural tapered cylindrical fair-faced concrete structural corner column (replaces clunky square pier!)
  {
    const colBase = new THREE.Mesh(track(new THREE.CylinderGeometry(0.18, 0.21, 0.90, 20)), darkConcreteMat);
    colBase.position.set(-1.82, -0.30, 0.72);
    colBase.castShadow = true;
    colBase.receiveShadow = true;
    group.add(colBase);
    const colShaft = new THREE.Mesh(track(new THREE.CylinderGeometry(0.145, 0.175, 1.032, 22)), concreteMat);
    colShaft.position.set(-1.82, 0.859, 0.72);
    colShaft.castShadow = true;
    colShaft.receiveShadow = true;
    group.add(colShaft);
  }
  // Rear concrete shear walls (curved west cheek + solid hillside retaining wall)
  addOrganicSlab(
    makeRoundedRectPts(-2.02, -1.60, -1.72, -1.32, [0.14, 0.04, 0.04, 0.04], 6),
    0.342,
    1.376,
    concreteMat,
    { bevelSize: 0.010, bevelThick: 0.010 }
  );
  addBox(-1.716, 0.342, -1.58, 0.312, 1.376, -1.36, darkConcreteMat);
  // Clean minimalist lower-floor architectural gallery space shaped to follow the curved panoramic prow!
  addOrganicSlab(
    makeRoundedRectPts(-1.78, -1.35, 0.28, 0.73, [0.06, 0.04, 0.04, 0.44], 10),
    0.345,
    0.372,
    lowerInteriorMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: true }
  );
  addBox(-1.70, 0.376, -1.35, 0.28, 1.318, -1.26, lowerInteriorMat, false, true);
  // Recessed curved studio ceiling
  addOrganicSlab(
    makeRoundedRectPts(-1.76, -1.24, 0.22, 0.72, [0.06, 0.04, 0.04, 0.44], 10),
    1.322,
    1.366,
    lowerInteriorMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: false }
  );
  // Sweeping curved panoramic ground glazing + operable courtyard sliding glass door (+Z face)!
  addSlidingCurtainWallX(-1.314, 0.28, 0.342, 1.376, -1.86, 2, { mullionW: 0.032 });
  addCurvedGlassArc(-1.34, 0.28, 0.52, Math.PI * 0.5, Math.PI, 0.342, 1.376, 3);
  addSlidingCurtainWallZ(-1.34, 0.28, 0.342, 1.376, 0.80, 2, { mullionW: 0.032, doorBay: 0, doorSlide: 0.14 });

  const waterExcl = new Set<THREE.Object3D>();

  // =========================================================================
  // 3. SWEEPING ORGANIC LEVEL-2 CANTILEVERED RIBBON (CURVED PANORAMIC PROW + BRISE-SOLEIL + GREEN ROOF)
  // =========================================================================
  // Sweeping sculpted beveled concrete floor ribbon with generous 0.68m curved front-left prow!
  addOrganicSlab(
    makeRoundedRectPts(-2.38, -1.96, 0.618, 1.24, [0.46, 0.06, 0.06, 0.68], 12),
    1.38,
    1.56,
    concreteMat,
    { bevelSize: 0.022, bevelThick: 0.022 }
  );
  // Exterior architectural fair-faced concrete rear shear wall (ends cleanly at west-rear curve tangent x = -1.916) + right cheek wall
  addOrganicSlab(
    makeRoundedRectPts(-1.916, -1.96, 0.618, -1.804, [0.04, 0.04, 0.04, 0.04], 6),
    1.564,
    2.474,
    concreteMat,
    { bevelSize: 0.010, bevelThick: 0.010 }
  );
  addBox(0.444, 1.564, -1.800, 0.618, 2.474, -0.264, darkConcreteMat);
  // Sculptural curved oiled-walnut brise-soleil louver screen concentric with the floor/roof arc (-1.92, -1.50),
  // cleanly spanning from the concrete shear wall tangent (-1.92, -1.88) to the west balustrade start (-2.30, -1.50)!
  {
    const l2LouverPts: Pt2[] = [];
    const aStart = Math.PI * 1.03;
    const aEnd = Math.PI * 1.45;
    for (let i = 0; i <= 10; i++) {
      const a = aStart + (aEnd - aStart) * (i / 10);
      l2LouverPts.push([-1.92 + Math.cos(a) * 0.38, -1.50 + Math.sin(a) * 0.38]);
    }
    addCurvedTimberLouvers(l2LouverPts, 1.566, 2.472, 9, 0.024, 0.056);
  }
  // Clean open minimalist warm oak interior floor & ceiling curved concentrically inside BOTH west-rear & front-left glass arcs!
  addOrganicSlab(
    makeRoundedRectPts(-2.030, -1.794, 0.436, 0.850, [0.29, 0.04, 0.04, 0.51], 10),
    1.564,
    1.592,
    interiorWoodMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: true }
  );
  addBox(-1.740, 1.596, -1.794, 0.314, 2.416, -1.66, interiorWallMat, false, true);
  addWallWithOpenDoorFrameX(0.320, 1.596, -1.656, 0.436, 2.416, 0.72, interiorWallMat, 0.28, 0.50, 0.75, {
    dirX: -1,
  });
  addOrganicSlab(
    makeRoundedRectPts(-2.030, -1.794, 0.436, 0.850, [0.29, 0.04, 0.04, 0.51], 10),
    2.420,
    2.468,
    interiorWallMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: false }
  );
  // Architectural felt-backed vertical acoustic walnut slat feature wall + shadow-gap baseboards
  addAcousticSlatsZ(-1.66, -0.58, 1.628, 2.410, -1.655, 18);
  // Dark anodized shadow-gap skirting baseboards cleanly grounding the plaster walls to the oak floor
  addBox(-1.72, 1.595, -1.656, 0.312, 1.623, -1.646, steelMat, false, true);
  addBox(0.308, 1.595, -1.642, 0.318, 1.623, -0.02, steelMat, false, true);
  // Warm architectural recessed ceiling downlights + linear cove wash bar
  for (const [lx, lz] of [[-1.55, -0.95], [-0.55, -0.95], [-1.55, 0.16], [-0.55, 0.16]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.052, 0.052, 0.018, 10)), downlightMat);
    dl.position.set(lx, 2.410, lz);
    group.add(dl);
  }
  addBox(-1.70, 2.404, -1.63, 0.26, 2.416, -1.58, downlightMat, false, false);

  // Balanced panoramic glazing: seamless rear curve behind louvers, clean flush 2-panel balcony sliding door
  // on the west terrace, single slim apex mullion on the curved prow (aligned over the ground column),
  // and clean 2-bay fixed panoramic glazing along the front planter (zero duplicate door stiles!).
  addCurvedGlassArc(-1.74, -1.50, 0.30, Math.PI, Math.PI * 1.5, 1.562, 2.476, 1);
  addSlidingCurtainWallX(-1.50, 0.32, 1.562, 2.476, -2.04, 2, { mullionW: 0.026, doorBay: 1, doorSlide: 0 });
  addCurvedGlassArc(-1.46, 0.32, 0.58, Math.PI * 0.5, Math.PI, 1.562, 2.476, 2);
  addSlidingCurtainWallZ(-1.46, 0.34, 1.562, 2.476, 0.90, 2, { mullionW: 0.026 });

  // Continuous curved smoked-glass balcony balustrade seamlessly meeting the west louver screen at (-2.30, -1.50)!
  {
    const l2RailPts: Pt2[] = [
      [-2.30, -1.50],
      [-2.30, -0.45],
      [-2.30, 0.56],
    ];
    for (let i = 1; i <= 10; i++) {
      const a = Math.PI - (Math.PI * 0.5) * (i / 10);
      l2RailPts.push([-1.68 + Math.cos(a) * 0.62, 0.56 + Math.sin(a) * 0.62]);
    }
    l2RailPts.push([-1.44, 1.18]);
    addCurvedGlassBalustrade(l2RailPts, 1.562, 0.36, 5);
  }
  // Sculpted rounded-edge concrete planter trough flowing along front-right terrace edge
  addOrganicSlab(
    makeRoundedRectPts(-1.38, 0.96, 0.26, 1.21, [0.10, 0.10, 0.10, 0.10], 8),
    1.566,
    1.76,
    concreteMat,
    { bevelSize: 0.014, bevelThick: 0.014 }
  );
  addOrganicSlab(
    makeRoundedRectPts(-1.31, 1.00, 0.19, 1.17, [0.06, 0.06, 0.06, 0.06], 6),
    1.70,
    1.78,
    roofSoilMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: true }
  );
  // Sweeping curved dark anodized shadow-fascia ribbon concentric with (-1.92, -1.50) below Level-2 green-roof parapet
  addOrganicSlab(
    makeRoundedRectPts(-2.40, -1.98, 0.62, 1.26, [0.48, 0.06, 0.06, 0.70], 12),
    2.48,
    2.58,
    steelMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  // One-piece curved beveled Level-2 green-roof parapet ribbon concentric with floor & fascia!
  addOrganicGreenRoof(-2.38, -1.96, 0.60, 1.24, [0.46, 0.06, 0.06, 0.68], 2.584, 2.84, 0.15, 1.15);

  // =========================================================================
  // 4. CENTRAL RECESSED ENTRY CORE + SCULPTED CURVED REAR CONCRETE CORE + REAL 3D STAIR HALL
  // =========================================================================
  // Monolithic ground-to-penthouse architectural concrete stair/service core with generous 0.48m curved rear-right drum!
  addBox(0.320, -0.85, -1.96, 0.618, 1.376, -0.886, darkConcreteMat);
  addOrganicSlab(
    makeRoundedRectPts(0.624, -1.96, 1.62, -0.886, [0.04, 0.48, 0.04, 0.04], 10),
    -0.85,
    1.556,
    darkConcreteMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  addBox(1.284, -0.85, -0.880, 1.62, 1.556, -0.264, darkConcreteMat);
  // Upper curved concrete core shaft rising cleanly from Level-2 up to the Penthouse plinth (y = 1.560..2.838)
  addOrganicSlab(
    makeRoundedRectPts(0.624, -1.96, 1.62, -0.264, [0.04, 0.48, 0.04, 0.04], 10),
    1.560,
    2.838,
    darkConcreteMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  // Hollow dark anodized front core facade + roof cap + REAL 3D INTERIOR CONNECTING HALLWAY (Level-2 <-> Right Wing!)
  addBox(0.624, 1.482, 0.880, 0.936, 2.636, 0.98, steelMat);
  addBox(0.624, 2.482, -0.258, 0.936, 2.636, 0.876, steelMat);
  addBox(0.624, 1.482, -0.258, 0.954, 1.558, 0.876, concreteMat);
  // Real 3D illuminated connecting oak hallway & split-level steps linking Level 2 (1.592) up to Right Wing (1.772)!
  addBox(0.442, 1.564, -0.252, 0.954, 1.592, 0.786, interiorWoodMat, false, true);
  addBox(0.740, 1.596, 0.140, 0.844, 1.682, 0.720, interiorWoodMat, false, true);
  addBox(0.848, 1.596, 0.140, 0.954, 1.772, 0.720, interiorWoodMat, false, true);
  addBox(0.442, 1.596, -0.252, 0.954, 2.416, -0.180, interiorWallMat, false, true);
  addBox(0.442, 1.596, 0.790, 0.954, 2.416, 0.874, interiorWallMat, false, true);
  addBox(0.442, 2.420, -0.252, 0.954, 2.476, 0.874, interiorWallMat, false, false);
  {
    const hallLamp = new THREE.Mesh(track(new THREE.CylinderGeometry(0.045, 0.045, 0.016, 10)), downlightMat);
    hallLamp.position.set(0.70, 2.412, 0.34);
    group.add(hallLamp);
    for (let st = 0; st < 4; st++) {
      const ty = 1.72 + st * 0.17;
      const sx = 0.50 + st * 0.10;
      addBox(sx, ty, -0.174, sx + 0.092, ty + 0.032, 0.04, walnutDoorMat);
    }
  }
  // Entry concrete threshold landing slab (softly rounded front corners!) + +X cheek wall
  addOrganicSlab(
    makeRoundedRectPts(0.320, -0.882, 1.28, 1.22, [0.04, 0.04, 0.16, 0.16], 8),
    0.166,
    0.30,
    concreteMat,
    { bevelSize: 0.014, bevelThick: 0.014 }
  );
  addBox(1.204, 0.304, -0.880, 1.28, 1.556, 0.880, darkConcreteMat);
  // Soft warm alabaster recessed entry foyer walls & ceiling (with REAL walk-through open doorway frame to studio!)
  addBox(0.326, 0.304, -0.878, 1.196, 1.394, -0.72, interiorWallMat, false, true);
  addWallWithOpenDoorFrameX(0.326, 0.304, -0.716, 0.376, 1.394, 0.88, interiorWallMat, -0.18, 0.42, 0.84, {
    dirX: -1,
    floorY: 0.375,
  });
  addBox(1.124, 0.304, -0.716, 1.196, 1.394, 0.88, interiorWallMat, false, true);
  addBox(0.340, 1.400, -0.82, 1.196, 1.472, 0.790, interiorWallMat, false, false);
  // Sleek cantilevered interior timber staircase treads visible inside central foyer core!
  for (let st = 0; st < 6; st++) {
    const ty = 0.46 + st * 0.18;
    const tz = -0.68 + st * 0.14;
    addBox(0.45, ty, tz, 0.86, ty + 0.036, tz + 0.11, walnutDoorMat);
  }
  // GRAND ARCHITECTURAL SLATTED-WALNUT PIVOT MAIN ENTRY DOOR + FULL-HEIGHT GLAZED SIDELIGHT!
  {
    const doorZ = 0.84;
    addBox(0.38, 0.304, doorZ - 0.045, 0.43, 1.386, doorZ + 0.045, steelMat);
    addBox(1.07, 0.304, doorZ - 0.045, 1.12, 1.386, doorZ + 0.045, steelMat);
    addBox(0.38, 1.392, doorZ - 0.045, 1.12, 1.442, doorZ + 0.045, steelMat);
    addBox(0.84, 0.326, doorZ - 0.036, 0.88, 1.386, doorZ + 0.036, steelMat);
    addBox(0.434, 0.304, doorZ - 0.04, 1.066, 0.322, doorZ + 0.04, steelMat);
    addBox(0.435, 0.326, doorZ - 0.022, 0.835, 1.384, doorZ + 0.016, walnutDoorMat);
    for (let sl = 0; sl < 5; sl++) {
      const slX = 0.47 + sl * 0.072;
      addBox(slX, 0.332, doorZ + 0.019, slX + 0.052, 1.378, doorZ + 0.031, walnutDoorMat);
    }
    addBox(0.765, 0.56, doorZ + 0.048, 0.785, 1.12, doorZ + 0.066, brassHardwareMat, false, false);
    addBox(0.769, 0.62, doorZ + 0.033, 0.781, 0.642, doorZ + 0.046, brassHardwareMat, false, false);
    addBox(0.769, 1.04, doorZ + 0.033, 0.781, 1.062, doorZ + 0.046, brassHardwareMat, false, false);
    const sideGlass = addBox(0.884, 0.326, doorZ - 0.005, 1.066, 1.384, doorZ + 0.005, glassMat, false, false);
    sideGlass.renderOrder = 3;
    const entryLamp = new THREE.Mesh(track(new THREE.CylinderGeometry(0.045, 0.045, 0.02, 10)), downlightMat);
    entryLamp.position.set(0.74, 1.39, 0.98);
    group.add(entryLamp);
    addBox(1.13, 0.966, 0.86, 1.175, 1.12, 0.91, steelMat);
    addBox(1.135, 0.94, 0.865, 1.17, 0.962, 0.905, downlightMat, false, false);
  }

  // Single sculpted pill-rounded floating concrete entry step leading into the scattered limestone stepping stones!
  group.updateMatrixWorld(true);
  const stepPositions: Array<{ sx: number; sy: number; sz: number; sw: number }> = [];
  {
    const sx = 0.72;
    const sz = 1.38;
    const sw = 0.98;
    const wp = new THREE.Vector3(sx, 0, sz).applyMatrix4(group.matrixWorld);
    const groundLocalY = getTerrainHeight(wp.x, wp.z) - baseY;
    const sy = Math.max(groundLocalY + 0.085, 0.16);
    stepPositions.push({ sx, sy, sz, sw });
    addOrganicSlab(
      makeRoundedRectPts(sx - sw * 0.5, sz - 0.135, sx + sw * 0.5, sz + 0.135, [0.12, 0.12, 0.12, 0.12], 8),
      sy - 0.075,
      sy,
      concreteMat,
      { bevelSize: 0.014, bevelThick: 0.014 }
    );
    addOrganicSlab(
      makeRoundedRectPts(sx - sw * 0.42, sz - 0.09, sx + sw * 0.42, sz + 0.06, [0.06, 0.06, 0.06, 0.06], 6),
      sy - 0.22,
      sy - 0.079,
      darkConcreteMat,
      { bevelSize: 0.008, bevelThick: 0.008 }
    );
    addBox(sx - sw * 0.34, sy - 0.092, sz + 0.065, sx + sw * 0.34, sy - 0.079, sz + 0.090, downlightMat, false, false);
  }

  // A repaint point for the async build: one ~78 ms task before (measured 2026-12-04).
  yield;

  // =========================================================================
  // 5. SWEEPING CURVED RIGHT-WING SKY TERRACE + CALATRAVA SCULPTURAL CONCRETE ARCH-PIER!
  // =========================================================================
  // Sculptural parabolic twin-ribbed concrete arch-pier curving organically out of the stream bank into the soffit!
  {
    const pierShape = new THREE.Shape();
    // Side-elevation curve in (u = outward along cantilever, v = vertical height)
    pierShape.moveTo(0.0, -0.78);
    pierShape.lineTo(0.56, -0.78);
    // Sweeping parabolic front-haunch rising organically to cradle the overhanging terrace soffit
    pierShape.bezierCurveTo(0.72, 0.10, 0.98, 1.08, 1.38, 1.55);
    pierShape.lineTo(1.38, 1.62);
    pierShape.lineTo(0.24, 1.62);
    // Concave interior architectural arch curve sweeping gracefully down to the hillside footing
    pierShape.bezierCurveTo(0.28, 0.96, 0.12, 0.12, 0.0, -0.78);
    pierShape.closePath();

    // Sculpted organic elliptical architectural light-well void piercing the concrete pier web!
    const voidHole = new THREE.Path();
    const vCx = 0.54;
    const vCy = 0.62;
    for (let i = 0; i <= 20; i++) {
      const a = -(i / 20) * Math.PI * 2;
      const vx = vCx + Math.cos(a) * 0.14 + Math.sin(a) * 0.06;
      const vy = vCy + Math.sin(a) * 0.44;
      if (i === 0) voidHole.moveTo(vx, vy);
      else voidHole.lineTo(vx, vy);
    }
    voidHole.closePath();
    pierShape.holes.push(voidHole);

    const pierGeo = track(
      new THREE.ExtrudeGeometry(pierShape, {
        depth: 0.44,
        curveSegments: 24,
        bevelEnabled: true,
        bevelSize: 0.026,
        bevelThickness: 0.026,
        bevelSegments: 3,
      })
    );
    pierGeo.translate(0, 0, -0.22);
    applyWorldMeterUVs(pierGeo, 0.68);
    const pierMesh = new THREE.Mesh(pierGeo, darkConcreteMat);
    pierMesh.position.set(1.04, 0.0, 1.50);
    pierMesh.rotation.y = -0.34;
    pierMesh.castShadow = true;
    pierMesh.receiveShadow = true;
    group.add(pierMesh);
  }

  // Sweeping curved & beveled Right-Wing sky terrace floor slab cantilevering gracefully over the garden brook!
  addOrganicSlab(
    makeRoundedRectPts(0.96, -0.22, 2.58, 2.74, [0.06, 0.18, 0.64, 0.42], 12),
    1.56,
    1.74,
    concreteMat,
    { bevelSize: 0.022, bevelThick: 0.022 }
  );
  // Right-Wing left structural wall & interior lining cut cleanly for a TRUE 3D walk-through passageway to the central hall!
  addWallWithOpenDoorFrameX(0.96, 1.744, -0.18, 1.18, 2.634, 2.02, concreteMat, 0.42, 0.50, 0.752, {
    dirX: 1,
    floorY: 1.744,
    skipFrame: true,
  });
  addBox(1.184, 1.744, -0.22, 2.50, 2.634, -0.04, darkConcreteMat);
  // Clean open minimalist warm-oak Right-Wing lounge interior + oak pass-through threshold into central stair hall!
  addBox(0.962, 1.746, 0.146, 1.180, 1.772, 0.694, interiorWoodMat, false, true);
  addBox(1.186, 1.744, -0.034, 2.390, 1.772, 1.970, interiorWoodMat, false, true);
  addWallWithOpenDoorFrameX(1.186, 1.776, 0.084, 1.26, 2.576, 1.964, interiorWallMat, 0.42, 0.50, 0.72, {
    dirX: 1,
    frameX0: 0.962,
    frameX1: 1.264,
  });
  addBox(1.186, 1.776, -0.034, 2.390, 2.576, 0.080, interiorWallMat, false, true);
  addBox(1.186, 2.580, -0.034, 2.390, 2.628, 1.970, interiorWallMat, false, false);
  // Luxury charcoal-felt-backed vertical acoustic walnut slat wall + shadow-gap baseboards (pure empty room!)
  addAcousticSlatsZ(1.36, 2.34, 1.808, 2.566, 0.085, 18);
  // Recessed dark-anodized architectural shadow-gap skirting baseboards (split cleanly around open stairwell portal [0.17..0.67]!)
  addBox(1.264, 1.775, 0.084, 2.386, 1.803, 0.094, steelMat, false, true);
  addBox(1.264, 1.775, 0.70, 1.274, 1.803, 1.958, steelMat, false, true);
  for (const [lx, lz] of [[1.62, 1.05], [2.14, 1.05]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.050, 0.050, 0.018, 10)), downlightMat);
    dl.position.set(lx, 2.570, lz);
    group.add(dl);
  }
  // Operable multi-track sliding glass balcony doors on front (+Z) & river-side (+X) + flush corner mullion sealing light-leak!
  addSlidingCurtainWallZ(1.186, 2.390, 1.742, 2.636, 2.02, 2, { mullionW: 0.028, doorBay: 0, doorSlide: 0.14 });
  addSlidingCurtainWallX(-0.034, 1.970, 1.742, 2.636, 2.44, 2, { mullionW: 0.028 });
  addBox(2.392, 1.742, 1.972, 2.464, 2.636, 2.044, steelMat);
  // Continuous curved smoked-glass balcony balustrade following the sweeping Right-Wing cantilevered prow!
  {
    const rwPts: Pt2[] = [[1.04, 2.06]];
    for (let i = 0; i <= 8; i++) {
      const a = Math.PI - (Math.PI * 0.5) * (i / 8);
      rwPts.push([1.42 + Math.cos(a) * 0.38, 2.30 + Math.sin(a) * 0.38]);
    }
    rwPts.push([1.74, 2.68]);
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * 0.5 - (Math.PI * 0.5) * (i / 10);
      rwPts.push([1.92 + Math.cos(a) * 0.58, 2.10 + Math.sin(a) * 0.58]);
    }
    rwPts.push([2.50, 2.02]);
    addCurvedGlassBalustrade(rwPts, 1.742, 0.34, 7);
  }
  // Sweeping curved dark-anodized shadow fascia + one-piece curved beveled Right-Wing green-roof parapet!
  addOrganicSlab(
    makeRoundedRectPts(0.94, -0.26, 2.66, 2.56, [0.06, 0.20, 0.66, 0.42], 12),
    2.64,
    2.748,
    steelMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  addOrganicGreenRoof(0.96, -0.24, 2.60, 2.46, [0.06, 0.18, 0.62, 0.38], 2.752, 2.98, 0.14, 1.1);

  // =========================================================================
  // 6. SCULPTURAL ELLIPTICAL-ROUNDED PENTHOUSE PAVILION + CURVED BRISE-SOLEIL + CLOUD GREEN ROOF
  // =========================================================================
  // Smoothly curved dark anodized plinth base bearing 100% squarely on Level-2 + curved concrete core!
  addOrganicSlab(
    makeRoundedRectPts(-0.08, -1.96, 1.64, -0.36, [0.34, 0.44, 0.18, 0.34], 10),
    2.842,
    2.865,
    steelMat,
    { bevelSize: 0.006, bevelThick: 0.006 }
  );
  // Exterior structural rear & left dark steel walls (rear-right curved flush with concrete drum core below!)
  addBox(-0.05, 2.869, -1.96, 1.236, 3.436, -1.880, steelMat);
  addBox(-0.05, 2.869, -1.876, 0.680, 3.436, -1.562, steelMat);
  addOrganicSlab(
    makeRoundedRectPts(1.240, -1.96, 1.62, -1.562, [0.02, 0.36, 0.02, 0.02], 10),
    2.869,
    3.436,
    steelMat,
    { bevelSize: 0.006, bevelThick: 0.006 }
  );
  addBox(-0.05, 2.869, -1.556, 0.340, 3.436, -0.40, steelMat);
  // Rhythmic curved oiled-walnut vertical brise-soleil louvers wrapping the west flank of the penthouse!
  {
    const pentLouverPts: Pt2[] = [
      [-0.08, -1.78],
      [-0.10, -1.16],
      [-0.08, -0.44],
    ];
    addCurvedTimberLouvers(pentLouverPts, 2.872, 3.432, 11, 0.022, 0.056);
  }
  // Real 3D illuminated penthouse stair-core landing visible through the open rear doorway frame!
  addBox(0.684, 2.872, -1.874, 1.236, 2.898, -1.556, interiorWoodMat, false, true);
  addBox(0.684, 2.902, -1.874, 1.236, 3.376, -1.810, interiorWallMat, false, true);
  addBox(0.684, 2.902, -1.806, 0.740, 3.376, -1.556, interiorWallMat, false, true);
  addBox(1.180, 2.902, -1.806, 1.236, 3.376, -1.556, interiorWallMat, false, true);
  addBox(0.684, 3.380, -1.874, 1.236, 3.428, -1.556, interiorWallMat, false, false);
  {
    const pentStairLamp = new THREE.Mesh(track(new THREE.CylinderGeometry(0.036, 0.036, 0.014, 10)), downlightMat);
    pentStairLamp.position.set(0.96, 3.370, -1.70);
    group.add(pentStairLamp);
  }
  // Warm oak penthouse floor strictly inside curtain walls & above plinth (ZERO coplanar overlap!)
  addBox(0.346, 2.872, -1.552, 1.530, 2.898, -0.490, interiorWoodMat, false, true);
  // Interior soft alabaster plaster walls & ceiling with TRUE walk-through open doorway frame to stair landing!
  addWallWithOpenDoorFrameZ(0.346, 2.902, -1.552, 1.530, 3.376, -1.44, interiorWallMat, 0.96, 0.38, 0.42, {
    dirZ: 1,
  });
  addBox(0.346, 2.902, -1.436, 0.430, 3.376, -0.490, interiorWallMat, false, true);
  addBox(0.346, 3.380, -1.552, 1.530, 3.428, -0.490, interiorWallMat, false, false);
  // Penthouse acoustic felt-backed walnut slat wall + shadow-gap baseboards + flush front-east corner mullion!
  addAcousticSlatsX(-1.32, -0.64, 2.926, 3.368, 0.434, 12);
  addBox(0.434, 2.901, -1.432, 0.444, 2.924, -0.496, steelMat, false, true);
  addBox(0.446, 2.901, -1.436, 0.74, 2.924, -1.426, steelMat, false, true);
  addBox(1.18, 2.901, -1.436, 1.524, 2.924, -1.426, steelMat, false, true);
  // Operable sliding glass terrace doors — flush anodized corner post at (1.58, -0.44)
  addSlidingCurtainWallZ(0.346, 1.530, 2.869, 3.436, -0.44, 3, { mullionW: 0.032, doorBay: 1, doorSlide: -0.14 });
  addSlidingCurtainWallX(-1.552, -0.490, 2.869, 3.436, 1.58, 2, { mullionW: 0.032 });
  addBox(1.548, 2.869, -0.472, 1.604, 3.436, -0.416, steelMat);
  // Sweeping elliptical-rounded sculptural green-roof cloud canopy crowning the penthouse!
  addOrganicGreenRoof(-0.32, -2.18, 1.90, -0.14, [0.58, 0.58, 0.58, 0.58], 3.442, 3.72, 0.15, 1.25);

  const { houseRaven, livingLight, rightWingLight, foyerLight } = yield* buildModernLandscape({
    scene, group, textures, track, greenBeds, pointInPoly2D, stepPositions, waterExcl,
  });

  let nightAmt = 0;

  return {
    group,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      interiorWoodMat.emissiveIntensity = 0.36 + nightE * 0.44;
      interiorWallMat.emissiveIntensity = 0.44 + nightE * 0.44;
      lowerInteriorMat.emissiveIntensity = 0.12 + nightE * 0.38;
      downlight.setNight(nightE);
      livingLight(nightE);
      rightWingLight(nightE);
      foyerLight(nightE);
    },
    update: (time: number, dt: number) => {
      const breathe = 1.0 + Math.sin(time * 1.6) * 0.012;
      livingLight(nightAmt, breathe);
      rightWingLight(nightAmt, breathe);
      houseRaven.update(time, dt);
    },
  };
}

if (import.meta.hot) {
  const hot = import.meta.hot;
  import.meta.hot.accept((next) => {
    void import('../dev/hotSection').then((s) => s.updateSection('modernBuilding', next, true, (why) => hot.invalidate(why)));
  });
}
