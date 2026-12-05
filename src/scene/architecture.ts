import * as THREE from 'three';

import { distanceToPolyline, fbm2D, mulberry32, smoothstep } from './noise';
import { getHeadraceWaterY, getModernBrookWaterY, getTailraceWaterY, getTerrainHeight } from './terrain';
import {
  HEADRACE,
  HEADRACE_HALF_WIDTH,
  LAYOUT,
  MILL_POND,
  MODERN_BROOK,
  MODERN_BROOK_HALF_WIDTH,
  TAILRACE,
  TAILRACE_HALF_WIDTH,
} from './layout';
import { addWaterAttributes, glslNumber, glslRgb, watchFragment, type WaterMaterial } from './water';
import type { CottageWindowLook } from '../look/atlas/glow';
import type { ParticleField } from './particles';
import { createFracturedRockGeo } from './triplanarPBR';
import {
  createChiseledStoneBlockGeo,
  createSculptedArchBridgeGeometry,
  createSculptedArchWall,
  createSculptedMasonryBox,
  createShingledMossRoofSlab,
  createStoneFragmentGeo,
} from './masonrySculpt';
import {
  createAshBedGeo, createCharcoalGeo, createCharredLogGeo, createFireBasketGeo, createForgedLegGeo,
  createSootDecalGeo, topSurfaceSampler, ASH_Y, type DarkSpot,
} from './brazierSculpt';
import { buildCastleBotanicalIvy } from './botanicalIvy';
import { createNailHeadGeo, createRustedRingGeo, createRustedStrapGeo, createWornPlankGeo } from './hatchSculpt';
import { buildModernBuilding } from './modernBuilding';
import { buildRocketTower } from './rocketTower';
import { buildTrainTrack } from './trainTrack';
import { wants } from '../solo';
import { splitTwoPassTransparent } from './transparentTwoPass';
import { hotSection, recordSplashes, sliced, type SplashSink } from '../dev/hotSection';
import { buildTrainMountain } from './trainMountain';
import { buildSteamTrain } from './steamTrain';
import type { ProceduralTextureSet } from './textures';
import { getControlMode, type SceneVariant } from './params';
import { mergeIndexed, mergePart, type MergedPart } from './mergeParts';
import { lambertMaterial, standardMaterial, triplanarMaterial } from '../look/material';
import { look } from '../look/layer';

export interface SmokePlumeConfig {
  origin: THREE.Vector3;
  count: number;
  maxH: number;
  driftX: number;
  driftZ: number;
  baseRadius: number;
  maxOpacity: number;
  seedBase: number;
}

export interface ArchitectureRefs {
  chimney1Top: THREE.Vector3;
  chimney2Top: THREE.Vector3;
  smokePlumes?: SmokePlumeConfig[];
  /** Modern scene: where the seated villager goes (the rocket's viewing balcony). */
  villagerSeat?: THREE.Object3D;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
  getBridgeDeckY: (wx: number, wz: number) => number | null;
}

// Reusable 3-plane crossed sprig geometry with EXPLICIT double-sided faces all sharing upward (0,1,0) normals
// so Three.js DoubleSide NEVER flips normals downward into pitch-black shading!
export function createCrossedLeafGeo(size = 0.28): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const h = size * 0.5;

  const planes: Array<[number, number]> = [
    [0, 0.25],
    [Math.PI / 3, -0.2],
    [(2 * Math.PI) / 3, 0.15],
  ];

  let vBase = 0;
  for (let p = 0; p < planes.length; p++) {
    const [rotY, tiltX] = planes[p];
    const cosY = Math.cos(rotY), sinY = Math.sin(rotY);
    const cosX = Math.cos(tiltX), sinX = Math.sin(tiltX);
    const corners: Array<[number, number]> = [
      [-h, -h],
      [h, -h],
      [h, h],
      [-h, h],
    ];
    // Emit front side and back side explicitly, BOTH with upward-biased normals (0, 1, 0)!
    for (const flip of [false, true]) {
      for (const [cx, cy] of corners) {
        const y1 = cy * cosX;
        const z1 = cy * sinX;
        const x2 = cx * cosY + z1 * sinY;
        const z2 = -cx * sinY + z1 * cosY;
        positions.push(x2, y1, z2);
        normals.push(0.18, 0.96, 0.12); // soft sunlit upward normal
      }
      uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
      if (!flip) {
        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      } else {
        indices.push(vBase, vBase + 2, vBase + 1, vBase, vBase + 3, vBase + 2);
      }
      vBase += 4;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/** A part's own name, else the nearest named group between it and the merge root, else ''. */
function partName(m: THREE.Object3D, root: THREE.Object3D): string {
  for (let p: THREE.Object3D | null = m; p && p !== root; p = p.parent) if (p.name) return p.name;
  return '';
}

/**
 * Merges static non-instanced meshes sharing the same material inside a building/prop group
 * into a single draw call while keeping transforms local to `root` so object-local triplanar
 * masonry/wood coordinates stay 100% intact.
 */
function mergeStaticMeshesByMaterial(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude?: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const buckets = new Map<
    string,
    {
      mat: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      meshes: THREE.Mesh[];
    }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextMatId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude?.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextMatId++;
          matIds.set(mat, mid);
        }
        const hasUv = !!geo.attributes.uv;
        const hasCol = !!geo.attributes.color;
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${hasUv ? 1 : 0}_${hasCol ? 1 : 0}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, meshes: [] };
          buckets.set(key, b);
        }
        b.meshes.push(obj);
      }
    }
    for (const child of [...obj.children]) walk(child);
  };
  walk(root);

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    // Which index range came from which part, for the picker and the debug report. mergeIndexed
    // keeps the parts in order, and a part's index count is its vertex count when it has no index.
    const parts: MergedPart[] = [];
    let start = 0;
    for (const m of b.meshes) {
      const src = mergePart(m.geometry);
      const count = src.index ? src.index.count : src.attributes.position.count;
      const look = (m.material as THREE.Material).userData.lookUse as string | undefined;
      parts.push({ name: partName(m, root), ...(look ? { look } : {}), start, count });
      start += count;
      // Keep only consistent standard attributes so mergeGeometries never rejects mismatched extra attrs
      for (const attrName of Object.keys(src.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv' && attrName !== 'color') {
          src.deleteAttribute(attrName);
        }
      }
      if (!src.attributes.normal) src.computeVertexNormals();
      relMat.multiplyMatrices(invRoot, m.matrixWorld);
      src.applyMatrix4(relMat);
      geos.push(src);
      m.parent?.remove(m);
    }
    const merged = mergeIndexed(geos, false);
    for (const g of geos) g.dispose();
    if (merged) {
      track(merged);
      const mergedMesh = new THREE.Mesh(merged, b.mat);
      mergedMesh.name = `${root.name || 'group'}_merged`;
      mergedMesh.castShadow = b.castShadow;
      mergedMesh.receiveShadow = b.receiveShadow;
      mergedMesh.userData.parts = parts;
      root.add(mergedMesh);
    }
  }
}

/**
 * The same build, handing the main thread back at each stage boundary so the loader repaints: the
 * train's track, mountain and locomotive took 412 ms in one block (desktop, measured 2026-12-04).
 */
export async function buildArchitectureAsync(
  yieldFrame: () => Promise<void>,
  ...args: Parameters<typeof buildArchitectureSteps>
): Promise<ArchitectureRefs> {
  const steps = buildArchitectureSteps(...args);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    await yieldFrame();
  }
}

/** The architecture build as stages: each `yield` is a point where the async build may repaint. */
function* buildArchitectureSteps(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  water: WaterMaterial,
  particles: ParticleField,
  variant: SceneVariant = 'classic'
): Generator<void, ArchitectureRefs, void> {
  // ?solo without 'architecture': the refs below get a section that is empty and not in the scene.
  const ownWanted = wants('architecture');
  // Dev: a save to this file builds the section again in place (dev/hotSection.ts); the walk grid follows.
  const section = import.meta.hot && ownWanted ? hotSection<typeof import('./architecture')>('architecture', track, true) : undefined;
  const splashes: unknown[][] = [];
  let own = ownWanted
    ? yield* buildArchitectureSection(
        textures,
        section ? section.track : track,
        water,
        import.meta.hot ? recordSplashes(splashes, particles) : particles,
        variant
      )
    : emptyArchitectureSection();
  if (ownWanted) scene.add(own.root);
  const kept = yield* buildKeptStructures(scene, textures, track, water, particles, variant);
  let night = 0;
  const refs: ArchitectureRefs = {
    chimney1Top: own.chimney1Top,
    chimney2Top: own.chimney2Top,
    // [] and not undefined: life.ts then adds no chimney plumes at the empty section's chimney tops.
    smokePlumes: ownWanted ? kept.smokePlumes : (kept.smokePlumes ?? []),
    villagerSeat: kept.villagerSeat,
    getBridgeDeckY: own.getBridgeDeckY,
    setNight: (nightE: number) => {
      night = nightE;
      own.setNight(nightE);
      kept.setNight(nightE);
    },
    update: (time: number, dt: number) => {
      own.update(time, dt);
      kept.update(time, dt);
    },
  };
  if (import.meta.hot && section) {
    // The smoke plumes (life.ts) start at the chimney tops, and the particle field is built once,
    // after this: a section that moves them needs a reload.
    const loadReads = (s: ArchitectureSection, sp: unknown[][]) => JSON.stringify([s.chimney1Top, s.chimney2Top, sp]);
    const atLoad = loadReads(own, splashes);
    section.built(own.root, async (mod, t) => {
      const sp: unknown[][] = [];
      const next = await sliced(mod.buildArchitectureSection(textures, t, water, recordSplashes(sp), variant));
      if (loadReads(next, sp) !== atLoad) return { root: next.root, reload: 'architecture: a chimney top or a mill splash moved' };
      splitTwoPassTransparent(next.root, t);
      return {
        root: next.root,
        apply() {
          // The wheel turns on from where it was.
          next.waterwheel.rotation.x = own.waterwheel.rotation.x;
          next.setNight(night);
          own = next;
          refs.getBridgeDeckY = next.getBridgeDeckY;
        },
      };
    });
  }
  return refs;
}

/** What this module builds itself, under one root: the section that a save to this file builds again (dev). */
interface ArchitectureSection {
  root: THREE.Group;
  waterwheel: THREE.Object3D;
  chimney1Top: THREE.Vector3;
  chimney2Top: THREE.Vector3;
  getBridgeDeckY: (wx: number, wz: number) => number | null;
  setNight: (nightE: number) => void;
  update: (time: number, dt: number) => void;
}

/** What a solo load without 'architecture' uses in its place: nothing built, nothing in the scene. */
function emptyArchitectureSection(): ArchitectureSection {
  return {
    root: new THREE.Group(),
    waterwheel: new THREE.Object3D(),
    chimney1Top: new THREE.Vector3(),
    chimney2Top: new THREE.Vector3(),
    getBridgeDeckY: () => null,
    setNight: () => {},
    update: () => {},
  };
}

/** The cottages, the mill and its water, the yard, the bridge and the castle (the brook in the other scenes). */
export function* buildArchitectureSection(
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  water: WaterMaterial,
  particles: SplashSink,
  variant: SceneVariant
): Generator<void, ArchitectureSection, void> {
  const isNonClassic = variant !== 'classic';
  const root = new THREE.Group();
  root.name = 'architecture';
  // Substance-grade procedural fractured fieldstone masonry + ancient cracked flagstone tops!
  const stoneMat = track(triplanarMaterial('house.wall', textures));

  const castleStoneMat = track(triplanarMaterial('chimney.rim', textures));

  const roofMat = track(triplanarMaterial('house.roof', textures));

  const darkRoofMat = track(triplanarMaterial('cottage.roof', textures));

  // Deep-relief weathered antique oak timber with 4-step Parallax Occlusion Depth Mapping (from pack.b),
  // strong Sobel normal relief & baked cavity AO!
  //   - boxAutoUv=true  (frameWoodMat): exact face-aware physical meter UV projection for ALL unitBoxGeo
  //     window lintels, sills, jambs, mullions, doors, shutters, fence & wheel spokes -> horizontal grain
  //     on horizontal pieces, vertical grain on vertical pieces, ZERO stretching or rotated normals!
  //   - boxAutoUv=false (woodMat): preserves explicit slope-aligned UVs on mitered gable bargeboards,
  //     ridge beams, flume & curved barrels/wheel rims!
  function createWeatheredOakMat(boxAutoUv: boolean): THREE.MeshStandardMaterial {
    const mat = track(standardMaterial(boxAutoUv ? 'house.frameTimber' : 'house.timber', {
      map: textures.pbr.timberBeam.albedo,
      normalMap: textures.pbr.timberBeam.normal,
      roughnessMap: textures.pbr.timberBeam.pack,
    }));
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWoodPack = { value: textures.pbr.timberBeam.pack };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vBeamWp;
          varying vec3 vBeamWn;`
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          ${boxAutoUv ? `
          #if defined(USE_MAP) || defined(USE_NORMALMAP) || defined(USE_ROUGHNESSMAP)
            {
              // Exact physical dimensions in meters of this unitBoxGeo timber piece
              float sx = length(modelMatrix[0].xyz);
              float sy = length(modelMatrix[1].xyz);
              float sz = length(modelMatrix[2].xyz);
              vec3 instOff = vec3(0.0);
              #ifdef USE_INSTANCING
                sx *= length(instanceMatrix[0].xyz);
                sy *= length(instanceMatrix[1].xyz);
                sz *= length(instanceMatrix[2].xyz);
                instOff = instanceMatrix[3].xyz;
              #endif
              float seedU = fract(dot(instOff, vec3(1.73, 2.91, 4.17)));
              float seedV = fract(dot(instOff, vec3(3.11, 1.37, 2.53)));
              vec3 an = abs(normal);
              vec2 beamUv;
              // Face-aware orientation: U ALWAYS follows the timber's longer physical dimension!
              // Natural physical grain scale (1.45 along length, 2.35 across beam -> calm natural wood fibers!)
              if (an.z > 0.5) {
                beamUv = (sx >= sy)
                  ? vec2(position.x * sx * 1.45 + seedU, position.y * sy * 2.35 + seedV)
                  : vec2(position.y * sy * 1.45 + seedU, position.x * sx * 2.35 + seedV);
              } else if (an.x > 0.5) {
                beamUv = (sz >= sy)
                  ? vec2(position.z * sz * 1.45 + seedU, position.y * sy * 2.35 + seedV)
                  : vec2(position.y * sy * 1.45 + seedU, position.z * sz * 2.35 + seedV);
              } else {
                beamUv = (sx >= sz)
                  ? vec2(position.x * sx * 1.45 + seedU, position.z * sz * 2.35 + seedV)
                  : vec2(position.z * sz * 1.45 + seedU, position.x * sx * 2.35 + seedV);
              }
              #ifdef USE_MAP
                vMapUv = beamUv;
              #endif
              #ifdef USE_NORMALMAP
                vNormalMapUv = beamUv;
              #endif
              #ifdef USE_ROUGHNESSMAP
                vRoughnessMapUv = beamUv;
              #endif
            }
          #endif` : ''}`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vec3 bN = objectNormal;
          vec4 bWp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            bN = mat3(instanceMatrix) * bN;
            bWp = instanceMatrix * bWp;
          #endif
          vBeamWn = normalize(mat3(modelMatrix) * bN);
          vBeamWp = (modelMatrix * bWp).xyz;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform sampler2D uWoodPack;
          varying vec3 vBeamWp;
          varying vec3 vBeamWn;`
        )
        .replace(
          '#include <map_fragment>',
          `// 4-Step Steep Parallax Occlusion Depth Mapping into weathered oak splits & grain ridges!
          vec2 pomUv = vMapUv;
          {
            vec3 dp1 = dFdx(vBeamWp);
            vec3 dp2 = dFdy(vBeamWp);
            vec2 duv1 = dFdx(vMapUv);
            vec2 duv2 = dFdy(vMapUv);
            vec3 Vw = normalize(cameraPosition - vBeamWp);
            vec3 Nw = normalize(vBeamWn);
            vec3 dp2perp = cross(dp2, Nw);
            vec3 dp1perp = cross(Nw, dp1);
            vec3 Tw = dp2perp * duv1.x + dp1perp * duv2.x;
            vec3 Bw = dp2perp * duv1.y + dp1perp * duv2.y;
            float invmax = inversesqrt(max(dot(Tw, Tw), dot(Bw, Bw)) + 1e-8);
            vec3 Tn = Tw * invmax;
            vec3 Bn = Bw * invmax;
            vec3 Vt = vec3(dot(Vw, Tn), dot(Vw, Bn), max(abs(dot(Vw, Nw)), 0.30));
            float camDist = length(cameraPosition - vBeamWp);
            float pFade = 1.0 - smoothstep(4.5, 16.0, camDist);
            // Smooth tactile parallax depth into natural oak grain grooves (zero stair-stepping!)
            vec2 deltaUv = (Vt.xy / Vt.z) * vec2(0.005, 0.009) * pFade * 0.25;
            float curLayer = 1.0;
            float hCur = texture2D(uWoodPack, pomUv).b;
            for (int p = 0; p < 4; p++) {
              if (hCur < curLayer) {
                pomUv -= deltaUv;
                curLayer -= 0.25;
                hCur = texture2D(uWoodPack, pomUv).b;
              }
            }
          }
          #ifdef USE_MAP
            vec4 sampledDiffuseColor = texture2D(map, pomUv);
            diffuseColor *= sampledDiffuseColor;
          #endif
          // Subtle baked cavity AO inside oak grain crevices
          float woodCavAO = texture2D(uWoodPack, pomUv).g;
          diffuseColor.rgb *= mix(0.82, 1.04, woodCavAO);`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `float roughnessFactor = roughness;
          #ifdef USE_ROUGHNESSMAP
            vec4 texelRoughness = texture2D(roughnessMap, pomUv);
            roughnessFactor *= texelRoughness.r;
          #endif`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_NORMALMAP_OBJECTSPACE
            normal = texture2D(normalMap, pomUv).xyz * 2.0 - 1.0;
            #ifdef FLIP_SIDED
              normal = -normal;
            #endif
            #ifdef DOUBLE_SIDED
              normal = normal * faceDirection;
            #endif
            normal = normalize(normalMatrix * normal);
          #elif defined(USE_NORMALMAP_TANGENTSPACE)
            vec3 mapN = texture2D(normalMap, pomUv).xyz * 2.0 - 1.0;
            mapN.xy *= normalScale;
            normal = normalize(tbn * mapN);
          #endif`
        );
    };
    mat.customProgramCacheKey = () => `oak_pom_v4_${boxAutoUv ? 'auto' : 'uv'}`;
    return mat;
  }

  const woodMat = createWeatheredOakMat(false);
  const frameWoodMat = createWeatheredOakMat(true);

  // Cozy 3D Parallax Interior-Mapped Cottage Window Shader (zero extra geometry!):
  // Renders a genuine 3D parallax-shifted cottage room behind hand-blown antique glass:
  //   - Layer 1 (z = 0.34): Shadowed warm timber interior + dancing animated golden fireplace flame & glowing embers
  //   - Layer 2 (z = 0.11): Softly gathered gingham/linen cottage curtains with translucent warm fire-lit rim
  //   - Layer 3 (z = 0.00): Wavy antique crown glass, dusty leaded-pane corner shadow & glossy sky Fresnel!
  const windowFragment = (w: CottageWindowLook) => /* glsl */ `
      uniform float uTime;
      uniform float uNight;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWinRight;
      varying vec3 vWinUp;
      varying vec3 vWinNormal;
      varying float vWinSeed;

      float wHash(vec2 p){ p=fract(p*vec2(127.1,311.7)); p+=dot(p,p+34.53); return fract(p.x*p.y); }
      float wNoise(vec2 p){
        vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(wHash(i),wHash(i+vec2(1,0)),f.x),mix(wHash(i+vec2(0,1)),wHash(i+vec2(1,1)),f.x),f.y);
      }
      float wFbm(vec2 p){
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 3; i++) { v += a * wNoise(p); p *= 2.07; a *= 0.5; }
        return v;
      }

      void main() {
        // Compute view direction in window-local tangent space for true 3D interior parallax!
        vec3 VtoEye = normalize(cameraPosition - vWorldPos);
        vec3 Nbase = normalize(vWinNormal);
        vec3 Rbase = normalize(vWinRight);
        vec3 Ubase = normalize(vWinUp);
        vec3 Vray = -VtoEye;
        float vn = max(abs(dot(Vray, Nbase)), 0.36);
        vec2 pDir = vec2(dot(Vray, Rbase), dot(Vray, Ubase)) / vn;

        // Subtle antique wavy hand-blown crown-glass refraction
        float wave1 = wNoise(vUv * vec2(6.5, 8.0) + vec2(vWinSeed * 9.0, 2.1));
        float wave2 = wNoise(vUv * vec2(18.0, 20.0) + vec2(3.1, vWinSeed * 13.0));
        vec2 glassWarp = vec2(wave1 - 0.5, wave2 - 0.5) * 0.022;

        // === LAYER 1 (z = 0.34): COZY SHADOWED COTTAGE ROOM + DANCING HEARTH FIRE ===
        vec2 rUv = vUv + pDir * 0.32 + glassWarp;
        float tFire = uTime * 3.6 + vWinSeed * 19.0;
        // Hearth sits slightly off-center-left in the cozy back room (matching Reference Image 1 & 2!)
        float hearthX = 0.34 + 0.10 * sin(vWinSeed * 6.283);
        vec2 fp = vec2((rUv.x - hearthX) * 2.4, (rUv.y - 0.14) * 1.65);
        float sway = (wFbm(vec2(fp.y * 2.8 - tFire * 0.65, tFire * 0.35)) - 0.5) * 0.42 * smoothstep(0.0, 0.75, fp.y);
        float fDist = length(vec2(fp.x + sway, max(0.0, fp.y) * 0.72));
        float fTurb = wFbm(vec2(fp.x * 3.8, fp.y * 4.5 - tFire));
        float flameTongue = smoothstep(0.54, 0.08, fDist + (fTurb - 0.5) * 0.28) * smoothstep(-0.08, 0.10, fp.y);
        float flameCore = smoothstep(0.32, 0.04, length(vec2(fp.x + sway * 0.5, (fp.y - 0.16) * 0.95))) * smoothstep(-0.04, 0.12, fp.y);
        float flicker = 0.92 + 0.12 * sin(tFire * 1.9) * cos(tFire * 1.13 + 1.4);

        // Warm interior back room walls, subtle dark hearth shelf silhouette & soft amber fire bounce
        float wallGlow = exp(-length((rUv - vec2(hearthX, 0.32)) * vec2(1.45, 1.35)) * 1.85);
        float shelfMask = smoothstep(0.14, 0.10, rUv.y) * smoothstep(0.02, 0.18, abs(rUv.x - hearthX));
        vec3 roomCol = mix(${glslRgb(w.room.dark)}, ${glslRgb(w.room.lit)}, clamp(wallGlow * 1.15, 0.0, 1.0));
        roomCol *= mix(1.0, 0.36, shelfMask);
        // Glowing orange hearth embers along bottom + bright flickering golden flame tongue!
        float embers = smoothstep(0.18, 0.02, abs(rUv.y - 0.12)) * smoothstep(0.36, 0.04, abs(rUv.x - hearthX)) * (0.65 + 0.35 * wNoise(rUv * 28.0 + tFire * 0.5));
        roomCol += ${glslRgb(w.embers)} * embers * 0.85;
        roomCol = mix(roomCol, ${glslRgb(w.flame)}, clamp(flameTongue * 0.95, 0.0, 1.0));
        roomCol += ${glslRgb(w.flameCore)} * flameCore * 0.95;
        roomCol *= flicker;

        // === LAYER 2 (z = 0.11): SOFT DRAPED LINEN/GINGHAM COTTAGE CURTAINS ===
        vec2 cUv = vUv + pDir * 0.11 + glassWarp * 0.5;
        // Gently gathered left & right cottage curtains curving smoothly open toward the center-bottom
        float drapeCurve = 0.24 + 0.11 * smoothstep(0.15, 1.0, cUv.y) + 0.025 * sin(cUv.y * 8.5 + vWinSeed * 6.0);
        float leftCurt = smoothstep(drapeCurve + 0.035, drapeCurve - 0.025, cUv.x);
        float rightCurt = smoothstep(1.0 - drapeCurve - 0.035, 1.0 - drapeCurve + 0.025, cUv.x);
        float curtMask = clamp(max(leftCurt, rightCurt), 0.0, 1.0);
        // Translucent warm rim where hearth light shines right through the inner curtain edge!
        float curtRim = clamp(
          smoothstep(0.09, 0.0, abs(cUv.x - drapeCurve)) +
          smoothstep(0.09, 0.0, abs(cUv.x - (1.0 - drapeCurve))),
          0.0, 1.0
        ) * curtMask;

        // Soft vertical fabric folds + delicate cottage gingham check weave
        float folds = 0.72 + 0.28 * sin(cUv.x * 54.0 + sin(cUv.y * 5.0) * 1.4);
        float checkX = smoothstep(0.45, 0.55, abs(fract(cUv.x * 22.0) - 0.5) * 2.0);
        float checkY = smoothstep(0.45, 0.55, abs(fract(cUv.y * 22.0) - 0.5) * 2.0);
        float gingham = 0.84 + 0.16 * (checkX * 0.5 + checkY * 0.5);
        vec3 curtBase = ${glslRgb(w.curtain)} * folds * gingham;
        // Backlit hearth warmth glowing through linen curtains
        vec3 curtLit = curtBase * (0.55 + 0.95 * wallGlow) + ${glslRgb(w.curtainRim)} * curtRim * (0.55 + 0.55 * wallGlow);
        vec3 interior = mix(roomCol, curtLit, curtMask * 0.90);

        // === LAYER 3 (z = 0.00): 4-PANE RECESSED GLASS BEVEL, DUSTY CORNERS & SKY FRESNEL ===
        vec2 paneF = fract(vUv * vec2(2.0, 2.0));
        float paneEdge = min(min(paneF.x, 1.0 - paneF.x), min(paneF.y, 1.0 - paneF.y));
        float paneAO = smoothstep(0.0, 0.13, paneEdge);
        // Outer recessed timber casing shadow inside the window reveal
        float outerEdge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
        float casingAO = smoothstep(0.0, 0.16, outerEdge);
        // Subtle dusty/frosted antique glass bloom near pane corners (matching Reference Image 1!)
        float frostCorner = (1.0 - smoothstep(0.0, 0.22, paneEdge)) * (0.45 + 0.55 * wave2);

        interior *= mix(0.58, 1.0, paneAO) * mix(0.52, 1.0, casingAO);
        interior = mix(interior, interior * 0.72 + ${glslRgb(w.frost)}, frostCorner * 0.28);

        // Physical wavy glass Schlick Fresnel catching daytime sky OR cool moonlit night sky + crisp glint
        vec3 N = normalize(Nbase + Rbase * ((wave1 - 0.5) * 0.14) + Ubase * ((wave2 - 0.5) * 0.14));
        float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(N, VtoEye), 0.0), 4.0);
        vec3 skyRefl = mix(${glslRgb(w.sky.day)}, ${glslRgb(w.sky.night)}, uNight);
        vec3 H = normalize(VtoEye + normalize(vec3(-5.5, 10.5, 5.5)));
        float spec = pow(max(dot(N, H), 0.0), 84.0) * (0.65 + 0.55 * wave2);

        // Subtle natural indoor hearth warmth behind shaded glass panes in daylight, glowing rich amber at night!
        float nightBoost = mix(${glslNumber(w.glow.day)}, ${glslNumber(w.glow.night)}, uNight);
        vec3 col = mix(interior * nightBoost, skyRefl, fresnel * mix(0.32, 0.22, uNight))
                 + ${glslRgb(w.glint)} * spec * mix(0.42, 0.18, uNight);
        gl_FragColor = vec4(col, 1.0);
      }
    `;

  const windowGlowUniforms = { uTime: { value: 0 }, uNight: { value: 0 } };
  const windowGlowMat = track(new THREE.ShaderMaterial({
    uniforms: windowGlowUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWinRight;
      varying vec3 vWinUp;
      varying vec3 vWinNormal;
      varying float vWinSeed;
      void main() {
        vUv = uv;
        vec3 n = normal;
        vec3 rAxis = vec3(1.0, 0.0, 0.0);
        vec3 uAxis = vec3(0.0, 1.0, 0.0);
        vec4 wp = vec4(position, 1.0);
        vec3 origin = vec3(0.0);
        #ifdef USE_INSTANCING
          mat3 im = mat3(instanceMatrix);
          n = im * n;
          rAxis = im * rAxis;
          uAxis = im * uAxis;
          wp = instanceMatrix * wp;
          origin = instanceMatrix[3].xyz;
        #endif
        mat3 mm = mat3(modelMatrix);
        wp = modelMatrix * wp;
        vWorldPos = wp.xyz;
        vWinRight = normalize(mm * rAxis);
        vWinUp = normalize(mm * uAxis);
        vWinNormal = normalize(mm * n);
        vWinSeed = fract(dot(origin, vec3(1.37, 2.71, 4.13)));
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: windowFragment(look('glow.cottageWindow')),
  }));
  watchFragment(windowGlowMat, () => windowFragment(look('glow.cottageWindow')));

  const darkRecessMat = track(new THREE.MeshStandardMaterial({
    color: 0x100e0a,
    roughness: 0.98,
  }));

  const ironMat = track(standardMaterial('village.iron'));

  // Individual dressed limestone blocks, quoins, window keystones & fallen rubble (monolithic natural stone — NEVER flagstone tile grid!)
  const trimStoneMat = track(triplanarMaterial('village.trim', textures));

  // Tightly beveled individual 3D dressed limestone block (subtly chamfered edges -> snug hairline mortar joints, ZERO wide black trenches!)
  const chippedStoneGeo = (() => {
    const g = track(new THREE.BoxGeometry(1, 1, 1, 2, 2, 2));
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
      const corner = (ax > 0.42 && ay > 0.42 ? 0.032 : 0) + (ax > 0.42 && az > 0.42 ? 0.032 : 0) + (ay > 0.42 && az > 0.42 ? 0.032 : 0);
      const chip = Math.sin(x * 13.7 + y * 9.3 + z * 11.1) * 0.016;
      const k = 1.0 - corner * 0.48 + chip;
      p.setXYZ(i, x * k, y * k, z * k);
    }
    g.computeVertexNormals();
    return g;
  })();

  // Delicate velvety micro-moss leaf sprigs (0.065) hugging roof moss patches in slab-local space (ZERO cauliflower balls!)
  const roofFlockGeo = track(createCrossedLeafGeo(0.068));
  const roofFlockMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.leafCluster,
    alphaTest: 0.34,
    alphaToCoverage: true,
    side: THREE.FrontSide,
    roughness: 0.95,
  }));

  function buildPitchedRoof(
    width: number,
    depth: number,
    ridgeH: number,
    mat: THREE.Material,
    gableMat: THREE.Material = stoneMat,
    mossStyle: 'golden' | 'emerald' | 'none' = 'none',
    mossSeed = 101
  ): THREE.Group {
    const g = new THREE.Group();
    const halfD = depth * 0.5 + 0.14;
    const slopeLen = Math.hypot(halfD, ridgeH) + 0.14;
    const slopeAng = Math.atan2(ridgeH, halfD);
    const thickness = 0.078;
    const mStyle: 'golden' | 'emerald' = mossStyle === 'golden' ? 'golden' : 'emerald';

    // Real high-subdivision 3D stepped-shingle roof slabs with sculpted low-profile velvety moss blankets!
    // The roof runs 0.10 past each gable wall (was 0.05): the verge shades the gable, as in the reference.
    const roofW = width + 0.20;
    const slabGeo1 = track(createShingledMossRoofSlab(roofW, thickness, slopeLen, mStyle, mossSeed));
    const slabGeo2 = track(createShingledMossRoofSlab(roofW - 0.012, thickness, slopeLen, mStyle, mossSeed + 41));
    const s1 = new THREE.Mesh(slabGeo1, mat);
    s1.name = 'roofSlab';
    s1.position.set(0, ridgeH * 0.5, halfD * 0.5);
    s1.rotation.x = slopeAng;
    s1.castShadow = true;
    s1.receiveShadow = true;

    const s2 = new THREE.Mesh(slabGeo2, mat);
    s2.name = 'roofSlab';
    s2.position.set(0, ridgeH * 0.5, -halfD * 0.5);
    s2.rotation.x = -slopeAng;
    s2.castShadow = true;
    s2.receiveShadow = true;

    // Attach ultra-fine velvety micro-moss flock directly in each slab's local space (y = +thickness*0.5 -> NEVER floats!)
    if (mossStyle !== 'none') {
      const mRng = mulberry32(mossSeed + 99);
      const isGolden = mossStyle === 'golden';
      const attachFlock = (slab: THREE.Mesh, slabW: number, seedOff: number) => {
        const fDummy = new THREE.Object3D();
        const pts: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
        for (let i = 0; i < 160; i++) {
          const u = 0.05 + mRng() * 0.90;
          const v = 0.06 + mRng() * 0.88;
          const mBroad = fbm2D(u * 3.8 + (mossSeed + seedOff) * 0.13, v * 3.2 - (mossSeed + seedOff) * 0.07, 4, mossSeed + seedOff);
          const eaveBoost = isGolden ? (0.14 - Math.abs(v - 0.48) * 0.18) : (0.12 * v + 0.04);
          if (mBroad * 0.85 + eaveBoost < (isGolden ? 0.44 : 0.50)) continue;
          const lx = (u - 0.5) * slabW;
          const lz = (v - 0.5) * slopeLen;
          const sc = 0.72 + mRng() * 0.58;
          fDummy.position.set(lx, thickness * 0.5 + 0.022, lz);
          fDummy.rotation.set((mRng() - 0.5) * 0.25, mRng() * Math.PI * 2, (mRng() - 0.5) * 0.25);
          fDummy.scale.set(sc, sc * 0.42, sc);
          fDummy.updateMatrix();
          const hue = isGolden ? (0.21 + mRng() * 0.04) : (0.24 + mRng() * 0.05);
          const sat = isGolden ? (0.38 + mRng() * 0.14) : (0.38 + mRng() * 0.14);
          const lum = isGolden ? (0.14 + mRng() * 0.09) : (0.12 + mRng() * 0.09);
          pts.push({ mat: fDummy.matrix.clone(), col: new THREE.Color().setHSL(hue, sat, lum) });
        }
        if (pts.length > 0) {
          const inst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, pts.length);
          inst.receiveShadow = true;
          pts.forEach((p, idx) => {
            inst.setMatrixAt(idx, p.mat);
            inst.setColorAt(idx, p.col);
          });
          inst.instanceMatrix.needsUpdate = true;
          if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
          slab.add(inst);
        }
      };
      attachFlock(s1, roofW, 0);
      attachFlock(s2, roofW - 0.014, 41);
    }

    // Watertight pentagon gable wall whose sloped top edges match the EXACT roof slope (slopeAng) and embed
    // 38mm solidly into BOTH the stone wall below (-0.035) AND the roof slabs above -> ZERO triangular daylight gap!
    // Recessed 12mm on ±Z eave sides (hidden under roof overhang) so side faces are never coplanar with stone walls.
    const gableW = Math.max(0.1, width - 0.016);
    const gableHalfD = depth * 0.5 - 0.012;
    const wallRoofY = ridgeH * (1 - gableHalfD / halfD);
    const gableShape = new THREE.Shape();
    gableShape.moveTo(-gableHalfD, -0.035);
    gableShape.lineTo(gableHalfD, -0.035);
    gableShape.lineTo(gableHalfD, wallRoofY + 0.038);
    gableShape.lineTo(0, ridgeH + 0.038);
    gableShape.lineTo(-gableHalfD, wallRoofY + 0.038);
    gableShape.closePath();
    const gableGeo = track(new THREE.ExtrudeGeometry(gableShape, { depth: gableW, bevelEnabled: false }));
    gableGeo.rotateY(Math.PI / 2);
    gableGeo.translate(-gableW * 0.5, 0, 0);
    const gableMesh = new THREE.Mesh(gableGeo, gableMat);
    gableMesh.name = 'gableWall';
    gableMesh.castShadow = true;
    gableMesh.receiveShadow = true;

    // TWO clean separate mitered bargeboard timber legs per gable end meeting at z = 0:
    // - Each leg has its OWN unmirrored vertices & exact face-aware slope-aligned UVs (ZERO apex UV stretch!)
    // - Continuous weathered oak grain flows cleanly parallel to EACH diagonal roof leg on BOTH front & edge faces!
    const eaveReach = halfD + 0.048;
    const eaveY = ridgeH - (ridgeH / halfD) * eaveReach;
    const bargeTopOff = (thickness * 0.5) / Math.cos(slopeAng) - 0.002;
    const bargeH = 0.076;
    const tz = Math.cos(slopeAng);
    const ty = -Math.sin(slopeAng);
    const nz = -Math.sin(slopeAng);
    const ny = -Math.cos(slopeAng);
    const ridgeTopY = ridgeH + bargeTopOff;
    const eaveTopY = eaveY + bargeTopOff;
    const innerApexY = ridgeTopY - bargeH / Math.cos(slopeAng);
    const bargeThick = 0.068;

    const makeBargeLegGeo = (legSign: 1 | -1) => {
      const sh = new THREE.Shape();
      // Right leg (+1): z in [0 .. +eaveReach]; Left leg (-1): z in [-eaveReach .. 0]
      if (legSign === 1) {
        sh.moveTo(0, ridgeTopY);
        sh.lineTo(eaveReach, eaveTopY);
        sh.lineTo(eaveReach + nz * bargeH, eaveTopY + ny * bargeH);
        sh.lineTo(0, innerApexY);
      } else {
        sh.moveTo(0, ridgeTopY);
        sh.lineTo(0, innerApexY);
        sh.lineTo(-(eaveReach + nz * bargeH), eaveTopY + ny * bargeH);
        sh.lineTo(-eaveReach, eaveTopY);
      }
      sh.closePath();
      const geo = track(new THREE.ExtrudeGeometry(sh, { depth: bargeThick, bevelEnabled: false }));
      geo.rotateY(Math.PI / 2);
      geo.translate(-bargeThick * 0.5, 0, 0);
      geo.computeVertexNormals();
      // Project crisp physical meter UVs strictly along this diagonal leg (U = along roof slope, V = across beam thickness!)
      const bPos = geo.attributes.position;
      const bNrm = geo.attributes.normal;
      const bUv = geo.attributes.uv;
      for (let i = 0; i < bPos.count; i++) {
        const bx = bPos.getX(i);
        const by = bPos.getY(i);
        const bz = bPos.getZ(i);
        const bnx = Math.abs(bNrm.getX(i));
        const sZ = bz * legSign;
        const along = sZ * tz + (by - ridgeTopY) * ty;
        const across = sZ * nz + (by - ridgeTopY) * ny;
        // Front/back faces (bnx > 0.5) map across-beam to V; top/underside edge faces map X-thickness to V!
        const vCoord = bnx > 0.5 ? across : bx;
        bUv.setXY(i, along * 1.45 + (legSign > 0 ? 0.13 : 0.61), vCoord * 2.4);
      }
      bUv.needsUpdate = true;
      return geo;
    };

    const bargeLegRight = makeBargeLegGeo(1);
    const bargeLegLeft = makeBargeLegGeo(-1);
    for (const sign of [-1, 1]) {
      const gx = sign * (roofW * 0.5 - 0.002);
      const bR = new THREE.Mesh(bargeLegRight, woodMat);
      bR.name = 'bargeboard';
      bR.position.set(gx, 0, 0);
      bR.castShadow = true;
      bR.receiveShadow = true;
      const bL = new THREE.Mesh(bargeLegLeft, woodMat);
      bL.name = 'bargeboard';
      bL.position.set(gx, 0, 0);
      bL.castShadow = true;
      bL.receiveShadow = true;
      g.add(bR, bL);
    }

    // Solid weathered ridge timber beam capping the mitered bargeboard peak & projecting subtly at each gable
    const ridgeBeamLen = roofW + 0.096;
    const ridgeBeamGeo = track(new THREE.BoxGeometry(ridgeBeamLen, 0.070, 0.074));
    {
      const rPos = ridgeBeamGeo.attributes.position;
      const rNrm = ridgeBeamGeo.attributes.normal;
      const rUv = ridgeBeamGeo.attributes.uv;
      for (let i = 0; i < rPos.count; i++) {
        const rx = rPos.getX(i), ry = rPos.getY(i), rz = rPos.getZ(i);
        if (Math.abs(rNrm.getX(i)) > 0.5) {
          rUv.setXY(i, rz * 2.4, ry * 2.4);
        } else if (Math.abs(rNrm.getY(i)) > 0.5) {
          rUv.setXY(i, rx * 1.45, rz * 2.4);
        } else {
          rUv.setXY(i, rx * 1.45, ry * 2.4);
        }
      }
      rUv.needsUpdate = true;
    }
    const ridgeBeam = new THREE.Mesh(ridgeBeamGeo, woodMat);
    ridgeBeam.name = 'ridgeBeam';
    ridgeBeam.position.set(0, ridgeH + bargeTopOff + 0.008, 0);
    ridgeBeam.castShadow = true;
    ridgeBeam.receiveShadow = true;
    g.add(ridgeBeam);

    g.add(gableMesh, s1, s2);
    return g;
  }

  // Batched handcrafted 3D architectural details (windows, doors, ironwork, stone trim & sill moss -> 5 draw calls!)
  const unitBoxGeo = track(new THREE.BoxGeometry(1, 1, 1));
  const woodFrameMats: THREE.Matrix4[] = [];
  const glowPaneMats: THREE.Matrix4[] = [];
  const stoneTrimMats: THREE.Matrix4[] = [];
  const ironMats: THREE.Matrix4[] = [];
  const sillMossMats: THREE.Matrix4[] = [];
  const helperObj = new THREE.Object3D();

  const pushLocalBox = (
    list: THREE.Matrix4[],
    parent: THREE.Group,
    lx: number, ly: number, lz: number,
    rotY: number,
    offX: number, offY: number, offZ: number,
    sx: number, sy: number, sz: number,
    rotZ = 0
  ) => {
    const c = Math.cos(rotY), s = Math.sin(rotY);
    helperObj.position.set(
      lx + offX * c + offZ * s,
      ly + offY,
      lz - offX * s + offZ * c
    );
    helperObj.rotation.set(0, rotY, rotZ);
    helperObj.scale.set(sx, sy, sz);
    helperObj.updateMatrix();
    list.push(new THREE.Matrix4().multiplyMatrices(parent.matrixWorld, helperObj.matrix));
  };

  function addWindow(
    parent: THREE.Group,
    x: number, y: number, z: number,
    rotY: number,
    w = 0.22, h = 0.24,
    shutters = false
  ) {
    parent.updateMatrixWorld(true);
    const frameT = 0.030;
    const frameD = 0.088;
    // Chunky projecting horizontal weathered oak lintel & windowsill overhanging past the jambs (exact reference craft!)
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.5 - 0.028, 0.036, w + 0.115, 0.038, 0.116);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, h * 0.5 + 0.030, 0.028, w + 0.125, 0.046, 0.098);
    // Deep rugged outer vertical jambs & recessed top/bottom casing rails framing the shadowed reveal!
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, -w * 0.5, 0, 0.020, frameT, h + 0.024, frameD);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, w * 0.5, 0, 0.020, frameT, h + 0.024, frameD);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, h * 0.5, 0.016, w, 0.020, frameD * 0.86);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.5, 0.016, w, 0.020, frameD * 0.86);
    // Deeply recessed glowing parallax hearth-lit curtained glass pane (recessed inside the timber casing!)
    pushLocalBox(glowPaneMats, parent, x, y, z, rotY, 0, 0, 0.006, w - 0.022, h - 0.022, 0.014);
    // Crisp recessed 4-pane (2x2) slender oak mullions (vertical center stile + horizontal cross muntin matching reference!)
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, 0, 0.019, 0.015, h - 0.014, 0.022);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, 0, 0.019, w - 0.014, 0.014, 0.022);
    // Tiny lush emerald moss tufts tucked naturally along the top ledge of the wooden windowsill!
    for (const mOff of [-w * 0.30, w * 0.24]) {
      pushLocalBox(sillMossMats, parent, x, y, z, rotY, mOff, -h * 0.5 - 0.004, 0.064, 0.65, 0.36, 0.52);
    }
    // Open flanking recessed-panel weathered wooden shutters solidly embedded into stone facade (ZERO air gap!)
    if (shutters) {
      const shW = w * 0.48;
      const shH = h + 0.024;
      for (const sSide of [-1, 1]) {
        const sx = sSide * (w * 0.5 + frameT * 0.42 + shW * 0.50);
        // Back shutter panel embeds 6mm INTO stone wall (z = -0.006 .. +0.022)
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx, 0, 0.008, shW, shH, 0.028);
        // Raised outer frame stiles & rails embedded 6mm INTO shutter panel
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx, shH * 0.42, 0.024, shW, 0.026, 0.016);
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx, -shH * 0.42, 0.024, shW, 0.026, 0.016);
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx - shW * 0.38, 0, 0.024, 0.020, shH * 0.76, 0.016);
        pushLocalBox(woodFrameMats, parent, x, y, z, rotY, sx + shW * 0.38, 0, 0.024, 0.020, shH * 0.76, 0.016);
        pushLocalBox(ironMats, parent, x, y, z, rotY, sSide * (w * 0.5 + 0.024), shH * 0.30, 0.034, 0.044, 0.011, 0.010);
        pushLocalBox(ironMats, parent, x, y, z, rotY, sSide * (w * 0.5 + 0.024), -shH * 0.30, 0.034, 0.044, 0.011, 0.010);
      }
    }
  }

  function addDoor(parent: THREE.Group, x: number, y: number, z: number, rotY: number, w = 0.32, h = 0.56) {
    parent.updateMatrixWorld(true);
    const jambW = 0.055;
    // 3-piece chunky chiseled stone surround (left jamb, right jamb, lintel + stone threshold step — ZERO box behind door!)
    pushLocalBox(stoneTrimMats, parent, x, y, z, rotY, -w * 0.5 - jambW * 0.48, 0, 0.016, jambW, h + 0.04, 0.078);
    pushLocalBox(stoneTrimMats, parent, x, y, z, rotY, w * 0.5 + jambW * 0.48, 0, 0.016, jambW, h + 0.04, 0.078);
    pushLocalBox(stoneTrimMats, parent, x, y, z, rotY, 0, h * 0.5 + 0.038, 0.020, w + jambW * 2.2, 0.068, 0.092);
    pushLocalBox(stoneTrimMats, parent, x, y, z, rotY, 0, -h * 0.5 - 0.022, 0.052, w + 0.14, 0.048, 0.14);
    // Recessed weathered oak plank door leaf
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, 0, 0.012, w, h, 0.036);
    // Horizontal cross-ledges & diagonal wooden brace (authentic medieval plank door!)
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, h * 0.30, 0.034, w * 0.92, 0.038, 0.022);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, -h * 0.28, 0.034, w * 0.92, 0.038, 0.022);
    pushLocalBox(woodFrameMats, parent, x, y, z, rotY, 0, 0.01, 0.032, 0.032, h * 0.62, 0.018, 0.46);
    // Forged dark iron strap hinges + iron door ring handle!
    pushLocalBox(ironMats, parent, x, y, z, rotY, -w * 0.26, h * 0.30, 0.048, w * 0.42, 0.018, 0.012);
    pushLocalBox(ironMats, parent, x, y, z, rotY, -w * 0.26, -h * 0.28, 0.048, w * 0.42, 0.018, 0.012);
    pushLocalBox(ironMats, parent, x, y, z, rotY, w * 0.32, -0.02, 0.046, 0.032, 0.044, 0.022);
  }

  function addCornerQuoins(parent: THREE.Group, w: number, h: number, d: number, seed: number) {
    parent.updateMatrixWorld(true);
    const qRng = mulberry32(seed);
    const rows = Math.max(4, Math.round(h / 0.13));
    const rowH = h / rows;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        for (let r = 0; r < rows; r++) {
          const longX = r % 2 === 0;
          const qW = longX ? 0.17 : 0.10;
          const qD = longX ? 0.10 : 0.17;
          const qH = rowH * (0.86 + qRng() * 0.10);
          helperObj.position.set(
            sx * (w * 0.5 - qW * 0.42 + 0.014),
            (r + 0.5) * rowH,
            sz * (d * 0.5 - qD * 0.42 + 0.014)
          );
          helperObj.rotation.set(0, (qRng() - 0.5) * 0.04, 0);
          helperObj.scale.set(qW, qH, qD);
          helperObj.updateMatrix();
          stoneTrimMats.push(new THREE.Matrix4().multiplyMatrices(parent.matrixWorld, helperObj.matrix));
        }
      }
    }
  }

  // Shared continuous sculpted stone material: forged fractured fieldstone walls + ancient cracked flagstone tops!
  const sculptedMasonryMat = track(triplanarMaterial('village.sculptedWall', textures));

  // Helper: continuous sculpted 3D displaced-stone chimney tier with fine stacked dry-stone blocks (matches chimney reference!)
  function addStoneChimneyTier(
    parent: THREE.Group,
    cx: number, cy: number, cz: number,
    w: number, h: number, d: number,
    seed: number,
    addFlueTop = false
  ) {
    const bodyGeo = track(createSculptedMasonryBox(w, h, d, {
      courseH: 0.044,
      stoneW: 0.075,
      relief: 0.015,
      mossTop: 0.24,
      seed,
      stepDens: 0.032,
    }));
    const body = new THREE.Mesh(bodyGeo, sculptedMasonryMat);
    body.name = 'chimneyStack';
    body.position.set(cx, cy, cz);
    body.castShadow = true;
    body.receiveShadow = true;
    parent.add(body);

    if (addFlueTop) {
      // Genuine hollow stone chimney crown (outer stone rim + recessed interior soot pit — ZERO raised black lid!)
      const ow = (w + 0.068) * 0.5;
      const od = (d + 0.068) * 0.5;
      const iw = Math.max(0.055, w * 0.5 - 0.055);
      const id = Math.max(0.055, d * 0.5 - 0.055);
      const rimShape = new THREE.Shape();
      rimShape.moveTo(-ow, -od);
      rimShape.lineTo(ow, -od);
      rimShape.lineTo(ow, od);
      rimShape.lineTo(-ow, od);
      rimShape.closePath();
      const hole = new THREE.Path();
      hole.moveTo(-iw, -id);
      hole.lineTo(-iw, id);
      hole.lineTo(iw, id);
      hole.lineTo(iw, -id);
      hole.closePath();
      rimShape.holes.push(hole);

      const rimH = 0.095;
      const rimGeo = track(new THREE.ExtrudeGeometry(rimShape, {
        depth: rimH,
        bevelEnabled: true,
        bevelThickness: 0.010,
        bevelSize: 0.008,
        bevelSegments: 2,
      }));
      rimGeo.rotateX(-Math.PI / 2);
      const rim = new THREE.Mesh(rimGeo, castleStoneMat);
      rim.name = 'chimneyCrown';
      rim.position.set(cx, cy + h * 0.5 - 0.018, cz);
      rim.castShadow = true;
      rim.receiveShadow = true;
      parent.add(rim);

      // Recessed dark soot flue floor tucked deeply inside the hollow stone rim
      const flue = new THREE.Mesh(
        track(new THREE.BoxGeometry(iw * 1.92, 0.024, id * 1.92)),
        darkRecessMat
      );
      flue.name = 'chimneyFlue';
      flue.position.set(cx, cy + h * 0.5 + 0.016, cz);
      parent.add(flue);
    }
  }

  const dummy = new THREE.Object3D();
  const pondWaterY = getTailraceWaterY(0.0);
  const streamRockMat = track(triplanarMaterial('mill.streamRock', textures, { waterY: pondWaterY }));
  const millWaterMat = water.material;

  let mainHouse: THREE.Group | null = null;
  let frontHouse: THREE.Group | null = null;
  let mill: THREE.Group | null = null;
  let wheelGroup: THREE.Group = new THREE.Group();
  let flumeWater: THREE.Mesh | null = null;
  let pourMesh: THREE.Mesh | null = null;
  let chimney1Top = new THREE.Vector3();
  let chimney2Top = new THREE.Vector3();
  let wheelCenterW: THREE.Vector3 | null = null;
  const wmW = 1.70;

  if (!isNonClassic) {
  // Repaint points for the async build: the classic "Carving river" step froze ~67 ms (measured 2026-12-04).
  yield;

  // =========================================================================
  // 1. MAIN TWO-STORY STONE COTTAGE
  // =========================================================================
  mainHouse = new THREE.Group();
  mainHouse.name = 'mainHouse';
  const mhX = LAYOUT.mainHouse.x, mhZ = LAYOUT.mainHouse.z;
  const mhY = getTerrainHeight(mhX, mhZ) - 0.12;
  mainHouse.position.set(mhX, mhY, mhZ);
  mainHouse.rotation.y = LAYOUT.mainHouse.rotY;

  const mhW = 2.02, mhH = 1.26, mhD = 1.36;
  const mhBody = new THREE.Mesh(track(new THREE.BoxGeometry(mhW, mhH, mhD)), stoneMat);
  mhBody.name = 'stoneWalls';
  mhBody.position.y = mhH * 0.5;
  mhBody.castShadow = true;
  mhBody.receiveShadow = true;
  mainHouse.add(mhBody);

  const mhRoof = buildPitchedRoof(mhW, mhD, 0.90, roofMat, stoneMat, 'golden', 411);
  mhRoof.position.y = mhH;
  mainHouse.add(mhRoof);

  // Horizontal weathered timber stringcourse cornice beam between 1st & 2nd floor (exact lengthwise horizontal grain!)
  const mhBand = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  mhBand.name = 'timberBand';
  mhBand.scale.set(mhW + 0.08, 0.068, 0.068);
  mhBand.position.set(0, 0.67, mhD * 0.5 + 0.018);
  mhBand.castShadow = true;
  mhBand.receiveShadow = true;
  mainHouse.add(mhBand);

  yield; // a repaint point (each half ~50 ms on a 4x throttled CPU, measured 2026-12-04)

  // Handcrafted stepped 3D stone-block chimney flush with left gable wall!
  addStoneChimneyTier(mainHouse, -mhW * 0.5 - 0.04, 0.68, 0.0, 0.48, 1.38, 0.58, 701, false);
  addStoneChimneyTier(mainHouse, -mhW * 0.5 - 0.02, 1.80, 0.0, 0.36, 0.88, 0.40, 702, true);

  addWindow(mainHouse, -0.52, 0.91, mhD * 0.5, 0, 0.21, 0.22, true);
  addWindow(mainHouse, 0.12, 0.91, mhD * 0.5, 0, 0.21, 0.22, true);
  addWindow(mainHouse, 0.66, 0.91, mhD * 0.5, 0, 0.19, 0.20, true);
  addWindow(mainHouse, -0.52, 0.39, mhD * 0.5, 0, 0.20, 0.23, false);
  addDoor(mainHouse, 0.14, 0.33, mhD * 0.5, 0, 0.30, 0.56);
  addWindow(mainHouse, 0.66, 0.40, mhD * 0.5, 0, 0.19, 0.21, false);
  // Cozy glowing attic window tucked inside the right (+X) stone gable peak!
  addWindow(mainHouse, mhW * 0.5 - 0.008, mhH + 0.32, 0.0, Math.PI / 2, 0.21, 0.22, false);
  addCornerQuoins(mainHouse, mhW, mhH, mhD, 101);

  // Climbing English Ivy tendrils framing the main stone cottage corners & facade windows!
  const mainHouseIvy = buildCastleBotanicalIvy(
    [
      { x0: -mhW * 0.5 + 0.14, yTop: mhH - 0.06, yBot: 0.08, z0: mhD * 0.5 + 0.006, nx: 0, nz: 1, spreadX: 0.18, spreadZ: 0, stems: 5, diagX: 0.06 },
      { x0: mhW * 0.5 - 0.12, yTop: mhH - 0.06, yBot: 0.10, z0: mhD * 0.5 + 0.006, nx: 0, nz: 1, spreadX: 0.16, spreadZ: 0, stems: 4, diagX: -0.05 },
      { x0: mhW * 0.5 + 0.004, yTop: mhH + 0.52, yBot: 0.25, z0: 0.36, nx: 1, nz: 0, spreadX: 0, spreadZ: 0.18, stems: 5, diagZ: -0.08 },
    ],
    track,
    8121
  );
  mainHouse.add(mainHouseIvy);

  root.add(mainHouse);
  mainHouse.updateMatrixWorld(true);
  chimney1Top = new THREE.Vector3(-mhW * 0.5 - 0.02, 2.25, 0.0).applyMatrix4(mainHouse.matrixWorld);

  yield;

  // =========================================================================
  // 2. FRONT-LEFT SMALLER COTTAGE (continuous stone gable + mitered timber bargeboards + ivy!)
  // =========================================================================
  frontHouse = new THREE.Group();
  frontHouse.name = 'cottage';
  const fhX = LAYOUT.cottage.x, fhZ = LAYOUT.cottage.z;
  const fhY = getTerrainHeight(fhX, fhZ) - 0.10;
  frontHouse.position.set(fhX, fhY, fhZ);
  frontHouse.rotation.y = LAYOUT.cottage.rotY;

  const fhW = 1.54, fhH = 0.80, fhD = 1.14;
  const fhBody = new THREE.Mesh(track(new THREE.BoxGeometry(fhW, fhH, fhD)), stoneMat);
  fhBody.name = 'stoneWalls';
  fhBody.position.y = fhH * 0.5;
  fhBody.castShadow = true;
  fhBody.receiveShadow = true;
  frontHouse.add(fhBody);

  // Continuous weathered stone masonry gable framed by heavy slope-aligned oak bargeboards!
  const fhRoof = buildPitchedRoof(fhW, fhD, 0.73, darkRoofMat, stoneMat, 'emerald', 522);
  fhRoof.position.y = fhH;
  frontHouse.add(fhRoof);

  // Handcrafted 3D stone-block chimney on front cottage!
  addStoneChimneyTier(frontHouse, -fhW * 0.36, 0.86, -0.14, 0.28, 1.54, 0.30, 703, true);

  addDoor(frontHouse, fhW * 0.5, 0.31, 0.06, Math.PI / 2, 0.28, 0.52);
  // Cozy glowing attic gable window right above the front cottage gable doorway (matching Reference Image 2!)
  addWindow(frontHouse, fhW * 0.5 - 0.008, fhH + 0.26, 0.0, Math.PI / 2, 0.20, 0.21, false);
  // Warm cottage front window framed by climbing ivy vines (matching Reference Image 1!)
  addWindow(frontHouse, -0.22, 0.40, fhD * 0.5, 0, 0.23, 0.25, false);
  addCornerQuoins(frontHouse, fhW, fhH, fhD, 202);

  // Botanical English Ivy cascading down the stone cottage facade & gable corners around the windows!
  const frontHouseIvy = buildCastleBotanicalIvy(
    [
      // Front (+Z) facade flanking the warm window left & right (leaving window glass completely clear!)
      { x0: 0.16, yTop: fhH - 0.02, yBot: 0.06, z0: fhD * 0.5 + 0.006, nx: 0, nz: 1, spreadX: 0.22, spreadZ: 0, stems: 6, diagX: 0.08 },
      { x0: -0.56, yTop: fhH - 0.04, yBot: 0.08, z0: fhD * 0.5 + 0.006, nx: 0, nz: 1, spreadX: 0.18, spreadZ: 0, stems: 5, diagX: 0.06 },
      // Front-right (+X) stone gable framing the cozy attic window & door!
      { x0: fhW * 0.5 + 0.004, yTop: fhH + 0.44, yBot: 0.10, z0: -0.34, nx: 1, nz: 0, spreadX: 0, spreadZ: 0.16, stems: 5, diagZ: 0.09 },
      { x0: fhW * 0.5 + 0.004, yTop: fhH + 0.38, yBot: 0.14, z0: 0.38, nx: 1, nz: 0, spreadX: 0, spreadZ: 0.16, stems: 5, diagZ: -0.07 },
    ],
    track,
    8237
  );
  frontHouse.add(frontHouseIvy);

  root.add(frontHouse);
  frontHouse.updateMatrixWorld(true);
  chimney2Top = new THREE.Vector3(-fhW * 0.36, 1.66, -0.14).applyMatrix4(frontHouse.matrixWorld);

  // Instanced wooden fence posts & rails (1 draw call for all fence pieces!)
  const fencePts: Array<[number, number]> = [
    [-5.25, 3.25],
    [-4.35, 3.9],
    [-3.5, 4.05],
    [-2.95, 3.4],
    [-2.7, 2.75],
    // Millrace fence near waterwheel
    [-0.25, 0.55],
    [0.2, -0.75],
    [0.45, -1.5],
  ];
  const fenceMatrices: THREE.Matrix4[] = [];

  for (let i = 0; i < fencePts.length; i++) {
    const [fx, fz] = fencePts[i];
    const fy = getTerrainHeight(fx, fz);
    dummy.position.set(fx, fy + 0.18, fz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0.06, 0.42, 0.06);
    dummy.updateMatrix();
    fenceMatrices.push(dummy.matrix.clone());

    if (i < fencePts.length - 1 && i !== 4) {
      const [nx, nz] = fencePts[i + 1];
      const ny = getTerrainHeight(nx, nz);
      const len = Math.hypot(nx - fx, nz - fz);
      const ang = Math.atan2(nz - fz, nx - fx);
      for (const hOff of [0.15, 0.29]) {
        dummy.position.set((fx + nx) * 0.5, (fy + ny) * 0.5 + hOff, (fz + nz) * 0.5);
        dummy.rotation.set(0, -ang, 0);
        dummy.scale.set(len, 0.035, 0.032);
        dummy.updateMatrix();
        fenceMatrices.push(dummy.matrix.clone());
      }
    }
  }
  const fenceInst = new THREE.InstancedMesh(unitBoxGeo, frameWoodMat, fenceMatrices.length);
  fenceInst.castShadow = true;
  fenceMatrices.forEach((m, i) => fenceInst.setMatrixAt(i, m));
  fenceInst.instanceMatrix.needsUpdate = true;
  root.add(fenceInst);

  // A repaint point between sections, so the loader never freezes for the whole village (measured
  // 2026-12-04: one 150 ms task on the desktop). Nothing is drawn yet; the output is the same.
  yield;

  // =========================================================================
  // 3. WATERMILL + DETAILED SPOKED WOODEN WATERWHEEL
  // =========================================================================
  mill = new THREE.Group();
  mill.name = 'mill';
  const wmX = LAYOUT.mill.x, wmZ = LAYOUT.mill.z;
  const wmY = getTerrainHeight(wmX, wmZ) - 0.12;
  mill.position.set(wmX, wmY, wmZ);
  mill.rotation.y = LAYOUT.mill.rotY;

  const wmH = 0.94, wmD = 1.22;
  const wmBody = new THREE.Mesh(track(new THREE.BoxGeometry(wmW, wmH, wmD)), stoneMat);
  wmBody.name = 'stoneWalls';
  wmBody.position.y = wmH * 0.5;
  wmBody.castShadow = true;
  wmBody.receiveShadow = true;
  mill.add(wmBody);

  // Continuous stone masonry gable + mitered weathered oak bargeboards + 3D emerald roof moss blanket!
  const wmRoof = buildPitchedRoof(wmW, wmD, 0.76, darkRoofMat, stoneMat, 'emerald', 633);
  wmRoof.position.y = wmH;
  mill.add(wmRoof);

  addWindow(mill, 0.18, 0.42, wmD * 0.5, 0, 0.22, 0.23);
  addDoor(mill, -0.42, 0.31, wmD * 0.5, 0, 0.28, 0.52);
  addCornerQuoins(mill, wmW, wmH, wmD, 303);

  // Waterwheel on right (+X) gable wall (cleanly aligned with overshot flume, clear of roof bargeboard!)
  wheelGroup = new THREE.Group();
  wheelGroup.name = 'millWaterwheel';
  wheelGroup.position.set(wmW * 0.5 + 0.195, 0.52, 0.06);
  const wheelR = 0.52;
  const wheelRimGeo = track(new THREE.TorusGeometry(wheelR, 0.036, 7, 20));
  wheelRimGeo.rotateY(Math.PI / 2);
  const rim1 = new THREE.Mesh(wheelRimGeo, woodMat);
  rim1.name = 'wheelRim';
  rim1.position.x = -0.07;
  rim1.castShadow = true;
  const rim2 = new THREE.Mesh(wheelRimGeo, woodMat);
  rim2.name = 'wheelRim';
  rim2.position.x = 0.07;
  rim2.castShadow = true;
  wheelGroup.add(rim1, rim2);

  // Instanced spokes + paddles + axle in 1 draw call!
  const wheelBits: THREE.Matrix4[] = [];
  dummy.position.set(0, 0, 0);
  dummy.rotation.set(0, 0, 0);
  dummy.scale.set(0.42, 0.11, 0.11);
  dummy.updateMatrix();
  wheelBits.push(dummy.matrix.clone());
  for (let i = 0; i < 4; i++) {
    dummy.position.set(0, 0, 0);
    dummy.rotation.set((i / 4) * Math.PI, 0, 0);
    dummy.scale.set(0.035, wheelR * 1.94, 0.035);
    dummy.updateMatrix();
    wheelBits.push(dummy.matrix.clone());
  }
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    dummy.position.set(0, Math.cos(a) * wheelR, Math.sin(a) * wheelR);
    dummy.rotation.set(-a, 0, 0);
    dummy.scale.set(0.18, 0.028, 0.11);
    dummy.updateMatrix();
    wheelBits.push(dummy.matrix.clone());
  }
  const wheelInst = new THREE.InstancedMesh(unitBoxGeo, frameWoodMat, wheelBits.length);
  wheelInst.castShadow = true;
  wheelBits.forEach((m, i) => wheelInst.setMatrixAt(i, m));
  wheelInst.instanceMatrix.needsUpdate = true;
  wheelGroup.add(wheelInst);
  mill.add(wheelGroup);

  // =========================================================================
  // 3b. PLAUSIBLE BREASTSHOT MILLRACE: UPPER-RIVER LEAT -> LOW TIMBER SLUICE CHUTE -> WHEEL -> MILLPOND -> LOWER RIVER!
  // =========================================================================
  // 100% physically believable hydrology (ZERO magic freestanding stone tower!):
  // Water diverts from the upper river above the waterfall (Y ~1.15m) through a rustic oak sluice headgate,
  // flows downhill along a mossy stone-lined earthen mill leat (1.15m -> 1.055m), enters a low weathered
  // oak breastshot chute embedded in the grassy bank, pours onto the lower-rear wheel paddles (pushing the
  // wheel forward in its exact -rotation.x direction!), splashes into the millpond (~0.85m), and returns to
  // the lower river (~0.79m) via the tailrace!
  const flumeX = wmW * 0.5 + 0.195;
  const chuteStartY = getHeadraceWaterY(1.0) - wmY; // exact mill-local Y matching end of carved headrace (~0.14m)!
  const chuteEndY = chuteStartY - 0.045;            // gentle downhill breastshot drop right onto rear wheel paddles!
  const chuteZBack = -0.98;                         // meets HEADRACE end [-0.39, -1.13] cleanly inside grassy bank!
  const chuteZFront = -0.34;                        // stops just clear of spinning wheel paddles (wheelR=0.52 at z=0.06)!
  const chuteLen = chuteZFront - chuteZBack;        // 0.64 m
  const chuteZMid = (chuteZBack + chuteZFront) * 0.5;
  const chuteYMid = (chuteStartY + chuteEndY) * 0.5;
  const chuteTilt = Math.atan2(chuteStartY - chuteEndY, chuteLen);

  // Low weathered oak U-shaped breastshot sluice chute (using frameWoodMat for exact lengthwise grain!)
  const chuteFloor = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteFloor.name = 'chuteFloor';
  chuteFloor.scale.set(0.26, 0.036, chuteLen);
  chuteFloor.position.set(flumeX, chuteYMid - 0.035, chuteZMid);
  chuteFloor.rotation.x = chuteTilt;
  chuteFloor.castShadow = true;
  chuteFloor.receiveShadow = true;

  const chuteWallL = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteWallL.name = 'chuteWall';
  chuteWallL.scale.set(0.036, 0.145, chuteLen + 0.04);
  chuteWallL.position.set(flumeX - 0.112, chuteYMid + 0.025, chuteZMid);
  chuteWallL.rotation.x = chuteTilt;
  chuteWallL.castShadow = true;
  chuteWallL.receiveShadow = true;

  const chuteWallR = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteWallR.name = 'chuteWall';
  chuteWallR.scale.set(0.036, 0.145, chuteLen + 0.04);
  chuteWallR.position.set(flumeX + 0.112, chuteYMid + 0.025, chuteZMid);
  chuteWallR.rotation.x = chuteTilt;
  chuteWallR.castShadow = true;
  chuteWallR.receiveShadow = true;

  // Low weathered timber yoke & sluice control paddle framing the chute entry in the mossy embankment
  const chutePostL = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chutePostL.name = 'chutePost';
  chutePostL.scale.set(0.048, 0.42, 0.048);
  chutePostL.position.set(flumeX - 0.135, chuteStartY + 0.12, chuteZBack + 0.10);
  chutePostL.castShadow = true;
  const chutePostR = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chutePostR.name = 'chutePost';
  chutePostR.scale.set(0.048, 0.42, 0.048);
  chutePostR.position.set(flumeX + 0.135, chuteStartY + 0.12, chuteZBack + 0.10);
  chutePostR.castShadow = true;
  const chuteTopBar = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteTopBar.name = 'chuteTopBar';
  chuteTopBar.scale.set(0.35, 0.044, 0.056);
  chuteTopBar.position.set(flumeX, chuteStartY + 0.32, chuteZBack + 0.10);
  chuteTopBar.castShadow = true;
  // Low timber support sill resting solidly across the wheel-pit rim under the chute spout
  const chuteBearer = new THREE.Mesh(unitBoxGeo, frameWoodMat);
  chuteBearer.name = 'chuteBearer';
  chuteBearer.scale.set(0.32, 0.052, 0.068);
  chuteBearer.position.set(flumeX, chuteEndY - 0.065, chuteZFront - 0.12);
  chuteBearer.castShadow = true;

  // Two low dark wet mossy granite culvert boulders embedding the wooden chute mouth naturally into the grassy bank!
  const culvertStoneGeo = track(createFracturedRockGeo(0.14, 809, 2, 0.36));
  const culvertL = new THREE.Mesh(culvertStoneGeo, streamRockMat);
  culvertL.name = 'culvertStone';
  culvertL.scale.set(0.86, 0.92, 1.32);
  culvertL.position.set(flumeX - 0.19, chuteStartY - 0.045, chuteZBack + 0.04);
  culvertL.castShadow = true;
  culvertL.receiveShadow = true;
  const culvertR = new THREE.Mesh(culvertStoneGeo, streamRockMat);
  culvertR.name = 'culvertStone';
  culvertR.scale.set(0.86, 0.92, 1.32);
  culvertR.position.set(flumeX + 0.19, chuteStartY - 0.045, chuteZBack + 0.04);
  culvertR.castShadow = true;
  culvertR.receiveShadow = true;

  mill.add(chuteFloor, chuteWallL, chuteWallR, chutePostL, chutePostR, chuteTopBar, chuteBearer, culvertL, culvertR);

  // Flowing rushing water inside the low timber breastshot chute (built in mill-local space so normals point +Y!)
  const flumeWaterGeo = track(new THREE.PlaneGeometry(0.194, chuteLen + 0.04, 4, 16));
  {
    const fp = flumeWaterGeo.attributes.position;
    const halfFLen = (chuteLen + 0.04) * 0.5;
    for (let i = 0; i < fp.count; i++) {
      const py = fp.getY(i); // +halfFLen back -> -halfFLen front
      const t = (halfFLen - py) / (chuteLen + 0.04); // 0 at chute mouth -> 1 at chute spout lip
      const z = (chuteZBack - 0.02) + t * (chuteLen + 0.04);
      const y = (chuteStartY + 0.014) * (1 - t) + (chuteEndY + 0.026) * t;
      fp.setXYZ(i, fp.getX(i), y, z);
    }
    flumeWaterGeo.computeVertexNormals();
  }
  addWaterAttributes(flumeWaterGeo, {
    turb: (along) => 0.14 + 0.26 * along,
    depth: 0.28,
    width: 0.24,
    length: chuteLen + 0.04,
    reversed: true,
  });
  // Feather entry edge seamlessly into the turquoise headrace stream so ZERO rectangular seam appears!
  {
    const fUv = flumeWaterGeo.attributes.uv;
    const fDepth = flumeWaterGeo.attributes.aDepth as THREE.BufferAttribute;
    for (let k = 0; k < fUv.count; k++) {
      const along = 1.0 - fUv.getY(k); // 0 at chute mouth -> 1 at spout
      fDepth.setX(k, fDepth.getX(k) * smoothstep(0.0, 0.18, along));
    }
    fDepth.needsUpdate = true;
  }
  flumeWater = new THREE.Mesh(flumeWaterGeo, millWaterMat);
  flumeWater.name = 'millChuteWater';
  flumeWater.position.set(flumeX, 0.0, 0.0);
  flumeWater.renderOrder = 1;
  mill.add(flumeWater);

  // Curved frothy breastshot waterfall pour spilling from chute lip onto lower-rear wheel paddles -> millpond!
  const pourGeo = track(new THREE.PlaneGeometry(0.190, 0.38, 6, 14));
  const pp = pourGeo.attributes.position;
  const pondLocalY = pondWaterY - wmY;
  for (let i = 0; i < pp.count; i++) {
    const py = pp.getY(i); // +0.19 top -> -0.19 bottom
    const t = (0.19 - py) / 0.38; // 0 at chute lip -> 1 at millpond surface
    const arcZ = (chuteZFront + 0.01) + t * 0.24;
    const arcY = (chuteEndY + 0.026) - t * t * Math.max(0.16, (chuteEndY + 0.028) - pondLocalY + 0.01);
    pp.setXYZ(i, pp.getX(i), arcY, arcZ);
  }
  pourGeo.computeVertexNormals();
  addWaterAttributes(pourGeo, {
    turb: (along) => 0.24 + 0.42 * along,
    fall: 1,
    depth: 0.28,
    width: 0.32,
    length: 0.40,
    reversed: true,
  });
  // Feather bottom splash edge smoothly into the millpond surface (ZERO sharp corner peeking below the wheel!)
  {
    const pUv = pourGeo.attributes.uv;
    const pDepth = pourGeo.attributes.aDepth as THREE.BufferAttribute;
    for (let k = 0; k < pUv.count; k++) {
      const along = 1.0 - pUv.getY(k); // 0 at chute lip -> 1 at millpond
      pDepth.setX(k, pDepth.getX(k) * (1.0 - smoothstep(0.74, 1.0, along)));
    }
    pDepth.needsUpdate = true;
  }
  pourMesh = new THREE.Mesh(pourGeo, millWaterMat);
  pourMesh.name = 'millracePourCurtain';
  pourMesh.position.set(flumeX, 0.0, 0.0);
  pourMesh.renderOrder = 1;
  mill.add(pourMesh);

  // Mossy stone wheel-pit foundation curb extending solidly down into the millpond floor!
  const pitWallGeo = track(createSculptedMasonryBox(0.10, 0.44, 1.24, { courseH: 0.06, stoneW: 0.11, relief: 0.012, mossTop: 0.55, seed: 641 }));
  const pitWallL = new THREE.Mesh(pitWallGeo, sculptedMasonryMat);
  pitWallL.name = 'wheelPitWall';
  pitWallL.position.set(flumeX - 0.18, -0.06, 0.06);
  mill.add(pitWallL);

  root.add(mill);
  mill.updateMatrixWorld(true);

  // Fine physical water spray across 3 natural wheel zones (0 extra draw calls via shared GPU ParticleField!):
  // 1) Breastshot chute impact on lower-rear paddles, 2) Millpond churn under dipping paddles, 3) Front rising-paddle drips!
  {
    const out = new THREE.Vector3(TAILRACE[1][0] - TAILRACE[0][0], 0, TAILRACE[1][1] - TAILRACE[0][1]).normalize();
    const hitRear = mill.localToWorld(new THREE.Vector3(flumeX, pondLocalY + 0.14, -0.22));
    const pitMid  = mill.localToWorld(new THREE.Vector3(flumeX, pondLocalY + 0.04,  0.12));
    const riseFrt = mill.localToWorld(new THREE.Vector3(flumeX, pondLocalY + 0.18,  0.40));
    particles.addSplash(hitRear.x, hitRear.y, hitRear.z, 0.16, 48, 0.58, out.x, out.z);
    particles.addSplash(pitMid.x,  pitMid.y,  pitMid.z,  0.28, 56, 0.64, out.x, out.z);
    particles.addSplash(riseFrt.x, riseFrt.y, riseFrt.z, 0.18, 28, 0.36, out.x * 0.5, out.z * 0.5);
    particles.addMist(pitMid.x + out.x * 0.15, pitMid.y + 0.02, pitMid.z + out.z * 0.15, 0.24, 5, out.x, out.z);
  }
  wheelCenterW = mill.localToWorld(new THREE.Vector3(wmW * 0.5 + 0.195, 0.52, 0.06));
  } // end if (!isModern) village cottages & watermill

  const tp = new THREE.Vector3();
  const tt = new THREE.Vector3();
  const ts = new THREE.Vector3();
  const tailStoneGeo = track(createFracturedRockGeo(0.11, 653, 3, 0.62));
  const tailStoneMats: THREE.Matrix4[] = [];

  if (isNonClassic) {
    // === SINGLE CONTINUOUS NATURAL GARDEN BROOK FOR `?scene=modern` & `?scene=train` ===
    // Flows uninterrupted from the upper river past the wooden sluice gate, curving smoothly clear of the
    // modern building's front steps and rejoining the lower river above the stone arch bridge (ZERO dry gap!).
    const brookCurve = new THREE.CatmullRomCurve3(MODERN_BROOK.map(([px, pz]) => new THREE.Vector3(px, 0, pz)));
    const brookSegs = 68;
    const brookCols = 10;
    const bPos: number[] = [];
    const bUvs: number[] = [];
    const bIdx: number[] = [];

    for (let i = 0; i <= brookSegs; i++) {
      const t = i / brookSegs;
      brookCurve.getPoint(t, tp);
      brookCurve.getTangent(t, tt).normalize();
      ts.set(-tt.z, 0, tt.x);
      const mbS = distanceToPolyline(tp.x, tp.z, MODERN_BROOK);
      const wy = getModernBrookWaterY(mbS.t);
      // Tuck outer ribbon edges cleanly inside the mossy carved banks so zero hard quad edge ever appears
      const halfW = MODERN_BROOK_HALF_WIDTH * 1.44;
      for (let j = 0; j <= brookCols; j++) {
        const f = j / brookCols;
        const lat = (f - 0.5) * 2 * halfW;
        bPos.push(tp.x + ts.x * lat, wy + 0.002, tp.z + ts.z * lat);
        bUvs.push(f, t * 7.2);
      }
      if (i < brookSegs) {
        for (let j = 0; j < brookCols; j++) {
          const a = i * (brookCols + 1) + j;
          const b = a + 1;
          const c = a + (brookCols + 1);
          const d = c + 1;
          bIdx.push(a, b, c, b, d, c);
        }
      }
      // Natural mossy stream granite pebbles framing BOTH banks all the way around the bend!
      if (i >= 5 && i <= brookSegs - 4 && i % 3 === 0) {
        for (const sgn of [-1, 1]) {
          const jitt = Math.sin(i * 4.3 + sgn * 1.9) * 0.03;
          const sx = tp.x + ts.x * sgn * (MODERN_BROOK_HALF_WIDTH * 1.08 + jitt);
          const sz = tp.z + ts.z * sgn * (MODERN_BROOK_HALF_WIDTH * 1.08 + jitt);
          const sy = getTerrainHeight(sx, sz);
          dummy.position.set(sx, sy - 0.018, sz);
          dummy.rotation.set(0.14 * Math.sin(i * 1.9 + sgn), i * 1.3 + sgn, 0.10 * Math.cos(i * 2.3));
          const sc = 0.72 + ((i * 5 + (sgn > 0 ? 2 : 0)) % 4) * 0.16;
          dummy.scale.set(sc * 1.12, sc * 0.64, sc * 0.94);
          dummy.updateMatrix();
          tailStoneMats.push(dummy.matrix.clone());
        }
      }
    }

    const brookGeo = track(new THREE.BufferGeometry());
    brookGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
    brookGeo.setAttribute('uv', new THREE.Float32BufferAttribute(bUvs, 2));
    brookGeo.setIndex(bIdx);
    brookGeo.computeVertexNormals();
    addWaterAttributes(brookGeo, {
      turb: (along) => {
        const f = along / 7.2;
        const riffle = 0.18 * Math.exp(-Math.pow((f - 0.62) / 0.14, 2));
        return 0.11 + riffle;
      },
      depth: 0.22,
      width: MODERN_BROOK_HALF_WIDTH * 2.1,
      length: brookCurve.getLength() / 7.2,
    });
    {
      const pAttr = brookGeo.attributes.position;
      const uAttr = brookGeo.attributes.uv;
      const dAttr = brookGeo.attributes.aDepth as THREE.BufferAttribute;
      for (let k = 0; k < pAttr.count; k++) {
        const bx = pAttr.getX(k);
        const by = pAttr.getY(k);
        const bz = pAttr.getZ(k);
        const along = uAttr.getY(k) / 7.2;
        const bed = getTerrainHeight(bx, bz);
        const dRaw = Math.max(-0.18, by - bed);
        const intakeFade = smoothstep(0.0, 0.09, along);
        const outletFade = 1.0 - smoothstep(0.89, 1.0, along);
        const endMask = intakeFade * outletFade;
        const dOut = dRaw > 0 ? (-0.06 * (1 - endMask) + dRaw * endMask) : dRaw;
        dAttr.setX(k, dOut);
      }
      dAttr.needsUpdate = true;
    }
    const brookMesh = new THREE.Mesh(brookGeo, millWaterMat);
    brookMesh.name = 'modernGardenBrook';
    brookMesh.receiveShadow = true;
    brookMesh.renderOrder = 0;
    root.add(brookMesh);

    // Rustic weathered oak sluice headgate straddling the upper intake just past the upper river junction
    const gt = 0.115;
    brookCurve.getPoint(gt, tp);
    brookCurve.getTangent(gt, tt).normalize();
    ts.set(-tt.z, 0, tt.x);
    const gAng = Math.atan2(tt.x, tt.z);
    const gY = getModernBrookWaterY(gt);
    const gateGroup = new THREE.Group();
    gateGroup.name = 'millRiverIntakeGate';
    gateGroup.position.set(tp.x, gY, tp.z);
    gateGroup.rotation.y = gAng;
    const gateWoodParts: Array<[number, number, number, number, number, number]> = [
      [-0.24, 0.10, 0, 0.056, 0.44, 0.056],
      [ 0.24, 0.10, 0, 0.056, 0.44, 0.056],
      [ 0.00, 0.30, 0, 0.58,  0.052, 0.064],
      [ 0.00, 0.14, 0, 0.42,  0.16,  0.028],
    ];
    const gWoodGeos = gateWoodParts.map(([px, py, pz, sx, sy, sz]) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      g.translate(px, py, pz);
      return g;
    });
    const gWoodMerged = track(mergeIndexed(gWoodGeos, false)!);
    gWoodGeos.forEach((g) => g.dispose());
    const gWoodMesh = new THREE.Mesh(gWoodMerged, frameWoodMat);
    gWoodMesh.castShadow = true;
    const gRod = new THREE.Mesh(unitBoxGeo, ironMat);
    gRod.scale.set(0.016, 0.24, 0.016);
    gRod.position.set(0, 0.30, 0);
    gateGroup.add(gWoodMesh, gRod);
    root.add(gateGroup);

    for (const sgn of [-1, 1]) {
      const gx = tp.x + ts.x * sgn * 0.31;
      const gz = tp.z + ts.z * sgn * 0.31;
      dummy.position.set(gx, getTerrainHeight(gx, gz) - 0.01, gz);
      dummy.rotation.set(0.12 * sgn, gAng + sgn * 0.8, 0.08);
      dummy.scale.set(1.05, 0.72, 0.96);
      dummy.updateMatrix();
      tailStoneMats.push(dummy.matrix.clone());
    }
  } else {
  // Unified seamless MILLPOND BASIN (under the spinning waterwheel) -> TAILRACE STREAM -> RIVER!
  // Built as ONE continuous subdivided water mesh so pond & stream fuse with ZERO seam and ZERO z-fighting!
  const tailPts = [
    ...TAILRACE.map(([px, pz]) => new THREE.Vector3(px, 0, pz)),
  ];
  const tailCurve = new THREE.CatmullRomCurve3(tailPts);
  const tailSegs = 36;
  const tailCols = 10;
  const tailPos: number[] = [];
  const tailUvs: number[] = [];
  const tailIdx: number[] = [];

  for (let i = 0; i <= tailSegs; i++) {
    const f = i / tailSegs;
    tailCurve.getPoint(f, tp);
    tailCurve.getTangent(f, tt);
    tt.y = 0;
    tt.normalize();
    ts.set(-tt.z, 0, tt.x);
    // Smooth Gaussian rounded millpond basin directly under the spinning waterwheel, tapering organically into the tailrace!
    const pondBulge = Math.exp(-Math.pow((f - 0.13) / 0.17, 2));
    const hw = TAILRACE_HALF_WIDTH + pondBulge * 0.46;
    const trS = distanceToPolyline(tp.x, tp.z, TAILRACE);
    const wy = getTailraceWaterY(trS.t);
    const stoneOff = TAILRACE_HALF_WIDTH + 0.04 + f * 0.06;
    for (let j = 0; j <= tailCols; j++) {
      const u = j / tailCols;
      const across = u * 2 - 1;
      tailPos.push(tp.x + ts.x * across * hw, wy, tp.z + ts.z * across * hw);
      tailUvs.push(u, f * 3.2);
    }
    if (i < tailSegs) {
      const st = tailCols + 1;
      for (let j = 0; j < tailCols; j++) {
        const a = i * st + j;
        tailIdx.push(a, a + 1, a + st, a + 1, a + st + 1, a + st);
      }
    }
    // Tailrace bank stones start cleanly past the millpond exit (i >= 9) so ZERO rock collides with the waterwheel!
    if (i >= 9 && i % 2 === 1 && i < tailSegs - 2) {
      for (const sSign of [-1, 1]) {
        const jitt = Math.sin(i * 4.7 + sSign * 2.1) * 0.04;
        const sx = tp.x + ts.x * sSign * (stoneOff + jitt);
        const sz = tp.z + ts.z * sSign * (stoneOff + jitt);
        if (Math.hypot(sx - MILL_POND.x, sz - MILL_POND.z) < MILL_POND.r * 0.90) continue;
        dummy.position.set(sx, getTerrainHeight(sx, sz) - 0.015, sz);
        dummy.rotation.set(0.18 * sSign, i * 1.37 + sSign * 2.1, 0.15);
        const scR = 0.72 + ((i * 7 + (sSign > 0 ? 3 : 0)) % 5) * 0.15;
        dummy.scale.set(scR * 1.05, scR * 0.62, scR * 0.92);
        dummy.updateMatrix();
        tailStoneMats.push(dummy.matrix.clone());
      }
    }
  }

  // Natural mossy stone rim framing the outer shoreline of the millpond (strictly clear of wheel, mill wall & tailrace outlet!)
  const pondRimCount = 16;
  for (let k = 0; k < pondRimCount; k++) {
    const ang = (k / pondRimCount) * Math.PI * 2 + 0.18;
    const rad = MILL_POND.r * (0.94 + Math.sin(k * 3.7) * 0.07);
    const rx = MILL_POND.x + Math.cos(ang) * rad;
    const rz = MILL_POND.z + Math.sin(ang) * rad;
    // Leave tailrace outlet & headrace intake channels wide open
    const trCheck = distanceToPolyline(rx, rz, TAILRACE);
    if (trCheck.t > 0.14 && trCheck.dist < TAILRACE_HALF_WIDTH * 1.25) continue;
    const hrCheck = distanceToPolyline(rx, rz, HEADRACE);
    if (hrCheck.dist < HEADRACE_HALF_WIDTH * 1.35) continue;
    // Keep strictly clear of the spinning wooden waterwheel & mill stone wall!
    if (mill && wheelCenterW) {
      const locP = mill.worldToLocal(new THREE.Vector3(rx, 0, rz));
      if (locP.x < wmW * 0.5 + 0.06) continue; // inside mill wall
      if (Math.abs(locP.x - (wmW * 0.5 + 0.195)) < 0.24 && Math.abs(locP.z - 0.06) < 0.62) continue; // wheel clearance!
      if (Math.hypot(rx - wheelCenterW.x, rz - wheelCenterW.z) < 0.54) continue;
    }
    const ry = getTerrainHeight(rx, rz);
    dummy.position.set(rx, ry - 0.02, rz);
    dummy.rotation.set(0.12 * Math.sin(k * 2.1), ang + k * 0.9, 0.10 * Math.cos(k * 1.7));
    const sc = 0.82 + (k % 4) * 0.18;
    dummy.scale.set(sc * 1.12, sc * 0.68, sc * 0.95);
    dummy.updateMatrix();
    tailStoneMats.push(dummy.matrix.clone());
  }

  const tailGeo = track(new THREE.BufferGeometry());
  tailGeo.setAttribute('position', new THREE.Float32BufferAttribute(tailPos, 3));
  tailGeo.setAttribute('uv', new THREE.Float32BufferAttribute(tailUvs, 2));
  tailGeo.setIndex(tailIdx);
  tailGeo.computeVertexNormals();
  // Crystal-clear turquoise/emerald millpond with delicate lacy whitewater ONLY right around the spinning paddles!
  addWaterAttributes(tailGeo, {
    turb: (along) => {
      const f = along / 3.2;
      const wheelChurn = isNonClassic ? 0 : 0.20 * Math.exp(-Math.pow((f - 0.10) / 0.14, 2));
      const streamFlow = 0.11 * (1 - smoothstep(0.55, 0.85, f));
      return wheelChurn + streamFlow;
    },
    depth: 0.26,
    width: TAILRACE_HALF_WIDTH * 2.4,
    length: tailCurve.getLength() / 3.2,
  });
  // Exact signed depth above carved millpond & tailrace bed so crystal-clear water reveals the wet pebble pit floor
  // and feathers seamlessly at the mossy boulder shoreline and river confluence!
  {
    const tPosAttr = tailGeo.attributes.position;
    const tUvAttr = tailGeo.attributes.uv;
    const tDepthAttr = tailGeo.attributes.aDepth as THREE.BufferAttribute;
    for (let k = 0; k < tPosAttr.count; k++) {
      const tx = tPosAttr.getX(k);
      const ty = tPosAttr.getY(k);
      const tz = tPosAttr.getZ(k);
      const along = tUvAttr.getY(k) / 3.2;
      const bed = getTerrainHeight(tx, tz);
      const dRaw = Math.max(-0.18, ty - bed);
      const mouthFade = 1.0 - smoothstep(0.86, 1.0, along);
      tDepthAttr.setX(k, dRaw > 0 ? dRaw * mouthFade : dRaw);
    }
    tDepthAttr.needsUpdate = true;
  }
  const tailMesh = new THREE.Mesh(tailGeo, millWaterMat);
  tailMesh.name = 'millTailraceStream';
  tailMesh.receiveShadow = true;
  tailMesh.renderOrder = 0;
  root.add(tailMesh);

  // === CARVED UPPER-RIVER MILL HEADRACE LEAT STREAM + RUSTIC WOODEN SLUICE HEADGATE ===
  // Flows cleanly downhill from the upper river above the waterfall straight into the mill's breastshot chute!
  const headCurve = new THREE.CatmullRomCurve3(HEADRACE.map(([px, pz]) => new THREE.Vector3(px, 0, pz)));
  const headSegs = 32;
  const headCols = 8;
  const headPos: number[] = [];
  const headUvs: number[] = [];
  const headIdx: number[] = [];
  for (let i = 0; i <= headSegs; i++) {
    const t = i / headSegs;
    headCurve.getPoint(t, tp);
    headCurve.getTangent(t, tt).normalize();
    ts.set(-tt.z, 0, tt.x);
    const wy = getHeadraceWaterY(t);
    // Extend ribbon wider than carved channel so outer edges tuck cleanly under mossy embankments (ZERO hard quad edge!)
    const halfW = HEADRACE_HALF_WIDTH * (t > 0.86 ? 1.48 - (t - 0.86) * 5.2 : 1.48);
    for (let j = 0; j <= headCols; j++) {
      const f = j / headCols;
      const lat = (f - 0.5) * 2 * halfW;
      headPos.push(tp.x + ts.x * lat, wy + 0.002, tp.z + ts.z * lat);
      headUvs.push(f, t * 4.2);
    }
    if (i < headSegs) {
      for (let j = 0; j < headCols; j++) {
        const a = i * (headCols + 1) + j;
        const b = a + 1;
        const c = a + (headCols + 1);
        const d = c + 1;
        // Outward +Y upward-facing winding order!
        headIdx.push(a, b, c, b, d, c);
      }
    }
    // Scattered natural mossy stream granite pebbles along both banks of the curving headrace leat!
    if (i >= 4 && i <= headSegs - 3 && i % 2 === 0) {
      for (const sgn of [-1, 1]) {
        const sx = tp.x + ts.x * sgn * (HEADRACE_HALF_WIDTH * 1.06 + (i % 3) * 0.025);
        const sz = tp.z + ts.z * sgn * (HEADRACE_HALF_WIDTH * 1.06 + (i % 3) * 0.025);
        const sy = getTerrainHeight(sx, sz);
        dummy.position.set(sx, sy - 0.018, sz);
        dummy.rotation.set(0.14 * Math.sin(i * 1.9 + sgn), i * 1.3 + sgn, 0.10 * Math.cos(i * 2.3));
        const sc = 0.72 + ((i * 5 + (sgn > 0 ? 1 : 0)) % 4) * 0.16;
        dummy.scale.set(sc * 1.10, sc * 0.66, sc * 0.92);
        dummy.updateMatrix();
        tailStoneMats.push(dummy.matrix.clone());
      }
    }
  }
  const headGeo = track(new THREE.BufferGeometry());
  headGeo.setAttribute('position', new THREE.Float32BufferAttribute(headPos, 3));
  headGeo.setAttribute('uv', new THREE.Float32BufferAttribute(headUvs, 2));
  headGeo.setIndex(headIdx);
  headGeo.computeVertexNormals();
  addWaterAttributes(headGeo, {
    turb: (along) => 0.12 + 0.16 * smoothstep(0.65, 1.0, along / 4.2),
    depth: 0.18,
    width: HEADRACE_HALF_WIDTH * 2.0,
    length: headCurve.getLength() / 4.2,
  });
  // Exact signed depth above carved headrace bed + invisible feather into the calm upper river pool!
  {
    const hPosAttr = headGeo.attributes.position;
    const hUvAttr = headGeo.attributes.uv;
    const hDepthAttr = headGeo.attributes.aDepth as THREE.BufferAttribute;
    for (let k = 0; k < hPosAttr.count; k++) {
      const hx = hPosAttr.getX(k);
      const hy = hPosAttr.getY(k);
      const hz = hPosAttr.getZ(k);
      const along = hUvAttr.getY(k) / 4.2;
      const bed = getTerrainHeight(hx, hz);
      const dRaw = Math.max(-0.18, hy - bed);
      // Seamless feathered overlap right inside the calm upper river pool (matches riverSurface's feathered wing!)
      const intakeFade = smoothstep(0.0, 0.14, along);
      const dOut = dRaw > 0 ? (-0.06 * (1 - intakeFade) + dRaw * intakeFade) : dRaw;
      hDepthAttr.setX(k, dOut);
    }
    hDepthAttr.needsUpdate = true;
  }
  const headMesh = new THREE.Mesh(headGeo, millWaterMat);
  headMesh.name = 'millHeadraceStream';
  headMesh.receiveShadow = true;
  headMesh.renderOrder = 0;
  root.add(headMesh);

  // Rustic weathered oak sluice headgate cleanly straddling the carved headrace banks just past the upper river intake!
  {
    const gt = 0.22;
    headCurve.getPoint(gt, tp);
    headCurve.getTangent(gt, tt).normalize();
    ts.set(-tt.z, 0, tt.x);
    const gAng = Math.atan2(tt.x, tt.z);
    const gY = getHeadraceWaterY(gt);
    const gateGroup = new THREE.Group();
    gateGroup.name = 'millRiverIntakeGate';
    gateGroup.position.set(tp.x, gY, tp.z);
    gateGroup.rotation.y = gAng;
    const gPostL = new THREE.Mesh(unitBoxGeo, frameWoodMat);
    gPostL.scale.set(0.056, 0.44, 0.056);
    gPostL.position.set(-0.24, 0.10, 0);
    gPostL.castShadow = true;
    const gPostR = new THREE.Mesh(unitBoxGeo, frameWoodMat);
    gPostR.scale.set(0.056, 0.44, 0.056);
    gPostR.position.set(0.24, 0.10, 0);
    gPostR.castShadow = true;
    const gBeam = new THREE.Mesh(unitBoxGeo, frameWoodMat);
    gBeam.scale.set(0.58, 0.052, 0.064);
    gBeam.position.set(0, 0.30, 0);
    gBeam.castShadow = true;
    // Slightly raised wooden sluice board & iron lift rod regulating river flow into the mill leat!
    const gBoard = new THREE.Mesh(unitBoxGeo, frameWoodMat);
    gBoard.scale.set(0.42, 0.16, 0.028);
    gBoard.position.set(0, 0.14, 0);
    const gRod = new THREE.Mesh(unitBoxGeo, ironMat);
    gRod.scale.set(0.016, 0.24, 0.016);
    gRod.position.set(0, 0.30, 0);
    gateGroup.add(gPostL, gPostR, gBeam, gBoard, gRod);
    root.add(gateGroup);

    // Anchor both headgate posts organically with mossy wet riverbank stones!
    for (const sgn of [-1, 1]) {
      const gx = tp.x + ts.x * sgn * 0.31;
      const gz = tp.z + ts.z * sgn * 0.31;
      dummy.position.set(gx, getTerrainHeight(gx, gz) - 0.01, gz);
      dummy.rotation.set(0.12 * sgn, gAng + sgn * 0.8, 0.08);
      dummy.scale.set(1.05, 0.72, 0.96);
      dummy.updateMatrix();
      tailStoneMats.push(dummy.matrix.clone());
    }
  }
  } // end if (isModern) continuous garden brook else classic millrace

  const tailStonesInst = new THREE.InstancedMesh(tailStoneGeo, streamRockMat, tailStoneMats.length);
  tailStonesInst.name = 'millTailraceRocks';
  tailStonesInst.castShadow = false;
  tailStonesInst.receiveShadow = true;
  tailStoneMats.forEach((m, idx) => tailStonesInst.setMatrixAt(idx, m));
  tailStonesInst.instanceMatrix.needsUpdate = true;
  root.add(tailStonesInst);

  let villageGlow: THREE.PointLight | null = null;
  const hearth = look('light.hearthGlow');
  if (!isNonClassic) {
  // True bulged coopered wooden barrels (LatheGeometry curved stave belly + recessed top lid + 3 forged iron hoops!)
  const barrelProfile = [
    new THREE.Vector2(0.001, -0.115),
    new THREE.Vector2(0.082, -0.115),
    new THREE.Vector2(0.098, -0.065),
    new THREE.Vector2(0.106, 0.0),
    new THREE.Vector2(0.098, 0.065),
    new THREE.Vector2(0.084, 0.115),
    new THREE.Vector2(0.075, 0.115),
    new THREE.Vector2(0.075, 0.098),
    new THREE.Vector2(0.001, 0.098),
  ];
  const barrelGeo = track(new THREE.LatheGeometry(barrelProfile, 16));
  const hoopGeo = track(new THREE.TorusGeometry(1.0, 0.048, 6, 18));
  hoopGeo.rotateX(Math.PI / 2);

  const barrelSpots: Array<[number, number]> = [
    [-2.45, -0.05],
    [-2.3, -0.16],
    [-1.25, 0.32],
    [-3.3, 2.75],
  ];
  const barrelInst = new THREE.InstancedMesh(barrelGeo, woodMat, barrelSpots.length);
  barrelInst.name = 'cooperedBarrels';
  barrelInst.castShadow = true;
  barrelInst.receiveShadow = true;
  const hoopMatrices: THREE.Matrix4[] = [];
  barrelSpots.forEach(([bx, bz], i) => {
    const by = getTerrainHeight(bx, bz) + 0.11;
    dummy.position.set(bx, by, bz);
    dummy.rotation.set(0, i * 1.1, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    barrelInst.setMatrixAt(i, dummy.matrix);
    // 3 forged dark iron hoops hugging each barrel's curved stave profile!
    for (const [hy, hr] of [[-0.082, 0.093], [0.0, 0.106], [0.082, 0.093]]) {
      dummy.position.set(bx, by + hy, bz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(hr, 0.095, hr);
      dummy.updateMatrix();
      hoopMatrices.push(dummy.matrix.clone());
    }
  });
  barrelInst.instanceMatrix.needsUpdate = true;
  const hoopInst = new THREE.InstancedMesh(hoopGeo, ironMat, hoopMatrices.length);
  hoopInst.name = 'barrelIronHoops';
  hoopMatrices.forEach((m, i) => hoopInst.setMatrixAt(i, m));
  hoopInst.instanceMatrix.needsUpdate = true;
  root.add(barrelInst, hoopInst);

  // Village courtyard detail: scattered natural weathered stepping stones (world-space monolithic stone PBR + dirt rim blend, ZERO mortar crosses!)
  const yardRng = mulberry32(3319);
  const flagstoneGeo = track(createFracturedRockGeo(0.14, 3321, 2, 0.24));
  const steppingStoneMat = track(triplanarMaterial('yard.steppingStone', textures));
  const flagstonePts: Array<[number, number, number]> = [];
  for (let i = 0; i < 28; i++) {
    const fx = -2.9 + yardRng() * 2.75;
    const fz = -0.1 + yardRng() * 1.9;
    const sc = 0.55 + yardRng() * 0.65;
    if (Math.hypot(fx + 2.6, fz - 0.3) < 0.35) continue; // keep rocking chair area clear
    let nearBarrel = false;
    for (const [bx, bz] of barrelSpots) {
      if (Math.hypot(fx - bx, fz - bz) < 0.24) { nearBarrel = true; break; }
    }
    if (nearBarrel) continue;
    flagstonePts.push([fx, fz, sc]);
  }
  const flagInst = new THREE.InstancedMesh(flagstoneGeo, steppingStoneMat, flagstonePts.length);
  flagInst.name = 'villageYardFlagstones';
  flagInst.receiveShadow = true;
  const stepCol = new THREE.Color();
  flagstonePts.forEach(([fx, fz, sc], i) => {
    dummy.position.set(fx, getTerrainHeight(fx, fz) + 0.008, fz);
    dummy.rotation.set((yardRng() - 0.5) * 0.07, yardRng() * Math.PI * 2, (yardRng() - 0.5) * 0.07);
    dummy.scale.set(sc * 1.15, sc * 0.62, sc * 0.92);
    dummy.updateMatrix();
    flagInst.setMatrixAt(i, dummy.matrix);
    // Natural stone-to-stone mineral variation (warm buff sandstone to cool weathered field limestone)
    const warm = yardRng();
    const shade = 0.74 + yardRng() * 0.22;
    stepCol.setHSL(0.09 + warm * 0.04, 0.07 + warm * 0.09, shade);
    flagInst.setColorAt(i, stepCol);
  });
  flagInst.instanceMatrix.needsUpdate = true;
  if (flagInst.instanceColor) flagInst.instanceColor.needsUpdate = true;
  root.add(flagInst);

  // Neat stacked split firewood logs tucked beside the front cottage wall!
  const logGeo = track(new THREE.CylinderGeometry(0.026, 0.028, 0.24, 7));
  logGeo.rotateZ(Math.PI / 2);
  const logCount = 12;
  const logInst = new THREE.InstancedMesh(logGeo, woodMat, logCount);
  logInst.name = 'firewoodStack';
  logInst.castShadow = false;
  const lwX = -3.62, lwZ = 1.55;
  const lwY = getTerrainHeight(lwX, lwZ) + 0.025;
  let li = 0;
  for (let row = 0; row < 3 && li < logCount; row++) {
    const nInRow = 5 - row;
    for (let k = 0; k < nInRow && li < logCount; k++) {
      dummy.position.set(lwX + (k - (nInRow - 1) * 0.5) * 0.052, lwY + row * 0.044, lwZ);
      dummy.rotation.set(0, 0.45 + (yardRng() - 0.5) * 0.06, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      logInst.setMatrixAt(li++, dummy.matrix);
    }
  }
  logInst.instanceMatrix.needsUpdate = true;
  root.add(logInst);

  // Subtle warm village courtyard hearth spill (strictly off/whisper-soft in Day so rocking-chair villager never glows; cozy at night!)
  villageGlow = new THREE.PointLight(hearth.color, hearth.intensity, hearth.distance, 2);
  villageGlow.position.set(-2.15, 1.88, 0.95);
  root.add(villageGlow);
  } // end if (!isModern) village props & yard

  // Repaint point (see above).
  yield;

  // =========================================================================
  // 4. CONTINUOUS SCULPTED 3D STONE-ARCH BRIDGE (watertight displaced masonry — ZERO brick gaps or black voids!)
  // =========================================================================
  const bridge = new THREE.Group();
  bridge.name = 'bridge';
  const brX = LAYOUT.bridge.x, brZ = LAYOUT.bridge.z;
  const brBaseY = LAYOUT.bridge.baseY;
  bridge.position.set(brX, brBaseY, brZ);
  bridge.rotation.y = LAYOUT.bridge.rotY;

  const span = 3.74;
  const halfSpan = span * 0.5;
  const archW = 1.08;
  const archRise = 0.58;
  const deckBase = 0.22;
  const deckAt = (u: number) => deckBase + Math.pow(Math.sin(u * Math.PI), 1.05) * archRise;
  const archInnerW = 1.24;
  const soffitAt = (u: number) => -0.26 + Math.pow(Math.sin(u * Math.PI), 0.82) * (archRise + 0.24);
  const paraTopAt = (u: number) => {
    // A slight upturn into the end piers. At 0.14 it read as a hump on the wall.
    const endFlare = Math.pow(Math.abs(u - 0.5) * 2, 4.2) * 0.02;
    return deckAt(u) + 0.27 + endFlare;
  };

  // Stone size reads against the viewer, so walk mode lays smaller stones (stone.wetAshlarFine).
  const bridgeUse = getControlMode() === 'first' ? 'bridge.masonryWalk' : 'bridge.masonry';
  const bridgeMasonryMat = track(triplanarMaterial(bridgeUse, textures, { waterY: brBaseY }));

  const bridgeGeo = track(createSculptedArchBridgeGeometry({
    span,
    width: archW,
    archInnerW,
    deckAt,
    soffitAt,
    paraTopAt,
  }));
  const bridgeMesh = new THREE.Mesh(bridgeGeo, bridgeMasonryMat);
  bridgeMesh.name = 'sculptedArchBridge';
  bridgeMesh.castShadow = true;
  bridgeMesh.receiveShadow = true;
  bridge.add(bridgeMesh);

  // 4 sculpted flared stone abutment corner piers sharing bridgeMasonryMat (bases melt organically into riverbank grass!)
  // A pier top clears the parapet crest where the parapet enters the pier (crest = top + 0.03 there);
  // level with it, the two surfaces cut through each other and left slits. The relief is half of the
  // walls': on a block this small, 0.018 swelled each face into a cushion.
  const pierBot = -0.07;
  const pierTop = paraTopAt(0.09 / span) + 0.042;
  const pierGeo = track(createSculptedMasonryBox(0.24, pierTop - pierBot, 0.24, {
    courseH: 0.088,
    stoneW: 0.14,
    relief: 0.006,
    mossTop: 0.52,
    seed: 517,
    stepDens: 0.036,
  }));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pier = new THREE.Mesh(pierGeo, bridgeMasonryMat);
      pier.name = 'bridgePier';
      pier.position.set(sx * (halfSpan + 0.03), (pierBot + pierTop) * 0.5, sz * (archW * 0.5 - 0.075));
      pier.castShadow = true;
      pier.receiveShadow = true;
      bridge.add(pier);
    }
  }

  // Delicate botanical 3D English Ivy embracing the damp lower bridge abutments & banks (2 draw calls, zero clutter!)
  const bridgeIvy = buildCastleBotanicalIvy(
    [
      { x0: -halfSpan + 0.26, yTop: deckAt(0.08) + 0.10, yBot: -0.18, z0: archW * 0.5 + 0.008, nx: 0, nz: 1, spreadX: 0.34, spreadZ: 0, stems: 5, diagX: 0.10 },
      { x0: halfSpan - 0.28, yTop: deckAt(0.92) + 0.08, yBot: -0.16, z0: archW * 0.5 + 0.008, nx: 0, nz: 1, spreadX: 0.30, spreadZ: 0, stems: 5, diagX: -0.09 },
      { x0: -halfSpan + 0.38, yTop: deckAt(0.12) + 0.06, yBot: -0.15, z0: -(archW * 0.5 + 0.008), nx: 0, nz: -1, spreadX: 0.28, spreadZ: 0, stems: 4, diagX: 0.08 },
      { x0: halfSpan - 0.36, yTop: deckAt(0.90) + 0.05, yBot: -0.14, z0: -(archW * 0.5 + 0.008), nx: 0, nz: -1, spreadX: 0.26, spreadZ: 0, stems: 4, diagX: -0.08 },
    ],
    track,
    8451
  );
  bridge.add(bridgeIvy);

  // Subtle low velvet moss cushion flecks nestled gently into weathered parapet crevices
  const brRng = mulberry32(4412);
  const brMossGeo = track(createCrossedLeafGeo(0.068));
  const brMossPts: Array<{ mat: THREE.Matrix4; col: THREE.Color }> = [];
  for (let i = 0; i < 72; i++) {
    const u = 0.04 + brRng() * 0.92;
    const x = -halfSpan + u * span;
    const onFront = brRng() > 0.38;
    const zMid = (onFront ? 1 : -1) * (archW * 0.5 - 0.085);
    const yBase = paraTopAt(u) + 0.016;
    const sc = 0.44 + brRng() * 0.46;
    dummy.position.set(x, yBase, zMid + (brRng() - 0.5) * 0.11);
    dummy.rotation.set((brRng() - 0.5) * 0.25, brRng() * Math.PI * 2, (brRng() - 0.5) * 0.25);
    dummy.scale.set(sc, sc * 0.36, sc);
    dummy.updateMatrix();
    brMossPts.push({
      mat: dummy.matrix.clone(),
      col: new THREE.Color().setHSL(0.22 + brRng() * 0.04, 0.44 + brRng() * 0.14, 0.18 + brRng() * 0.12),
    });
  }
  const brMossInst = new THREE.InstancedMesh(brMossGeo, roofFlockMat, brMossPts.length);
  brMossInst.name = 'bridgeCopingMoss';
  brMossInst.receiveShadow = true;
  brMossPts.forEach((mp, i) => {
    brMossInst.setMatrixAt(i, mp.mat);
    brMossInst.setColorAt(i, mp.col);
  });
  brMossInst.instanceMatrix.needsUpdate = true;
  if (brMossInst.instanceColor) brMossInst.instanceColor.needsUpdate = true;
  bridge.add(brMossInst);

  root.add(bridge);

  let castleRef: THREE.Group | null = null;
  if (!isNonClassic) {
  // Repaint point (see above).
  yield;

  // =========================================================================
  // 5. CONTINUOUS SCULPTED 3D STONE RUINED CASTLE + OPEN COBBLED COURTYARD + MOSSY CRAG
  // =========================================================================
  // Watertight displaced stone masonry walls, hollow arched gateway, open sky-lit mossy flagstone keep
  // & courtyard floors with fallen stone rubble (ZERO brown filler boxes, ZERO brick gaps!)
  const castle = new THREE.Group();
  castleRef = castle;
  castle.name = 'castle';
  const cX = LAYOUT.castle.x, cZ = LAYOUT.castle.z;
  const cBaseY = LAYOUT.castle.baseY;
  castle.position.set(cX, cBaseY, cZ);
  castle.rotation.y = LAYOUT.castle.rotY;
  castle.scale.setScalar(LAYOUT.castle.scale);

  const cRng = mulberry32(9317);
  let wallSeed = 800;
  const addSculptedWall = (
    name: string,
    cx: number, cy: number, cz: number,
    w: number, h: number, d: number,
    opts: {
      ruinTop?: boolean; courseH?: number; mossTop?: number; relief?: number;
      // A course frame shared with neighbours, so the sculpted courses run on across the pieces
      // (parapet belt into merlons). The texture already does: the castle merge puts every piece in castle space.
      frame?: { origin: THREE.Vector3; seed: number }; flatBottom?: boolean;
      // Footprints [x0, z0, x1, z1] in the castle frame of pieces standing on this one.
      crispTop?: ReadonlyArray<readonly [number, number, number, number]>;
      footTuck?: readonly [number, number];
      stepDens?: number;
      crown?: boolean;
    } = {}
  ) => {
    const f = opts.frame;
    const off = f ? [cx - f.origin.x, cy - f.origin.y, cz - f.origin.z] as const : undefined;
    const geo = track(createSculptedMasonryBox(w, h, d, {
      courseH: opts.courseH ?? 0.095,
      stoneW: 0.165,
      relief: opts.relief ?? 0.022,
      ruinTop: opts.ruinTop ?? false,
      mossTop: opts.mossTop ?? 0.50,
      seed: wallSeed++,
      stepDens: opts.stepDens ?? 0.044,
      frame: off,
      courseSeed: f?.seed,
      flatBottom: opts.flatBottom,
      footTuck: opts.footTuck,
      crispTop: opts.crispTop?.map(([ax, az, bx, bz]) => [ax - cx, az - cz, bx - cx, bz - cz] as const),
      crown: opts.crown,
    }));
    const mesh = new THREE.Mesh(geo, sculptedMasonryMat);
    mesh.name = name;
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    castle.add(mesh);
    return mesh;
  };

  // Sculpted weathered stone foundation plinth + open courtyard floor (flush with front gate wall, no sticking-out porch slab!)
  addSculptedWall('foundationPlinth', 0.0, -0.34, -0.02, 2.24, 0.72, 1.88, { courseH: 0.085, mossTop: 0.58, relief: 0.016 });

  // === 1. TALL CENTRAL SQUARE KEEP TOWER (TRUE HOLLOW ARCHED WINDOWS + OVERHANGING CORNICE + STEPPED MERLONS!) ===
  const keepX = 0.04, keepZ = -0.38;
  const keepW = 1.14, keepH = 2.16, keepD = 1.08;
  const kt = 0.22;
  // Front keep wall: hollow arched courtyard doorway + REAL HOLLOW ARCHED LANCET WINDOW cut right through the 22cm stone!
  const keepFrontGeo = track(createSculptedArchWall(
    keepW, keepH, kt, 0.20, 0.44, 831, undefined,
    [{ x: -0.16, y: 1.54, w: 0.145, h: 0.29 }]
  ));
  const keepFrontMesh = new THREE.Mesh(keepFrontGeo, sculptedMasonryMat);
  keepFrontMesh.name = 'keepFrontWall';
  keepFrontMesh.position.set(keepX, 0.0, keepZ + keepD * 0.5 - kt * 0.5);
  keepFrontMesh.castShadow = true;
  keepFrontMesh.receiveShadow = true;
  castle.add(keepFrontMesh);
  // Right keep wall: REAL HOLLOW ARCHED LANCET WINDOW so golden sunlight pours INSIDE the upper keep chamber!
  const keepRightGeo = track(createSculptedArchWall(
    keepD - kt * 1.9, keepH, kt, 0, 0, 837, undefined,
    [{ x: -0.06, y: 1.54, w: 0.14, h: 0.28 }]
  ));
  keepRightGeo.rotateY(Math.PI / 2);
  const keepRightMesh = new THREE.Mesh(keepRightGeo, sculptedMasonryMat);
  keepRightMesh.name = 'keepRightWall';
  keepRightMesh.position.set(keepX + keepW * 0.5 - kt * 0.5, 0.0, keepZ);
  keepRightMesh.castShadow = true;
  keepRightMesh.receiveShadow = true;
  castle.add(keepRightMesh);
  yield; // a repaint point (each half ~50 ms on a 4x throttled CPU, measured 2026-12-04)

  // Rear & left keep walls (full height, forming a hollow sunlit upper chamber behind the lancet windows!)
  addSculptedWall('keepRearWall', keepX, keepH * 0.5, keepZ - keepD * 0.5 + kt * 0.5, keepW, keepH, kt, { courseH: 0.072, mossTop: 0.42, relief: 0.016 });
  addSculptedWall('keepLeftWall', keepX - keepW * 0.5 + kt * 0.5, keepH * 0.5, keepZ, kt, keepH, keepD - kt * 1.9, { courseH: 0.072, mossTop: 0.42, relief: 0.016 });
  // Interior stone floor inside upper keep chamber (y = 1.24) so light entering through the right window bounces warmly inside!
  addSculptedWall('keepChamberFloor', keepX, 1.20, keepZ, keepW - kt * 1.92, 0.10, keepD - kt * 1.92, { courseH: 0.072, mossTop: 0.0, relief: 0.010 });

  // Recessed paved flat stone keep roof terrace (matching reference where flat stone roof sits just inside battlements!)
  const keepRoof = addSculptedWall('keepRoof', keepX, keepH - 0.14, keepZ, keepW - kt * 1.82, 0.16, keepD - kt * 1.82, { courseH: 0.072, mossTop: 0.18, relief: 0.012 });
  // Dark shadowed lower keep chamber ONLY behind the lower arched doorway (leaves upper window chamber 100% hollow & sunlit!)
  const keepInteriorDark = new THREE.Mesh(
    track(new THREE.BoxGeometry(keepW - kt * 2.08, 0.82, keepD - kt * 2.08)),
    darkRecessMat
  );
  keepInteriorDark.name = 'keepDarkInterior';
  keepInteriorDark.position.set(keepX, 0.41, keepZ - 0.04);
  castle.add(keepInteriorDark);

  const ov = 0.068; // parapet steps outward 6.8cm past the lower keep shaft on all 4 sides!

  // === STEPPED L-SHAPED MEDIEVAL KEEP BATTLEMENTS (aligned flush with overhanging parapet belt, matching reference!) ===
  // Uses rough sculpted weathered stone courses (NO flat smooth green lids!), with corner merlons stepping down cleanly!
  const pX = keepW * 0.5 + ov - 0.13;
  const pZ = keepD * 0.5 + ov - 0.13;
  // Last field: a crumbled crown. An eroded top on every merlon read as soft cushions set on the wall.
  const keepMerlons: Array<[number, number, number, number, number, boolean]> = [
    // Front-left corner (stepped high outer tooth + lower inner shoulder)
    [-pX,        0.30,  pZ,        0.26, 0.24, false],
    [-pX + 0.18, 0.17,  pZ,        0.18, 0.22, false],
    // Front-right L-corner merlon (prominent stepped twin corner matching reference!)
    [ pX,        0.34,  pZ,        0.27, 0.25, false],
    [ pX - 0.18, 0.20,  pZ,        0.18, 0.23, false],
    [ pX,        0.22,  pZ - 0.18, 0.23, 0.18, false],
    // Back-left crumbled high corner + decaying inner tail (draped in ivy!)
    [-pX,        0.38, -pZ,        0.28, 0.25, true],
    [-pX + 0.20, 0.22, -pZ,        0.20, 0.22, true],
    // Back-center merlon
    [ 0.04,      0.24, -pZ,        0.25, 0.22, false],
    // Back-right tall corner merlon + stepped inner wing
    [ pX,        0.36, -pZ,        0.28, 0.25, false],
    [ pX,        0.20, -pZ + 0.20, 0.24, 0.18, false],
    // Mid-left & mid-right parapet teeth
    [-pX,        0.24,  0.02,      0.23, 0.24, false],
    [ pX,        0.22,  0.02,      0.23, 0.22, false],
  ];
  // An outer merlon face within 2.5 cm of the belt's face is set 2 mm proud of it, so the wall face runs
  // up from the belt into the merlon (no ledge of belt top in front, no lip hanging past it).
  const beltOutX = keepW * 0.5 + ov, beltOutZ = keepD * 0.5 + ov;
  const toBeltFace = (lo: number, hi: number, plane: number): [number, number] => [
    Math.abs(lo + plane) < 0.025 ? -plane - 0.002 : lo,
    Math.abs(hi - plane) < 0.025 ? plane + 0.002 : hi,
  ];
  // Merlon boxes in the castle frame.
  const merlonBoxes = keepMerlons.map(([mx, mh, mz, mw, md, ruin]) => {
    const [x0, x1] = toBeltFace(mx - mw * 0.5, mx + mw * 0.5, beltOutX);
    const [z0, z1] = toBeltFace(mz - md * 0.5, mz + md * 0.5, beltOutZ);
    return { x0: keepX + x0, x1: keepX + x1, z0: keepZ + z0, z1: keepZ + z1, h: mh, ruin };
  });
  const merlonFeet = merlonBoxes.map((m) => [m.x0, m.z0, m.x1, m.z1] as const);

  // === CONTINUOUS OVERHANGING STONE PARAPET CORNICE BELT (matches reference keep overhang casting deep shadow band!) ===
  const beltH = 0.16;
  const beltY = keepH - beltH * 0.5 + 0.02;
  const beltT = kt + ov;
  // The belt and the merlons share one course frame (origin on the keep top), so courses and joints run
  // from the belt up into each merlon instead of restarting at every merlon's base.
  // A finer mesh than other walls (2.2 cm): both pieces sample the course field closely enough to
  // meet at the merlon foot instead of each smoothing it its own way.
  const parapetCourses = { courseH: 0.064, stepDens: 0.022, frame: { origin: new THREE.Vector3(keepX, keepH, keepZ), seed: 877 } };
  addSculptedWall('parapetBelt', keepX, beltY, keepZ + keepD * 0.5 + ov - beltT * 0.5, keepW + ov * 2, beltH, beltT, { ...parapetCourses, mossTop: 0.22, relief: 0.016, crispTop: merlonFeet });
  addSculptedWall('parapetBelt', keepX, beltY, keepZ - keepD * 0.5 - ov + beltT * 0.5, keepW + ov * 2, beltH, beltT, { ...parapetCourses, mossTop: 0.22, relief: 0.016, crispTop: merlonFeet });
  addSculptedWall('parapetBelt', keepX - keepW * 0.5 - ov + beltT * 0.5, beltY, keepZ, beltT, beltH, keepD - kt * 1.7, { ...parapetCourses, mossTop: 0.22, relief: 0.016, crispTop: merlonFeet });
  addSculptedWall('parapetBelt', keepX + keepW * 0.5 + ov - beltT * 0.5, beltY, keepZ, beltT, beltH, keepD - kt * 1.7, { ...parapetCourses, mossTop: 0.22, relief: 0.016, crispTop: merlonFeet });

  // Repaint points in the castle: one ~83 ms task before (measured 2026-12-04).
  yield;

  // Ancient fractured weathered monolithic limestone slabs for coping stones, quoins & sills (ZERO tiled mortar grid!)
  const copingStoneMat = track(triplanarMaterial('castle.coping', textures));
  // 3 distinct sculpted 3D chiseled, beveled & physically cracked stone block templates (ZERO razor-sharp 90° cubes!)
  const stoneBlockA = track(createChiseledStoneBlockGeo({ bevel: 0.18, crack: false, chipCorner: 0, seed: 501 }));
  const stoneBlockB = track(createChiseledStoneBlockGeo({ bevel: 0.20, crack: true,  chipCorner: 1, seed: 617 }));
  const stoneBlockC = track(createChiseledStoneBlockGeo({ bevel: 0.22, crack: true,  chipCorner: 3, seed: 733 }));
  const stoneBlockPool = [stoneBlockA, stoneBlockB, stoneBlockC];
  let copingSeed = 613;
  const addCopingCap = (name: string, cx: number, cy: number, cz: number, w: number, h: number, d: number, tiltX = 0, tiltZ = 0) => {
    const s = copingSeed++;
    const capGeo = track(createChiseledStoneBlockGeo({
      w, h, d,
      bevel: 0.22,
      crack: s % 2 === 0,
      chipCorner: s % 3 === 0 ? ((s % 4) + 1) : 0,
      seed: s,
    }));
    const cap = new THREE.Mesh(capGeo, copingStoneMat);
    cap.name = name;
    cap.position.set(cx, cy, cz);
    cap.rotation.set(tiltX, 0, tiltZ);
    cap.castShadow = true;
    cap.receiveShadow = true;
    castle.add(cap);
  };

  for (const m of merlonBoxes) {
    addSculptedWall('keepMerlon', (m.x0 + m.x1) * 0.5, keepH + m.h * 0.5, (m.z0 + m.z1) * 0.5, m.x1 - m.x0, m.h, m.z1 - m.z0, {
      // The foot tucks 5 mm behind the belt face over its lowest 1.4 cm (all inside the belt), so no
      // bottom edge shows: the merlon face comes out of the belt face.
      // Intact merlons end in a course of dressed caps with a flat top and a tight arris.
      ...parapetCourses, ruinTop: m.ruin, crown: !m.ruin, mossTop: 0.22, relief: 0.015, flatBottom: true, footTuck: [0.005, 0.014],
    });
  }
  // Subtle weathered coping capstones seated cleanly above the 2 intact back merlon crowns (zero top-face overlap!)
  addCopingCap('merlonCopingCap', keepX + pX,   keepH + 0.378, keepZ - pZ, 0.29, 0.036, 0.26, -0.02, 0.02);
  addCopingCap('merlonCopingCap', keepX + 0.04, keepH + 0.258, keepZ - pZ, 0.26, 0.034, 0.23,  0.02, -0.02);

  // Subtle weathered keep rooftop details (aged dark stairwell hatch, subtle corner rubble & parapet moss -> authentic ruined look!)
  const roofY = keepH - 0.06;
  const hatchX = keepX - 0.16, hatchZ = keepZ - 0.14;
  const curbH = 0.056;
  const curbMesh = new THREE.Mesh(stoneBlockB, copingStoneMat);
  curbMesh.name = 'roofHatchCurb';
  curbMesh.position.set(hatchX, roofY + curbH * 0.5 - 0.012, hatchZ);
  curbMesh.scale.set(0.28, curbH, 0.24);
  curbMesh.castShadow = true;
  curbMesh.receiveShadow = true;
  castle.add(curbMesh);
  const curbTopY = roofY + curbH - 0.012;
  // The hatch: four weathered planks (bleached on top, damp at the edges, one split end), rusted straps
  // nailed through each plank, moss in the gaps and round the curb, a few dead leaves blown against it.
  // Its own rng, so nothing else on the castle draws different numbers.
  const hRng = mulberry32(6203);
  const hatchWoodMat = track(standardMaterial('castle.hatchWood', { map: textures.beamWoodColor, bumpMap: textures.beamWoodBump }));
  const hatchIronMat = track(lambertMaterial('castle.hatchIron'));
  const strapXs = [-0.082, 0.082];
  // Quantised jitter: each plank sits a step high or low and leans a step, never a smooth random.
  const q = (steps: number) => Math.floor(hRng() * (steps * 2 + 1)) - steps;
  const plankTops: number[] = [];
  for (let p = 0; p < 4; p++) {
    const geo = track(createWornPlankGeo(0.245, 0.022, 0.044, {
      seed: 31 + p * 17,
      splitAt: p === 3 ? 0.4 : undefined,
      rustAt: strapXs,
    }));
    const plank = new THREE.Mesh(geo, hatchWoodMat);
    plank.name = 'roofHatchPlank';
    const lift = q(1) * 0.0012;
    plank.position.set(hatchX, curbTopY + 0.007 + lift, hatchZ + (p - 1.5) * 0.050 + q(1) * 0.0008);
    plank.rotation.set(q(1) * 0.022, q(1) * 0.008, q(1) * 0.006);
    plank.castShadow = true;
    plank.receiveShadow = true;
    castle.add(plank);
    plankTops.push(curbTopY + 0.018 + lift);
  }
  strapXs.forEach((bx, k) => {
    const strap = new THREE.Mesh(track(createRustedStrapGeo(0.016, 0.010, 0.20, 71 + k)), hatchIronMat);
    strap.name = 'roofHatchStrap';
    strap.position.set(hatchX + bx, curbTopY + 0.019, hatchZ);
    strap.castShadow = true;
    strap.receiveShadow = true;
    castle.add(strap);
    // A nail through the strap into each plank.
    for (let p = 0; p < 4; p++) {
      const nail = new THREE.Mesh(track(createNailHeadGeo(0.0042, 90 + k * 4 + p)), hatchIronMat);
      nail.name = 'roofHatchNail';
      nail.position.set(hatchX + bx + (hRng() - 0.5) * 0.002, curbTopY + 0.0235, hatchZ + (p - 1.5) * 0.050);
      // Same shadow flags as the straps: the castle merge then draws all the hatch iron in one call.
      nail.castShadow = true;
      nail.receiveShadow = true;
      castle.add(nail);
    }
  });
  const hatchRing = new THREE.Mesh(track(createRustedRingGeo(0.018, 0.004, 77)), hatchIronMat);
  hatchRing.name = 'roofHatchRing';
  hatchRing.position.set(hatchX, Math.max(plankTops[3], plankTops[2]) + 0.003, hatchZ + 0.065);
  hatchRing.rotation.set(0.05, 0.4, 0.03);
  hatchRing.castShadow = true;
  hatchRing.receiveShadow = true;
  castle.add(hatchRing);

  // Moss in the plank gaps and round the curb foot (thicker on the side against the back parapet),
  // and dead leaves caught in the corner by the curb: one instanced draw.
  const hatchFlock: Array<{ m: THREE.Matrix4; c: THREE.Color }> = [];
  const addFlock = (x: number, y: number, z: number, sc: number, flat: number, c: THREE.Color) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set((hRng() - 0.5) * 0.3, hRng() * Math.PI * 2, (hRng() - 0.5) * 0.3);
    dummy.scale.set(sc, sc * flat, sc);
    dummy.updateMatrix();
    hatchFlock.push({ m: dummy.matrix.clone(), c });
  };
  const mossCol = () => new THREE.Color().setHSL(0.21 + hRng() * 0.05, 0.42 + hRng() * 0.12, 0.13 + hRng() * 0.08);
  for (let g = 0; g < 3; g++) {
    const gz = hatchZ + (g - 1) * 0.050;
    // Moss holds in stretches of a gap, not all along it.
    const n = 3 + Math.floor(hRng() * 3);
    for (let i = 0; i < n; i++) {
      addFlock(hatchX + (hRng() - 0.5) * 0.22, curbTopY + 0.012, gz + (hRng() - 0.5) * 0.003, 0.26 + hRng() * 0.16, 0.5, mossCol());
    }
  }
  const curbHalfX = 0.14, curbHalfZ = 0.12;
  // Round the curb foot: a band along the back (-z) and left (-x) sides, where the parapet keeps the
  // stone damp, and a few tufts on the open sides.
  for (let i = 0; i < 44; i++) {
    const side = i < 18 ? 0 : i < 32 ? 2 : i < 38 ? 1 : 3;
    const u = hRng() * 2 - 1;
    const [ox, oz] = side === 0 ? [u * curbHalfX, -curbHalfZ] : side === 1 ? [u * curbHalfX, curbHalfZ] : side === 2 ? [-curbHalfX, u * curbHalfZ] : [curbHalfX, u * curbHalfZ];
    const out = -0.004 + hRng() * 0.014;
    const nx = side === 2 ? -1 : side === 3 ? 1 : 0, nz = side === 0 ? -1 : side === 1 ? 1 : 0;
    addFlock(hatchX + ox + nx * out, roofY + 0.008, hatchZ + oz + nz * out, 0.36 + hRng() * 0.32, 0.38, mossCol());
  }
  // Dead leaves caught against the curb's front-left corner: browns and dull ochre, lying flat.
  for (let i = 0; i < 10; i++) {
    const a = hRng() * Math.PI * 0.5;
    const r = 0.008 + hRng() * 0.045;
    const leaf = new THREE.Color().setHSL(0.07 + hRng() * 0.04, 0.36 + hRng() * 0.16, 0.24 + hRng() * 0.12);
    addFlock(hatchX - curbHalfX - Math.cos(a) * r + 0.012, roofY + 0.009, hatchZ + curbHalfZ + Math.sin(a) * r - 0.012, 0.28 + hRng() * 0.16, 0.14, leaf);
  }
  const hatchFlockInst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, hatchFlock.length);
  hatchFlockInst.name = 'castleHatchMoss';
  hatchFlockInst.receiveShadow = true;
  hatchFlock.forEach((f, i) => {
    hatchFlockInst.setMatrixAt(i, f.m);
    hatchFlockInst.setColorAt(i, f.c);
  });
  hatchFlockInst.instanceMatrix.needsUpdate = true;
  if (hatchFlockInst.instanceColor) hatchFlockInst.instanceColor.needsUpdate = true;
  castle.add(hatchFlockInst);

  // The signal brazier: a used iron fire basket on three forged legs, charred logs and coals in a bed
  // of ash, soot and blown ash on the flagstones round it. Its own rng; nothing glows by day.
  const brazX = keepX + 0.18, brazZ = keepZ + 0.12;
  const bRng = mulberry32(7411);
  keepRoof.updateMatrix();
  const roofSurface = topSurfaceSampler(keepRoof.geometry, keepRoof.matrix);
  const floorY = (x: number, z: number) => {
    const y = roofSurface(x, z);
    return Number.isNaN(y) ? roofY : y;
  };
  const brazIronMat = track(lambertMaterial('castle.brazierIron'));
  const brazAshMat = track(lambertMaterial('castle.brazierAsh'));
  const addBrazierPart = (name: string, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(track(geo), mat);
    mesh.name = name;
    mesh.position.set(brazX + x, roofY + y, brazZ + z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    castle.add(mesh);
    return mesh;
  };
  addBrazierPart('brazierBowl', createFireBasketGeo(), brazIronMat, 0, 0, 0);
  for (let leg = 0; leg < 3; leg++) {
    const a = (leg / 3) * Math.PI * 2 + 0.4;
    const footY = floorY(brazX + Math.sin(a) * 0.08, brazZ + Math.cos(a) * 0.08) - roofY;
    addBrazierPart('brazierLeg', createForgedLegGeo(a, footY, 300 + leg), brazIronMat, 0, 0, 0);
  }
  // Logs: one long one across the ash, one burnt through into two pieces beside it, a short piece
  // resting across both. [len, radius, yaw, x, z, y, pitch]
  const logs: Array<[number, number, number, number, number, number, number]> = [
    [0.106, 0.0105, 0.25, -0.0059, 0.0233, 0.146, 0.0],
    [0.05, 0.0095, 0.70, -0.006, -0.0364, 0.1455, 0.04],
    [0.04, 0.009, 0.70, 0.0383, 0.0016, 0.145, -0.05],
    [0.068, 0.0085, 1.65, -0.006, -0.0065, 0.163, 0.03],
  ];
  const darkSpots: DarkSpot[] = [];
  logs.forEach(([len, rad, yaw, lx, lz, ly, pitch], k) => {
    const log = addBrazierPart('brazierLog', createCharredLogGeo(len, rad, 401 + k * 11), brazAshMat, lx, ly, lz);
    log.rotation.set(bRng() * Math.PI * 2, -yaw, pitch, 'YZX');
    for (let t = -0.5; t <= 0.5; t += 0.25) darkSpots.push([lx + Math.cos(yaw) * len * t, lz + Math.sin(yaw) * len * t, rad * 1.2]);
  });
  // Coals: a few in the gap the middle log burnt through, the rest scattered on the ash.
  const coals: Array<[number, number, number]> = [[0.017, -0.019, 0.0075], [0.022, -0.012, 0.006]];
  for (let i = 0; i < 7; i++) {
    const a = bRng() * Math.PI * 2, r = 0.02 + bRng() * 0.035;
    coals.push([Math.sin(a) * r, Math.cos(a) * r, 0.004 + bRng() * 0.004]);
  }
  for (const [cx, cz, sz] of coals) darkSpots.push([cx, cz, sz * 1.4]);
  addBrazierPart('brazierAshBed', createAshBedGeo(darkSpots), brazAshMat, 0, 0, 0);
  coals.forEach(([cx, cz, sz], i) => {
    const y = ASH_Y + 0.004 * (1 - Math.min(1, Math.hypot(cx, cz) / 0.07) ** 2) + sz * 0.25;
    const coal = addBrazierPart('brazierCoal', createCharcoalGeo(sz, 431 + i), brazAshMat, cx, y, cz);
    coal.rotation.set(bRng() * 0.6, bRng() * 6.3, bRng() * 0.6);
  });
  // Soot under the bowl and ash blown out toward the middle of the roof, with three coals that fell.
  const spillA = -2.2;
  const soot = new THREE.Mesh(track(createSootDecalGeo(floorY, brazX, brazZ, spillA)), (() => {
    const m = track(lambertMaterial('castle.brazierSoot'));
    // Laid on the flagstones and blended over them. It writes depth (1 mm above the stone): the water
    // pass takes every transparent material without depth writes for a water overlay.
    m.transparent = true;
    m.polygonOffset = true;
    m.polygonOffsetFactor = -2;
    m.polygonOffsetUnits = -2;
    return m;
  })());
  soot.name = 'brazierSoot';
  soot.position.set(brazX, 0, brazZ);
  soot.receiveShadow = true;
  castle.add(soot);
  for (let i = 0; i < 3; i++) {
    const a = spillA + (bRng() - 0.5) * 1.2, r = 0.085 + bRng() * 0.035;
    const x = Math.sin(a) * r, z = Math.cos(a) * r, sz = 0.0035 + bRng() * 0.0025;
    const coal = addBrazierPart('brazierSpilledCoal', createCharcoalGeo(sz, 451 + i), brazAshMat, x, floorY(brazX + x, brazZ + z) - roofY + sz * 0.2, z);
    coal.rotation.set(bRng() * 0.4, bRng() * 6.3, bRng() * 0.4);
  }

  // Carved limestone rainwater drainage spouts projecting under the overhanging parapet cornice!
  const scuppers: Array<[number, number, number, number]> = [
    [keepX - 0.24, keepH - 0.13, keepZ + keepD * 0.5 + ov + 0.03, 0],
    [keepX + 0.24, keepH - 0.13, keepZ + keepD * 0.5 + ov + 0.03, 0],
    [keepX + keepW * 0.5 + ov + 0.03, keepH - 0.13, keepZ - 0.18, Math.PI / 2],
    [keepX - keepW * 0.5 - ov - 0.03, keepH - 0.13, keepZ + 0.16, -Math.PI / 2],
  ];
  scuppers.forEach(([sx, sy, sz, sRot], si) => {
    const spout = new THREE.Mesh(stoneBlockPool[si % 3], copingStoneMat);
    spout.name = 'drainSpout';
    spout.position.set(sx, sy, sz);
    spout.scale.set(0.058, 0.044, 0.11);
    spout.rotation.y = sRot;
    spout.castShadow = true;
    spout.receiveShadow = true;
    castle.add(spout);
  });

  // Broken stone off the parapet lying in the roof corners: angular fragments of the castle stone, each
  // leaning on one edge sunk into the flagstones, grit and a tuft of moss round its foot.
  const roofRubbleSpots: Array<[number, number, number]> = [
    [keepX + 0.24, keepZ - 0.24, 1.05],
    [keepX + 0.16, keepZ - 0.28, 0.78],
    [keepX - 0.04, keepZ + 0.25, 0.86],
    [keepX - 0.26, keepZ - 0.25, 0.92],
  ];
  const gRng = mulberry32(5521);
  const gritGeos = [0, 1].map((k) => track(createStoneFragmentGeo(0.011, 0.007, 0.009, 991 + k)));
  const rubbleMoss: Array<{ m: THREE.Matrix4; c: THREE.Color }> = [];
  const lowest = new THREE.Vector3();
  roofRubbleSpots.forEach(([rx, rz, sc], k) => {
    // The pebbles these replace drew three numbers each from the castle stream: draw them still, so
    // everything after keeps its numbers.
    const [r1, r2, r3] = [cRng(), cRng(), cRng()];
    const geo = track(createStoneFragmentGeo(0.095 * sc, 0.052 * sc, 0.076 * sc, 977 + k * 13));
    const chunk = new THREE.Mesh(geo, copingStoneMat);
    chunk.name = 'roofRubble';
    chunk.rotation.set((r1 - 0.5) * 0.4, r2 * 6, 0.22 + r3 * 0.18);
    chunk.updateMatrix();
    // Sink the lowest point 4 mm below the floor under it.
    const p = geo.attributes.position;
    let minY = Infinity;
    for (let i = 0; i < p.count; i++) minY = Math.min(minY, lowest.fromBufferAttribute(p, i).applyMatrix4(chunk.matrix).y);
    chunk.position.set(rx, floorY(rx, rz) - minY - 0.004 * sc, rz);
    chunk.castShadow = true;
    chunk.receiveShadow = true;
    castle.add(chunk);
    for (let i = 0; i < 4; i++) {
      const a = gRng() * Math.PI * 2, r = 0.042 * sc + gRng() * 0.014;
      const gx = rx + Math.sin(a) * r, gz = rz + Math.cos(a) * r;
      const grit = new THREE.Mesh(gritGeos[i % 2], copingStoneMat);
      grit.name = 'roofRubbleGrit';
      const s = 0.5 + gRng() * 0.6;
      grit.scale.setScalar(s);
      grit.rotation.set(gRng() * 0.5, gRng() * 6.3, gRng() * 0.5);
      grit.position.set(gx, floorY(gx, gz) + 0.0015 * s, gz);
      grit.receiveShadow = true;
      castle.add(grit);
    }
    for (let i = 0; i < 2; i++) {
      const a = gRng() * Math.PI * 2, r = 0.038 * sc;
      const mx = rx + Math.sin(a) * r, mz = rz + Math.cos(a) * r;
      dummy.position.set(mx, floorY(mx, mz) + 0.004, mz);
      dummy.rotation.set((gRng() - 0.5) * 0.2, gRng() * Math.PI * 2, (gRng() - 0.5) * 0.2);
      const ms = 0.45 + gRng() * 0.25;
      dummy.scale.set(ms, ms * 0.5, ms);
      dummy.updateMatrix();
      rubbleMoss.push({ m: dummy.matrix.clone(), c: new THREE.Color().setHSL(0.22 + gRng() * 0.04, 0.42, 0.13 + gRng() * 0.07) });
    }
  });

  // Velvety parapet-corner moss clusters rooted organically along damp inner stone crevices!
  const roofMossPts: Array<[number, number, number, number]> = [
    [keepX + 0.28, roofY + 0.012, keepZ - 0.28, 1.05],
    [keepX + 0.22, roofY + 0.012, keepZ - 0.30, 0.85],
    [keepX - 0.30, roofY + 0.012, keepZ - 0.26, 1.00],
    [keepX - 0.28, roofY + 0.012, keepZ + 0.26, 0.92],
    [keepX - 0.06, roofY + 0.012, keepZ + 0.27, 0.78],
  ];
  const roofMossInst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, roofMossPts.length + rubbleMoss.length);
  roofMossInst.name = 'castleRoofMoss';
  roofMossInst.receiveShadow = true;
  roofMossPts.forEach(([mx, my, mz, sc], i) => {
    dummy.position.set(mx, my, mz);
    dummy.rotation.set((cRng() - 0.5) * 0.2, cRng() * Math.PI * 2, (cRng() - 0.5) * 0.2);
    dummy.scale.set(sc * 1.1, sc * 0.55, sc * 1.1);
    dummy.updateMatrix();
    roofMossInst.setMatrixAt(i, dummy.matrix);
    roofMossInst.setColorAt(i, new THREE.Color().setHSL(0.215 + cRng() * 0.04, 0.46, 0.14 + cRng() * 0.08));
  });
  rubbleMoss.forEach(({ m, c }, i) => {
    roofMossInst.setMatrixAt(roofMossPts.length + i, m);
    roofMossInst.setColorAt(roofMossPts.length + i, c);
  });
  roofMossInst.instanceMatrix.needsUpdate = true;
  if (roofMossInst.instanceColor) roofMossInst.instanceColor.needsUpdate = true;
  castle.add(roofMossInst);

  // === 2. OUTER RUINED CURTAIN WALLS & VISIBLE INNER STONE STAIRCASE ===
  addSculptedWall('leftCurtainWall', -0.96, 0.62, 0.06, 0.28, 1.28, 1.48, { courseH: 0.072, mossTop: 0.52, relief: 0.014 });
  addSculptedWall('leftCurtainParapet', -0.96, 1.38, -0.48, 0.28, 0.34, 0.36, { courseH: 0.068, ruinTop: false, mossTop: 0.50, relief: 0.012 });
  addCopingCap('curtainCopingCap', -0.96, 1.56, -0.48, 0.31, 0.042, 0.39, 0.015, -0.02);
  addSculptedWall('leftCurtainParapet', -0.96, 1.32, -0.06, 0.26, 0.20, 0.26, { courseH: 0.068, ruinTop: true, mossTop: 0.55, relief: 0.012 });
  addSculptedWall('leftCurtainParapet', -0.96, 1.18, 0.46, 0.28, 0.24, 0.30, { courseH: 0.068, ruinTop: false, mossTop: 0.50, relief: 0.012 });
  addCopingCap('curtainCopingCap', -0.96, 1.31, 0.46, 0.31, 0.040, 0.33, -0.02, 0.015);
  yield;

  // Upper stone wall-walk landing behind left curtain parapet
  addSculptedWall('wallWalkLanding', -0.68, 0.58, -0.42, 0.34, 0.96, 0.44, { courseH: 0.072, mossTop: 0.46, relief: 0.012 });

  // Visible flight of 7 stone courtyard stairs climbing up along the left curtain wall toward the keep! (Exact reference feature!)
  const innerStairGeo = track(createSculptedMasonryBox(0.36, 0.11, 0.18, { courseH: 0.07, stoneW: 0.12, relief: 0.010, mossTop: 0.36, seed: 941 }));
  for (let st = 0; st < 7; st++) {
    const stair = new THREE.Mesh(innerStairGeo, sculptedMasonryMat);
    stair.name = 'courtyardStair';
    stair.position.set(-0.66, 0.14 + st * 0.125, 0.42 - st * 0.125);
    stair.castShadow = true;
    stair.receiveShadow = true;
    castle.add(stair);
  }

  // Front curtain wall with REAL HOLLOW ARCHED STONE GATEWAY & JAGGED STEPPED MEDIEVAL RUIN BREACH!
  // Crumbles organically from tall corner bastions down into a jagged stepped V-breach right above the arched gateway!
  const frontRuinProfile: ReadonlyArray<[number, number]> = [
    [ 0.89, 1.38],
    [ 0.72, 1.38],
    [ 0.69, 1.24],
    [ 0.54, 1.21],
    [ 0.50, 1.06],
    [ 0.36, 1.04],
    [ 0.31, 0.89],
    [ 0.17, 0.85],
    [ 0.12, 0.78],
    [-0.10, 0.77], // lowest crumbled breach notch directly above the gateway keystone!
    [-0.16, 0.86],
    [-0.30, 0.89],
    [-0.36, 1.01],
    [-0.54, 1.03],
    [-0.60, 1.14],
    [-0.76, 1.16],
    [-0.81, 1.25],
    [-0.89, 1.25],
  ];
  const frontGateGeo = track(createSculptedArchWall(1.78, 1.38, 0.30, 0.22, 0.42, 881, frontRuinProfile));
  const frontGateMesh = new THREE.Mesh(frontGateGeo, sculptedMasonryMat);
  frontGateMesh.name = 'castleArchedGatewayWall';
  frontGateMesh.position.set(-0.08, 0.0, 0.78);
  frontGateMesh.castShadow = true;
  frontGateMesh.receiveShadow = true;
  castle.add(frontGateMesh);

  // Partial broken limestone coping caps clinging to the two high ruined front bastion shoulders
  addCopingCap('bastionCopingCap', -0.88, 1.26, 0.78, 0.20, 0.038, 0.32, 0.03, 0.04);
  addCopingCap('bastionCopingCap', 0.72, 1.39, 0.78, 0.22, 0.040, 0.32, -0.02, -0.05);

  // Radial chiseled, beveled & cracked 3D limestone arch voussoirs + proud chipped central keystone!
  const archCX = -0.08, archCY = 0.42, archCZ = 0.78;
  const voussoirCount = 9;
  for (let vi = 0; vi < voussoirCount; vi++) {
    const t = vi / (voussoirCount - 1);
    const ang = Math.PI * (0.06 + t * 0.88);
    const isKeystone = vi === 4;
    const rad = 0.258 + (isKeystone ? 0.014 : 0);
    const vW = isKeystone ? 0.076 : 0.062;
    const vH = isKeystone ? 0.106 : 0.082;
    const vD = isKeystone ? 0.352 : 0.336;
    const voussoir = new THREE.Mesh(stoneBlockPool[vi % 3], copingStoneMat);
    voussoir.name = isKeystone ? 'gateKeystone' : 'gateVoussoir';
    voussoir.position.set(
      archCX + Math.cos(ang) * rad,
      archCY + Math.sin(ang) * rad,
      archCZ
    );
    voussoir.scale.set(vW, vH, vD);
    voussoir.rotation.set((cRng() - 0.5) * 0.05, 0, ang - Math.PI * 0.5);
    voussoir.castShadow = true;
    voussoir.receiveShadow = true;
    castle.add(voussoir);
  }
  // Stacked 5-course interlocking 3D beveled stone jamb quoins flanking both sides of the arched gateway!
  for (const sSide of [-1, 1]) {
    for (let jb = 0; jb < 5; jb++) {
      const longB = jb % 2 === 0;
      const bw = longB ? 0.095 : 0.068;
      const bh = 0.082;
      const bd = 0.338 + (longB ? 0.014 : 0.0);
      const jStone = new THREE.Mesh(stoneBlockPool[(jb + (sSide > 0 ? 1 : 0)) % 3], copingStoneMat);
      jStone.name = 'gateJambStone';
      jStone.position.set(archCX + sSide * (0.215 + bw * 0.45), 0.042 + jb * 0.081, archCZ);
      jStone.scale.set(bw, bh, bd);
      jStone.rotation.set(0, (cRng() - 0.5) * 0.05, (cRng() - 0.5) * 0.04);
      jStone.castShadow = true;
      jStone.receiveShadow = true;
      castle.add(jStone);
    }
  }

  // === 2B. TRUE 3D STACKED ARCHITECTURAL STONEWORK: CORNER QUOINS, CORBEL BRACKETS & RUINED BREACH TEETH! ===
  // Breaks EVERY sharp vertical 90° castle corner & flat breach edge with real protruding beveled/cracked 3D stones!
  const addCastleCornerQuoins = (
    name: string,
    cx: number, cz: number, yStart: number, yEnd: number,
    signX: number, signZ: number, skipProb = 0.14
  ) => {
    const stepH = 0.112;
    const rows = Math.floor((yEnd - yStart) / stepH);
    for (let r = 0; r < rows; r++) {
      if (cRng() < skipProb) continue; // occasional missing/crumbled corner stone tooth!
      const longX = r % 2 === 0;
      const qw = longX ? 0.155 : 0.095;
      const qd = longX ? 0.095 : 0.155;
      const qh = stepH * (0.90 + cRng() * 0.14);
      const outPush = 0.014 + cRng() * 0.010;
      const qMesh = new THREE.Mesh(stoneBlockPool[(r + Math.abs(Math.round(cx * 7))) % 3], copingStoneMat);
      qMesh.name = name;
      qMesh.position.set(
        cx - signX * (qw * 0.5 - outPush),
        yStart + (r + 0.5) * stepH,
        cz - signZ * (qd * 0.5 - outPush)
      );
      qMesh.scale.set(qw, qh, qd);
      qMesh.rotation.set((cRng() - 0.5) * 0.04, (cRng() - 0.5) * 0.05, (cRng() - 0.5) * 0.04);
      qMesh.castShadow = true;
      qMesh.receiveShadow = true;
      castle.add(qMesh);
    }
  };
  // Wrap all 4 corners of the central keep tower in interlocking beveled 3D stone quoins!
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addCastleCornerQuoins(
        'keepCornerQuoin',
        keepX + sx * keepW * 0.5,
        keepZ + sz * keepD * 0.5,
        0.55, keepH - 0.10, sx, sz, 0.12
      );
    }
  }
  // Wrap outer ruined curtain corners (front-left, front-right, back-left, back-right) with weathered 3D quoins!
  addCastleCornerQuoins('curtainCornerQuoin', -1.10,  0.93, 0.04, 1.20, -1,  1, 0.18);
  addCastleCornerQuoins('curtainCornerQuoin', 1.06,  0.93, 0.04, 1.34,  1,  1, 0.16);
  addCastleCornerQuoins('curtainCornerQuoin', -1.10, -0.68, 0.08, 1.24, -1, -1, 0.18);
  addCastleCornerQuoins('curtainCornerQuoin', 1.06, -0.53, 0.08, 1.18,  1, -1, 0.18);

  // Medieval 3D corbelled stone parapet brackets stepping out directly underneath the overhanging keep cornice!
  const addCorbelRow = (x0: number, z0: number, alongX: boolean, spanLen: number, count: number, outSign: number) => {
    for (let i = 0; i < count; i++) {
      const f = count > 1 ? (i / (count - 1) - 0.5) : 0;
      const corbel = new THREE.Mesh(stoneBlockPool[i % 3], copingStoneMat);
      corbel.name = 'parapetCorbel';
      corbel.position.set(
        alongX ? x0 + f * spanLen : x0 + outSign * 0.036,
        keepH - beltH - 0.015,
        alongX ? z0 + outSign * 0.036 : z0 + f * spanLen
      );
      corbel.scale.set(alongX ? 0.078 : 0.092, 0.072, alongX ? 0.092 : 0.078);
      corbel.castShadow = true;
      corbel.receiveShadow = true;
      castle.add(corbel);
    }
  };
  addCorbelRow(keepX, keepZ + keepD * 0.5, true,  0.76, 5,  1);
  addCorbelRow(keepX, keepZ - keepD * 0.5, true,  0.76, 5, -1);
  addCorbelRow(keepX + keepW * 0.5, keepZ, false, 0.72, 5,  1);
  addCorbelRow(keepX - keepW * 0.5, keepZ, false, 0.72, 5, -1);

  // Stacked 3D irregular beveled & cracked broken masonry teeth crowning the entire front ruined V-breach!
  // Replaces the sharp flat zigzag edge with real overlapping 3D ruined stones casting shadow crevices!
  const breachTeeth: Array<[number, number, number, number, number, number, number, number]> = [
    // [x, y, z, w, h, d, rotX, rotZ]
    [-0.70, 1.18, 0.78, 0.17, 0.082, 0.31,  0.04,  0.06],
    [-0.54, 1.07, 0.79, 0.18, 0.086, 0.30, -0.05, -0.09],
    [-0.44, 1.03, 0.77, 0.14, 0.072, 0.28,  0.06,  0.14],
    [-0.31, 0.92, 0.78, 0.16, 0.078, 0.31, -0.04, -0.11],
    [-0.19, 0.87, 0.79, 0.14, 0.068, 0.27,  0.07,  0.09],
    [-0.08, 0.80, 0.78, 0.15, 0.066, 0.29, -0.05, -0.08],
    [ 0.05, 0.82, 0.77, 0.14, 0.068, 0.26,  0.06,  0.12],
    [ 0.18, 0.89, 0.78, 0.17, 0.078, 0.31, -0.06,  0.11],
    [ 0.32, 0.99, 0.79, 0.16, 0.082, 0.29,  0.05, -0.10],
    [ 0.44, 1.09, 0.77, 0.18, 0.084, 0.31, -0.04,  0.08],
    [ 0.58, 1.24, 0.78, 0.17, 0.086, 0.32,  0.05, -0.07],
    // Secondary upper perched loose ruined blocks stacked asymmetrically on breach ledges
    [-0.64, 1.25, 0.76, 0.12, 0.064, 0.20,  0.08, -0.14],
    [ 0.50, 1.17, 0.80, 0.13, 0.066, 0.21, -0.09,  0.16],
    [ 0.23, 0.95, 0.76, 0.11, 0.058, 0.19,  0.06, -0.15],
  ];
  breachTeeth.forEach(([bx, by, bz, bw, bh, bd, rx, rz], bi) => {
    const tooth = new THREE.Mesh(stoneBlockPool[bi % 3], copingStoneMat);
    tooth.name = 'breachStone';
    tooth.position.set(bx, by, bz);
    tooth.scale.set(bw, bh, bd);
    tooth.rotation.set(rx, (cRng() - 0.5) * 0.12, rz);
    tooth.castShadow = true;
    tooth.receiveShadow = true;
    castle.add(tooth);
  });

  // Rusted wrought-iron portcullis grate jammed crooked/half-raised in the upper ruined gateway arch!
  const portGroup = new THREE.Group();
  portGroup.position.set(archCX, 0.48, archCZ + 0.02);
  portGroup.rotation.z = -0.055; // slightly jammed/tilted from centuries of ruin!
  for (const px of [-0.15, -0.075, 0.0, 0.075, 0.15]) {
    const barH = 0.22 - Math.abs(px) * 0.25;
    const vSpike = new THREE.Mesh(track(new THREE.CylinderGeometry(0.006, 0.004, barH, 5)), ironMat);
    vSpike.name = 'portcullisBar';
    vSpike.position.set(px, 0.03, 0);
    portGroup.add(vSpike);
  }
  for (const py of [0.00, 0.085]) {
    const hRail = new THREE.Mesh(track(new THREE.BoxGeometry(0.38, 0.014, 0.014)), ironMat);
    hRail.name = 'portcullisRail';
    hRail.position.set(0, py, 0);
    portGroup.add(hRail);
  }
  castle.add(portGroup);

  // Organic asymmetric tumbled front ruins flanking the gateway approach (beveled & cracked 3D blocks, ZERO sharp cubes!)
  const frontRubbleGeo = track(createFracturedRockGeo(0.085, 983, 2, 0.68));
  const frontFallenSlabs: Array<[number, number, number, number, number, number, number, number, number]> = [
    // Crumbled asymmetric left buttress ruin & spilled wall stones
    [-0.64, 0.14, 1.02, 0.25, 0.24, 0.20,  0.04,  0.14,  0.12], // leaning broken buttress base
    [-0.61, 0.28, 1.00, 0.18, 0.11, 0.16, -0.08, -0.18,  0.16], // upper stacked fractured buttress stone
    [-0.50, 0.04, 1.12, 0.21, 0.090, 0.15, 0.22,  0.48, -0.28], // cracked fallen lintel block left of gate
    [-0.76, 0.02, 1.18, 0.18, 0.095, 0.15, 0.28,  0.82,  0.18], // tumbled corner merlon stone
    // Asymmetric lower tumbled masonry rubble on right flank of gate
    [ 0.50, 0.06, 1.04, 0.23, 0.125, 0.17, -0.18, -0.34, 0.22], // weathered collapsed stone block
    [ 0.66, 0.03, 1.12, 0.19, 0.085, 0.15,  0.16,  0.52, -0.24], // tilted broken coping slab
    [ 0.42, 0.02, 1.16, 0.15, 0.070, 0.12, -0.24, -0.62, 0.15], // half-buried fallen stone
    // Fallen keystone rubble inside front courtyard
    [ 0.18, 0.04, 0.56, 0.21, 0.072, 0.14,  0.12, -0.35, 0.16],
  ];
  frontFallenSlabs.forEach(([fx, fy, fz, fw, fh, fd, rx, ry, rz], si) => {
    const slab = new THREE.Mesh(stoneBlockPool[(si + 1) % 3], copingStoneMat);
    slab.name = 'fallenWallBlock';
    slab.position.set(fx, fy, fz);
    slab.scale.set(fw, fh, fd);
    slab.rotation.set(rx, ry, rz);
    slab.castShadow = true;
    slab.receiveShadow = true;
    castle.add(slab);
  });
  const frontRubblePiles: Array<[number, number, number, number]> = [
    [-0.58, 0.05, 1.16, 1.15],
    [-0.72, 0.04, 1.06, 0.92],
    [-0.42, 0.03, 1.02, 0.75],
    [ 0.58, 0.04, 1.14, 1.08],
    [ 0.44, 0.03, 1.04, 0.82],
    [ 0.72, 0.03, 1.02, 0.95],
  ];
  for (const [rx, ry, rz, sc] of frontRubblePiles) {
    const chunk = new THREE.Mesh(frontRubbleGeo, copingStoneMat);
    chunk.name = 'gateRubble';
    chunk.position.set(rx, ry, rz);
    chunk.rotation.set(cRng() * 2, cRng() * 6, cRng() * 2);
    chunk.scale.set(sc * 1.15, sc * 0.72, sc);
    chunk.castShadow = true;
    chunk.receiveShadow = true;
    castle.add(chunk);
  }

  // Mossy tufts rooted naturally along the jagged ruined front-wall breach ledges & fallen front ruins!
  const breachMossPts: Array<[number, number, number, number]> = [
    [-0.08, 0.82, 0.78, 1.15],
    [ 0.18, 0.90, 0.79, 1.05],
    [-0.31, 0.94, 0.77, 1.10],
    [ 0.42, 1.10, 0.78, 1.00],
    [-0.56, 1.06, 0.79, 0.95],
    [-0.64, 0.28, 1.02, 1.20],
    [ 0.50, 0.13, 1.05, 1.15],
  ];
  const breachMossInst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, breachMossPts.length);
  breachMossInst.name = 'castleFrontBreachMoss';
  breachMossInst.receiveShadow = true;
  breachMossPts.forEach(([mx, my, mz, sc], i) => {
    dummy.position.set(mx, my, mz);
    dummy.rotation.set((cRng() - 0.5) * 0.25, cRng() * Math.PI * 2, (cRng() - 0.5) * 0.25);
    dummy.scale.set(sc * 1.2, sc * 0.62, sc * 1.2);
    dummy.updateMatrix();
    breachMossInst.setMatrixAt(i, dummy.matrix);
    breachMossInst.setColorAt(i, new THREE.Color().setHSL(0.21 + cRng() * 0.04, 0.48, 0.13 + cRng() * 0.09));
  });
  breachMossInst.instanceMatrix.needsUpdate = true;
  if (breachMossInst.instanceColor) breachMossInst.instanceColor.needsUpdate = true;
  castle.add(breachMossInst);

  yield;

  // Right ruined curtain wall with REAL HOLLOW ARCHED WINDOW cut through the 28cm thick stone wall!
  const rightCurtainGeo = track(createSculptedArchWall(
    1.38, 1.16, 0.28, 0, 0, 887, undefined,
    [{ x: -0.08, y: 0.72, w: 0.13, h: 0.25 }]
  ));
  rightCurtainGeo.rotateY(Math.PI / 2);
  const rightCurtainMesh = new THREE.Mesh(rightCurtainGeo, sculptedMasonryMat);
  rightCurtainMesh.name = 'rightCurtainWall';
  rightCurtainMesh.position.set(0.92, -0.02, 0.16);
  rightCurtainMesh.castShadow = true;
  rightCurtainMesh.receiveShadow = true;
  castle.add(rightCurtainMesh);
  addSculptedWall('rightCurtainParapet', 0.92, 1.28, -0.34, 0.28, 0.34, 0.38, { courseH: 0.068, ruinTop: false, mossTop: 0.42, relief: 0.014 });
  addCopingCap('curtainCopingCap', 0.92, 1.46, -0.34, 0.31, 0.042, 0.41, 0.01, -0.018);
  addSculptedWall('rightCurtainParapet', 0.92, 1.22, 0.12, 0.26, 0.22, 0.28, { courseH: 0.068, ruinTop: true, mossTop: 0.48, relief: 0.014 });
  addSculptedWall('rightCurtainParapet', 0.92, 1.28, 0.58, 0.28, 0.36, 0.34, { courseH: 0.068, ruinTop: false, mossTop: 0.42, relief: 0.014 });
  addCopingCap('curtainCopingCap', 0.92, 1.47, 0.58, 0.31, 0.042, 0.37, -0.015, 0.015);

  // Sculpted fallen stone rubble blocks scattered inside the open ruined courtyard!
  const rubbleGeo = track(createFracturedRockGeo(0.10, 955, 2, 0.68));
  const rubbleSpots: Array<[number, number, number, number]> = [
    [-0.36, 0.06, 0.36, 0.85],
    [0.40, 0.06, 0.38, 0.78],
    [0.14, 0.05, 0.44, 0.65],
    [-0.14, 0.05, 0.28, 0.72],
    [0.52, 0.06, 0.18, 0.82],
  ];
  const rubbleInst = new THREE.InstancedMesh(rubbleGeo, trimStoneMat, rubbleSpots.length);
  rubbleInst.name = 'castleRubble';
  rubbleInst.castShadow = false;
  rubbleInst.receiveShadow = true;
  rubbleSpots.forEach(([rx, ry, rz, sc], i) => {
    dummy.position.set(rx, ry, rz);
    dummy.rotation.set(cRng() * 2, cRng() * 6, cRng() * 2);
    dummy.scale.set(sc * 1.1, sc * 0.75, sc);
    dummy.updateMatrix();
    rubbleInst.setMatrixAt(i, dummy.matrix);
  });
  rubbleInst.instanceMatrix.needsUpdate = true;
  castle.add(rubbleInst);

  // Sunlit stone sills & subtle deep-reveal framing for the 3 REAL HOLLOW ARCHED LANCET WINDOWS (ZERO flat black stickers!)
  const addHollowWindowSill = (sx: number, sy: number, sz: number, facingX: boolean, w = 0.14, h = 0.28, wallThick = 0.22) => {
    // Deep sunlit stone windowsill spanning the full wall thickness + projecting subtly outside!
    const sill = new THREE.Mesh(stoneBlockA, copingStoneMat);
    sill.name = 'windowSill';
    sill.position.set(
      sx - (facingX ? wallThick * 0.44 : 0),
      sy - h * 0.5 - 0.016,
      sz - (facingX ? 0 : wallThick * 0.44)
    );
    sill.scale.set(
      facingX ? (wallThick + 0.045) : (w + 0.065),
      0.042,
      facingX ? (w + 0.065) : (wallThick + 0.045)
    );
    sill.castShadow = true;
    sill.receiveShadow = true;
    castle.add(sill);
  };
  addHollowWindowSill(keepX - 0.16, 1.54, keepZ + keepD * 0.5 + 0.004, false, 0.145, 0.29, kt);
  addHollowWindowSill(keepX + keepW * 0.5 + 0.004, 1.54, keepZ + 0.06, true, 0.14, 0.28, kt);
  addHollowWindowSill(0.92 + 0.144, 0.70, 0.24, true, 0.13, 0.25, 0.28);

  // === 3. TRUE 3D BOTANICAL ENGLISH IVY (gnarled woody stems + sculpted 3-lobed glossy leaves, 2 draw calls!) ===
  const rng = mulberry32(8831);
  const castleIvy = buildCastleBotanicalIvy(
    [
      // 1. Thick ivy blanket cascading over back-left corner & left flank of Keep Tower (front arched window clear!)
      { x0: keepX - keepW * 0.50, yTop: keepH + 0.24, yBot: 0.78, z0: keepZ - 0.14, nx: -1, nz: 0, spreadX: 0.04, spreadZ: 0.62, stems: 14, spillTop: true },
      { x0: keepX - keepW * 0.44, yTop: keepH + 0.16, yBot: 1.38, z0: keepZ + keepD * 0.50, nx: 0, nz: 1, spreadX: 0.20, spreadZ: 0.02, stems: 6, spillTop: true },
      // 2. Diagonal bright-olive vine cascade tumbling across front-right corner of Keep Tower!
      { x0: keepX + keepW * 0.42, yTop: keepH + 0.08, yBot: 0.96, z0: keepZ + keepD * 0.50, nx: 0, nz: 1, spreadX: 0.32, spreadZ: 0.02, stems: 11, diagX: -0.16, spillTop: true },
      { x0: keepX + keepW * 0.50, yTop: keepH + 0.06, yBot: 0.85, z0: keepZ + 0.14, nx: 1, nz: 0, spreadX: 0.02, spreadZ: 0.54, stems: 12, spillTop: true },
      // 3. Lush ivy cloak draping down front-left curtain wall beside the open arched gateway!
      { x0: -0.72, yTop: 1.08, yBot: 0.02, z0: 0.93, nx: 0, nz: 1, spreadX: 0.48, spreadZ: 0.02, stems: 15, spillTop: true },
      { x0: -1.10, yTop: 1.36, yBot: 0.04, z0: 0.10, nx: -1, nz: 0, spreadX: 0.02, spreadZ: 1.24, stems: 20, spillTop: true },
      // 4. Dense glossy emerald ivy carpeting the front-right bastion & entire right curtain wall corner!
      { x0: 0.52, yTop: 1.16, yBot: 0.02, z0: 0.93, nx: 0, nz: 1, spreadX: 0.58, spreadZ: 0.02, stems: 18, spillTop: true },
      { x0: 1.06, yTop: 1.32, yBot: 0.02, z0: 0.16, nx: 1, nz: 0, spreadX: 0.02, spreadZ: 1.30, stems: 22, spillTop: true },
      // 5. Inner courtyard climbing ivy creeping up the keep base next to the stone stairs!
      { x0: -0.34, yTop: 1.08, yBot: 0.18, z0: 0.17, nx: 0, nz: 1, spreadX: 0.28, spreadZ: 0.02, stems: 8 },
      // 6. Subtle trailing mossy ivy sprigs spilling over rear-right keep parapet & right crag edge!
      { x0: keepX + 0.04, yTop: keepH + 0.18, yBot: 1.45, z0: keepZ - keepD * 0.50, nx: 0, nz: -1, spreadX: 0.72, spreadZ: 0.02, stems: 10, spillTop: true },
    ],
    track,
    8831
  );
  castle.add(castleIvy);

  // === 4. SHARP ANGULAR COOL-GREY GRANITE CLIFF OUTCROPS FLANKING THE GATEWAY TRAIL (detail=3 welded -> crisp & fast!) ===
  const cragGeo = track(createFracturedRockGeo(0.50, 404, 3, 0.86));
  const cragMat = track(triplanarMaterial('castle.crag', textures));
  // Flanking angular grey granite cliff shoulders on LEFT & RIGHT of the castle gateway path (center path cleft stays 100% open!)
  const cragSpecs: Array<[number, number, number, number, number, number, number]> = [
    // Right granite cliff shoulder (prominent faceted grey crags under right curtain wall!)
    [0.98, -0.06, 1.22, 1.16, 0.92, 1.02, 0.94],
    [1.38, -0.22, 0.92, 1.08, 0.88, 0.98, 0.88],
    [0.82, -0.34, 1.72, 1.06, 0.78, 0.92, 0.86],
    [1.32, -0.44, 1.62, 1.10, 0.76, 0.96, 0.82],
    [1.58, -0.20, 0.16, 1.08, 0.88, 1.02, 0.78],
    [1.46, -0.38, -0.68, 1.02, 0.82, 0.98, 0.74],
    [1.04, -0.58, 2.15, 0.96, 0.62, 0.86, 0.80],
    // Left granite cliff shoulder (overlooking river & bridge, flanking left of stone steps!)
    [-1.02, -0.08, 1.18, 1.14, 0.90, 0.98, 0.84],
    [-1.44, -0.10, 0.76, 1.22, 0.92, 1.04, 0.78],
    [-1.68, -0.24, 0.12, 1.14, 0.86, 1.02, 0.74],
    [-1.62, -0.42, 1.08, 1.08, 0.78, 0.94, 0.72],
    [-1.18, -0.44, 1.74, 1.02, 0.68, 0.88, 0.76],
    [-0.84, -0.54, 1.98, 0.86, 0.56, 0.80, 0.78],
    [-1.92, -0.48, -0.38, 0.96, 0.76, 0.90, 0.66],
    [-1.52, -0.32, -0.94, 1.02, 0.80, 0.96, 0.68],
    // Deep lower granite plinth boulders anchoring back & sides
    [0.08, -0.36, -1.24, 1.15, 0.82, 0.92, 0.70],
    [0.88, -0.34, -1.08, 1.05, 0.78, 0.92, 0.72],
    [-0.82, -0.34, -1.16, 1.08, 0.80, 0.94, 0.70],
  ];
  const cragInst = new THREE.InstancedMesh(cragGeo, cragMat, cragSpecs.length);
  cragInst.castShadow = true;
  cragInst.receiveShadow = true;
  cragSpecs.forEach(([x, y, z, sx, sy, sz, lum], i) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(rng() * 0.5, rng() * 6, rng() * 0.5);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    cragInst.setMatrixAt(i, dummy.matrix);
    cragInst.setColorAt(i, new THREE.Color(lum, lum * 0.99, lum * 0.94));
  });
  cragInst.instanceMatrix.needsUpdate = true;
  if (cragInst.instanceColor) cragInst.instanceColor.needsUpdate = true;
  castle.add(cragInst);

  // === 5. NATURAL HALF-BURIED GRANITE STEPPING ROCKS ALONG THE DIRT GATEWAY TRAIL ===
  // Distinct flat-topped fractured field rocks embedded snugly in the dirt slope with dirt showing cleanly between them!
  const stepRockGeo = track(createFracturedRockGeo(0.21, 913, 3, 0.36));
  const stepRockMat = track(triplanarMaterial('castle.stepRock', textures));
  castle.updateMatrixWorld(true);
  const invCastleMat = castle.matrixWorld.clone().invert();
  const stepRng = mulberry32(9137);
  // [worldX, worldZ, sx, sy, sz, sinkY, lum] — distinct organically staggered trail rocks with dirt between steps!
  const trailRockSpecs: Array<[number, number, number, number, number, number, number]> = [
    // Threshold rocks right at the arched doorway
    [5.88, -0.10, 0.94, 0.72, 0.76, 0.022, 0.90],
    [5.60, -0.02, 0.48, 0.58, 0.46, 0.026, 0.80],
    // Step 2 (slight left-right offset, dirt gap below threshold)
    [5.72,  0.26, 0.88, 0.68, 0.70, 0.024, 0.85],
    [6.02,  0.34, 0.54, 0.56, 0.48, 0.026, 0.88],
    // Step 3 (mid-slope, clear dirt between stones)
    [5.54,  0.60, 0.92, 0.68, 0.72, 0.024, 0.92],
    [5.28,  0.68, 0.50, 0.56, 0.46, 0.028, 0.78],
    [5.84,  0.72, 0.44, 0.52, 0.42, 0.026, 0.84],
    // Step 4 (lower-mid slope)
    [5.44,  0.96, 0.86, 0.66, 0.68, 0.025, 0.84],
    [5.72,  1.04, 0.48, 0.54, 0.44, 0.028, 0.80],
    // Step 5 (lower trail stones peeking lightly from the sandy footpath)
    [5.28,  1.30, 0.84, 0.62, 0.66, 0.026, 0.88],
    [5.04,  1.38, 0.44, 0.50, 0.42, 0.028, 0.76],
    [5.18,  1.62, 0.72, 0.56, 0.58, 0.028, 0.84],
  ];
  const stepRockInst = new THREE.InstancedMesh(stepRockGeo, stepRockMat, trailRockSpecs.length);
  stepRockInst.name = 'castlePathSteppingRocks';
  stepRockInst.castShadow = false;
  stepRockInst.receiveShadow = true;
  const worldPt = new THREE.Vector3();
  trailRockSpecs.forEach(([wx, wz, sx, sy, sz, sinkY, lum], i) => {
    // Sample local slope so each flat rock sits naturally flush with the hillside dirt!
    const hC = getTerrainHeight(wx, wz);
    const hAhead = getTerrainHeight(wx - 0.06, wz + 0.14);
    const hRight = getTerrainHeight(wx + 0.14, wz + 0.06);
    const pitchX = Math.atan2(hC - hAhead, 0.15) * 0.65;
    const rollZ = Math.atan2(hRight - hC, 0.15) * 0.55;
    // Sink rock center slightly below ground so only a low natural rock face protrudes ~4-6cm!
    worldPt.set(wx, hC - sinkY, wz).applyMatrix4(invCastleMat);
    dummy.position.copy(worldPt);
    dummy.rotation.set(pitchX + (stepRng() - 0.5) * 0.10, stepRng() * Math.PI * 2, rollZ + (stepRng() - 0.5) * 0.10);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    stepRockInst.setMatrixAt(i, dummy.matrix);
    stepRockInst.setColorAt(i, new THREE.Color(lum, lum * 0.99, lum * 0.95));
  });
  stepRockInst.instanceMatrix.needsUpdate = true;
  if (stepRockInst.instanceColor) stepRockInst.instanceColor.needsUpdate = true;
  castle.add(stepRockInst);

  root.add(castle);
  } // end if (!isModern) castle

  yield;

  // Static draw-call batching: collapse repeated static building/bridge/castle/wheel parts by material (>50% fewer draw calls!)
  mergeStaticMeshesByMaterial(bridge, track);
  if (!isNonClassic) {
    if (mainHouse) mergeStaticMeshesByMaterial(mainHouse, track);
    if (frontHouse) mergeStaticMeshesByMaterial(frontHouse, track);
    mergeStaticMeshesByMaterial(wheelGroup, track);
    if (mill) {
      const millExcl = new Set<THREE.Object3D>([wheelGroup]);
      if (flumeWater) millExcl.add(flumeWater);
      if (pourMesh) millExcl.add(pourMesh);
      mergeStaticMeshesByMaterial(mill, track, millExcl);
    }
    if (castleRef) mergeStaticMeshesByMaterial(castleRef, track);

    // Flush batched handcrafted cottage windows, doors, stone surrounds/quoins, sill moss & iron hardware!
    const wfInst = new THREE.InstancedMesh(unitBoxGeo, frameWoodMat, woodFrameMats.length);
    wfInst.name = 'cottageWoodTrim';
    wfInst.castShadow = true;
    wfInst.receiveShadow = true;
    woodFrameMats.forEach((m, i) => wfInst.setMatrixAt(i, m));
    wfInst.instanceMatrix.needsUpdate = true;

    const gpInst = new THREE.InstancedMesh(unitBoxGeo, windowGlowMat, glowPaneMats.length);
    gpInst.name = 'cottageWindowGlass';
    glowPaneMats.forEach((m, i) => gpInst.setMatrixAt(i, m));
    gpInst.instanceMatrix.needsUpdate = true;

    const sfInst = new THREE.InstancedMesh(chippedStoneGeo, trimStoneMat, stoneTrimMats.length);
    sfInst.name = 'cottageStoneTrimAndQuoins';
    sfInst.castShadow = true;
    sfInst.receiveShadow = true;
    stoneTrimMats.forEach((m, i) => sfInst.setMatrixAt(i, m));
    sfInst.instanceMatrix.needsUpdate = true;

    const irInst = new THREE.InstancedMesh(unitBoxGeo, ironMat, ironMats.length);
    irInst.name = 'cottageIronHardware';
    ironMats.forEach((m, i) => irInst.setMatrixAt(i, m));
    irInst.instanceMatrix.needsUpdate = true;

    const sillMossInst = new THREE.InstancedMesh(roofFlockGeo, roofFlockMat, sillMossMats.length);
    sillMossInst.name = 'windowSillMoss';
    sillMossInst.receiveShadow = true;
    const smCol = new THREE.Color();
    sillMossMats.forEach((m, i) => {
      sillMossInst.setMatrixAt(i, m);
      smCol.setHSL(0.24 + (i % 3) * 0.02, 0.52, 0.22 + (i % 2) * 0.06);
      sillMossInst.setColorAt(i, smCol);
    });
    sillMossInst.instanceMatrix.needsUpdate = true;
    if (sillMossInst.instanceColor) sillMossInst.instanceColor.needsUpdate = true;

    root.add(wfInst, gpInst, sfInst, irInst, sillMossInst);
  }

  // Helper: exact world Y of arched bridge cobblestone deck for wandering hikers crossing the bridge!
  const brCos = Math.cos(0.32);
  const brSin = Math.sin(0.32);
  const getBridgeDeckY = (wx: number, wz: number): number | null => {
    const dx = wx - brX;
    const dz = wz - brZ;
    // Transform world delta into bridge local coordinates (inverse of rotY = -0.32 -> rot by +0.32)
    const lx = dx * brCos - dz * brSin;
    const lz = dx * brSin + dz * brCos;
    if (Math.abs(lx) <= halfSpan + 0.12 && Math.abs(lz) <= archW * 0.42) {
      const u = Math.max(0, Math.min(1, (lx + halfSpan) / span));
      return brBaseY + deckAt(u) + 0.01;
    }
    return null;
  };

  let nightAmt = 0;

  return {
    root,
    waterwheel: wheelGroup,
    chimney1Top,
    chimney2Top,
    getBridgeDeckY,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      windowGlowUniforms.uNight.value = nightE;
    },
    update: (time: number, dt: number) => {
      if (!isNonClassic) {
        wheelGroup.rotation.x -= dt * 1.15;
        windowGlowUniforms.uTime.value = time;
        if (villageGlow) {
          const baseGlow = hearth.intensity + nightAmt * hearth.night.intensity;
          villageGlow.intensity = baseGlow * (1.0 + Math.sin(time * 2.2) * 0.025 + Math.cos(time * 3.5) * 0.012);
          villageGlow.distance = hearth.distance + nightAmt * hearth.night.distance;
        }
      }
    },
  };
}

/**
 * The modern building and the rocket, or the train's track, mountain and train: built by their own
 * modules, outside the architecture section, so a save to this file keeps them.
 */
function* buildKeptStructures(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  water: WaterMaterial,
  particles: ParticleField,
  variant: SceneVariant
): Generator<void, Pick<ArchitectureRefs, 'smokePlumes' | 'villagerSeat' | 'setNight' | 'update'>, void> {
  const isModern = variant === 'modern';
  const isTrain = variant === 'train';
  const smokePlumes: SmokePlumeConfig[] = [];
  const modernUpdaters: Array<(time: number, dt: number) => void> = [];
  const modernNightHandlers: Array<(nightE: number) => void> = [];
  let villagerSeat: THREE.Object3D | undefined;
  let nightAmt = 0;

  if (isModern || isTrain) yield;
  if (isModern) {
    if (wants('modernBuilding')) {
      const modernBldg = yield* buildModernBuilding(scene, textures, track, water, particles);
      modernUpdaters.push(modernBldg.update);
      modernNightHandlers.push(modernBldg.setNight);
      yield;
    }

    if (wants('rocketTower')) {
      const rocket = yield* buildRocketTower(scene, textures, track);
      modernUpdaters.push(rocket.update);
      modernNightHandlers.push(rocket.setNight);
      villagerSeat = rocket.balconySeat;
      // Soft wispy woodsmoke curling up-right from the rocket's fin-side stove chimney!
      smokePlumes.push({
        origin: rocket.chimneyTopWorld,
        count: 92,
        maxH: 2.05,
        driftX: 1.48,
        driftZ: -0.45,
        baseRadius: 0.27,
        maxOpacity: 0.155,
        seedBase: 733,
      });
    }
  } else if (isTrain && (wants('trainTrack') || wants('trainMountain') || wants('steamTrain'))) {
    // The mountain and the train stand on the track: a solo load of either builds the track too.
    // Dev: a save to trainTrack.ts rebuilds the track in place (dev/hotSection.ts).
    const section = import.meta.hot ? hotSection<typeof import('./trainTrack')>('trainTrack', track) : undefined;
    const trainTrack = yield* buildTrainTrack(textures, section ? section.track : track);
    scene.add(trainTrack.group);
    if (import.meta.hot) {
      // The mountain and the train keep this object, so the new system's fields go onto it. The walk
      // grid is not made again: in this scene only the flock reads it, and the flock is not shown.
      section!.built(trainTrack.group, async (mod, own) => {
        const next = await sliced(mod.buildTrainTrack(textures, own));
        splitTwoPassTransparent(next.group, own);
        return {
          root: next.group,
          apply() {
            modernNightHandlers[modernNightHandlers.indexOf(trainTrack.setNight)] = next.setNight;
            next.setNight(nightAmt);
            Object.assign(trainTrack, next);
          },
        };
      });
    }
    yield;
    if (wants('trainMountain')) {
      yield* buildTrainMountain(scene, textures, track, trainTrack);
      yield;
    }
    modernNightHandlers.push(trainTrack.setNight);
    if (wants('steamTrain')) {
      const steamTrain = yield* buildSteamTrain(scene, textures, track, trainTrack);
      modernUpdaters.push(steamTrain.update);
      modernNightHandlers.push(steamTrain.setNight);
    }
  }

  return {
    smokePlumes: isModern ? smokePlumes : undefined,
    villagerSeat,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      for (const fn of modernNightHandlers) fn(nightE);
    },
    update: (time: number, dt: number) => {
      for (const fn of modernUpdaters) fn(time, dt);
    },
  };
}

if (import.meta.hot) {
  // Dev (docs/plan.md 13b): a save to this file rebuilds its section in the running page
  // (dev/hotSection.ts). The code around the section cannot follow: the wiring of the scene's
  // users, the kept builders and how they are called, and the leaf geometry that the train
  // mountain and the modern building import. A change to that reloads the page, found by
  // comparing their source, as text, with the new module's.
  const loadReads = JSON.stringify(
    [buildArchitectureAsync, buildArchitectureSteps, buildKeptStructures, createCrossedLeafGeo].map(String)
  );
  const hot = import.meta.hot;
  // hot.data outlives the module: the new module writes its reads here before Vite calls the old one's accept.
  hot.data.loadReads = loadReads;
  // Written out in full: Vite finds a module that accepts itself by this text.
  import.meta.hot.accept((next) => {
    const same = hot.data.loadReads === loadReads;
    void import('../dev/hotSection').then((s) => s.updateSection('architecture', next, same, (why) => hot.invalidate(why)));
  });
}
