// Outline hulls: a copy of a mesh's own geometry drawn from its back faces, pushed out along the
// normals, in one flat colour (geometry outlines, never a post edge-detect). An effect names the
// meshes by the place (use) or the material their look material was built for.
import { area } from '../layer';
import type { LambertMetalId, MetalId } from './metal';
import type { MatteId } from './matte';
import type { RoofId } from './roof';
import type { StoneId } from './stone';
import type { LambertUseId, StandardUseId, TriplanarUseId } from './uses';
import type { LambertWoodId, WoodId } from './wood';

type MaterialUseId = TriplanarUseId | StandardUseId | LambertUseId;
type MaterialId = StoneId | RoofId | WoodId | LambertWoodId | MetalId | LambertMetalId | MatteId;
type AreaOf<I> = I extends `${infer A}.${string}` ? `${A}.*` : never;

/** A use id, a material id, or every id of an area (`'wood.*'`, `'river.*'`). */
export type OutlineTarget = MaterialUseId | MaterialId | AreaOf<MaterialUseId | MaterialId>;

export interface OutlineHull {
  on: OutlineTarget[];
  /** sRGB hex; unlit, so it keeps its colour in light and shade. */
  color: number;
  /** World units the hull stands out from the surface. */
  width: number;
}

/** Hull sets an effect adds, by a name of its own; the default look adds none. */
export const outlines = area<Record<string, OutlineHull>>()({
  'outline.hulls': {},
});
