import * as THREE from 'three';
import { applyTriplanarPBR, type TriplanarSurface } from '../scene/triplanarPBR';
import type { ProceduralTextureSet } from '../scene/textures';
import { look, watchLook } from './layer';
import type { StandardMaterial, TriplanarMaterial } from './atlas/surface';
import type { StandardUseId, TriplanarUseId } from './atlas/uses';

/** Facts of the place that are not look: they come from the scene's geometry. */
export interface TriplanarPlace {
  /** The water level at the place. A material with `wetRise` is damp up to waterY + wetRise. */
  waterY?: number;
}

/** A new triplanar material (stone, roof) for a place (a use id), from its resolved atlas entry. The caller owns it (and disposes it). */
export function triplanarMaterial(use: TriplanarUseId, textures: ProceduralTextureSet, place: TriplanarPlace = {}): THREE.MeshStandardMaterial {
  const read = () => {
    const m = look(look(use).material);
    return { m, surface: look(m.surface) };
  };
  const r = read();
  const mat = dress(new THREE.MeshStandardMaterial(), r.m, r.surface, textures, place);
  if (import.meta.hot) {
    watchLook(read, (s) => {
      dress(mat, s.m, s.surface, textures, place);
      // three reuses the program of an unchanged cache key without running onBeforeCompile, so the
      // triplanar values would stay. Dropping the GPU state runs it again on the next frame; the
      // program itself comes from the renderer's cache while another material still holds it.
      // A changed surface re-dresses every material of that surface in the same swap, so none
      // holds the old program and it compiles again.
      mat.dispose();
    });
  }
  return mat;
}

function dress(
  mat: THREE.MeshStandardMaterial,
  s: TriplanarMaterial,
  surface: TriplanarSurface,
  textures: ProceduralTextureSet,
  place: TriplanarPlace
): THREE.MeshStandardMaterial {
  mat.setValues(s.standard);
  const wet = s.wetRise !== undefined && place.waterY !== undefined ? { wetY: place.waterY + s.wetRise } : {};
  return applyTriplanarPBR(mat, {
    ...s.triplanar,
    ...wet,
    surface,
    // The id without its area: the program cache key part (one program per surface).
    surfaceName: s.surface.slice('surface.'.length),
    pbrSet: textures.pbr[s.texture],
    topPbrSet: s.topTexture && textures.pbr[s.topTexture],
  });
}

/** The texture maps of a standard material: not look yet, so the place passes them. */
export type StandardMaps = Pick<
  THREE.MeshStandardMaterialParameters,
  'map' | 'normalMap' | 'roughnessMap' | 'bumpMap' | 'emissiveMap'
>;

/** A new standard material (wood, metal) for a place (a use id), from its resolved atlas entry. The caller owns it. */
export function standardMaterial(use: StandardUseId, maps: StandardMaps = {}): THREE.MeshStandardMaterial {
  const read = () => look(look(use).material);
  const mat = new THREE.MeshStandardMaterial(maps);
  setStandard(mat, read());
  if (import.meta.hot) {
    watchLook(read, (s) => {
      setStandard(mat, s);
      // vertexColors or a new emissive changes the program; plain values would not need it.
      mat.needsUpdate = true;
    });
  }
  return mat;
}

function setStandard(mat: THREE.MeshStandardMaterial, s: StandardMaterial): void {
  const { normalScale, ...values } = s;
  mat.setValues(values);
  if (normalScale !== undefined) mat.normalScale.setScalar(normalScale);
}
