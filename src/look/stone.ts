import * as THREE from 'three';
import { applyTriplanarPBR } from '../scene/triplanarPBR';
import type { ProceduralTextureSet } from '../scene/textures';
import { look, watchLook } from './layer';
import type { StoneMaterial } from './atlas/stone';
import type { StoneUseId } from './atlas/uses';

/** A new stone material for a place (a use id), from its resolved atlas entry. The caller owns it (and disposes it). */
export function stoneMaterial(use: StoneUseId, textures: ProceduralTextureSet): THREE.MeshStandardMaterial {
  const read = () => look(look(use).material);
  const mat = dress(new THREE.MeshStandardMaterial(), read(), textures);
  if (import.meta.hot) {
    watchLook(read, (s) => {
      dress(mat, s, textures);
      // three reuses the program of an unchanged cache key without running onBeforeCompile, so the
      // triplanar values would stay. Dropping the GPU state runs it again on the next frame; the
      // program itself comes from the renderer's cache while another material still holds it.
      mat.dispose();
    });
  }
  return mat;
}

function dress(mat: THREE.MeshStandardMaterial, s: StoneMaterial, textures: ProceduralTextureSet): THREE.MeshStandardMaterial {
  mat.setValues(s.surface);
  return applyTriplanarPBR(mat, { ...s.triplanar, pbrSet: textures.pbr[s.texture] });
}
