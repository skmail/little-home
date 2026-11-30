// World-space placement of every landmark, measured from the reference through the fitted camera.
// All modules read positions from here so that moving a landmark also moves its clearings,
// paths and props.

export const LAYOUT = {
  mainHouse: { x: -3.7, z: -0.75, rotY: 0.98 },
  cottage: { x: -4.55, z: 2.25, rotY: -0.62 },
  mill: { x: -1.72, z: -0.72, rotY: -0.42 },
  bridge: { x: 1.77, z: 2.3, rotY: -0.22, baseY: 0.72 },
  castle: { x: 6.3, z: -1.0, rotY: -0.36, baseY: 1.78, scale: 1.2 },
  crag: { x: 6.3, z: -0.85 },
  eddy: { x: -1.65, z: 5.45 },
  yard: { x: -1.7, z: 0.6 },
} as const;

// Mill tailrace: wheel pit -> river. The last point is inside the river water, past the left bank,
// so the channel cuts through the bank and the stream ends under the river surface.
export const TAILRACE: ReadonlyArray<[number, number]> = [
  [-0.84, -0.26],
  [-0.3, -0.05],
  [0.3, 0.0],
  [0.9, -0.12],
  [1.5, -0.3],
  [1.84, -0.4],
];
// Half-width of the tailrace water ribbon. The carved channel is narrower, so the ground closes over its edges.
export const TAILRACE_HALF_WIDTH = 0.3;

/** Signed-box test in a landmark's local frame (same convention as Object3D.rotation.y). */
export function insideFootprint(
  x: number,
  z: number,
  lm: { x: number; z: number; rotY: number },
  halfW: number,
  halfD: number
): boolean {
  const dx = x - lm.x;
  const dz = z - lm.z;
  const c = Math.cos(lm.rotY);
  const s = Math.sin(lm.rotY);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  return Math.abs(lx) < halfW && Math.abs(lz) < halfD;
}
