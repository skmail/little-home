import * as THREE from 'three';
import { SCENE_PARAMS } from './params';
import { look } from '../look/layer';
import { linearForDisplay } from './tone';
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

export interface PlateAndTableRefs {
  setNight: (nightE: number) => void;
}

export function buildPlateAndTable(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): PlateAndTableRefs {
  // Studio tabletop. The reference backdrop is one flat colour with one large soft shadow, so the
  // table is an unlit shader: an analytic disc shadow (fit to the reference shadow edge) plus
  // occlusion that deepens toward the plate. This costs one cheap full-screen-ish quad and no shadow map.
  const exposure = look('light.exposure');
  const P = SCENE_PARAMS.tableShadow;
  const dayLit = linearForDisplay(193, 180, 164, exposure);
  const dayShade = linearForDisplay(112, 113, 113, exposure);
  const dayDeep = linearForDisplay(44, 43, 38, exposure);
  const duskLit = linearForDisplay(86, 68, 80, exposure);
  const duskShade = linearForDisplay(42, 36, 48, exposure);
  const duskDeep = linearForDisplay(18, 16, 22, exposure);
  const nightLit = linearForDisplay(16, 23, 38, exposure);
  const nightShade = linearForDisplay(8, 12, 22, exposure);
  const nightDeep = linearForDisplay(3, 5, 10, exposure);

  const tableGeo = track(new THREE.PlaneGeometry(160, 160));
  tableGeo.rotateX(-Math.PI / 2);
  const tableMat = track(new THREE.ShaderMaterial({
    uniforms: {
      uLit: { value: dayLit.clone() },
      uShade: { value: dayShade.clone() },
      uDeep: { value: dayDeep.clone() },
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
  tableMesh.renderOrder = BACKDROP_RENDER_ORDER;
  scene.add(tableMesh);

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
  plateMesh.castShadow = false; // the table shadow is analytic
  plateMesh.receiveShadow = true;
  scene.add(plateMesh);

  return {
    setNight: (e: number) => {
      // Smooth 2-stage Day -> Dusk -> Midnight studio tabletop color & shadow shift
      if (e <= 0.5) {
        const k = e * 2.0;
        tableMat.uniforms.uLit.value.copy(dayLit).lerp(duskLit, k);
        tableMat.uniforms.uShade.value.copy(dayShade).lerp(duskShade, k);
        tableMat.uniforms.uDeep.value.copy(dayDeep).lerp(duskDeep, k);
      } else {
        const k = (e - 0.5) * 2.0;
        tableMat.uniforms.uLit.value.copy(duskLit).lerp(nightLit, k);
        tableMat.uniforms.uShade.value.copy(duskShade).lerp(nightShade, k);
        tableMat.uniforms.uDeep.value.copy(duskDeep).lerp(nightDeep, k);
      }
      // Shift tabletop disc shadow smoothly as sun arcs into moonlight
      tableMat.uniforms.uCenter.value.set(
        P.center[0] + (1.45 - P.center[0]) * e,
        P.center[1] + (2.15 - P.center[1]) * e
      );
    },
  };
}
