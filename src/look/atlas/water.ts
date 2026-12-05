// The river's water (src/scene/water.ts) and the meshes around its falls (src/scene/river.ts). The
// flow speeds and the sim stay in code; the shader's sky reflection colour is the chunk
// glsl.water.skyReflection (atlas/glsl.ts).
// An `Rgb` is linear RGB as the shader uses it: a colour, or a tint that multiplies one (1 = no change).
import { area } from '../layer';

type Rgb = [number, number, number];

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
  /** Absorption per channel with depth (red goes first): how soon the body turns from shallow to deep. */
  absorption: Rgb;
  /** Absorption of the riverbed seen through the water (the refraction). */
  bedAbsorption: Rgb;
  /** Tint of sheltered still pools. */
  stillTint: Rgb;
  /** Tint of the sunlit caustics on the bed. */
  caustics: Rgb;
  /** The surface where it tips over a fall: tints on `mid` (thick strands) and `shallow` (thin). */
  fallFace: { deep: Rgb; shallow: Rgb };
  /** Foam bubbles in their troughs (the crests take `foam`). */
  froth: Rgb;
  /** Light scattered back out of the body (backlit crests and falls). */
  scatter: Rgb;
  /** Tint of the screen-space reflections. */
  reflection: Rgb;
  /** Sun sparkle on the wave crests. */
  glint: Rgb;
  /** Seen from below: Snell's window, the mirror wall around it, the ripple light. */
  underwater: { window: Rgb; wall: Rgb; caustics: Rgb };
  /** What the night (uNight 1) mixes in: tints on the body, the refraction, the reflections, the
   *  aerated veil and the froth; colours for the scatter and underwater; the mill lantern's spill. */
  night: {
    body: Rgb;
    bedTint: Rgb;
    reflection: Rgb;
    veil: Rgb;
    froth: Rgb;
    scatter: Rgb;
    underwater: { window: Rgb; wall: Rgb; caustics: Rgb };
    lantern: Rgb;
  };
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
    absorption: [4.25, 1.32, 0.84],
    bedAbsorption: [3.55, 1.18, 0.74],
    stillTint: [0.9, 1.1, 1.06], // emerald-jade in the still coves
    caustics: [0.94, 1.1, 1.18],
    fallFace: { deep: [0.8, 0.94, 0.97], shallow: [0.86, 0.97, 0.99] },
    froth: [0.68, 0.88, 0.9],
    scatter: [0.035, 0.22, 0.21], // aquamarine-emerald
    reflection: [0.92, 0.96, 0.98],
    glint: [1.5, 1.38, 1.12],
    underwater: { window: [0.52, 0.88, 0.9], wall: [0.03, 0.26, 0.3], caustics: [0.2, 0.48, 0.46] },
    night: {
      body: [0.2, 0.3, 0.44], // velvety sapphire-indigo
      bedTint: [0.32, 0.42, 0.54],
      reflection: [0.8, 0.86, 0.95],
      veil: [0.24, 0.34, 0.5],
      froth: [0.28, 0.38, 0.54],
      scatter: [0.008, 0.032, 0.064],
      underwater: { window: [0.07, 0.16, 0.28], wall: [0.01, 0.05, 0.1], caustics: [0.04, 0.09, 0.16] },
      lantern: [1.45, 0.72, 0.22],
    },
  },
});

/** The falling sheets of each fall: an inner liquid sheet and an outer froth veil. */
export interface WaterCurtainLook {
  /** The liquid sheet, between its strands (`deep`) and on them (`lit`). */
  sheet: { deep: Rgb; lit: Rgb };
  /** Foam on the strands, on both layers. */
  foam: Rgb;
  /** The sun's tint on the lit side. */
  sun: Rgb;
  /** Backlit glow through the sheet. */
  scatter: Rgb;
  /** Sun highlight and sky sheen on the sheet, and the highlight on the veil. */
  sheen: Rgb;
  veilSheen: Rgb;
  /** The veil between its strands. */
  veil: Rgb;
  /** What the night mixes in on the sheet and on the veil. */
  night: { sheet: Rgb; veil: Rgb };
}

export const waterCurtain = area<WaterCurtainLook>()({
  'water.curtain': {
    sheet: { deep: [0.06, 0.5, 0.56], lit: [0.36, 0.82, 0.84] },
    foam: [0.95, 0.99, 1.0],
    sun: [1.03, 1.0, 0.94],
    scatter: [0.05, 0.28, 0.28],
    sheen: [1.0, 0.97, 0.9],
    veilSheen: [1.0, 0.98, 0.92],
    veil: [0.76, 0.94, 0.95],
    night: { sheet: [0.22, 0.34, 0.5], veil: [0.24, 0.36, 0.54] },
  },
});

/** The mist over the plunge pools: thin at a puff's edge, dense in its core. */
export interface WaterSprayLook {
  thin: Rgb;
  dense: Rgb;
  /** What the night mixes in. */
  night: Rgb;
}

export const waterSpray = area<WaterSprayLook>()({
  'water.spray': { thin: [0.92, 0.98, 0.99], dense: [1.02, 1.01, 0.98], night: [0.14, 0.2, 0.32] },
});

/** The foam cushions where the falls plunge: watery at the edge (`thin`), dense in the core, lit by the sun. */
export interface WaterBoilLook extends WaterSprayLook {
  sun: Rgb;
}

export const waterBoil = area<WaterBoilLook>()({
  'water.boil': { thin: [0.56, 0.88, 0.9], dense: [0.97, 0.99, 1.0], sun: [1.04, 1.01, 0.96], night: [0.22, 0.34, 0.5] },
});

/** The glass cutaway where the river leaves the plate: the water seen in section. */
export interface WaterCutawayLook {
  /** The water near the top and near the bed. */
  shallow: Rgb;
  deep: Rgb;
  caustics: Rgb;
  bubbles: Rgb;
  /** The bead at the top edge, and its highlight. */
  meniscus: Rgb;
  meniscusSheen: Rgb;
  /** The reflected sky, away from the sun and toward it. */
  sky: Rgb;
  skySun: Rgb;
  /** The sun highlight. */
  sheen: Rgb;
}

export const waterCutaway = area<WaterCutawayLook>()({
  'water.cutaway': {
    shallow: [0.14, 0.42, 0.44],
    deep: [0.028, 0.125, 0.155],
    caustics: [0.28, 0.56, 0.54],
    bubbles: [0.65, 0.86, 0.88],
    meniscus: [0.46, 0.72, 0.74],
    meniscusSheen: [0.85, 0.94, 0.95],
    sky: [0.54, 0.64, 0.7],
    skySun: [0.96, 0.91, 0.82],
    sheen: [1.0, 0.95, 0.86],
  },
});
