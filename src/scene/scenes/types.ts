// Shared interface for per-scene definitions (classic, modern, train).
import type * as THREE from 'three';
import type { SceneVariant } from '../params';
import type { ProceduralTextureSet } from '../textures';
import type { WaterMaterial } from '../water';
import type { ParticleField } from '../particles';
import type { ArchitectureRefs } from '../architecture';
import type { FarmyardSystem } from '../farmyard';

export type KeptStructuresResult = Pick<ArchitectureRefs, 'smokePlumes' | 'villagerSeat' | 'setNight' | 'update'>;

export interface SceneDefinition {
  readonly variant: SceneVariant;
  /** Whether to add the warm bounce directional light (folded into PMREM on train). */
  readonly hasWarmBounce: boolean;
  /** Whether to add and animate the classic village practical lanterns & brazier. */
  readonly hasVillageLamps: boolean;
  readonly progressLabels: {
    readonly structures: string;
    readonly life: string;
  };
  /** Build scene-specific structures outside the core architecture section. */
  buildKeptStructures(
    scene: THREE.Scene,
    textures: ProceduralTextureSet,
    track: <T extends { dispose: () => void }>(obj: T) => T,
    water: WaterMaterial,
    particles: ParticleField
  ): Generator<void, KeptStructuresResult, void>;
  /** Optional scene-specific ground props & farmyard animals (lazy-loaded per scene). */
  buildExtras?(
    scene: THREE.Scene,
    track: <T extends { dispose: () => void }>(obj: T) => T
  ): FarmyardSystem;
}
