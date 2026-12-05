// The light of the scene: the day rig of each scene, where the day/night blend goes, the shadow
// look, exposure and the studio environment (IBL). Read once at build; the shadow-camera bounds,
// the lanterns and the day/night animation stay in code and take their values from here.
import { area } from '../layer';
import type { SkyTone } from './sky';

export type Vec3 = [number, number, number];

export interface LightRig {
  /**
   * The sky's gradient (src/scene/sky.ts, sky.dome), a whole sphere round the plate: the colour
   * straight up, at the plate's level and straight down (the deep air under the sea of clouds), for
   * each time of day (display sRGB hex).
   */
  sky: { zenith: SkyTone; horizon: SkyTone; nadir: SkyTone };
  /** The sun: a directional light aimed at the origin, the only one that casts shadows. */
  key: { color: number; intensity: number; position: Vec3 };
  /** Sky and ground ambient. */
  hemi: { sky: number; ground: number; intensity: number };
  /** Cool sky fill from the front left (directional, no shadow). */
  fill: { color: number; intensity: number; position: Vec3 };
  /** Warm ground bounce from the low front right (directional, no shadow; the train scene omits it). */
  bounce: { color: number; intensity: number; position: Vec3 };
  /** scene.environmentIntensity: how much the studio environment (light.environment) lights. */
  environment: number;
}

/** The day rig of each scene, by scene name. A child gives only what differs from light.classic. */
export const lightRigs = area<LightRig>()({
  'light.classic': {
    sky: {
      zenith: { day: 0x5b93d3, dusk: 0x3a3f6c, night: 0x070c1a },
      horizon: { day: 0xd5dee6, dusk: 0xc98a64, night: 0x16203a },
      nadir: { day: 0x5f86b8, dusk: 0x3e3a58, night: 0x050912 },
    },
    key: { color: 0xffe9ce, intensity: 6.65, position: [16.6, 15.8, -4.4] },
    hemi: { sky: 0x8ab8e4, ground: 0x1e1b14, intensity: 0.26 },
    fill: { color: 0x88b2e0, intensity: 0.38, position: [-10.5, 7.2, 14.5] },
    bounce: { color: 0xffd8b4, intensity: 0.32, position: [9.0, 3.2, 13.5] },
    environment: 0.16,
  },
  'light.modern': {
    extends: 'light.classic',
    // A cleaner, cooler blue over the concrete and glass.
    sky: { zenith: { day: 0x5596d8 }, horizon: { day: 0xd0dce6 } },
    key: { color: 0xffebd2, intensity: 6.1, position: [16.4, 15.4, -2.4] },
    hemi: { sky: 0x90bce4, ground: 0x1a1a14, intensity: 0.28 },
    fill: { color: 0x8db6e0, intensity: 0.39 },
    bounce: { color: 0xffdcb8, intensity: 0.34 },
    environment: 0.18,
  },
  'light.train': {
    extends: 'light.classic',
    // A warmer haze low down, for the steam and the timber.
    sky: { horizon: { day: 0xdad9d2 } },
    key: { intensity: 5.85, position: [16.4, 15.2, -2.6] },
    hemi: { sky: 0x8eb8e2, ground: 0x221d16, intensity: 0.28 },
    fill: { color: 0x8bb4de },
    bounce: { intensity: 0.0 },
    environment: 0.19,
  },
});

/** The midpoint of the day -> night blend: the sun sets toward it, then the moon rises. */
export interface DuskLight {
  key: { color: number; position: Vec3 };
  hemi: { sky: number };
}

export const duskLight = area<DuskLight>()({
  'light.dusk': {
    key: { color: 0xff8c48, position: [12.2, 9.6, -10.0] },
    hemi: { sky: 0x6e5a88 },
  },
});

/** The end of the blend: the key light is the moon, rising from `rise` to `position`. */
export interface NightLight {
  key: { color: number; intensity: number; rise: Vec3; position: Vec3 };
  hemi: { sky: number; ground: number; intensity: number };
  fill: { color: number; intensity: number };
  bounce: { color: number; intensity: number };
  environment: number;
}

export const nightLight = area<NightLight>()({
  'light.night': {
    key: { color: 0x8cb8ff, intensity: 2.45, rise: [-13.8, 12.8, -11.4], position: [-12.5, 16.5, -10.5] },
    hemi: { sky: 0x213666, ground: 0x0a1120, intensity: 0.44 },
    fill: { color: 0x5882cc, intensity: 0.34 },
    bounce: { color: 0x3a5488, intensity: 0.18 },
    environment: 0.055,
  },
});

/** How the key light's shadow looks. Its map size and camera bounds are fitted to the scene in code. */
export interface ShadowLook {
  /** Penumbra width of the soft shadow filter. */
  radius: number;
  bias: number;
  normalBias: number;
}

export const shadowLook = area<ShadowLook>()({
  'light.shadow': { radius: 2.6, bias: -0.00045, normalBias: 0.036 },
});

/** Exposure before the tonemap (the grade's uExposure); the table's colours are set against it. */
export const exposure = area<number>()({
  'light.exposure': 1.0,
});

/** A bright card in the studio environment: what lit surfaces and water reflect. Linear HDR RGB. */
export interface EnvironmentPanel {
  color: Vec3;
  position: Vec3;
}

/** The studio environment, baked once into a PMREM map (scene.environment). Colours are linear RGB. */
export interface EnvironmentLight {
  background: number;
  /** The sky dome: colour at the top, at the horizon, and of the ground below it. */
  zenith: Vec3;
  horizon: Vec3;
  ground: Vec3;
  /** The sun's reflection, the cool sky softbox (front left) and the overhead sky card. */
  key: EnvironmentPanel;
  fill: EnvironmentPanel;
  rim: EnvironmentPanel;
}

export const environmentLight = area<EnvironmentLight>()({
  'light.environment': {
    background: 0x9fb2be,
    zenith: [0.34, 0.58, 0.88],
    horizon: [1.1, 0.94, 0.76],
    ground: [0.14, 0.17, 0.1],
    key: { color: [8.2, 7.0, 5.2], position: [16.6, 15.8, -4.4] },
    fill: { color: [1.35, 1.85, 2.55], position: [-14, 14, 12] },
    rim: { color: [2.2, 2.45, 2.75], position: [2, 18, -12] },
  },
});

/**
 * A warm practical light (lantern, brazier, hearth): a point light with its day values and what full
 * night adds to them. Code keeps the place, the decay, the night ramp and the candle flicker.
 */
export interface Lamp {
  color: number;
  intensity: number;
  distance: number;
  night: { intensity: number; distance: number };
}

export const lamps = area<Lamp>()({
  'light.villageLantern': { color: 0xffa042, intensity: 0.08, distance: 2.6, night: { intensity: 3.85, distance: 3.4 } },
  'light.castleBrazier': { color: 0xff8c30, intensity: 1.25, distance: 1.95, night: { intensity: 3.65, distance: 3.6 } },
  'light.frontLantern': { color: 0xff9c40, intensity: 0.0, distance: 4.4, night: { intensity: 2.35, distance: 0.0 } },
  'light.millLantern': { color: 0xff983b, intensity: 0.0, distance: 4.4, night: { intensity: 1.85, distance: 0.0 } },
  // The courtyard hearth's spill (architecture.ts): whisper-soft by day, so the villager never glows.
  'light.hearthGlow': { color: 0xffa442, intensity: 0.04, distance: 3.2, night: { intensity: 2.35, distance: 2.4 } },
  // The rocket tower's two door sconces (dark by day) and its two lit path bollards.
  'light.rocketSconce': { color: 0xffa448, intensity: 0.0, distance: 2.8, night: { intensity: 0.62, distance: 0.0 } },
  'light.rocketSconceLow': { extends: 'light.rocketSconce', distance: 2.6, night: { intensity: 0.54 } },
  // The lamp in the round room behind an open rocket door (no three.js light: the room's materials
  // shade it). Its walls are ~1 m off, not the old nook's 0.4 m: hence the level.
  'light.rocketNook': { color: 0xffbc78, intensity: 2.6, distance: 1.9, night: { intensity: 0.1, distance: 0.0 } },
  'light.bollard': { color: 0xffa642, intensity: 0.22, distance: 2.2, night: { intensity: 2.4, distance: 2.2 } },
  // The modern house's ceiling spots: the lounge, the right wing and the entry soffit.
  'light.modernLounge': { color: 0xffe4c4, intensity: 0.32, distance: 4.6, night: { intensity: 2.05, distance: 2.4 } },
  'light.modernWing': { color: 0xffe6c8, intensity: 0.3, distance: 4.2, night: { intensity: 1.75, distance: 2.0 } },
  'light.modernFoyer': { color: 0xffe0bc, intensity: 0.24, distance: 4.2, night: { intensity: 1.65, distance: 2.2 } },
});

/** The locomotive's headlamp: dark by day, lit at night and in a tunnel (`tunnel`: its level there). */
export interface Headlamp {
  color: number;
  intensity: number;
  distance: number;
  night: number;
  tunnel: number;
}

export const headlamp = area<Headlamp>()({
  'light.trainHeadlamp': { color: 0xffcb78, intensity: 0.0, distance: 4.4, night: 2.6, tunnel: 1.85 },
});

export type LampId = keyof typeof lamps;
