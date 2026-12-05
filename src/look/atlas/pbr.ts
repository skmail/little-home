// Forged PBR texture sets (albedo, normal, roughness/AO/height). The generators run in the texture
// worker, which imports this area itself: only the id crosses postMessage, never a function.
import { area } from '../layer';
import {
  forgeAgedWood,
  forgeMossyRoof,
  forgeNaturalStone,
  forgeStoneFlagstone,
  forgeStoneWall,
  forgeTimberBeam,
  type RawPBRMaterialData,
} from '../../scene/pbrMaterialForge';

export interface PbrTexture<P> {
  /** Pure (no DOM, no scene objects): it runs in a worker. An override gets the default as `base`. */
  generator: (size: number, params: P, base?: (size: number, params: P) => RawPBRMaterialData) => RawPBRMaterialData;
  size: number;
  /** The look values the generator forges with. */
  params: P;
}

/** A set whose look is all in its generator: wrap the generator to change it. */
type Fixed = Record<string, never>;

export const pbr = area<PbrTexture<Fixed>>()({
  'pbr.stoneWall': { generator: forgeStoneWall, size: 512, params: {} }, // fieldstone rubble walls, mossy joints
  'pbr.stoneFlagstone': { generator: forgeStoneFlagstone, size: 512, params: {} }, // cracked limestone slabs, earth seams
  'pbr.naturalStone': { generator: forgeNaturalStone, size: 512, params: {} }, // weathered rock: boulders, banks
  'pbr.agedWood': { generator: forgeAgedWood, size: 512, params: {} }, // dark oak planks, damp moss streaks
  'pbr.timberBeam': { generator: forgeTimberBeam, size: 512, params: {} }, // rough-hewn timber beams
});

type RGB = [number, number, number];

/** The mossy roof set. Linear RGB, before the set's albedo gain (1.42). */
export interface MossyRoofLook {
  /**
   * The moss that covers most of the roof, and the green of the classic roofs: its colour in the
   * hollows, what the sunlit crests add (times crest height 0..1) and what the fuzzy tips add.
   */
  moss: { hollow: RGB; crest: RGB; tip: RGB };
}

export const mossyRoofPbr = area<PbrTexture<MossyRoofLook>>()({
  // Thatch and shingle under moss: the classic roofs (house.roof, cottage.roof). The terrain turf
  // takes only its normal and pack maps.
  'pbr.mossyRoof': {
    generator: forgeMossyRoof,
    size: 512,
    params: { moss: { hollow: [0.045, 0.092, 0.018], crest: [0.23, 0.3, 0.05], tip: [0.04, 0.05, 0.012] } },
  },
});

export type PbrId = keyof typeof pbr | keyof typeof mossyRoofPbr;
