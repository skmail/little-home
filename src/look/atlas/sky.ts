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
  /**
   * A few loose cumulus round the plate, each a marched volume (glsl.sky.near). They are placed
   * once from a fixed seed and orbit the plate slowly. One closer in than the orbit camera can go
   * (40) floats wholly under the plate's foot, so it never stands between the camera and the plate.
   */
  near: {
    /** How many (at most 12). */
    count: number;
    /** Distance of their centres from the plate's centre, and their centres' heights (world units; the plate's foot is at 0). */
    ring: [number, number];
    height: [number, number];
    /** Horizontal radius of one cloud (world units); it is 0.6 of that high. */
    size: [number, number];
    /** Orbit speed along their ring (world units a second). */
    speed: number;
    /** Lobes per radius (the 3D noise frequency), and how fast they boil (lobe units a second). */
    lobes: number;
    boil: number;
    /** Distance (world units) at which they are lost in the haze. */
    reach: number;
    /** How dense a cloud is (higher = a harder edge, a more solid core). */
    density: number;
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
      cover: 0.59,
      softness: 0.13,
      scale: 1.2,
      drift: [0.009, 0.003],
      lit: { day: 0xe8eff6, dusk: 0xf2ad82, night: 0x263454 },
      shade: { day: 0x7a9ac2, dusk: 0x564c6e, night: 0x0d1528 },
      opacity: 0.92,
      horizon: 0.15,
    },
    sea: { cover: 0.53, softness: 0.22, scale: 1.55, horizon: 0.16 },
    near: { count: 9, ring: [7, 74], height: [-16, -4], size: [4.2, 8.5], speed: 0.18, lobes: 2.0, boil: 0.008, reach: 240, density: 10 },
    stars: { density: 70, chance: 0.35, brightness: 0.9, size: 0.03, color: 0xdfe6ff },
    moon: { radius: 1.1, brightness: 0.75, glow: 0.05, color: 0xe4e8ee },
  },
});
