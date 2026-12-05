// Forged PBR texture sets (albedo, normal, roughness/AO/height). The generators run in the texture
// worker, which imports this area itself: only the id crosses postMessage, never a function.
import { area } from '../layer';
import {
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

type RGB = [number, number, number];

// Every colour below is linear RGB, before the set's albedo gain. A `tint` multiplies the set's
// grey tone per channel; a `warm` or `dust` row is what one unit of that noise adds to
// the tint (signed).

/** Fieldstone rubble walls with mossy joints (albedo gain 1.44). */
export interface StoneWallLook {
  /** Stone tint, and what each stone's warm drift adds to it. */
  stone: RGB;
  warm: RGB;
  /** The crusty lichen flecks on the stones' shoulders. */
  lichen: RGB;
  /** The mortar, and the moss in the joints. */
  mortar: RGB;
  moss: RGB;
}

/** Cracked limestone slabs with earth seams (albedo gain 1.40). */
export interface StoneFlagstoneLook {
  /** Slab tint, and what each slab's warm drift adds to it. */
  stone: RGB;
  warm: RGB;
  /** The earth in the joints, and the moss in it. */
  mortar: RGB;
  moss: RGB;
}

/** Weathered rock: boulders, banks (albedo gain 1.42). */
export interface NaturalStoneLook {
  /** Rock tint, and what the warm drift adds to it. */
  stone: RGB;
  warm: RGB;
  /** Quartz flecks, lichen patches and the dark of the cracks. */
  quartz: RGB;
  lichen: RGB;
  crack: RGB;
}

/** Rough-hewn timber beams (albedo gain 1.26). */
export interface TimberBeamLook {
  /** Wood tint, and what the weather dust adds to it (times 0..1). */
  tint: RGB;
  dust: RGB;
}

const stoneWallPbr = area<PbrTexture<StoneWallLook>>()({
  // Fieldstone rubble walls, mossy joints.
  'pbr.stoneWall': {
    generator: forgeStoneWall,
    size: 512,
    params: { stone: [1.02, 1.0, 0.94], warm: [1, 0.45, -0.72], lichen: [0.54, 0.55, 0.46], mortar: [0.135, 0.128, 0.112], moss: [0.075, 0.125, 0.038] },
  },
});

const flagstonePbr = area<PbrTexture<StoneFlagstoneLook>>()({
  // Cracked limestone slabs, earth seams.
  'pbr.stoneFlagstone': {
    generator: forgeStoneFlagstone,
    size: 512,
    params: { stone: [1.02, 1.0, 0.93], warm: [1, 0.45, -0.72], mortar: [0.14, 0.132, 0.112], moss: [0.08, 0.135, 0.04] },
  },
});

const naturalStonePbr = area<PbrTexture<NaturalStoneLook>>()({
  // Weathered rock: boulders, banks.
  'pbr.naturalStone': {
    generator: forgeNaturalStone,
    size: 512,
    params: { stone: [1.02, 1.0, 0.95], warm: [1, 0.48, -0.62], quartz: [0.22, 0.22, 0.21], lichen: [0.42, 0.44, 0.37], crack: [0.08, 0.078, 0.068] },
  },
});

const timberBeamPbr = area<PbrTexture<TimberBeamLook>>()({
  // Rough-hewn timber beams.
  'pbr.timberBeam': { generator: forgeTimberBeam, size: 512, params: { tint: [1.22, 0.98, 0.74], dust: [-0.1, -0.04, 0.08] } },
});

/** The mossy roof set (albedo gain 1.42). */
export interface MossyRoofLook {
  /** The thatch strands under the moss (tint), and the scattered dry twigs. */
  straw: RGB;
  twig: RGB;
  /**
   * The moss that covers most of the roof, and the green of the classic roofs: its colour in the
   * hollows, what the sunlit crests add (times crest height 0..1) and what the fuzzy tips add.
   */
  moss: { hollow: RGB; crest: RGB; tip: RGB };
}

const mossyRoofPbr = area<PbrTexture<MossyRoofLook>>()({
  // Thatch and shingle under moss: the classic roofs (house.roof, cottage.roof). The terrain turf
  // takes only its normal and pack maps.
  'pbr.mossyRoof': {
    generator: forgeMossyRoof,
    size: 512,
    params: {
      straw: [1.18, 0.96, 0.58],
      twig: [0.32, 0.23, 0.11],
      moss: { hollow: [0.045, 0.092, 0.018], crest: [0.23, 0.3, 0.05], tip: [0.04, 0.05, 0.012] },
    },
  },
});

/** Every forged set in one record: the atlas type and the dev watcher read it. */
export const pbrSets = { ...stoneWallPbr, ...flagstonePbr, ...naturalStonePbr, ...timberBeamPbr, ...mossyRoofPbr };

export type PbrId = keyof typeof pbrSets;
