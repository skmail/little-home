// Stone materials, named by what they are, not where they sit: any place can use them (see uses).
import type { TriplanarOptions } from '../../scene/triplanarPBR';
import type { ForgedPBRCollection } from '../../scene/pbrMaterialForge';
import { area } from '../layer';

type TextureId = Exclude<keyof ForgedPBRCollection, 'dispose'>;

export interface StoneMaterial {
  /** MeshStandardMaterial parameters. */
  surface: { color: number; roughness: number; metalness: number; envMapIntensity?: number; vertexColors?: boolean };
  /** Triplanar shading; its texture sets are named by `texture` and `topTexture`. */
  triplanar: Omit<TriplanarOptions, 'pbrSet' | 'topPbrSet'>;
  /** A forged PBR set (atlas id pbr.<texture>). */
  texture: TextureId;
  /** A second forged set for the tops (+Y/-Y faces). */
  topTexture?: TextureId;
  /** Height of the damp band above the waterline of the place. The place gives its waterline; it sets triplanar.wetY. */
  wetRise?: number;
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

  // --- Laid masonry: fractured fieldstone walls with cracked flagstone tops. ---

  // Pale fieldstone wall, light moss.
  'stone.fieldstoneWall': {
    surface: { color: 0xd8d2c6, roughness: 0.85, metalness: 0.02, envMapIntensity: 0.36 },
    triplanar: {
      procMode: 'masonry', scale: 1.55, topScaleRatio: 0.86, masonryMood: 0.16, bumpStrength: 0.92,
      pbrNormalScale: 0.96, pbrGain: 1.24, topMoss: 0.16, mossSlope: 0.62, microGrain: 0.30,
    },
    texture: 'stoneWall',
    topTexture: 'stoneFlagstone',
  },
  // Older fieldstone: darker mood, heavy moss.
  'stone.mossyFieldstone': {
    surface: { color: 0xdcd8cf, roughness: 0.89, metalness: 0.02 },
    triplanar: {
      procMode: 'masonry', scale: 1.75, topScaleRatio: 0.84, masonryMood: 0.36, bumpStrength: 0.90,
      pbrNormalScale: 0.96, pbrGain: 1.28, topMoss: 0.42, mossSlope: 0.52, microGrain: 0.32,
      mossColor: [0.16, 0.24, 0.06],
    },
    texture: 'stoneWall',
    topTexture: 'stoneFlagstone',
  },
  // Fieldstone tinted by the mesh's vertex colours (sculpted walls).
  'stone.tintedFieldstone': {
    surface: { color: 0xffffff, vertexColors: true, roughness: 0.84, metalness: 0.02, envMapIntensity: 0.38 },
    triplanar: {
      procMode: 'masonry', scale: 1.75, topScaleRatio: 0.86, masonryMood: 0.16, bumpStrength: 0.92,
      pbrNormalScale: 0.98, pbrGain: 1.30, topMoss: 0.20, mossSlope: 0.62, microGrain: 0.30,
      mossColor: [0.15, 0.25, 0.04],
    },
    texture: 'stoneWall',
    topTexture: 'stoneFlagstone',
  },
  // Wet-footed ashlar, sized for the orbit camera, which sees a miniature: chunky stones read well.
  'stone.wetAshlar': {
    surface: { color: 0xd8d0c2, vertexColors: true, roughness: 0.87, metalness: 0.02, envMapIntensity: 0.36 },
    triplanar: {
      procMode: 'masonry', scale: 1.38, topScaleRatio: 0.88, jointWander: 0.0, masonryMood: 0.22,
      bumpStrength: 0.94, pbrNormalScale: 1.0, pbrGain: 1.16, topMoss: 0.34, mossSlope: 0.56,
      microGrain: 0.32, mossColor: [0.16, 0.24, 0.05], groundBlend: 0.92, groundBlendHeight: 0.28,
    },
    texture: 'stoneWall',
    topTexture: 'stoneFlagstone',
    wetRise: 0.14,
  },
  // The same ashlar for a walker (0.5 units tall), who sees each stone from 1 m: stones about half the
  // size (walls) and a third (deck), else the texture magnifies to a blur.
  'stone.wetAshlarFine': {
    surface: { color: 0xd8d0c2, vertexColors: true, roughness: 0.87, metalness: 0.02, envMapIntensity: 0.36 },
    triplanar: {
      procMode: 'masonry', scale: 2.6, topScaleRatio: 1.2,
      // The joint lines wander, so the deck does not read as a ruled texture grid at walking distance.
      jointWander: 0.05,
      masonryMood: 0.22,
      // Full bump shades each stone as a swollen cushion at 1 m, so it is halved.
      bumpStrength: 0.48, pbrNormalScale: 0.6, pbrGain: 1.16,
      // The moss film tints every joint: at walking distance that reads as a green grid. A walker sees
      // the moss as the 3D cushions and ivy instead, on bare stone.
      topMoss: 0.0,
      mossSlope: 0.56, microGrain: 0.32, mossColor: [0.16, 0.24, 0.05], groundBlend: 0.92, groundBlendHeight: 0.28,
    },
    texture: 'stoneWall',
    topTexture: 'stoneFlagstone',
    wetRise: 0.14,
  },
  // Warm sandy ashlar.
  'stone.warmAshlar': {
    surface: { color: 0xd0c6b2, roughness: 0.86, metalness: 0.02, envMapIntensity: 0.36 },
    triplanar: {
      procMode: 'masonry', scale: 2.05, topScaleRatio: 0.92, masonryMood: 0.24, bumpStrength: 0.96,
      pbrNormalScale: 0.94, pbrGain: 1.18, topMoss: 0.28, mossSlope: 0.56, microGrain: 0.30,
    },
    texture: 'stoneWall',
    topTexture: 'stoneFlagstone',
  },
  // Darker ochre ashlar, small blocks.
  'stone.ochreAshlar': {
    surface: { color: 0xbfb49e, roughness: 0.85, metalness: 0.03, envMapIntensity: 0.38 },
    triplanar: {
      procMode: 'masonry', scale: 2.35, masonryMood: 0.20, bumpStrength: 0.88, pbrNormalScale: 0.86,
      pbrGain: 1.12, topMoss: 0.20, mossSlope: 0.62, microGrain: 0.28,
    },
    texture: 'stoneWall',
    topTexture: 'stoneFlagstone',
  },
  // Buff ashlar, light moss.
  'stone.buffAshlar': {
    surface: { color: 0xb9b09f, roughness: 0.87, metalness: 0.02, envMapIntensity: 0.34 },
    triplanar: {
      procMode: 'masonry', scale: 2.15, topScaleRatio: 0.9, masonryMood: 0.22, bumpStrength: 0.95,
      pbrNormalScale: 0.95, pbrGain: 1.20, topMoss: 0.14, mossSlope: 0.65, microGrain: 0.32,
    },
    texture: 'stoneWall',
    topTexture: 'stoneFlagstone',
  },

  // --- Monolithic natural stone: no tile grid. ---

  // Dressed limestone blocks, quoins and rubble.
  'stone.dressedLimestone': {
    surface: { color: 0xe6e0d4, roughness: 0.88, metalness: 0.02 },
    triplanar: {
      procMode: 'rock', scale: 1.55, topScaleRatio: 1.0, bumpStrength: 0.90, pbrNormalScale: 0.96,
      pbrGain: 1.16, topMoss: 0.14, mossSlope: 0.66, microGrain: 0.28, groundBlend: 0.35, groundBlendHeight: 0.09,
    },
    texture: 'naturalStone',
  },
  // Weathered limestone slabs: copings, curbs, sills.
  'stone.limestoneSlab': {
    surface: { color: 0xe2dbcc, roughness: 0.87, metalness: 0.02, envMapIntensity: 0.34 },
    triplanar: {
      procMode: 'rock', scale: 1.50, topScaleRatio: 1.0, bumpStrength: 0.92, pbrNormalScale: 0.98,
      pbrGain: 1.18, topMoss: 0.14, mossSlope: 0.74, microGrain: 0.32, mossColor: [0.16, 0.23, 0.05],
      groundBlend: 0.30, groundBlendHeight: 0.08,
    },
    texture: 'naturalStone',
  },
  // Pale boulder that darkens and glosses near water.
  'stone.dampBoulder': {
    surface: { color: 0xbcb8ae, roughness: 0.84, metalness: 0.02, envMapIntensity: 0.42 },
    triplanar: {
      procMode: 'rock', scale: 1.85, bumpStrength: 1.05, pbrNormalScale: 0.98, pbrGain: 1.16,
      topMoss: 0.34, mossSlope: 0.56, microGrain: 0.34,
    },
    texture: 'naturalStone',
    wetRise: 0.14,
  },
  // Flat pale field rock, sunk in dirt.
  'stone.flatFieldRock': {
    surface: { color: 0xffffff, roughness: 0.89, metalness: 0.01, envMapIntensity: 0.34 },
    triplanar: {
      procMode: 'rock', scale: 1.45, topScaleRatio: 1.0, bumpStrength: 0.88, pbrNormalScale: 0.94,
      pbrGain: 1.12, topMoss: 0.09, mossSlope: 0.68, microGrain: 0.30, groundBlend: 0.62, groundBlendHeight: 0.052,
    },
    texture: 'naturalStone',
  },
  // Half-buried field rock, small grain.
  'stone.buriedFieldRock': {
    surface: { color: 0xd4d0c5, roughness: 0.90, metalness: 0.02 },
    triplanar: {
      procMode: 'rock', scale: 2.4, bumpStrength: 1.10, pbrNormalScale: 0.96, pbrGain: 1.16,
      topMoss: 0.24, mossSlope: 0.78, microGrain: 0.38, mossColor: [0.16, 0.25, 0.05],
      groundBlend: 0.92, groundBlendHeight: 0.055,
    },
    texture: 'naturalStone',
  },
  // Brown mossy field rock.
  'stone.brownFieldRock': {
    surface: { color: 0xa69d8b, roughness: 0.91, metalness: 0.02, envMapIntensity: 0.32 },
    triplanar: {
      procMode: 'rock', scale: 2.0, bumpStrength: 0.92, pbrNormalScale: 0.94, pbrGain: 1.08,
      topMoss: 0.22, mossSlope: 0.68, microGrain: 0.34, groundBlend: 0.58, groundBlendHeight: 0.06,
    },
    texture: 'naturalStone',
  },
  // Grey-brown field rock.
  'stone.greyFieldRock': {
    surface: { color: 0xa8a193, roughness: 0.88, metalness: 0.02, envMapIntensity: 0.34 },
    triplanar: {
      procMode: 'rock', scale: 2.2, bumpStrength: 0.88, pbrNormalScale: 0.90, pbrGain: 1.08,
      topMoss: 0.16, mossSlope: 0.72, microGrain: 0.34, groundBlend: 0.56, groundBlendHeight: 0.05,
    },
    texture: 'naturalStone',
  },
  // Sharp cool-grey granite crag.
  'stone.coolGranite': {
    surface: { color: 0xaab0b8, roughness: 0.74, metalness: 0.03, envMapIntensity: 0.55 },
    triplanar: {
      procMode: 'rock', scale: 1.35, bumpStrength: 1.20, pbrNormalScale: 1.05, pbrGain: 1.18,
      topMoss: 0.44, mossSlope: 0.65, microGrain: 0.38, mossColor: [0.13, 0.24, 0.04],
    },
    texture: 'naturalStone',
  },
  // Warm charcoal-olive granite.
  'stone.charcoalGranite': {
    surface: { color: 0x848982, roughness: 0.88, metalness: 0.03, envMapIntensity: 0.38 },
    triplanar: {
      procMode: 'rock', scale: 2.25, bumpStrength: 1.08, pbrNormalScale: 1.08, pbrGain: 1.14,
      topMoss: 0.22, mossSlope: 0.70, microGrain: 0.42, groundBlend: 0.46, groundBlendHeight: 0.12,
    },
    texture: 'naturalStone',
  },
  // Large-grain crag rock tinted by the mesh's vertex colours (sculpted mountain).
  'stone.tintedCrag': {
    surface: { color: 0xffffff, vertexColors: true, roughness: 0.90, metalness: 0.04, envMapIntensity: 0.32 },
    triplanar: {
      procMode: 'rock', scale: 0.95, bumpStrength: 0.92, pbrNormalScale: 0.88, pbrGain: 1.18,
      topMoss: 0.22, mossSlope: 0.62, microGrain: 0.34,
    },
    texture: 'naturalStone',
  },
});

export type StoneId = keyof typeof stone;
