import * as THREE from 'three';
import { SCENE_PARAMS } from './params';
import { look, watchLook } from '../look/layer';
import { linearForDisplay } from './tone';
import type { ProceduralTextureSet } from './textures';
import type { TableShadow } from '../look/atlas/table';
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

// The table's fragment text. A shadow with a reach (table.shadow) is a capsule: the distance runs to
// the segment from the centre along uReach. Without one the text is the plain disc, so it declares
// nothing more (the default program keeps its source).
function tableFragment(shadow: TableShadow): string {
  const reach = shadow.reach[0] !== 0 || shadow.reach[1] !== 0;
  return /* glsl */ `
      uniform vec3 uLit;
      uniform vec3 uShade;
      uniform vec3 uDeep;
      uniform vec2 uCenter;
      uniform float uRadius;
      uniform float uSoft;${reach ? '\n      uniform vec2 uReach;' : ''}
      varying vec2 vXZ;
      void main() {
        ${reach
          ? 'vec2 p = vXZ - uCenter;\n        float d = length(p - uReach * clamp(dot(p, uReach) / max(dot(uReach, uReach), 1e-6), 0.0, 1.0));'
          : 'float d = length(vXZ - uCenter);'}
        float s = 1.0 - smoothstep(uRadius - uSoft, uRadius + uSoft, d);
        float r = length(vXZ);
        float occ = 1.0 - smoothstep(10.4, 14.2, r);
        vec3 shade = mix(uShade, uDeep, occ * occ);
        gl_FragColor = vec4(mix(uLit, shade, s), 1.0);
      }
    `;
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
  // The table's colours, set against the exposure (table.top, light.exposure).
  const readTop = () => {
    const exposure = look('light.exposure');
    const top = look('table.top');
    const linear = (hex: number) => linearForDisplay((hex >> 16) & 255, (hex >> 8) & 255, hex & 255, exposure);
    return [top.day, top.dusk, top.night].flatMap((t) => [linear(t.lit), linear(t.shade), linear(t.deep)]);
  };
  // The shadow's shape (table.shadow).
  let shadow = look('table.shadow');
  const [dayLit, dayShade, dayDeep, duskLit, duskShade, duskDeep, nightLit, nightShade, nightDeep] = readTop();

  const tableGeo = track(new THREE.PlaneGeometry(160, 160));
  tableGeo.rotateX(-Math.PI / 2);
  const tableMat = track(new THREE.ShaderMaterial({
    uniforms: {
      uLit: { value: dayLit.clone() },
      uShade: { value: dayShade.clone() },
      uDeep: { value: dayDeep.clone() },
      uCenter: { value: new THREE.Vector2(...shadow.center) },
      uRadius: { value: shadow.radius },
      uSoft: { value: shadow.softness },
    },
    vertexShader: /* glsl */ `
      varying vec2 vXZ;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vXZ = w.xz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: tableFragment(shadow),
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

  let nightNow = 0;
  const setNight = (e: number) => {
    nightNow = e;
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
    // Shift tabletop disc shadow smoothly as sun arcs into moonlight; a long shadow's reach fades out.
    const [cx, cz] = shadow.center;
    const [nx, nz] = shadow.nightCenter;
    tableMat.uniforms.uCenter.value.set(cx + (nx - cx) * e, cz + (nz - cz) * e);
    tableMat.uniforms.uReach?.value.set(shadow.reach[0] * (1 - e), shadow.reach[1] * (1 - e));
  };
  // The reach uniform only when the text declares it. Values at the current time of day.
  const setShadow = (s: TableShadow) => {
    shadow = s;
    if (s.reach[0] !== 0 || s.reach[1] !== 0) tableMat.uniforms.uReach ??= { value: new THREE.Vector2() };
    else delete tableMat.uniforms.uReach;
    tableMat.uniforms.uRadius.value = s.radius;
    tableMat.uniforms.uSoft.value = s.softness;
    setNight(nightNow);
  };
  setShadow(shadow);
  if (import.meta.hot) {
    watchLook(readTop, (c) => {
      [dayLit, dayShade, dayDeep, duskLit, duskShade, duskDeep, nightLit, nightShade, nightDeep].forEach((v, i) => v.copy(c[i]));
      setNight(nightNow);
    });
    // A new shape: new uniform values; a reach that comes or goes also gives the table new text (one program).
    watchLook(() => look('table.shadow'), (s) => {
      setShadow(s);
      const text = tableFragment(s);
      if (text !== tableMat.fragmentShader) {
        tableMat.dispose(); // releases the old program
        tableMat.fragmentShader = text;
        tableMat.needsUpdate = true;
      }
    });
  }
  return { setNight };
}
