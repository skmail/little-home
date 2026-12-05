// Dev only: the atlas ids that make a material look the way it does, for the picker's report to
// Claude. An edit to one of them (src/look/atlas/, or an effect) swaps into the running game.
import type * as THREE from 'three';
import { look } from '../look/layer';
import type { LambertUseId, StandardUseId, TriplanarUseId } from '../look/atlas/uses';
import type { FoliageId } from '../look/atlas/foliage';

type MaterialUseId = TriplanarUseId | StandardUseId | LambertUseId;

/** "house.wall → stone.fieldstoneWall (surface.masonry, pbr.fieldstone, moss.color)", or '' for a material the atlas does not reach. */
export function lookIdsOf(mat: THREE.Material): string {
  const kind = mat.userData.foliageKind as FoliageId | undefined;
  if (kind) return `${kind} (glsl.foliage.color, glsl.foliage.translucency)`;
  const use = mat.userData.lookUse as MaterialUseId | undefined;
  if (!use) return '';
  const id = look(use).material;
  const entry = look(id) as { surface?: string; texture?: string; topTexture?: string };
  const more = [entry.surface, entry.texture && `pbr.${entry.texture}`, entry.topTexture && `pbr.${entry.topTexture}`].filter(Boolean);
  if (entry.surface) more.push('moss.color');
  // Instance colours from a palette entry (src/scene/plantColors.ts), when it is not the kind.
  if (mat.userData.plantPalette) more.push(mat.userData.plantPalette as string);
  return `${use} → ${id}${more.length ? ` (${more.join(', ')})` : ''}`;
}
