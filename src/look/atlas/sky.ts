// The sky, a whole sphere round the floating plate (src/scene/sky.ts): one full-screen draw after the
// opaque scene, on the pixels nothing else covered. Its colours by time of day are in each scene's
// rig (light.<scene>.sky); here is what all scenes share: the shader, the sun's warmth and disc, the
// clouds above, the sea of clouds below, the stars and the moon. Colours are display sRGB hex (what
// the grade shows, against light.exposure).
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
  /** The sea of clouds far below the plate, seen from above, in the clouds' colours and drift. */
  sea: {
    /** As the clouds above: share left open (lower = a fuller sea), soft edge, size. */
    cover: number;
    softness: number;
    scale: number;
    /** Depth below the horizon (sine) where the sea is whole; above it, it thins into the haze. */
    horizon: number;
  };
  /** Loose clouds on a plane under the plate: they shift against the sea as the camera moves. */
  near: {
    /** The plane's height (world units; the plate's foot is at 0). */
    height: number;
    cover: number;
    /** Noise frequency per world unit. */
    scale: number;
    /** Distance (world units) at which they have thinned out. */
    reach: number;
    /** Their drift as a multiple of the clouds' drift (in world units, so their size sets it). */
    speed: number;
  };
  /** Stars, by night only. Each is a soft dot that widens and dims once a pixel is wider than it. */
  stars: {
    /** Grid cells per radian (one star at most per cell) and the share of cells that hold one. */
    density: number;
    chance: number;
    /** Brightness of the brightest (linear, most are far fainter) and angular radius (degrees). */
    brightness: number;
    size: number;
    color: number;
  };
  /** The moon, where the key light is at night: angular radius (degrees), brightness (linear), a broad lift of the sky around it, colour (display sRGB hex). */
  moon: { radius: number; brightness: number; glow: number; color: number };
}

export const skyDome = area<SkyDome>()({
  'sky.dome': {
    fragmentShader: skyMain,
    gradient: 0.55,
    sun: { warmth: 0.25, spread: 4.0, radius: 0.7, brightness: 4.0 },
    clouds: {
      cover: 0.6,
      softness: 0.18,
      scale: 1.4,
      drift: [0.012, 0.004],
      lit: { day: 0xf2ede4, dusk: 0xf0a878, night: 0x2a3550 },
      shade: { day: 0x9aa4b0, dusk: 0x5a4a5c, night: 0x0e1424 },
      opacity: 0.92,
      horizon: 0.16,
    },
    sea: { cover: 0.5, softness: 0.18, scale: 1.6, horizon: 0.12 },
    near: { height: -3.5, cover: 0.66, scale: 0.25, reach: 60, speed: 4 },
    stars: { density: 70, chance: 0.35, brightness: 0.9, size: 0.03, color: 0xdfe6ff },
    moon: { radius: 1.1, brightness: 0.75, glow: 0.05, color: 0xe4e8ee },
  },
});
