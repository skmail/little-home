// Forged PBR texture sets (albedo, normal, roughness/AO/height). The generators run in the texture
// worker, which imports this area itself: only the id crosses postMessage, never a function.
import { area } from '../layer';
import { forgeNaturalStone, type RawPBRMaterialData } from '../../scene/pbrMaterialForge';

export interface PbrTexture {
  /** Pure (no DOM, no scene objects): it runs in a worker. An override gets the default as `base`. */
  generator: (size: number, base?: (size: number) => RawPBRMaterialData) => RawPBRMaterialData;
  size: number;
}

export const pbr = area<PbrTexture>()({
  'pbr.naturalStone': { generator: forgeNaturalStone, size: 512 },
});
