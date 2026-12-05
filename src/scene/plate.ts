import * as THREE from 'three';
import { SCENE_PARAMS } from './params';
import type { ProceduralTextureSet } from './textures';
import { BACKDROP_RENDER_ORDER } from './drawOrder';

// Top surface of the plate from the inner rim edge down to the well floor, as (radius, height).
// The lathe profile ends with these points; the soil wall rests its foot on them.
const PLATE_TOP_PROFILE: ReadonlyArray<[number, number]> = [
  [SCENE_PARAMS.plate.outerRadius * 0.962, 0.59],
  [SCENE_PARAMS.plate.outerRadius * 0.895, 0.34],
  [SCENE_PARAMS.plate.innerWellRadius * 1.015, 0.19],
  [SCENE_PARAMS.plate.innerWellRadius * 0.94, 0.13],
  [0.0, 0.13],
];

/** Height of the plate top surface at radius `r` (inside the rim). */
export function plateTopHeightAt(r: number): number {
  for (let i = 0; i < PLATE_TOP_PROFILE.length - 1; i++) {
    const [r0, y0] = PLATE_TOP_PROFILE[i];
    const [r1, y1] = PLATE_TOP_PROFILE[i + 1];
    if (r >= r1) return y0 + ((y1 - y0) * (r0 - Math.min(r, r0))) / (r0 - r1);
  }
  return PLATE_TOP_PROFILE[PLATE_TOP_PROFILE.length - 1][1];
}

/**
 * The ceramic plate the diorama stands on. It floats in the sky (src/scene/sky.ts): there is no
 * table under it, so it casts no shadow on anything.
 */
export function buildPlate(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): void {
  // Ceramic stoneware plate (LatheGeometry with outward-facing normals)
  const R = SCENE_PARAMS.plate.outerRadius;
  const rWell = SCENE_PARAMS.plate.innerWellRadius;
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.0, 0.01),
    new THREE.Vector2(rWell * 0.84, 0.01),
    new THREE.Vector2(rWell * 0.90, 0.05),
    // 0.25, not 0.34: with 0.34 the underside rose above the top surface between r = 8.3 and 8.76
    // (a shell with negative thickness), and the soil foot showed below the plate.
    new THREE.Vector2(R * 0.94, 0.25),
    new THREE.Vector2(R * 0.988, 0.50),
    new THREE.Vector2(R * 1.00, 0.59),
    new THREE.Vector2(R * 0.992, 0.65),
    ...PLATE_TOP_PROFILE.map(([r, y]) => new THREE.Vector2(r, y)),
  ];

  const plateGeo = track(new THREE.LatheGeometry(profile, 144));
  plateGeo.computeVertexNormals();

  // Satin glazed ceramic stoneware plate: crisp off-white glaze with kiln patina & soft specular rim sheen.
  const plateMat = track(new THREE.MeshStandardMaterial({
    color: SCENE_PARAMS.plate.baseColor,
    map: textures.plateColor,
    roughness: 0.46,
    metalness: 0.0,
    envMapIntensity: 0.90,
  }));

  const plateMesh = new THREE.Mesh(plateGeo, plateMat);
  plateMesh.renderOrder = BACKDROP_RENDER_ORDER;
  plateMesh.castShadow = false; // nothing below it to shade
  plateMesh.receiveShadow = true;
  scene.add(plateMesh);

}
