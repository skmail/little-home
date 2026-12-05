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

export interface PbrTexture {
  /** Pure (no DOM, no scene objects): it runs in a worker. An override gets the default as `base`. */
  generator: (size: number, base?: (size: number) => RawPBRMaterialData) => RawPBRMaterialData;
  size: number;
}

export const pbr = area<PbrTexture>()({
  'pbr.stoneWall': { generator: forgeStoneWall, size: 512 }, // fieldstone rubble walls, mossy joints
  'pbr.stoneFlagstone': { generator: forgeStoneFlagstone, size: 512 }, // cracked limestone slabs, earth seams
  'pbr.naturalStone': { generator: forgeNaturalStone, size: 512 }, // weathered rock: boulders, banks
  'pbr.mossyRoof': { generator: forgeMossyRoof, size: 512 }, // thatch and shingle under moss; the turf
  'pbr.agedWood': { generator: forgeAgedWood, size: 512 }, // dark oak planks, damp moss streaks
  'pbr.timberBeam': { generator: forgeTimberBeam, size: 512 }, // rough-hewn timber beams
});
