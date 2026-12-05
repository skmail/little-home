import type * as THREE from 'three';

/**
 * A part of the scene that moves while the game runs and that the first-person walker both bumps
 * into and clicks: a door leaf. The walker's colliders are baked once at load, so a moving part
 * cannot be in them; it carries its own solid instead, which the walker reads where the part is now.
 */
export interface WalkerMover {
  /** The part's solid in its own (local) space: a few triangles, not its render mesh. */
  solid: THREE.BufferGeometry;
  /** A click on the part from up close. */
  use: () => void;
}

const KEY = 'walkerMover';

export function markWalkerMover(obj: THREE.Object3D, mover: WalkerMover): void {
  obj.userData[KEY] = mover;
}

export function walkerMoverOf(obj: THREE.Object3D): WalkerMover | undefined {
  return obj.userData[KEY] as WalkerMover | undefined;
}

/** The object marked as a mover that `obj` belongs to (itself or an ancestor), if any. */
export function moverRootOf(obj: THREE.Object3D): THREE.Object3D | null {
  for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
    if (walkerMoverOf(cur)) return cur;
  }
  return null;
}
