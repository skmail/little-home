import * as THREE from 'three';
import { onLookApply } from '../look/layer';

// Each split material's back half. A later split (dev: a hot-rebuilt section, dev/hotSection.ts) of a
// mesh that draws with a material split before (the river's water, now FrontSide) takes the same one.
const backs = new WeakMap<THREE.Material, THREE.Material>();

/** The back half of a material that a split made FrontSide. */
export function twoPassBack(front: THREE.Material): THREE.Material | undefined {
  return backs.get(front);
}

/**
 * three.js draws a transparent DoubleSide material in two passes per object, back faces then front
 * faces, and flips `material.side` with `needsUpdate` around each pass. Every such draw therefore
 * re-resolves its program (getParameters + cache-key string): measured 2026-12-04 in the classic
 * orbit view, the six water meshes did that 12 times a frame and left ~110 KB of garbage a frame.
 *
 * This makes the same two draws without the flips: the mesh keeps the back faces (a BackSide clone
 * of its material) and a child with the same geometry draws the front faces with the original
 * material, now FrontSide. The child sits at the parent's origin, so its sort depth is the parent's,
 * and it is created later, so its id is higher: three's transparent sort (renderOrder, depth, id)
 * draws it right after the parent, the order of the two built-in passes.
 *
 * Run it once the scene is built and after anything that identifies meshes by material identity
 * (the walk grid). Transmissive materials take another path in three and are left alone.
 */
export function splitTwoPassTransparent(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T
): number {
  const targets: THREE.Mesh[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    // Plain meshes only: a Mesh child could not carry instancing or skinning.
    if (!mesh.isMesh || mesh.constructor !== THREE.Mesh || Array.isArray(mesh.material)) return;
    const m = mesh.material;
    const transmission = (m as THREE.MeshPhysicalMaterial).transmission ?? 0;
    if ((m.transparent && m.side === THREE.DoubleSide && !m.forceSinglePass && transmission === 0) || backs.has(m)) targets.push(mesh);
  });

  const backOf = new Map<THREE.Material, THREE.Material>();
  for (const mesh of targets) {
    const front = mesh.material as THREE.Material;
    let back = backOf.get(front) ?? backs.get(front);
    if (!back) {
      back = track(front.clone());
      // clone() copies neither the shader hooks nor (for ShaderMaterial) the uniform objects that
      // the scene animates; share them, so both halves draw the same shader with the same values.
      back.onBeforeCompile = front.onBeforeCompile;
      back.customProgramCacheKey = front.customProgramCacheKey;
      if ((front as THREE.ShaderMaterial).isShaderMaterial) {
        (back as THREE.ShaderMaterial).uniforms = (front as THREE.ShaderMaterial).uniforms;
      }
      back.side = THREE.BackSide;
      backOf.set(front, back);
      backs.set(front, back);
    }
    const frontMesh = new THREE.Mesh(mesh.geometry, front);
    frontMesh.name = `${mesh.name}Front`;
    frontMesh.renderOrder = mesh.renderOrder;
    frontMesh.frustumCulled = mesh.frustumCulled;
    frontMesh.layers.mask = mesh.layers.mask;
    frontMesh.receiveShadow = mesh.receiveShadow;
    // The depth pass draws the parent's geometry already; a second caster would only add cost.
    frontMesh.castShadow = false;
    mesh.material = back;
    mesh.add(frontMesh);
  }
  for (const front of backOf.keys()) front.side = THREE.FrontSide;
  if (import.meta.hot) {
    // A look swap changes the front material only: its back half follows it, values and shader
    // hooks, and takes a new program when the front's version changed.
    const seen = new Map([...backOf.keys()].map((f) => [f, f.version]));
    onLookApply(() => {
      for (const [front, back] of backOf) {
        follow(front, back);
        if (seen.get(front) !== front.version) back.needsUpdate = true;
        seen.set(front, front.version);
      }
    });
  }
  return targets.length;
}

// Material fields a back half keeps as its own.
const OWN = new Set(['uuid', 'side', 'userData', 'version', '_listeners']);

/** Dev: puts the front material's fields on its back half (shared objects: colours, maps, uniforms). */
function follow(front: THREE.Material, back: THREE.Material): void {
  const f = front as unknown as Record<string, unknown>;
  const b = back as unknown as Record<string, unknown>;
  for (const k of Object.keys(f)) if (!OWN.has(k)) b[k] = f[k];
  back.customProgramCacheKey = front.customProgramCacheKey;
}
