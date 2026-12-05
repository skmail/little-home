import * as THREE from 'three';
import { applyTriplanarPBR } from '../scene/triplanarPBR';
import type { ProceduralTextureSet } from '../scene/textures';
import { look, watchLook } from './layer';
import type { StoneMaterial } from './atlas/stone';
import type { StoneUseId } from './atlas/uses';

/** Facts of the place that are not look: they come from the scene's geometry. */
export interface StonePlace {
  /** The water level at the place. A material with `wetRise` is damp up to waterY + wetRise. */
  waterY?: number;
}

/** A new stone material for a place (a use id), from its resolved atlas entry. The caller owns it (and disposes it). */
export function stoneMaterial(use: StoneUseId, textures: ProceduralTextureSet, place: StonePlace = {}): THREE.MeshStandardMaterial {
  const read = () => look(look(use).material);
  const mat = dress(new THREE.MeshStandardMaterial(), read(), textures, place);
  if (import.meta.hot) {
    watchLook(read, (s) => {
      dress(mat, s, textures, place);
      // three reuses the program of an unchanged cache key without running onBeforeCompile, so the
      // triplanar values would stay. Dropping the GPU state runs it again on the next frame; the
      // program itself comes from the renderer's cache while another material still holds it.
      mat.dispose();
    });
  }
  return mat;
}

function dress(mat: THREE.MeshStandardMaterial, s: StoneMaterial, textures: ProceduralTextureSet, place: StonePlace): THREE.MeshStandardMaterial {
  mat.setValues(s.surface);
  const wet = s.wetRise !== undefined && place.waterY !== undefined ? { wetY: place.waterY + s.wetRise } : {};
  return applyTriplanarPBR(mat, {
    ...s.triplanar,
    ...wet,
    pbrSet: textures.pbr[s.texture],
    topPbrSet: s.topTexture && textures.pbr[s.topTexture],
  });
}
