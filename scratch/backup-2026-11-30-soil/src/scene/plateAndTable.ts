import * as THREE from 'three';
import { SCENE_PARAMS } from './params';
import { linearForDisplay } from './tone';
import type { ProceduralTextureSet } from './textures';

export function buildPlateAndTable(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): void {
  // Studio tabletop. The reference backdrop is one flat colour with one large soft shadow, so the
  // table is an unlit shader: an analytic disc shadow (fit to the reference shadow edge) plus
  // occlusion that deepens toward the plate. This costs one cheap full-screen-ish quad and no shadow map.
  const exposure = SCENE_PARAMS.tone.exposure;
  const P = SCENE_PARAMS.tableShadow;
  const tableGeo = track(new THREE.PlaneGeometry(160, 160));
  tableGeo.rotateX(-Math.PI / 2);
  const tableMat = track(new THREE.ShaderMaterial({
    uniforms: {
      uLit: { value: linearForDisplay(193, 180, 164, exposure) },
      uShade: { value: linearForDisplay(112, 113, 113, exposure) },
      uDeep: { value: linearForDisplay(44, 43, 38, exposure) },
      uCenter: { value: new THREE.Vector2(P.center[0], P.center[1]) },
      uRadius: { value: P.radius },
      uSoft: { value: P.softness },
    },
    vertexShader: /* glsl */ `
      varying vec2 vXZ;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vXZ = w.xz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uLit;
      uniform vec3 uShade;
      uniform vec3 uDeep;
      uniform vec2 uCenter;
      uniform float uRadius;
      uniform float uSoft;
      varying vec2 vXZ;
      void main() {
        float d = length(vXZ - uCenter);
        float s = 1.0 - smoothstep(uRadius - uSoft, uRadius + uSoft, d);
        float r = length(vXZ);
        float occ = 1.0 - smoothstep(10.4, 14.2, r);
        vec3 shade = mix(uShade, uDeep, occ * occ);
        gl_FragColor = vec4(mix(uLit, shade, s), 1.0);
      }
    `,
  }));
  const tableMesh = new THREE.Mesh(tableGeo, tableMat);
  scene.add(tableMesh);

  // Ceramic stoneware plate (LatheGeometry with outward-facing normals)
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

  // Weathered stoneware: matte glaze, no clearcoat and no mirror reflections (the reference plate
  // shows broad soft shading only).
  const plateMat = track(new THREE.MeshStandardMaterial({
    color: SCENE_PARAMS.plate.baseColor,
    map: textures.plateColor,
    roughness: 0.82,
    metalness: 0.0,
  }));

  const plateMesh = new THREE.Mesh(plateGeo, plateMat);
  plateMesh.castShadow = false; // the table shadow is analytic
  plateMesh.receiveShadow = true;
  scene.add(plateMesh);
}
