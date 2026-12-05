// The look of each kind of plant that sways in the wind (src/scene/wind.ts): one entry per kind.
// The motion (sway, flutter, how the walker parts it) stays with the call in vegetation.ts.
import { area } from '../layer';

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

export const foliage = area<FoliageLook>()({
  'foliage.spruceNeedles': { color: 0xffffff, translucency: 0.28 }, // spruce boughs (evergreen)
  'foliage.spruceBark': { color: 0x6f553f, translucency: 0 }, // the spruce trunks
  'foliage.oakBark': { color: 0xd8cec0, translucency: 0 }, // oak and beech trunks and branches
  'foliage.broadleafCanopy': { color: 0xe6dad0, translucency: 0.22 }, // oak and beech leaf clusters
  'foliage.leafSprig': { color: 0xffffff, translucency: 0.24 }, // bush and shrub sprigs
  'foliage.grassBlade': { color: 0xffffff, translucency: 0.22 }, // meadow grass tufts
  'foliage.fernFrond': { color: 0xffffff, translucency: 0.24 },
  'foliage.hostaLeaf': { color: 0xffffff, translucency: 0.22 },
  'foliage.reed': { color: 0xffffff, translucency: 0.2 }, // reeds and cattails at the water
  'foliage.ivyLeaf': { color: 0xffffff, translucency: 0 }, // ivy on walls (its own sun term, botanicalIvy.ts)
  'foliage.flowerStem': { color: 0xffffff, translucency: 0 }, // meadow flower stems
  'foliage.flowerHeart': { color: 0xffffff, translucency: 0 }, // the centre of a meadow flower
  'foliage.petal': { color: 0xffffff, translucency: 0.24 }, // meadow flower petals
  'foliage.spireStem': { extends: 'foliage.flowerStem' }, // foxglove, lavender and lupin spires
  'foliage.spireFloret': { extends: 'foliage.petal' },
});

export type FoliageId = keyof typeof foliage;
