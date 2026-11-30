import * as THREE from 'three';

// Inverse of the display transform (exposure -> ACES filmic -> sRGB) used by the OutputPass.
// Surfaces that must land on an exact measured reference colour (backdrop, table shadow)
// are authored as display sRGB and converted with this to scene-linear radiance.

const ACES_IN = new THREE.Matrix3().set(
  0.59719, 0.35458, 0.04823,
  0.076, 0.90834, 0.01566,
  0.0284, 0.13383, 0.83777
);
const ACES_OUT = new THREE.Matrix3().set(
  1.60475, -0.53108, -0.07367,
  -0.10208, 1.10813, -0.00605,
  -0.00327, -0.07276, 1.07602
);
const ACES_IN_INV = ACES_IN.clone().invert();
const ACES_OUT_INV = ACES_OUT.clone().invert();

function invFit(y: number): number {
  // Solve (v*(v+0.0245786)-0.000090537) / (v*(0.983729*v+0.432951)+0.238081) = y for v >= 0.
  const a = 1 - 0.983729 * y;
  const b = 0.0245786 - 0.432951 * y;
  const c = -(0.000090537 + 0.238081 * y);
  return (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
}

/** Scene-linear colour that the output transform maps to the given display sRGB (0-255). */
export function linearForDisplay(r: number, g: number, b: number, exposure: number): THREE.Color {
  const lin = new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  const v = new THREE.Vector3(lin.r, lin.g, lin.b).applyMatrix3(ACES_OUT_INV);
  v.set(invFit(v.x), invFit(v.y), invFit(v.z)).applyMatrix3(ACES_IN_INV).multiplyScalar(0.6 / exposure);
  return new THREE.Color(Math.max(0, v.x), Math.max(0, v.y), Math.max(0, v.z));
}
