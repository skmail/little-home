// Shared materials, geometries, and batched trim collectors for classic architecture structures.
import * as THREE from 'three';
import type { ProceduralTextureSet } from '../textures';
import { getTailraceWaterY } from '../terrain';
import { glslNumber, glslRgb, watchFragment, type WaterMaterial } from '../water';
import type { CottageWindowLook } from '../../look/atlas/glow';
import { standardMaterial, triplanarMaterial } from '../../look/material';
import { look } from '../../look/layer';
import { createCrossedLeafGeo } from './leafGeo';

export type TrackFn = <T extends { dispose: () => void }>(obj: T) => T;

export interface ArchContext {
  textures: ProceduralTextureSet;
  track: TrackFn;
  water: WaterMaterial;
  pondWaterY: number;
  millWaterMat: WaterMaterial['material'];
  // Shared materials
  stoneMat: THREE.MeshStandardMaterial;
  castleStoneMat: THREE.MeshStandardMaterial;
  roofMat: THREE.MeshStandardMaterial;
  darkRoofMat: THREE.MeshStandardMaterial;
  woodMat: THREE.MeshStandardMaterial;
  frameWoodMat: THREE.MeshStandardMaterial;
  windowGlowMat: THREE.ShaderMaterial;
  windowGlowUniforms: { uTime: { value: number }; uNight: { value: number } };
  darkRecessMat: THREE.MeshStandardMaterial;
  ironMat: THREE.MeshStandardMaterial;
  trimStoneMat: THREE.MeshStandardMaterial;
  sculptedMasonryMat: THREE.MeshStandardMaterial;
  streamRockMat: THREE.MeshStandardMaterial;
  roofFlockMat: THREE.MeshStandardMaterial;
  // Shared geometries
  chippedStoneGeo: THREE.BoxGeometry;
  roofFlockGeo: THREE.BufferGeometry;
  unitBoxGeo: THREE.BoxGeometry;
  // Batched trim instance matrices
  woodFrameMats: THREE.Matrix4[];
  glowPaneMats: THREE.Matrix4[];
  stoneTrimMats: THREE.Matrix4[];
  ironMats: THREE.Matrix4[];
  sillMossMats: THREE.Matrix4[];
  helperObj: THREE.Object3D;
}

function createWeatheredOakMat(
  textures: ProceduralTextureSet,
  track: TrackFn,
  boxAutoUv: boolean
): THREE.MeshStandardMaterial {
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

function windowFragment(w: CottageWindowLook): string {
  return /* glsl */ `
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
      vec3 VtoEye = normalize(cameraPosition - vWorldPos);
      vec3 Nbase = normalize(vWinNormal);
      vec3 Rbase = normalize(vWinRight);
      vec3 Ubase = normalize(vWinUp);
      vec3 Vray = -VtoEye;
      float vn = max(abs(dot(Vray, Nbase)), 0.36);
      vec2 pDir = vec2(dot(Vray, Rbase), dot(Vray, Ubase)) / vn;

      float wave1 = wNoise(vUv * vec2(6.5, 8.0) + vec2(vWinSeed * 9.0, 2.1));
      float wave2 = wNoise(vUv * vec2(18.0, 20.0) + vec2(3.1, vWinSeed * 13.0));
      vec2 glassWarp = vec2(wave1 - 0.5, wave2 - 0.5) * 0.022;

      // === LAYER 1 (z = 0.34): COZY SHADOWED COTTAGE ROOM + DANCING HEARTH FIRE ===
      vec2 rUv = vUv + pDir * 0.32 + glassWarp;
      float tFire = uTime * 3.6 + vWinSeed * 19.0;
      float hearthX = 0.34 + 0.10 * sin(vWinSeed * 6.283);
      vec2 fp = vec2((rUv.x - hearthX) * 2.4, (rUv.y - 0.14) * 1.65);
      float sway = (wFbm(vec2(fp.y * 2.8 - tFire * 0.65, tFire * 0.35)) - 0.5) * 0.42 * smoothstep(0.0, 0.75, fp.y);
      float fDist = length(vec2(fp.x + sway, max(0.0, fp.y) * 0.72));
      float fTurb = wFbm(vec2(fp.x * 3.8, fp.y * 4.5 - tFire));
      float flameTongue = smoothstep(0.54, 0.08, fDist + (fTurb - 0.5) * 0.28) * smoothstep(-0.08, 0.10, fp.y);
      float flameCore = smoothstep(0.32, 0.04, length(vec2(fp.x + sway * 0.5, (fp.y - 0.16) * 0.95))) * smoothstep(-0.04, 0.12, fp.y);
      float flicker = 0.92 + 0.12 * sin(tFire * 1.9) * cos(tFire * 1.13 + 1.4);

      float wallGlow = exp(-length((rUv - vec2(hearthX, 0.32)) * vec2(1.45, 1.35)) * 1.85);
      float shelfMask = smoothstep(0.14, 0.10, rUv.y) * smoothstep(0.02, 0.18, abs(rUv.x - hearthX));
      vec3 roomCol = mix(${glslRgb(w.room.dark)}, ${glslRgb(w.room.lit)}, clamp(wallGlow * 1.15, 0.0, 1.0));
      roomCol *= mix(1.0, 0.36, shelfMask);
      float embers = smoothstep(0.18, 0.02, abs(rUv.y - 0.12)) * smoothstep(0.36, 0.04, abs(rUv.x - hearthX)) * (0.65 + 0.35 * wNoise(rUv * 28.0 + tFire * 0.5));
      roomCol += ${glslRgb(w.embers)} * embers * 0.85;
      roomCol = mix(roomCol, ${glslRgb(w.flame)}, clamp(flameTongue * 0.95, 0.0, 1.0));
      roomCol += ${glslRgb(w.flameCore)} * flameCore * 0.95;
      roomCol *= flicker;

      // === LAYER 2 (z = 0.11): SOFT DRAPED LINEN/GINGHAM COTTAGE CURTAINS ===
      vec2 cUv = vUv + pDir * 0.11 + glassWarp * 0.5;
      float drapeCurve = 0.24 + 0.11 * smoothstep(0.15, 1.0, cUv.y) + 0.025 * sin(cUv.y * 8.5 + vWinSeed * 6.0);
      float leftCurt = smoothstep(drapeCurve + 0.035, drapeCurve - 0.025, cUv.x);
      float rightCurt = smoothstep(1.0 - drapeCurve - 0.035, 1.0 - drapeCurve + 0.025, cUv.x);
      float curtMask = clamp(max(leftCurt, rightCurt), 0.0, 1.0);
      float curtRim = clamp(
        smoothstep(0.09, 0.0, abs(cUv.x - drapeCurve)) +
        smoothstep(0.09, 0.0, abs(cUv.x - (1.0 - drapeCurve))),
        0.0, 1.0
      ) * curtMask;

      float folds = 0.72 + 0.28 * sin(cUv.x * 54.0 + sin(cUv.y * 5.0) * 1.4);
      float checkX = smoothstep(0.45, 0.55, abs(fract(cUv.x * 22.0) - 0.5) * 2.0);
      float checkY = smoothstep(0.45, 0.55, abs(fract(cUv.y * 22.0) - 0.5) * 2.0);
      float gingham = 0.84 + 0.16 * (checkX * 0.5 + checkY * 0.5);
      vec3 curtBase = ${glslRgb(w.curtain)} * folds * gingham;
      vec3 curtLit = curtBase * (0.55 + 0.95 * wallGlow) + ${glslRgb(w.curtainRim)} * curtRim * (0.55 + 0.55 * wallGlow);
      vec3 interior = mix(roomCol, curtLit, curtMask * 0.90);

      // === LAYER 3 (z = 0.00): 4-PANE RECESSED GLASS BEVEL, DUSTY CORNERS & SKY FRESNEL ===
      vec2 paneF = fract(vUv * vec2(2.0, 2.0));
      float paneEdge = min(min(paneF.x, 1.0 - paneF.x), min(paneF.y, 1.0 - paneF.y));
      float paneAO = smoothstep(0.0, 0.13, paneEdge);
      float outerEdge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
      float casingAO = smoothstep(0.0, 0.16, outerEdge);
      float frostCorner = (1.0 - smoothstep(0.0, 0.22, paneEdge)) * (0.45 + 0.55 * wave2);

      interior *= mix(0.58, 1.0, paneAO) * mix(0.52, 1.0, casingAO);
      interior = mix(interior, interior * 0.72 + ${glslRgb(w.frost)}, frostCorner * 0.28);

      vec3 N = normalize(Nbase + Rbase * ((wave1 - 0.5) * 0.14) + Ubase * ((wave2 - 0.5) * 0.14));
      float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(N, VtoEye), 0.0), 4.0);
      vec3 skyRefl = mix(${glslRgb(w.sky.day)}, ${glslRgb(w.sky.night)}, uNight);
      vec3 H = normalize(VtoEye + normalize(vec3(-5.5, 10.5, 5.5)));
      float spec = pow(max(dot(N, H), 0.0), 84.0) * (0.65 + 0.55 * wave2);

      float nightBoost = mix(${glslNumber(w.glow.day)}, ${glslNumber(w.glow.night)}, uNight);
      vec3 col = mix(interior * nightBoost, skyRefl, fresnel * mix(0.32, 0.22, uNight))
               + ${glslRgb(w.glint)} * spec * mix(0.42, 0.18, uNight);
      gl_FragColor = vec4(col, 1.0);
    }
  `;
}

export function createArchContext(
  textures: ProceduralTextureSet,
  track: TrackFn,
  water: WaterMaterial
): ArchContext {
  const stoneMat = track(triplanarMaterial('house.wall', textures));
  const castleStoneMat = track(triplanarMaterial('chimney.rim', textures));
  const roofMat = track(triplanarMaterial('house.roof', textures));
  const darkRoofMat = track(triplanarMaterial('cottage.roof', textures));
  const woodMat = createWeatheredOakMat(textures, track, false);
  const frameWoodMat = createWeatheredOakMat(textures, track, true);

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

  const darkRecessMat = track(new THREE.MeshStandardMaterial({ color: 0x100e0a, roughness: 0.98 }));
  const ironMat = track(standardMaterial('village.iron'));
  const trimStoneMat = track(triplanarMaterial('village.trim', textures));
  const sculptedMasonryMat = track(triplanarMaterial('village.sculptedWall', textures));

  const chippedStoneGeo = (() => {
    const g = track(new THREE.BoxGeometry(1, 1, 1, 2, 2, 2));
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
      const corner = (ax > 0.42 && ay > 0.42 ? 0.032 : 0) + (ax > 0.42 && az > 0.42 ? 0.032 : 0) + (ay > 0.42 && az > 0.42 ? 0.032 : 0);
      const chip = Math.sin(x * 13.7 + y * 9.3 + z * 11.1) * 0.016;
      const k = 1.0 - corner * 0.48 + chip;
      p.setXYZ(i, x * k, y * k, z * k);
    }
    g.computeVertexNormals();
    return g;
  })();

  const roofFlockGeo = track(createCrossedLeafGeo(0.068));
  const roofFlockMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.leafCluster,
    alphaTest: 0.34,
    alphaToCoverage: true,
    side: THREE.FrontSide,
    roughness: 0.95,
  }));

  const unitBoxGeo = track(new THREE.BoxGeometry(1, 1, 1));
  const pondWaterY = getTailraceWaterY(0.0);
  const streamRockMat = track(triplanarMaterial('mill.streamRock', textures, { waterY: pondWaterY }));

  return {
    textures,
    track,
    water,
    pondWaterY,
    millWaterMat: water.material,
    stoneMat,
    castleStoneMat,
    roofMat,
    darkRoofMat,
    woodMat,
    frameWoodMat,
    windowGlowMat,
    windowGlowUniforms,
    darkRecessMat,
    ironMat,
    trimStoneMat,
    sculptedMasonryMat,
    streamRockMat,
    roofFlockMat,
    chippedStoneGeo,
    roofFlockGeo,
    unitBoxGeo,
    woodFrameMats: [],
    glowPaneMats: [],
    stoneTrimMats: [],
    ironMats: [],
    sillMossMats: [],
    helperObj: new THREE.Object3D(),
  };
}

/** Flush batched handcrafted cottage windows, doors, stone surrounds/quoins, sill moss & iron hardware into `root`. */
export function flushBatchedTrim(ctx: ArchContext, root: THREE.Group): void {
  const wfInst = new THREE.InstancedMesh(ctx.unitBoxGeo, ctx.frameWoodMat, ctx.woodFrameMats.length);
  wfInst.name = 'cottageWoodTrim';
  wfInst.castShadow = true;
  wfInst.receiveShadow = true;
  ctx.woodFrameMats.forEach((m, i) => wfInst.setMatrixAt(i, m));
  wfInst.instanceMatrix.needsUpdate = true;

  const gpInst = new THREE.InstancedMesh(ctx.unitBoxGeo, ctx.windowGlowMat, ctx.glowPaneMats.length);
  gpInst.name = 'cottageWindowGlass';
  ctx.glowPaneMats.forEach((m, i) => gpInst.setMatrixAt(i, m));
  gpInst.instanceMatrix.needsUpdate = true;

  const sfInst = new THREE.InstancedMesh(ctx.chippedStoneGeo, ctx.trimStoneMat, ctx.stoneTrimMats.length);
  sfInst.name = 'cottageStoneTrimAndQuoins';
  sfInst.castShadow = true;
  sfInst.receiveShadow = true;
  ctx.stoneTrimMats.forEach((m, i) => sfInst.setMatrixAt(i, m));
  sfInst.instanceMatrix.needsUpdate = true;

  const irInst = new THREE.InstancedMesh(ctx.unitBoxGeo, ctx.ironMat, ctx.ironMats.length);
  irInst.name = 'cottageIronHardware';
  ctx.ironMats.forEach((m, i) => irInst.setMatrixAt(i, m));
  irInst.instanceMatrix.needsUpdate = true;

  const sillMossInst = new THREE.InstancedMesh(ctx.roofFlockGeo, ctx.roofFlockMat, ctx.sillMossMats.length);
  sillMossInst.name = 'windowSillMoss';
  sillMossInst.receiveShadow = true;
  const smCol = new THREE.Color();
  ctx.sillMossMats.forEach((m, i) => {
    sillMossInst.setMatrixAt(i, m);
    smCol.setHSL(0.24 + (i % 3) * 0.02, 0.52, 0.22 + (i % 2) * 0.06);
    sillMossInst.setColorAt(i, smCol);
  });
  sillMossInst.instanceMatrix.needsUpdate = true;
  if (sillMossInst.instanceColor) sillMossInst.instanceColor.needsUpdate = true;

  root.add(wfInst, gpInst, sfInst, irInst, sillMossInst);
}
