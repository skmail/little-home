// The sky dome behind everything (src/scene/sky.ts): one full-screen draw after the opaque scene, on
// the pixels nothing else covered. Its colours by time of day are in each scene's rig
// (light.<scene>.sky); here is what all scenes share: the shader, the sun's warmth and disc, and the
// clouds. Colours are display sRGB hex (what the grade shows, against light.exposure), as table.top.
import { area } from '../layer';
import skyMain from '../glsl/sky/main.glsl?raw';

/** A colour for each time of day (display sRGB hex), blended day -> dusk -> night with the light. */
export interface SkyTone {
  day: number;
  dusk: number;
  night: number;
}

export interface SkyDome {
  /** The fragment shader; `#include "glsl.sky.*"` lines resolve against the atlas. */
  fragmentShader: string;
  /** Exponent on the elevation that blends horizon into zenith: below 1 the blue reaches lower. */
  gradient: number;
  sun: {
    /** A broad warming of the sky toward the sun, in the sun's own colour: strength and falloff exponent (higher = tighter). */
    warmth: number;
    spread: number;
    /** The sun disc: angular radius (degrees) and brightness (linear, times the sun's colour). */
    radius: number;
    brightness: number;
  };
  clouds: {
    /** Share of the sky left clear (0..1 of the noise), and the width of the soft edge above it. */
    cover: number;
    softness: number;
    /** Cloud size: noise frequency on the cloud plane (1 = the plane's height). */
    scale: number;
    /** Drift on the cloud plane, in plane units a second (x, z). */
    drift: [number, number];
    /** The sunlit side, tinted by the sun's hue, and the shaded underside. */
    lit: SkyTone;
    shade: SkyTone;
    /** How much of the sky the clouds hide where they are thickest. */
    opacity: number;
    /** Elevation (sine) above which the clouds are whole; below it they thin out into the haze. */
    horizon: number;
  };
}

export const skyDome = area<SkyDome>()({
  'sky.dome': {
    fragmentShader: skyMain,
    gradient: 0.55,
    sun: { warmth: 0.25, spread: 4.0, radius: 0.7, brightness: 4.0 },
    clouds: {
      cover: 0.56,
      softness: 0.18,
      scale: 1.4,
      drift: [0.012, 0.004],
      lit: { day: 0xf2ede4, dusk: 0xf0a878, night: 0x2a3550 },
      shade: { day: 0x9aa4b0, dusk: 0x5a4a5c, night: 0x0e1424 },
      opacity: 0.92,
      horizon: 0.16,
    },
  },
});
