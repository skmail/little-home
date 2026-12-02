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
  modernBuilding: { x: -3.35, z: -0.20, rotY: 1.04 },
  rocket: { x: 6.52, z: 0.25, rotY: -0.26, baseY: 1.44 },
} as const;

// Mill headrace leat: branches cleanly off the calm upper river pool WELL ABOVE the upper waterfall lip (z ~ -5.95)
// and flows downhill across the meadow straight into the mill's wooden breastshot sluice chute!
export const HEADRACE: ReadonlyArray<[number, number]> = [
  [2.72, -5.95],
  [1.92, -5.12],
  [1.05, -3.95],
  [0.32, -2.75],
  [-0.12, -1.85],
  [-0.39, -1.13],
];
export const HEADRACE_HALF_WIDTH = 0.34;

// Millpond basin directly under the waterwheel, draining seamlessly into the tailrace -> river.
export const MILL_POND = { x: -0.70, z: -0.20, r: 0.82 } as const;

// Mill tailrace: starts inside the stone wheel pit under the waterwheel -> flows cleanly into the river.
export const TAILRACE: ReadonlyArray<[number, number]> = [
  [-0.96, -0.34],
  [-0.62, -0.18],
  [-0.24, -0.04],
  [0.32, 0.0],
  [0.92, -0.12],
  [1.50, -0.30],
  [1.84, -0.40],
];
// Half-width of the tailrace water ribbon. The carved channel is narrower, so the ground closes over its edges.
export const TAILRACE_HALF_WIDTH = 0.30;

// Continuous natural side brook for `?scene=modern` (replaces the split mill headrace/wheelpit/tailrace
// with one seamless curving stream that stays cleanly clear of the modern building's front steps!).
export const MODERN_BROOK: ReadonlyArray<[number, number]> = [
  [2.72, -5.95],
  [1.92, -5.12],
  [1.05, -3.95],
  [0.32, -2.75],
  [-0.06, -1.80],
  [-0.22, -1.04],
  [-0.04, -0.40],
  [0.42, -0.06],
  [1.00, -0.14],
  [1.52, -0.30],
  [1.86, -0.40],
];
export const MODERN_BROOK_HALF_WIDTH = 0.33;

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
