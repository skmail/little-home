// Stone materials, named by what they are, not where they sit: any place can use them (see uses).
import type { TriplanarOptions } from '../../scene/triplanarPBR';
import type { ForgedPBRCollection } from '../../scene/pbrMaterialForge';
import { area } from '../layer';

export interface StoneMaterial {
  /** MeshStandardMaterial parameters. */
  surface: { color: number; roughness: number; metalness: number; envMapIntensity: number };
  /** Triplanar shading; its texture set is named by `texture`. */
  triplanar: Omit<TriplanarOptions, 'pbrSet' | 'topPbrSet'>;
  /** A forged PBR set (atlas id pbr.<texture>). */
  texture: Exclude<keyof ForgedPBRCollection, 'dispose'>;
}

export const stone = area<StoneMaterial>()({
  // Wet dark-slate granite, glossy below its waterline.
  'stone.wetDark': {
    surface: { color: 0xbac2c8, roughness: 0.32, metalness: 0.05, envMapIntensity: 1.35 },
    triplanar: {
      procMode: 'rock', scale: 1.55, bumpStrength: 1.15, pbrNormalScale: 1.05, pbrGain: 1.18,
      topMoss: 0.34, mossSlope: 0.62, wetY: 0.85, microGrain: 0.36,
    },
    texture: 'naturalStone',
  },
  // Cool silver-grey fractured granite with olive moss caps.
  'stone.mossyGrey': {
    surface: { color: 0xb4bcc2, roughness: 0.78, metalness: 0.03, envMapIntensity: 0.55 },
    triplanar: {
      procMode: 'rock', scale: 1.60, bumpStrength: 1.18, pbrNormalScale: 1.12, pbrGain: 1.04,
      topMoss: 0.56, mossSlope: 0.58, wetY: 0.50, microGrain: 0.44, mossColor: [0.14, 0.25, 0.04],
    },
    texture: 'naturalStone',
  },
});

export type StoneId = keyof typeof stone;
