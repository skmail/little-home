import * as THREE from 'three';
import { SCENE_PARAMS } from './params';
import type { ProceduralTextureSet } from './textures';

export function buildPlateAndTable(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): void {
  // Seamless studio tabletop (unlit exact warm taupe matching scene.background with zero tone-shift seam!)
  const tableGeo = track(new THREE.PlaneGeometry(160, 160));
  tableGeo.rotateX(-Math.PI / 2);
  const tableMat = track(new THREE.MeshBasicMaterial({
    color: SCENE_PARAMS.table.color,
    toneMapped: false,
  }));
  const tableMesh = new THREE.Mesh(tableGeo, tableMat);
  scene.add(tableMesh);

  // Soft studio contact + bottom-left cast shadow plane (40x40 matching tableShadow world span)
  const shadowGeo = track(new THREE.PlaneGeometry(40, 40));
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = track(new THREE.MeshBasicMaterial({
    map: textures.tableShadow,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    opacity: SCENE_PARAMS.table.shadowOpacity,
  }));
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  shadowMesh.position.y = 0.004;
  scene.add(shadowMesh);

  // Ceramic stoneware plate (LatheGeometry with proper outward-facing normals)
  const R = SCENE_PARAMS.plate.outerRadius;
  const rWell = SCENE_PARAMS.plate.innerWellRadius;
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.0, 0.01),
    new THREE.Vector2(rWell * 0.84, 0.01),
    new THREE.Vector2(rWell * 0.90, 0.05),
    new THREE.Vector2(R * 0.94, 0.34),
    new THREE.Vector2(R * 0.988, 0.50),
    new THREE.Vector2(R * 1.00, 0.59),
    new THREE.Vector2(R * 0.992, 0.65),
    new THREE.Vector2(R * 0.962, 0.59),
    new THREE.Vector2(R * 0.895, 0.34),
    new THREE.Vector2(rWell * 1.015, 0.19),
    new THREE.Vector2(rWell * 0.94, 0.13),
    new THREE.Vector2(0.0, 0.13),
  ];

  const plateGeo = track(new THREE.LatheGeometry(profile, 144));
  plateGeo.computeVertexNormals();

  // Handcrafted glazed stoneware ceramic plate catching genuine HDRI studio & sky reflections!
  const plateMat = track(new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: textures.plateColor,
    roughnessMap: textures.plateRoughness,
    roughness: 0.30,
    metalness: 0.02,
    clearcoat: 0.80,
    clearcoatRoughness: 0.14,
    reflectivity: 0.72,
  }));

  const plateMesh = new THREE.Mesh(plateGeo, plateMat);
  plateMesh.castShadow = false; // Handled by soft studio shadow plane so no harsh sharp edges on table
  plateMesh.receiveShadow = true; // Receives soft shadows from the trees, cottages & island rim!
  scene.add(plateMesh);
}
