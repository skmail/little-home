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

const paintedTextures = area<ProceduralTexture<Fixed>>()({
  'texture.flowerPetal': { generator: drawFlowerPetals, params: {} }, // petal, pollen disc, floret atlas
  'texture.mushroom': { generator: drawMushrooms, params: {} }, // toadstool cap, gills, stalk atlas
});

// Below, a `tint` or `silver` of a wood multiplies the wood's grey tone per channel (1 = no change);
// an offset row (`tint` of a stone, `core`, `needle`) adds to the grey tone per channel. A `warm`,
// `silver` or `fresh` row is what one unit of that noise adds (signed).

/** The stoneware plate's glaze. */
export interface PlateGlazeLook {
  /** The clean glaze, and what full wear adds to it (signed). */
  glaze: RGB;
  worn: RGB;
}

/** Slate shingles with moss tufts. */
export interface SlateShingleLook {
  /** Offset on the slate's grey tone, and what each shingle's warm drift adds. */
  tint: RGB;
  warm: RGB;
  /** The moss over the courses (its darkest). */
  moss: RGB;
}

/** Weathered oak planks with an algae patina. */
export interface OakPlankLook {
  /** Wood tint, and what the silvering adds to it (times 0..0.26). */
  tint: RGB;
  silver: RGB;
  /** The algae in the board seams (its darkest). */
  algae: RGB;
}

/** Seamless beam grain along U. */
export interface BeamWoodLook {
  /** Wood tint, and what the silvering adds to it (times 0..0.24). */
  tint: RGB;
  silver: RGB;
}

/** Dressed limestone blocks. */
export interface LimestoneBlockLook {
  /** Offset on the stone's grey tone, and what the warm drift adds. */
  tint: RGB;
  warm: RGB;
  /** The algae specks in the pores. */
  algae: RGB;
}

/** Soil and roots in cross-section. */
export interface SoilSectionLook {
  /** The soil, the pale pebbles and the moss along the top (each its darkest). */
  soil: RGB;
  pebble: RGB;
  moss: RGB;
}

/** Terrain micro-detail (it multiplies the ground colour). */
export interface TerrainDetailLook {
  /** Offset on the detail's grey tone. */
  tint: RGB;
}

/** Stratified cliff rock. */
export interface CliffRockLook {
  /** Offset on the rock's grey tone. */
  tint: RGB;
  /** The lichen flecks. */
  lichen: RGB;
}

/** The pine bough sprite. */
export interface PineBoughLook {
  /** Offsets on the grey tone: the dark core needles and the bough needles. */
  core: RGB;
  needle: RGB;
}

/** The spruce whorl from above. */
export interface SpruceWhorlLook {
  /** Offsets on the grey tone: the shaded underlay needles and the sunlit needles. */
  underlay: RGB;
  needle: RGB;
  /** What fresh growth at the bough tips adds to the needles. */
  fresh: RGB;
  /** The woody twig core. */
  twig: RGB;
}

/** The soft smoke sprite (its alpha is the puff). */
export interface SmokePuffLook {
  smoke: RGB;
}

const lookTextures = {
  ...area<ProceduralTexture<PlateGlazeLook>>()({
    'texture.plateGlaze': { generator: drawPlateGlaze, params: { glaze: [236, 236, 237], worn: [-102, -108, -116] } },
  }),
  ...area<ProceduralTexture<SlateShingleLook>>()({
    // Slate shingles with moss tufts (+ bump).
    'texture.slateShingle': { generator: drawSlateShingles, params: { tint: [8, 6, -8], warm: [1, 0.6, 0], moss: [88, 98, 26] } },
  }),
  ...area<ProceduralTexture<OakPlankLook>>()({
    // Weathered oak planks, algae patina (+ bump).
    'texture.oakPlank': { generator: drawOakPlanks, params: { tint: [1.06, 0.9, 0.7], silver: [-0.1, -0.02, 0.12], algae: [78, 92, 46] } },
  }),
  ...area<ProceduralTexture<BeamWoodLook>>()({
    // Seamless beam grain along U (+ bump).
    'texture.beamWood': { generator: drawBeamWood, params: { tint: [1.06, 0.91, 0.72], silver: [-0.09, -0.02, 0.11] } },
  }),
  ...area<ProceduralTexture<LimestoneBlockLook>>()({
    // Dressed limestone blocks (+ bump).
    'texture.limestoneBlock': { generator: drawLimestoneBlock, params: { tint: [4, 2, -6], warm: [1, 0.5, -0.6], algae: [76, 96, 42] } },
  }),
  ...area<ProceduralTexture<SoilSectionLook>>()({
    // Soil and roots in cross-section (+ bump).
    'texture.soilSection': { generator: drawSoilSection, params: { soil: [74, 62, 42], pebble: [128, 122, 104], moss: [52, 72, 18] } },
  }),
  ...area<ProceduralTexture<TerrainDetailLook>>()({
    // Pebbles, soil grain, turf crevices.
    'texture.terrainDetail': { generator: drawTerrainDetail, params: { tint: [0, 3, -6] } },
  }),
  ...area<ProceduralTexture<CliffRockLook>>()({
    // Stratified cliff rock (+ bump).
    'texture.cliffRock': { generator: drawCliffRock, params: { tint: [8, 4, -6], lichen: [128, 136, 98] } },
  }),
  ...area<ProceduralTexture<PineBoughLook>>()({
    'texture.pineBough': { generator: drawPineBough, params: { core: [-8, 10, -12], needle: [-10, 12, -16] } },
  }),
  ...area<ProceduralTexture<SpruceWhorlLook>>()({
    // Spruce whorl from above, 1024 px.
    'texture.spruceWhorl': {
      generator: drawSpruceWhorl,
      params: { underlay: [-8, 6, -12], needle: [-10, 14, -18], fresh: [24, 18, -38], twig: [64, 46, 30] },
    },
  }),
  ...area<ProceduralTexture<SmokePuffLook>>()({
    'texture.smokePuff': { generator: drawSmokePuff, params: { smoke: [242, 243, 242] } },
  }),
};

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

const rubbleTextures = area<ProceduralTexture<RubbleStoneLook>>()({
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

const leafClusterTexture = area<ProceduralTexture<LeafClusterLook>>()({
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

const fernFrondTexture = area<ProceduralTexture<FernFrondLook>>()({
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

const bladeDetailTexture = area<ProceduralTexture<BladeDetailLook>>()({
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

const foliageAtlasTexture = area<ProceduralTexture<FoliageAtlasLook>>()({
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

/** Every canvas texture entry (the atlas type). */
export type TextureAtlas = typeof paintedTextures &
  typeof lookTextures &
  typeof rubbleTextures &
  typeof leafClusterTexture &
  typeof fernFrondTexture &
  typeof bladeDetailTexture &
  typeof foliageAtlasTexture;

export type TextureId = keyof TextureAtlas;
