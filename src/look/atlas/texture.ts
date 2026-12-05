// Canvas-painted textures (src/scene/textures.ts). Each entry is a generator and the look values it
// paints with; an effect changes the values, or wraps the generator (it gets the default as `base`
// and can repaint its bytes). The generators run in the texture worker, which imports this area
// itself: only the effect names cross postMessage, never a function. Colours are sRGB bytes.
import { area } from '../layer';
import {
  drawBeamWood,
  drawBladeDetail,
  drawCliffRock,
  drawFernFrond,
  drawFlowerPetals,
  drawFoliageAtlas,
  drawLeafCluster,
  drawLimestoneBlock,
  drawMushrooms,
  drawOakPlanks,
  drawPineBough,
  drawPlateGlaze,
  drawRubbleStone,
  drawSlateShingles,
  drawSmokePuff,
  drawSoilSection,
  drawSpruceWhorl,
  drawTerrainDetail,
  type TextureMaps,
} from '../../scene/textures';

export type RGB = [number, number, number];

export interface ProceduralTexture<P> {
  /** Pure (no scene objects): it runs in a worker. An override gets the default as `base`. */
  generator: (params: P, base?: (params: P) => TextureMaps) => TextureMaps;
  /** The look values the generator paints with. */
  params: P;
}

/** A texture whose look is all in its generator: wrap the generator to change it. */
type Fixed = Record<string, never>;

export const paintedTextures = area<ProceduralTexture<Fixed>>()({
  'texture.plateGlaze': { generator: drawPlateGlaze, params: {} }, // the stoneware plate's glaze
  'texture.slateShingle': { generator: drawSlateShingles, params: {} }, // slate shingles with moss tufts (+ bump)
  'texture.oakPlank': { generator: drawOakPlanks, params: {} }, // weathered oak planks, algae patina (+ bump)
  'texture.beamWood': { generator: drawBeamWood, params: {} }, // seamless beam grain along U (+ bump)
  'texture.limestoneBlock': { generator: drawLimestoneBlock, params: {} }, // dressed limestone blocks (+ bump)
  'texture.soilSection': { generator: drawSoilSection, params: {} }, // soil and roots in cross-section (+ bump)
  'texture.terrainDetail': { generator: drawTerrainDetail, params: {} }, // pebbles, soil grain, turf crevices
  'texture.cliffRock': { generator: drawCliffRock, params: {} }, // stratified cliff rock (+ bump)
  'texture.pineBough': { generator: drawPineBough, params: {} }, // feathery pine bough
  'texture.spruceWhorl': { generator: drawSpruceWhorl, params: {} }, // spruce whorl from above, 1024 px
  'texture.flowerPetal': { generator: drawFlowerPetals, params: {} }, // petal, pollen disc, floret atlas
  'texture.mushroom': { generator: drawMushrooms, params: {} }, // toadstool cap, gills, stalk atlas
  'texture.smokePuff': { generator: drawSmokePuff, params: {} }, // soft smoke sprite
});

/** Rubble masonry. `seed` and `rows` are the pattern; the rest is its look. */
export interface RubbleStoneLook {
  seed: number;
  rows: number;
  /** Mean stone brightness (0-255) and how far each stone drifts warm. */
  brightness: number;
  warmShift: number;
  /** Mortar brightness (0-255). */
  mortarLuma: number;
}

export const rubbleTextures = area<ProceduralTexture<RubbleStoneLook>>()({
  // Cottage and chimney fieldstone, 20 courses.
  'texture.fieldstone': { generator: drawRubbleStone, params: { seed: 4242, rows: 20, brightness: 168, warmShift: 12, mortarLuma: 74 } },
  // Castle and bridge stone, 18 courses, darker and cooler.
  'texture.castleStone': { generator: drawRubbleStone, params: { seed: 7171, rows: 18, brightness: 154, warmShift: 7, mortarLuma: 72 } },
});

/** The broadleaf canopy's leaf spray (tree canopies, hedges, wall creepers). */
export interface LeafClusterLook {
  /** Leaf colour deep in the cluster (tone 0) and on sunlit top leaves (tone 1); each leaf lies between. */
  shade: RGB;
  sun: RGB;
  /** Translucent sheen on the upper leaves. */
  sheen: RGB;
}

export const leafClusterTexture = area<ProceduralTexture<LeafClusterLook>>()({
  'texture.leafCluster': { generator: drawLeafCluster, params: { shade: [38, 56, 20], sun: [154, 190, 78], sheen: [235, 245, 165] } },
});

/** The lady-fern frond. */
export interface FernFrondLook {
  /** The rachis, base to tip. */
  stem: [RGB, RGB, RGB];
  /** Pinna colour at the old base (0) and the fresh tip (1). */
  old: RGB;
  fresh: RGB;
}

export const fernFrondTexture = area<ProceduralTexture<FernFrondLook>>()({
  'texture.fernFrond': {
    generator: drawFernFrond,
    params: { stem: [[54, 62, 26], [96, 132, 42], [158, 198, 64]], old: [68, 112, 32], fresh: [142, 190, 56] },
  },
});

/** Grass, sedge and stem blades (left half) and cattail fluff (right half); instance colours tint it. */
export interface BladeDetailLook {
  /** Blade across its width: edge, near the rib, the rib. */
  blade: [RGB, RGB, RGB];
}

export const bladeDetailTexture = area<ProceduralTexture<BladeDetailLook>>()({
  'texture.bladeDetail': { generator: drawBladeDetail, params: { blade: [[196, 206, 184], [228, 236, 214], [252, 255, 236]] } },
});

/** Single leaves for the 3D shrubs, hostas and ferns; vertex colours tint it. */
export interface FoliageAtlasLook {
  /** Serrated single leaf, base to tip (4 stops). */
  leaf: [RGB, RGB, RGB, RGB];
  /** Hosta leaf, base to tip (4 stops). */
  hosta: [RGB, RGB, RGB, RGB];
  /** Fern pinnule, inner to outer. */
  pinna: [RGB, RGB];
  /** Woody twig bark. */
  twig: RGB;
}

export const foliageAtlasTexture = area<ProceduralTexture<FoliageAtlasLook>>()({
  'texture.foliageAtlas': {
    generator: drawFoliageAtlas,
    params: {
      leaf: [[138, 162, 108], [184, 206, 146], [214, 232, 166], [232, 244, 178]],
      hosta: [[88, 122, 68], [126, 164, 92], [154, 188, 108], [174, 204, 122]],
      pinna: [[112, 146, 64], [196, 224, 112]],
      twig: [142, 114, 88],
    },
  },
});

export type TextureId =
  | keyof typeof paintedTextures
  | keyof typeof rubbleTextures
  | keyof typeof leafClusterTexture
  | keyof typeof fernFrondTexture
  | keyof typeof bladeDetailTexture
  | keyof typeof foliageAtlasTexture;
