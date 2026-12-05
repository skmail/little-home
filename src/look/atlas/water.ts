// The river's water (src/scene/water.ts). The flow speeds and the sim stay in code; the shader's
// sky reflection colour is the chunk glsl.water.skyReflection (atlas/glsl.ts).
import { area } from '../layer';

export interface WaterLook {
  /** Body colours (sRGB hex): deep pools, the main body, sunlit shallows, aerated foam. */
  deep: number;
  mid: number;
  shallow: number;
  foam: number;
  /** Strength of the surface micro-ripples. */
  bump: number;
  roughness: number;
  /** How much the studio environment (light.environment) reflects in it. */
  envMapIntensity: number;
}

export const water = area<WaterLook>()({
  'water.river': {
    deep: 0x043344, // alpine sapphire-emerald
    mid: 0x0b818c, // jewel turquoise
    shallow: 0x56d8c6, // clear aquamarine
    foam: 0xf7fcfc, // ivory
    bump: 0.14, // quiet, silky ripples
    roughness: 0.028,
    envMapIntensity: 1.55,
  },
});
