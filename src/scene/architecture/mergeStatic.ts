// Static draw-call batching: merges non-instanced meshes sharing a material inside a group.
import * as THREE from 'three';
import { mergeIndexed, mergePart, type MergedPart } from '../mergeParts';

/** A part's own name, else the nearest named group between it and the merge root, else ''. */
function partName(m: THREE.Object3D, root: THREE.Object3D): string {
  for (let p: THREE.Object3D | null = m; p && p !== root; p = p.parent) if (p.name) return p.name;
  return '';
}

/**
 * Merges static non-instanced meshes sharing the same material inside a building/prop group
 * into a single draw call while keeping transforms local to `root` so object-local triplanar
 * masonry/wood coordinates stay 100% intact.
 */
export function mergeStaticMeshesByMaterial(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude?: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const buckets = new Map<
    string,
    {
      mat: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      meshes: THREE.Mesh[];
    }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextMatId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude?.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextMatId++;
          matIds.set(mat, mid);
        }
        const hasUv = !!geo.attributes.uv;
        const hasCol = !!geo.attributes.color;
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${hasUv ? 1 : 0}_${hasCol ? 1 : 0}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, meshes: [] };
          buckets.set(key, b);
        }
        b.meshes.push(obj);
      }
    }
    for (const child of [...obj.children]) walk(child);
  };
  walk(root);

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    // Which index range came from which part, for the picker and the debug report. mergeIndexed
    // keeps the parts in order, and a part's index count is its vertex count when it has no index.
    const parts: MergedPart[] = [];
    let start = 0;
    for (const m of b.meshes) {
      const src = mergePart(m.geometry);
      const count = src.index ? src.index.count : src.attributes.position.count;
      const look = (m.material as THREE.Material).userData.lookUse as string | undefined;
      parts.push({ name: partName(m, root), ...(look ? { look } : {}), start, count });
      start += count;
      // Keep only consistent standard attributes so mergeGeometries never rejects mismatched extra attrs
      for (const attrName of Object.keys(src.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv' && attrName !== 'color') {
          src.deleteAttribute(attrName);
        }
      }
      if (!src.attributes.normal) src.computeVertexNormals();
      relMat.multiplyMatrices(invRoot, m.matrixWorld);
      src.applyMatrix4(relMat);
      geos.push(src);
      m.parent?.remove(m);
    }
    const merged = mergeIndexed(geos, false);
    for (const g of geos) g.dispose();
    if (merged) {
      track(merged);
      const mergedMesh = new THREE.Mesh(merged, b.mat);
      mergedMesh.name = `${root.name || 'group'}_merged`;
      mergedMesh.castShadow = b.castShadow;
      mergedMesh.receiveShadow = b.receiveShadow;
      mergedMesh.userData.parts = parts;
      root.add(mergedMesh);
    }
  }
}
