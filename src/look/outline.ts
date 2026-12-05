// Outline hulls (atlas/outline.ts): each mesh whose look material matches a hull set gets a child
// that draws the same geometry from its back faces, pushed out along the normals in view space.
// The child follows the mesh (transform, visibility, instances) and casts no shadow. With no hull
// set (the default look) nothing is traversed or added.
import * as THREE from 'three';
import { look, watchProgram } from './layer';
import type { OutlineHull } from './atlas/outline';
import type { LambertUseId, StandardUseId, TriplanarUseId } from './atlas/uses';

type MaterialUseId = TriplanarUseId | StandardUseId | LambertUseId;

/** Marks a material as built for a use id, so a hull set can find its meshes. */
export function markLookUse(mat: THREE.Material, use: MaterialUseId): void {
  mat.userData.lookUse = use;
}

const HULL_VERT = /* glsl */ `#include <project_vertex>
	// The hull stands uHullWidth world units off the surface whatever the mesh's scale.
	vec3 hullNormal = normal;
	#ifdef USE_INSTANCING
	hullNormal = mat3( instanceMatrix ) * hullNormal;
	#endif
	mvPosition.xyz += normalize( normalMatrix * hullNormal ) * uHullWidth;
	gl_Position = projectionMatrix * mvPosition;`;

function hullMaterial(h: OutlineHull): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({ color: h.color, side: THREE.BackSide });
  mat.onBeforeCompile = (s) => {
    s.uniforms.uHullWidth = { value: h.width };
    s.vertexShader = `uniform float uHullWidth;\n${s.vertexShader.replace('#include <project_vertex>', HULL_VERT)}`;
  };
  mat.customProgramCacheKey = () => 'outlineHull';
  return mat;
}

const matches = (target: string, id: string) => (target.endsWith('.*') ? id.startsWith(target.slice(0, -1)) : target === id);

type Track = <T extends { dispose: () => void }>(obj: T) => T;

function addHulls(scene: THREE.Scene, sets: Record<string, OutlineHull>, track: Track): THREE.Object3D[] {
  const added: THREE.Object3D[] = [];
  for (const [name, h] of Object.entries(sets)) {
    if (!h.on?.length || h.color === undefined || h.width === undefined) {
      throw new Error(`outline.hulls.${name}: needs on, color and width`);
    }
    const mat = track(hullMaterial(h));
    const meshes: THREE.Mesh[] = [];
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      // A skinned or batched mesh draws differently from its geometry; a hull would not follow it.
      if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (o as THREE.BatchedMesh).isBatchedMesh) return;
      if (!mesh.geometry.attributes.normal) return;
      const hit = [mesh.material].flat().some((m) => {
        const use = m.userData.lookUse as MaterialUseId | undefined;
        if (use === undefined) return false;
        const material = look(use).material;
        return h.on.some((t) => matches(t, use) || matches(t, material));
      });
      if (hit) meshes.push(mesh);
    });
    for (const mesh of meshes) {
      const inst = mesh as THREE.InstancedMesh;
      let hull: THREE.Mesh;
      if (inst.isInstancedMesh) {
        const ih = new THREE.InstancedMesh(mesh.geometry, mat, inst.count);
        ih.instanceMatrix = inst.instanceMatrix;
        hull = ih;
      } else {
        hull = new THREE.Mesh(mesh.geometry, mat);
      }
      hull.name = `outline:${name}`;
      hull.castShadow = hull.receiveShadow = false;
      hull.matrixAutoUpdate = false;
      // Walk and pick rays hit the mesh itself, never its hull.
      hull.raycast = () => {};
      mesh.add(hull);
      added.push(hull);
    }
  }
  return added;
}

/** Adds the hull sets of the layer stack to the built scene. Runs once, after the scene is built. */
export function addOutlineHulls(scene: THREE.Scene, track: Track): void {
  const read = () => look('outline.hulls');
  const sets = read();
  const added = Object.keys(sets).length > 0 ? addHulls(scene, sets, track) : [];
  if (import.meta.hot) {
    // The hulls of each set are built once and kept (with their program), so a swap back only puts
    // them back on their meshes.
    const withParent = (hulls: THREE.Object3D[]) => hulls.map((h) => [h, h.parent!] as const);
    let now = withParent(added);
    const kept = new Map([[JSON.stringify(sets), now]]);
    watchProgram(read, (s) => {
      for (const [h] of now) h.removeFromParent();
      const key = JSON.stringify(s);
      const old = kept.get(key);
      // A section rebuilt since (dev/hotSection.ts) took its meshes out of the scene: the set is made again.
      const inScene = (o: THREE.Object3D) => {
        while (o.parent) o = o.parent;
        return o === scene;
      };
      now = old && old.every(([, parent]) => inScene(parent)) ? old : withParent(addHulls(scene, s, track));
      kept.set(key, now);
      for (const [h, parent] of now) parent.add(h);
    });
  }
}
