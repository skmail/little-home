// Scene registry: dynamically imports only the active scene variant for smaller initial bundles.
import type { SceneVariant } from '../params';
import type { SceneDefinition } from './types';

const cache = new Map<SceneVariant, SceneDefinition>();

/** Dynamically load the SceneDefinition for `variant` (code-split per scene in production). */
export async function loadSceneDefinition(variant: SceneVariant): Promise<SceneDefinition> {
  const hit = cache.get(variant);
  if (hit) return hit;
  let def: SceneDefinition;
  switch (variant) {
    case 'modern':
      def = (await import('./modernScene')).modernScene;
      break;
    case 'train':
      def = (await import('./trainScene')).trainScene;
      break;
    default:
      def = (await import('./classicScene')).classicScene;
      break;
  }
  cache.set(variant, def);
  return def;
}

export type { SceneDefinition, KeptStructuresResult } from './types';
