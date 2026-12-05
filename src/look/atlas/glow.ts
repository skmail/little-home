// Things that glow: lamp glass, lit windows, the smoke. Their colours, the day value and what full
// night adds. Code keeps the places, the flicker timing and the night ramp.
import { area } from '../layer';
import type { Vec3 } from './light';

/** A glowing MeshStandardMaterial: `emissiveIntensity` is the day value, `night` what full night adds. */
export interface GlowMaterial {
  color: number;
  emissive: number;
  emissiveIntensity: number;
  night: number;
  roughness: number;
  metalness: number;
  envMapIntensity?: number;
  opacity?: number;
}

export const glowMaterials = area<GlowMaterial>()({
  // The train (steamTrain.ts): the locomotive's lamp glass, the red tail lamp, the cab and coach lamps,
  // and the coach windows (dark glass with a warm room glow behind it).
  'glow.trainHeadlamp': { color: 0xfff2ce, emissive: 0xffcc66, emissiveIntensity: 0.85, night: 3.8, roughness: 0.12, metalness: 0 },
  'glow.trainTailLamp': { color: 0xd42c22, emissive: 0xff3422, emissiveIntensity: 0.55, night: 2.8, roughness: 0.22, metalness: 0 },
  'glow.coachLamp': { color: 0x5c4a36, emissive: 0xffae42, emissiveIntensity: 0.14, night: 3.8, roughness: 0.22, metalness: 0.18 },
  'glow.coachWindow': {
    color: 0x243138,
    emissive: 0xffb454,
    emissiveIntensity: 0.1,
    night: 1.75,
    roughness: 0.12,
    metalness: 0.36,
    opacity: 0.52,
    envMapIntensity: 1.4,
  },
  // The rocket tower (rocketTower.ts): the amber cabin windows (also the sconce bulbs) and the path bollards.
  'glow.rocketWindow': { color: 0xffd696, emissive: 0xee9638, emissiveIntensity: 1.12, night: 2.8, roughness: 0.24, metalness: 0.05 },
  'glow.bollard': { color: 0xffe4aa, emissive: 0xffb44a, emissiveIntensity: 2.2, night: 3.8, roughness: 0.22, metalness: 0 },
  // The modern house's recessed downlight discs (modernBuilding.ts).
  'glow.downlight': { color: 0xfff6e8, emissive: 0xffe2be, emissiveIntensity: 1.55, night: 1.35, roughness: 0.24, metalness: 0 },
});

export type GlowId = keyof typeof glowMaterials;

/**
 * The classic cottage windows (architecture.ts): a fire-lit room seen through old glass. Linear RGB;
 * the values go into the shader text.
 */
export interface CottageWindowLook {
  /** The room's dark corners, and the wall where the fire lights it. */
  room: { dark: Vec3; lit: Vec3 };
  embers: Vec3;
  /** The flame's tongue and its hot core. */
  flame: Vec3;
  flameCore: Vec3;
  /** The gingham curtains, and their rim lit by the fire. */
  curtain: Vec3;
  curtainRim: Vec3;
  /** The dusty pane corners. */
  frost: Vec3;
  /** The sky the glass reflects, by day and at night. */
  sky: { day: Vec3; night: Vec3 };
  /** The sun glint on the glass. */
  glint: Vec3;
  /** How bright the room shows through the glass, by day and at full night. */
  glow: { day: number; night: number };
}

export const cottageWindow = area<CottageWindowLook>()({
  'glow.cottageWindow': {
    room: { dark: [0.11, 0.045, 0.018], lit: [0.68, 0.28, 0.065] },
    embers: [1.15, 0.38, 0.05],
    flame: [1.48, 0.72, 0.16],
    flameCore: [1.15, 0.96, 0.54],
    curtain: [0.42, 0.24, 0.14],
    curtainRim: [0.95, 0.48, 0.16],
    frost: [0.32, 0.28, 0.22],
    sky: { day: [0.48, 0.58, 0.64], night: [0.08, 0.14, 0.28] },
    glint: [1.0, 0.96, 0.88],
    glow: { day: 1.12, night: 1.76 },
  },
});

/** The chimney and pipe smoke (life.ts). Linear RGB; the values go into the shader text. */
export interface SmokeLook {
  /** The shaded belly of a puff, and its sunlit side. */
  shadow: Vec3;
  lit: Vec3;
  /** The silver lining where the sun shines through the edge. */
  rim: Vec3;
  /** The warm glow in the young wisps just out of the flue. */
  ember: Vec3;
}

export const smoke = area<SmokeLook>()({
  'smoke.chimney': { shadow: [0.22, 0.26, 0.32], lit: [0.96, 0.91, 0.83], rim: [1.18, 1.08, 0.9], ember: [0.48, 0.25, 0.09] },
});
