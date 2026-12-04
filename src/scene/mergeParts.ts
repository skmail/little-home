import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * A copy of `src` to merge. It keeps its index when it has normals, so vertices the part shares stay
 * shared: the merge helpers used to flatten every part (toNonIndexed) to suit mergeGeometries, which
 * left each triangle its own three vertices (measured 2026-12-04: castle_merged 151,200 vertices of
 * which 25,500 differ). A part without normals is flattened as before, so the normals its caller
 * computes stay per face. Either way the triangles and their vertex values are the same.
 */
export function mergePart(src: THREE.BufferGeometry): THREE.BufferGeometry {
  if (src.index && !src.attributes.normal) return src.toNonIndexed();
  // Not src.clone(): that runs `new src.constructor()` first, and a RoundedBoxGeometry builds a whole
  // default box there before copy() replaces it (measured 2026-12-04: 72 ms of the train's signal towers).
  return new THREE.BufferGeometry().copy(src);
}

/** mergeGeometries for a mix of indexed and non-indexed parts: a non-indexed part gets the index 0..n-1. */
export function mergeIndexed(geos: THREE.BufferGeometry[], useGroups = false): THREE.BufferGeometry | null {
  if (geos.some((g) => g.index)) {
    for (const g of geos) {
      if (g.index) continue;
      const n = g.attributes.position.count;
      const index = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
      for (let i = 0; i < n; i++) index[i] = i;
      g.setIndex(new THREE.BufferAttribute(index, 1));
    }
  }
  return mergeGeometries(geos, useGroups);
}
