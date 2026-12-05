import * as THREE from 'three';
import { applyTriplanarPBR } from '../scene/triplanarPBR';
import type { ProceduralTextureSet } from '../scene/textures';
import { look } from './layer';
import type { StoneId } from './atlas/stone';

/** A new stone material from its resolved atlas entry. The caller owns it (and disposes it). */
export function stoneMaterial(id: StoneId, textures: ProceduralTextureSet): THREE.MeshStandardMaterial {
  const s = look(id);
  return applyTriplanarPBR(new THREE.MeshStandardMaterial(s.surface), {
    ...s.triplanar,
    pbrSet: textures.pbr[s.texture],
  });
}
