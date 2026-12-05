// The look of each kind of plant that sways in the wind (src/scene/wind.ts): one entry per kind.
// The motion (sway, flutter, how the walker parts it) stays with the call in vegetation.ts.
// A kind whose plants each get their own colour also holds that palette (src/scene/plantColors.ts).
import { area } from '../layer';
import type { DeepPartial } from '../layer';

export interface FoliageLook {
  /** Material colour (sRGB hex), multiplied with the map and the per-plant vertex colours. */
  color: number;
  /** Sunlight through the leaf (glsl.foliage.translucency): 0 on bark and stems, about 0.2-0.28 on leaves. */
  translucency: number;
  /**
   * A colour for this kind, read only by an effect's glsl.foliage.color, where it is `uFoliageTint`
   * (vec4: linear rgb, a = amount). Default: white, amount 0. With the slot empty, nothing reads it.
   */
  tint?: { color: number; amount: number };
}

/**
 * The colours of the single plants of a kind (the instance colours, multiplied with the map).
 * HSL, 0-1. A `Range` is [base, spread]: a plant gets base + r × spread, r its own random 0-1.
 * A `jitter` is centred: ± half of it. Shading (height, sun side, tier) stays in the code.
 */
export interface Palette<P> {
  palette: P;
  /**
   * A share of the plants (0-1; per plant, not per leaf) takes these palette values in place of
   * the ones above. The pick is a hash of the plant's number, so the layout does not move.
   * Default: none. Example: `[{ share: 0.4, hue: [0.03, 0.02] }]` turns 40 % of the plants red.
   */
  variants?: Array<{ share: number } & DeepPartial<P>>;
}

export type Range = [number, number];
export interface Hsl {
  hue: Range;
  sat: Range;
  light: Range;
}

export const foliage = area<FoliageLook>()({
  'foliage.spruceBark': { color: 0x6f553f, translucency: 0 }, // the spruce trunks
  'foliage.oakBark': { color: 0xe6ddd0, translucency: 0 }, // oak and beech trunks and branches
  'foliage.ivyLeaf': { color: 0xffffff, translucency: 0 }, // ivy on walls (its own sun term, botanicalIvy.ts)
  'foliage.flowerStem': { color: 0xffffff, translucency: 0 }, // meadow flower stems
  'foliage.flowerHeart': { color: 0xffffff, translucency: 0 }, // the centre of a meadow flower
  'foliage.spireStem': { extends: 'foliage.flowerStem' }, // foxglove, lavender and lupin spires
});

export const spruce = area<FoliageLook & Palette<{
  /** A green spruce. The tree's own hue shift (layout) moves the hue. */
  green: { hue: number; sat: number };
  /** A blue spruce (a tree whose hue shift is 0.045 or more). */
  blue: { hue: number; sat: number };
  /** Each bough tier: hue and light centred, sat added. */
  jitter: { hue: number; sat: number; light: number };
  /**
   * Tier light, times the tree's light: `bottom` on the lowest tier, `top` on the highest (eased in, f²).
   * The shadow map already darkens the low boughs, so a low `bottom` doubles it into black.
   */
  tierLight: { bottom: number; top: number };
  /** The leader tufts at the tip: added to the tree's hue and sat; hueJitter centred. */
  tip: { hue: number; hueJitter: number; sat: number };
}>>()({
  'foliage.spruceNeedles': {
    color: 0xffffff,
    translucency: 0.28,
    palette: {
      green: { hue: 0.255, sat: 0.34 },
      blue: { hue: 0.34, sat: 0.27 },
      jitter: { hue: 0.018, sat: 0.09, light: 0.028 },
      tierLight: { bottom: 0.66, top: 1.04 },
      tip: { hue: -0.02, hueJitter: 0.015, sat: 0.05 },
    },
  }, // spruce boughs (evergreen)
});

export const canopy = area<FoliageLook & Palette<{
  /** The hue of each species; the tree's own hue moves it a little, the sunny side a little lower. */
  hue: { oak: number; beech: number };
  hueJitter: number;
  /** The sunny side adds up to 0.06. */
  sat: Range;
  lightJitter: number;
  /** No cluster is lighter than this. */
  maxLight: number;
}>>()({
  'foliage.broadleafCanopy': {
    color: 0xf2eae2,
    translucency: 0.28,
    palette: { hue: { oak: 0.11, beech: 0.16 }, hueJitter: 0.025, sat: [0.1, 0.05], lightJitter: 0.022, maxLight: 0.56 },
  }, // oak and beech leaf clusters
});

export const sprig = area<FoliageLook & Palette<{
  /** Single sprigs on the meadows (the front meadow 0.012 lower in hue, shade from the place). */
  meadow: Hsl;
  /** Moss cushions on the castle hill. */
  moss: Hsl;
  /** The bush mounds: light is a factor on the bush's own light and sun. */
  bush: Hsl;
  /** Clumps hanging over the turf lip; the sunny front-right lip uses `frontRight` as the bases. */
  lip: Hsl & { frontRight: { hue: number; light: number } };
}>>()({
  'foliage.leafSprig': {
    color: 0xffffff,
    translucency: 0.24,
    palette: {
      meadow: { hue: [0.195, 0.058], sat: [0.46, 0.16], light: [0.095, 0.115] },
      moss: { hue: [0.215, 0.055], sat: [0.48, 0.18], light: [0.12, 0.12] },
      bush: { hue: [0.178, 0.055], sat: [0.48, 0.16], light: [0.76, 0.3] },
      lip: { hue: [0.2, 0.055], sat: [0.46, 0.18], light: [0.16, 0.16], frontRight: { hue: 0.185, light: 0.2 } },
    },
  }, // bush and shrub sprigs
});

export const grass = area<FoliageLook & Palette<{
  meadow: Hsl;
  /** The dense tufts round the eddy cove. */
  cove: Hsl;
}>>()({
  'foliage.grassBlade': {
    color: 0xffffff,
    translucency: 0.22,
    palette: {
      meadow: { hue: [0.215, 0.055], sat: [0.5, 0.18], light: [0.13, 0.13] },
      cove: { hue: [0.21, 0.05], sat: [0.48, 0.16], light: [0.17, 0.15] },
    },
  }, // meadow grass tufts
});

export const fern = area<FoliageLook & Palette<{
  /** The placed hero ferns: their light comes from the layout, plus up to `lightSpread`. */
  hero: { hue: Range; sat: number; lightSpread: number };
  /** The scattered ferns; those in the sunny front (z > 2.2) start at `sunnyLight`. */
  meadow: Hsl & { sunnyLight: number };
}>>()({
  'foliage.fernFrond': {
    color: 0xffffff,
    translucency: 0.24,
    palette: {
      hero: { hue: [0.22, 0.035], sat: 0.48, lightSpread: 0.05 },
      meadow: { hue: [0.22, 0.045], sat: [0.48, 0.14], light: [0.21, 0.08], sunnyLight: 0.25 },
    },
  },
});

export const hosta = area<FoliageLook & Palette<Hsl>>()({
  'foliage.hostaLeaf': {
    color: 0xffffff,
    translucency: 0.22,
    palette: { hue: [0.25, 0.045], sat: [0.42, 0.14], light: [0.18, 0.1] },
  },
});

export const flowers = area<FoliageLook & Palette<{
  /** One colour list (sRGB hex) per flower bed; bed i takes list i (wrapping), so one list colours every bed. */
  beds: number[][];
  /** Each flower: centred offsets from its colour. */
  jitter: { hue: number; light: number };
}>>()({
  'foliage.petal': {
    color: 0xffffff,
    translucency: 0.24,
    palette: {
      beds: [
        [0xffc412, 0xe89b08, 0xffe033, 0xf8f4e2],
        [0x7644d8, 0xf8f5eb, 0xffc010, 0x9b66e8],
        [0xfcb810, 0xe89c0c, 0xf8f2dc],
        [0xf6b412, 0xf6f0dc, 0x7c48d4],
        [0xffffff, 0xffc214, 0x7b46da, 0xffd828],
        [0xffffff, 0xffbe12, 0x723ed0, 0xf6f0de],
        [0x7c62b2, 0xe8e4d8, 0xe2b61e],
        [0x785eac, 0xe0b21e, 0xe6e2d2],
        [0xe8e4d4, 0xe4b820, 0x8268b6],
        [0xe4b81e, 0xd29c14],
        [0x7c62b0, 0xe8e4d4],
      ],
      jitter: { hue: 0.015, light: 0.06 },
    },
  }, // meadow flower petals
  'foliage.spireFloret': {
    extends: 'foliage.petal',
    palette: {
      beds: [
        [0x8e5ce6, 0x7346d4, 0xd86b9c, 0xf2c029],
        [0x8654e0, 0xf0be26, 0xd46292],
        [0x8b58e2, 0xdc72a4, 0xf6c938, 0x6280e8],
        [0x8454dc, 0x677ee2, 0xd86c9a],
        [0x9260ea, 0xdc72a2, 0xf2c436],
        [0x8656de, 0xf0c02c],
        [0x8858de, 0xe8b824],
      ],
      jitter: { hue: 0.02 },
    },
  },
});

export const reed = area<FoliageLook & Palette<{
  /** Each reed's grey value, times `tint` (linear RGB): the map's green sedge and brown cattail heads stay. */
  value: Range;
  tint: [number, number, number];
}>>()({
  'foliage.reed': {
    color: 0xffffff,
    translucency: 0.2,
    palette: { value: [0.84, 0.3], tint: [0.96, 1, 0.92] },
  }, // reeds and cattails at the water
});

/** Not a swaying kind: the modern house's green-roof tufts (material matte.sedum), only their colours. */
export const tufts = area<Palette<{
  /** The roof beds; the taller accent tufts start at `accentLight`. */
  bed: Hsl & { accentLight: number };
  /** The tufts beside the garden steps. */
  step: { hue: Range; sat: number; light: Range };
}>>()({
  'foliage.sedumTuft': {
    palette: {
      bed: { hue: [0.2, 0.058], sat: [0.34, 0.18], light: [0.185, 0.11], accentLight: 0.24 },
      step: { hue: [0.22, 0.04], sat: 0.42, light: [0.2, 0.07] },
    },
  },
});

export type FoliageId =
  | keyof typeof foliage
  | keyof typeof spruce
  | keyof typeof canopy
  | keyof typeof sprig
  | keyof typeof grass
  | keyof typeof fern
  | keyof typeof hosta
  | keyof typeof flowers
  | keyof typeof reed;
