import type * as THREE_NS from 'three';

// The contract of a variant module (src/dev/variants/<set>/<name>.ts), dev only. Claude writes one
// file per variation and pushes it with the game_show_variant MCP tool. See docs/game-bridge.md.
//
//   import type { Variant } from '../../variantApi';
//   export default {
//     label: 'Mossy boulder',
//     apply(ctx) {
//       const { THREE } = ctx;
//       const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.4, 2), new THREE.MeshStandardMaterial({ color: '#7a7468' }));
//       ctx.add(rock, { at: ctx.target?.point ?? ctx.groundAt(1, 2, 0.2) });
//     },
//   } satisfies Variant;
//
// Everything made through ctx (add, replace, set, onFrame) is undone when the user switches to
// another variant of the set or to Original. Other changes: return an undo function from apply.

export type Vec3 = THREE_NS.Vector3 | [number, number, number];

export interface PbrMapPixel {
  r: number;
  g: number;
  b: number;
  rough?: number;
  height?: number;
}

export interface PbrMapsOptions {
  normalStrength?: number;
  wrapS?: 'repeat' | 'clamp';
  wrapT?: 'repeat' | 'clamp';
}

export interface PbrMapsResult {
  map: THREE_NS.CanvasTexture;
  roughnessMap: THREE_NS.CanvasTexture;
  normalMap: THREE_NS.CanvasTexture;
}

export interface VariantTarget {
  /** 'object': a picked object. 'point' | 'path' | 'area': a mark drawn on the ground. 'brush': a
   *  patch painted on one object (object, instanceId, faces). */
  kind: 'object' | 'point' | 'path' | 'area' | 'brush';
  /** The picked or painted object; null for ground marks. A brush mark names the mesh itself. */
  object: THREE_NS.Object3D | null;
  /** The painted instance of an InstancedMesh, for a brush mark. */
  instanceId?: number;
  /** The exact point clicked on the object; a ground mark's center; a painted patch's center. */
  point: THREE_NS.Vector3;
  /** On the ground, in the order clicked (an area is closed); [point] for an object; the dabs of a brush. */
  points: THREE_NS.Vector3[];
  /** A brush mark: the indices of the triangles painted on (in the mesh geometry). */
  faces?: number[];
  name: string;
  /** As written in the message, without the @: e.g. "bridge_merged", "bushFoliage#705", "area1". */
  tag: string;
}

export interface VariantContext {
  THREE: typeof THREE_NS;
  scene: THREE_NS.Scene;
  camera: THREE_NS.PerspectiveCamera;
  renderer: THREE_NS.WebGLRenderer;
  /** The first object the user named with @ in their last message, if any. */
  target: VariantTarget | null;
  /** Every object the user named with @ in their last message, in the order they wrote them
   *  ("connect @a to @b": targets[0] is a, targets[1] is b). target is targets[0]. */
  targets: VariantTarget[];
  /** A point on the terrain (under plants and grass) at x, z, raised by `lift`. Use it as `at`. */
  groundAt(x: number, z: number, lift?: number): THREE_NS.Vector3;
  /** Unit terrain surface normal at x, z (useful to align props to local slope). */
  groundNormalAt(x: number, z: number): THREE_NS.Vector3;
  /**
   * Patches a MeshStandardMaterial with the scene's shared terrain contact blend (uGroundMap),
   * upward olive moss and fine world-space grain so grounded/buried props fuse into dirt/grass
   * without custom GLSL or skirt meshes.
   */
  applyGroundBlend(
    material: THREE_NS.MeshStandardMaterial,
    opts?: { height?: number; strength?: number; moss?: number; grain?: number }
  ): THREE_NS.MeshStandardMaterial;
  /**
   * Clones an existing scene material by atlas use id (e.g. 'castle.stepRock'), atlas material id
   * (e.g. 'stone.buriedFieldRock'), or material name, preserving triplanar/ground-blend shaders.
   * Auto-disposed on undo.
   */
  material(id: string, opts?: { color?: THREE_NS.ColorRepresentation; roughness?: number }): THREE_NS.Material;
  /**
   * Generates albedo, roughness and Sobel tangent-space normal CanvasTextures from a pixel callback
   * (r/g/b in 0..255, rough/height in 0..1). All textures are auto-disposed on undo.
   */
  makePbrMaps(
    size: number,
    sample: (u: number, v: number, x: number, y: number) => PbrMapPixel,
    opts?: PbrMapsOptions
  ): PbrMapsResult;
  /** Registers geometries, materials, or textures for automatic .dispose() on undo. Returns the item. */
  track<T extends { dispose(): void }>(resource: T): T;
  /** Deterministic PRNG and 2D noise helpers from src/scene/noise.ts (no local boilerplate needed). */
  noise: {
    mulberry32(seed: number): () => number;
    hash2(ix: number, iy: number, seed?: number): number;
    valueNoise2D(x: number, y: number, seed?: number): number;
    fbm2D(x: number, y: number, octaves?: number, seed?: number): number;
    ridged2D(x: number, y: number, octaves?: number, seed?: number): number;
  };
  /** Ground points for placing things: random inside an area (at least `spacing` apart, the same
   *  points every time for a `seed`), evenly along a path, the spot itself for a point. */
  pointsIn(target: VariantTarget, count: number, opts?: { spacing?: number; seed?: number }): THREE_NS.Vector3[];
  /** Whether x, z is inside an area target. */
  inside(target: VariantTarget, x: number, z: number): boolean;
  /** First object with this name (scene.getObjectByName). */
  find(name: string): THREE_NS.Object3D | undefined;
  /** Every object whose name matches. */
  findAll(test: string | RegExp | ((o: THREE_NS.Object3D) => boolean)): THREE_NS.Object3D[];
  /** Adds to the scene (or `parent`); `at` sets the world position. The camera frames it. */
  add<T extends THREE_NS.Object3D>(object: T, opts?: { at?: Vec3; parent?: THREE_NS.Object3D }): T;
  /** Hides `original` and puts `replacement` in its place (same parent and transform unless keepTransform). */
  replace<T extends THREE_NS.Object3D>(original: string | THREE_NS.Object3D, replacement: T, opts?: { keepTransform?: boolean }): T;
  /** Sets obj[key] = value (dot path allowed: 'material.color'), restored on undo. Values are cloned when they have .clone(). */
  set(obj: object, key: string, value: unknown): void;
  /** Runs every frame while the variant is shown. */
  onFrame(fn: (dt: number, time: number) => void): void;
  /** What the camera should frame (default: what add/replace put in). */
  focus(what: THREE_NS.Object3D | Vec3, radius?: number): void;
  /**
   * Shows a look: makes `names` (files in src/look/effects/) the effect stack, live, and puts the
   * old stack back on undo. Rejects when the effect changes an id that only a reload can show.
   */
  useEffects(names: string[]): Promise<void>;
}

export interface Variant {
  label: string;
  /** Called when the user views this variant. May return an undo for changes made outside ctx. */
  apply(ctx: VariantContext): void | (() => void) | Promise<void | (() => void)>;
}
