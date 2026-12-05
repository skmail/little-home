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

/**
 * One source part of a merged mesh: its index range (start, count, in index entries like a drawRange)
 * and what it was. Kept on the merged mesh as `userData.parts`, in index order, so a hit's triangle
 * says which part was hit. Metadata only: the merged geometry and its draw call do not change.
 */
export interface MergedPart {
  name: string;
  /** The source material's atlas use id (`userData.lookUse`), when it has one. */
  look?: string;
  start: number;
  count: number;
}

/** The source part of a merged mesh that holds triangle `faceIndex` (a raycast hit's), or null. */
export function mergedPartAt(mesh: THREE.Object3D, faceIndex: number | null | undefined): MergedPart | null {
  const parts = mesh.userData.parts as MergedPart[] | undefined;
  if (!parts?.length || faceIndex == null) return null;
  const at = faceIndex * 3;
  let lo = 0;
  let hi = parts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = parts[mid];
    if (at < p.start) hi = mid - 1;
    else if (at >= p.start + p.count) lo = mid + 1;
    else return p;
  }
  return null;
}
