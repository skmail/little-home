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

export interface VariantContext {
  THREE: typeof THREE_NS;
  scene: THREE_NS.Scene;
  camera: THREE_NS.PerspectiveCamera;
  renderer: THREE_NS.WebGLRenderer;
  /** The object the user picked with 🎯 in their last message, if any. */
  target: { object: THREE_NS.Object3D; point: THREE_NS.Vector3; name: string } | null;
  /** A point on the terrain (under plants and grass) at x, z, raised by `lift`. Use it as `at`. */
  groundAt(x: number, z: number, lift?: number): THREE_NS.Vector3;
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
