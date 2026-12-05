import * as THREE from 'three';

import { LAYOUT } from './layout';
import { fbm2D, mulberry32 } from './noise';
import { getTerrainHeight } from './terrain';
import { createFracturedRockGeo } from './triplanarPBR';
import type { ProceduralTextureSet } from './textures';
import { createBotanicalIvyLeafMaterial, createBotanicalIvySprigGeo } from './botanicalIvy';
import { type PaintCanvas, stackPaintRows, toHtmlCanvas } from './paintCanvas';
import { takePaint } from './paintBake';
import { ROCKET_TOTAL_HEIGHT, rocketRadiusAtY } from './rocketPaint';
import { mergeIndexed, mergePart } from './mergeParts';
import { standardMaterial, triplanarMaterial } from '../look/material';
import { glowMaterial, lampLight, lampUniforms } from '../look/glow';
import { applyNookLight, cutLatheOpenings, gridPatch, hatchSwing, roundedRectSdf, type HullOpening, type NookLightUniforms } from './hatchDoor';
import { markWalkerMover } from './walkerMover';

export { ROCKET_TOTAL_HEIGHT, rocketRadiusAtY };

/** The nook behind a door that opens: its size inside the hull and the side its stair climbs. */
interface NookSpec {
  width: number;
  height: number;
  /** From the inner skin at the floor, in to the back wall. */
  depth: number;
  /** +1: the stair climbs on the right (seen from outside), -1: on the left. */
  stairSide: 1 | -1;
}

export interface RocketTowerHandle {
  group: THREE.Group;
  chimneyTopWorld: THREE.Vector3;
  /** On the viewing balcony deck, right of the hatch door: origin on the deck, +Z is where a seated figure looks. */
  balconySeat: THREE.Object3D;
  rocketRadiusAtY: (y: number) => number;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

/** The hull maps, painted in two row halves (in the paint workers, or here) and stacked. */
function createRocketHullTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [col, normCanvas, rgh, mtl]: PaintCanvas[] = stackPaintRows(takePaint({ type: 'rocketHullTop' }), takePaint({ type: 'rocketHullBottom' }))
): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
} {
  const prep = (c: PaintCanvas, srgb: boolean) => {
    const t = track(new THREE.CanvasTexture(toHtmlCanvas(c)));
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };

  return {
    map: prep(col, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rgh, false),
    metalnessMap: prep(mtl, false),
  };
}

/** The fin maps from paintRocketFins() (baked in the paint worker, or painted here). */
function createWeatheredFinTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [c, normC, rc]: PaintCanvas[] = takePaint({ type: 'rocketFins' })
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const map = track(new THREE.CanvasTexture(toHtmlCanvas(c)));
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = track(new THREE.CanvasTexture(toHtmlCanvas(normC)));
  normalMap.wrapS = normalMap.wrapT = THREE.ClampToEdgeWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  const roughnessMap = track(new THREE.CanvasTexture(toHtmlCanvas(rc)));
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.anisotropy = 8;
  roughnessMap.needsUpdate = true;

  return { map, normalMap, roughnessMap };
}

/** The hatch maps from paintHatchSteel() (baked in the paint worker, or painted here). */
function createHatchSteelTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T,
  [c, normC, rc]: PaintCanvas[] = takePaint({ type: 'hatchSteel' })
): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const map = track(new THREE.CanvasTexture(toHtmlCanvas(c)));
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = track(new THREE.CanvasTexture(toHtmlCanvas(normC)));
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  const roughnessMap = track(new THREE.CanvasTexture(toHtmlCanvas(rc)));
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = 8;
  roughnessMap.needsUpdate = true;

  return { map, normalMap, roughnessMap };
}

/**
 * Procedural warm cozy cabin window glass texture with realistic amber interior depth gradient
 * (luminous golden hearth core, rich amber-brown corners so window mullions pop cleanly in daylight!).
 */
function createRocketWindowGlowTexture(
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    const v = 1.0 - y / (S - 1); // 0 bottom .. 1 top
    for (let x = 0; x < S; x++) {
      const u = x / (S - 1);
      const dx = (u - 0.5) * 2.0;
      const dy = (v - 0.44) * 2.0;
      const rad = Math.hypot(dx * 0.88, dy);
      const core = Math.exp(-rad * rad * 1.65);
      // Warm amber hearth core fading smoothly into deep cozy honey-brown corners (matches REF 185,131,70)
      const warm = 0.36 + 0.64 * core + (fbm2D(u * 5.0, v * 5.0, 2, 811) - 0.5) * 0.07;
      const idx = (y * S + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round((0.52 + warm * 0.48) * 255)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round((0.28 + warm * 0.56) * 255)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round((0.08 + core * 0.44) * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function mergeStaticRocketMeshes(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude?: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const buckets = new Map<
    string,
    { mat: THREE.Material; castShadow: boolean; receiveShadow: boolean; meshes: THREE.Mesh[] }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude?.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextId++;
          matIds.set(mat, mid);
        }
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${geo.attributes.uv ? 1 : 0}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, meshes: [] };
          buckets.set(key, b);
        }
        b.meshes.push(obj);
      }
      return;
    }
    for (const c of obj.children) walk(c);
  };
  walk(root);

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    for (const m of b.meshes) {
      const g = mergePart(m.geometry);
      relMat.multiplyMatrices(invRoot, m.matrixWorld);
      g.applyMatrix4(relMat);
      if (!g.attributes.normal) g.computeVertexNormals();
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          g.deleteAttribute(attrName);
        }
      }
      geos.push(g);
    }
    const merged = mergeIndexed(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    track(merged);
    const mergedMesh = new THREE.Mesh(merged, b.mat);
    mergedMesh.castShadow = b.castShadow;
    mergedMesh.receiveShadow = b.receiveShadow;
    root.add(mergedMesh);
    for (const m of b.meshes) m.parent?.remove(m);
  }
}

/**
 * Builds the weathered retro-sci-fi rocket tower converted into a cozy hillside home (`?scene=modern`).
 * A generator: each `yield` lets the async build repaint, instead of one ~85 ms freeze
 * (measured 2026-12-04).
 */
export function* buildRocketTower(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): Generator<void, RocketTowerHandle, void> {
  const group = new THREE.Group();
  group.name = 'rocketTower';

  const rx = LAYOUT.rocket.x;
  const rz = LAYOUT.rocket.z;
  const baseY = LAYOUT.rocket.baseY;
  group.position.set(rx, baseY, rz);
  group.rotation.order = 'ZYX';
  group.rotation.z = -0.036;
  group.rotation.y = LAYOUT.rocket.rotY;

  // =========================================================================
  // 1. PROCEDURAL WEATHERED METAL, RUST & INTERIOR GLOW PBR MATERIALS
  // =========================================================================
  /**
   * Injects infinite-resolution 3D object-space procedural chipped-paint boundaries,
   * multi-tone pitted iron-oxide rust crust, brushed weathered enamel grain, and
   * Mikkelsen unparametrized surface-gradient bump relief directly into the fragment shader!
   * Strictly fwidth-filtered so orbit distance views stay cohesive and shimmer-free while
   * close-up first-person inspection (even at 0.3m!) looks crisp and photorealistic.
   */
  const applyMicroRustDetail = (mat: THREE.MeshStandardMaterial, cacheKey: string) => {
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRocketObjPos;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vRocketObjPos = position;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRocketObjPos;
          float rHash3(vec3 p) {
            p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.23));
            p *= 17.0;
            return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
          }
          float rNoise3(vec3 x) {
            vec3 i = floor(x);
            vec3 f = fract(x);
            vec3 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(mix(rHash3(i + vec3(0,0,0)), rHash3(i + vec3(1,0,0)), u.x),
                  mix(rHash3(i + vec3(0,1,0)), rHash3(i + vec3(1,1,0)), u.x), u.y),
              mix(mix(rHash3(i + vec3(0,0,1)), rHash3(i + vec3(1,0,1)), u.x),
                  mix(rHash3(i + vec3(0,1,1)), rHash3(i + vec3(1,1,1)), u.x), u.y),
              u.z
            );
          }
          // Band-limited 3D FBM octave weight from object-space pixel footprint
          float rBand(float freq, float pxScale) {
            return 1.0 - smoothstep(0.16 / freq, 0.48 / freq, pxScale);
          }`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          float rPxScale = max(length(fwidth(vRocketObjPos)), 1e-5);
          float rClose = 1.0 - smoothstep(0.0055, 0.022, rPxScale);
          float rSharpRust = 0.0;
          float rPitField = 0.5;
          float rPaintGrain = 0.0;
          float rStainHalo = 0.0;
          float rTotalH = 0.0;

          if (rClose > 0.005) {
            // Multi-scale isotropic 3D object-space noise (30mm flaking chips -> 1.1mm fine oxide grit!)
            float rb1 = rBand(28.0, rPxScale);
            float rb2 = rBand(78.0, rPxScale);
            float rb3 = rBand(210.0, rPxScale);
            float rb4 = rBand(520.0, rPxScale);
            float rn1 = rNoise3(vRocketObjPos * 28.0);
            float rn2 = rNoise3(vRocketObjPos * 78.0 + vec3(13.7, 5.2, 9.1));
            float rn3 = rNoise3(vRocketObjPos * 210.0 + vec3(4.3, 19.4, 2.8));
            float rn4 = rNoise3(vRocketObjPos * 520.0 + vec3(8.1, 3.6, 17.9));
            // Domain-warped jagged brittle-paint fracture noise (sharp angular flakes, zero blobby puddles!)
            float rnWarp = rNoise3(vRocketObjPos * 145.0 + vec3(rn2 * 1.9, rn3 * 1.9, rn1 * 1.4));
            float rFbmEdge =
              (rn1 - 0.5) * 0.34 * rb1 +
              (rn2 - 0.5) * 0.32 * rb2 +
              (rnWarp - 0.5) * 0.28 * rb3 +
              (rn4 - 0.5) * 0.16 * rb4;
            float rMicroCrust =
              (rn2 - 0.5) * 0.36 * rb2 +
              (rn3 - 0.5) * 0.38 * rb3 +
              (rn4 - 0.5) * 0.32 * rb4;

            // Accurate linear-space rust detector (works cleanly even in deep dark iron-oxide cores!)
            float rLuma = max(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)), 0.002);
            float rChroma = (diffuseColor.r - diffuseColor.b) / (rLuma + 0.028);
            float rDarkRust = smoothstep(0.14, 0.035, rLuma) * smoothstep(0.10, 0.34, rChroma);
            float rBaseRust = clamp(max(smoothstep(0.14, 0.68, rChroma), rDarkRust), 0.0, 1.0);

            // Crisp brittle chipped-paint boundary + scattered micro-blister rust specks near rust zones
            float rEdgeSignal = rBaseRust + rFbmEdge * 0.88 * rClose;
            rSharpRust = mix(rBaseRust, smoothstep(0.41, 0.51, rEdgeSignal), rClose * 0.96);

            // Organic dusty rust-stain halo bleeding slightly onto adjacent flaking paint (prevents sticker look!)
            rStainHalo = smoothstep(0.16, 0.44, rEdgeSignal) * (1.0 - rSharpRust) * rClose;
            // Crisp lifted chipped-paint rim + deep dark shadow undercut right under the peeling enamel edge
            float rPeelLip = smoothstep(0.32, 0.41, rEdgeSignal) * (1.0 - smoothstep(0.41, 0.46, rEdgeSignal)) * rClose;
            float rUndercut = smoothstep(0.45, 0.51, rEdgeSignal) * (1.0 - smoothstep(0.53, 0.68, rEdgeSignal)) * rClose;

            // Rich multi-tone pitted iron-oxide palette (magnetite dark pits + warm chestnut + flaky ochre crust!)
            rPitField = clamp(0.5 + rMicroCrust * 1.75 + (rnWarp - 0.5) * 0.42 * rb3, 0.0, 1.0);
            vec3 rDeepOxide = vec3(0.024, 0.010, 0.006);
            vec3 rMidRust   = vec3(0.135, 0.048, 0.018);
            vec3 rOchreRust = vec3(0.275, 0.112, 0.036);
            vec3 rProcRust = mix(rDeepOxide, rMidRust, smoothstep(0.16, 0.56, rPitField));
            rProcRust = mix(rProcRust, rOchreRust, smoothstep(0.60, 0.90, rPitField) * 0.85);
            // Blend procedural close-up rust cleanly with base texture's macro seam/rivet shading
            float rMacroShade = clamp(rLuma / 0.075, 0.48, 1.38);
            vec3 rDetailedRust = mix(diffuseColor.rgb, rProcRust * mix(0.78, 1.18, rMacroShade * 0.62), rClose * 0.88);

            // Crisp tactile weathered-enamel grain & fine mineral speckle on painted steel (replaces soft blur!)
            rPaintGrain =
              (rn2 - 0.5) * 0.11 * rb2 +
              (rn3 - 0.5) * 0.13 * rb3 +
              (rn4 - 0.5) * 0.11 * rb4;
            vec3 rPaintCol = diffuseColor.rgb;
            float rReclaimedPaint = clamp(rBaseRust - rSharpRust, 0.0, 1.0) * rClose;
            vec3 rCleanEnamel = vec3(0.24, 0.255, 0.255) * clamp(0.75 + rLuma * 2.1, 0.65, 1.25);
            rPaintCol = mix(rPaintCol, rCleanEnamel, rReclaimedPaint * 0.82);
            rPaintCol *= clamp(1.0 + rPaintGrain, 0.78, 1.22);
            // Subtle warm iron-stain bleed + slightly lifted chalky primer lip along flaking edge
            rPaintCol = mix(rPaintCol, vec3(0.16, 0.095, 0.055), rStainHalo * 0.34);
            rPaintCol *= 1.0 + rPeelLip * 0.16;

            diffuseColor.rgb = mix(rPaintCol, rDetailedRust, rSharpRust);
            // Deepen shadowed crevice right underneath the flaking enamel rim
            diffuseColor.rgb *= 1.0 - rUndercut * 0.45;

            // Unified surface heightfield: raised flaking enamel coat > deeply pitted corroded steel!
            float rPaintThickness = (1.0 - rSharpRust) * 0.72 + rPeelLip * 0.20;
            float rRustRelief = (rMicroCrust * 0.85 - smoothstep(0.36, 0.08, rPitField) * 0.48) * rSharpRust;
            float rPaintMicro = rPaintGrain * 0.48 * (1.0 - rSharpRust);
            rTotalH = rPaintThickness + rRustRelief + rPaintMicro;
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          if (rClose > 0.005) {
            float rRustRough = clamp(0.84 + (0.5 - rPitField) * 0.22, 0.68, 0.99);
            float rPaintRough = clamp(roughnessFactor - rPaintGrain * 0.45 + rStainHalo * 0.18, 0.32, 0.92);
            roughnessFactor = mix(roughnessFactor, mix(rPaintRough, rRustRough, rSharpRust), rClose * 0.90);
          }`
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
          if (rClose > 0.005) {
            metalnessFactor = mix(metalnessFactor, mix(metalnessFactor, 0.04, rSharpRust), rClose * 0.85);
          }`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          // Exact Mikkelsen unparametrized surface-gradient bump relief (view-angle & scale invariant!)
          if (rClose > 0.005) {
            vec3 rSurfPos = -vViewPosition;
            vec3 rSigmaX = dFdx(rSurfPos);
            vec3 rSigmaY = dFdy(rSurfPos);
            vec3 rR1 = cross(rSigmaY, normal);
            vec3 rR2 = cross(normal, rSigmaX);
            float rDet = dot(rSigmaX, rR1);
            float rSign = rDet < 0.0 ? -1.0 : 1.0;
            vec3 rSurfGrad = rSign * (dFdx(rTotalH) * rR1 + dFdy(rTotalH) * rR2) / max(abs(rDet), 1e-5);
            float rBumpStrength = 0.0052 * rClose;
            vec3 rPerturb = rSurfGrad * rBumpStrength;
            float rPLen = length(rPerturb);
            if (rPLen > 0.85) rPerturb *= 0.85 / rPLen;
            normal = normalize(normal - rPerturb);
          }`
        );
    };
    mat.customProgramCacheKey = () => cacheKey;
  };

  const hullTex = createRocketHullTextures(track);
  const hullMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: hullTex.map,
      normalMap: hullTex.normalMap,
      normalScale: new THREE.Vector2(0.56, 0.56),
      roughnessMap: hullTex.roughnessMap,
      roughness: 1.0,
      metalnessMap: hullTex.metalnessMap,
      metalness: 1.0,
      envMapIntensity: 0.56,
    })
  );
  applyMicroRustDetail(hullMat, 'rocket_hull_micro_rust_v3');

  const finTex = createWeatheredFinTextures(track);
  const rustFinMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: finTex.map,
      normalMap: finTex.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: finTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.14,
      envMapIntensity: 0.50,
    })
  );
  applyMicroRustDetail(rustFinMat, 'rocket_fin_micro_rust_v3');

  // Warm aged charcoal-bronze iron for spiral stairs, delicate handrails, window mullions & balcony struts
  const weatheredSteelMat = track(standardMaterial('rocket.steel'));

  // Smoky desaturated rusted sheet-iron for balcony decking, thruster skirt, exhaust stack & rain canopy visor
  const deckRustMat = track(standardMaterial('rocket.deck', { map: finTex.map, normalMap: finTex.normalMap }));

  // Warm aged brushed-bronze/brass hardware for machined porthole bezels, lever handles, rivets & hatch wheel
  const hardwareMat = track(standardMaterial('rocket.hardware'));

  // Dedicated seamless weathered aerospace-steel PBR material for curved airlock hatch plates & nose service lid
  const hatchTex = createHatchSteelTextures(track);
  const hatchSteelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: hatchTex.map,
      normalMap: hatchTex.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: hatchTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.36,
      envMapIntensity: 0.54,
    })
  );

  // Warm cozy amber-honey cabin window glass (matches REF 185,131,70 with crisp dark mullions!)
  const winGlowTex = createRocketWindowGlowTexture(track);
  const windowGlow = glowMaterial('glow.rocketWindow', { map: winGlowTex, emissiveMap: winGlowTex });
  const windowGlowMat = track(windowGlow.material);

  // Warm-balanced fractured charcoal-olive granite crag boulders
  const cragRockMat = track(triplanarMaterial('rocket.crag', textures));

  // =========================================================================
  // 2. RETRO OGIVE FUSELAGE + SUBTLE NOSE COLLAR + RIBBED THRUSTER BELL
  // =========================================================================
  const profilePts: THREE.Vector2[] = [];
  const profileSteps = 48;
  profilePts.push(new THREE.Vector2(0.01, -0.04));
  profilePts.push(new THREE.Vector2(0.76, -0.04));
  // The dome turns faster than the hull. With uniform steps its last 0.37 units were three straight
  // segments, and the tip read as a cone cap. Above tipFromY the rings are spaced evenly in radius.
  const tipFromStep = profileSteps - 4;
  for (let i = 0; i <= tipFromStep; i++) {
    const y = (i / profileSteps) * ROCKET_TOTAL_HEIGHT;
    profilePts.push(new THREE.Vector2(rocketRadiusAtY(y), y));
  }
  const tipFromY = (tipFromStep / profileSteps) * ROCKET_TOTAL_HEIGHT;
  const tipRings = 14;
  for (let j = 1; j <= tipRings; j++) {
    const y = ROCKET_TOTAL_HEIGHT - (ROCKET_TOTAL_HEIGHT - tipFromY) * Math.pow(1 - j / tipRings, 1.8);
    // The last ring closes on the axis: rocketRadiusAtY stops at 0.008, which left a hole in the tip.
    profilePts.push(new THREE.Vector2(j === tipRings ? 0 : rocketRadiusAtY(y), y));
  }
  const HULL_SEGMENTS = 44;
  const hullGeo = track(new THREE.LatheGeometry(profilePts, HULL_SEGMENTS));
  {
    const pos = hullGeo.attributes.position;
    const uv = hullGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      uv.setY(i, Math.max(0, Math.min(1, pos.getY(i) / ROCKET_TOTAL_HEIGHT)));
    }
    uv.needsUpdate = true;
  }
  const hullMesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(hullGeo, hullMat);
  hullMesh.name = 'rocketFuselage';
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  group.add(hullMesh);

  // Whisper-thin weathered seam collar at the nose-cone transition (blends seamlessly into the painterly patina!)
  const noseCollarY = ROCKET_TOTAL_HEIGHT * 0.842;
  const noseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(noseCollarY) + 0.001, 0.008, 6, 40)),
    deckRustMat
  );
  noseCollar.rotation.x = Math.PI / 2;
  noseCollar.position.y = noseCollarY;
  group.add(noseCollar);

  // Subtle lower engine collar flange ring at y = 0.56
  const baseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(0.56) + 0.003, 0.016, 6, 40)),
    deckRustMat
  );
  baseCollar.rotation.x = Math.PI / 2;
  baseCollar.position.y = 0.56;
  group.add(baseCollar);

  // Ribbed rusty thruster engine nozzle skirt at base (y = -0.06..0.54)
  const ribCount = 20;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / ribCount) * Math.PI * 2;
    const rMid = 0.86;
    const rib = new THREE.Mesh(track(new THREE.BoxGeometry(0.052, 0.58, 0.095)), deckRustMat);
    rib.position.set(Math.sin(a) * rMid, 0.24, Math.cos(a) * rMid);
    rib.rotation.y = a;
    rib.rotation.x = -0.14;
    rib.castShadow = true;
    rib.receiveShadow = true;
    group.add(rib);
  }

  // =========================================================================
  // 3. THREE SCULPTED RETRO TAIL FINS (PAINTED + RUSTED) + STOVE EXHAUST STACK
  // =========================================================================
  // Fuller, gracefully curved retro rocket fin with smooth C1-continuous aerodynamic leading edge
  const finShape = new THREE.Shape();
  finShape.moveTo(0.86, 2.38);
  finShape.bezierCurveTo(1.24, 2.02, 1.56, 1.48, 1.65, 0.62);
  finShape.quadraticCurveTo(1.665, 0.12, 1.66, -0.46);
  finShape.lineTo(1.26, -0.46);
  finShape.quadraticCurveTo(1.20, 0.24, 0.88, 0.54);
  finShape.lineTo(0.72, 0.54);
  finShape.closePath();

  const finGeo = track(
    new THREE.ExtrudeGeometry(finShape, {
      depth: 0.16,
      curveSegments: 28,
      bevelEnabled: true,
      bevelSegments: 5,
      steps: 1,
      bevelSize: 0.036,
      bevelThickness: 0.044,
    })
  );
  finGeo.translate(0, 0, -0.08);
  // Sculpt true aerodynamic rocket-fin taper matching reference_modern.jpg:
  // sturdy base (~0.21m) tapering smoothly to a knife-sleek dorsal blade (~0.036m) at top & along outer edge!
  const finHalfZAt = (px: number, py: number): number => {
    const ty = Math.max(0, Math.min(1, (py + 0.46) / 2.84));
    const tx = Math.max(0, Math.min(1, (px - 0.72) / 0.96));
    const heightScale = 0.92 - 0.76 * Math.pow(ty, 0.78); // 0.92x at base -> 0.16x razor-sleek at top!
    const chordScale = 1.06 - 0.36 * Math.pow(tx, 1.25) * (0.35 + 0.65 * ty);
    return 0.124 * heightScale * chordScale;
  };
  {
    const fPos = finGeo.attributes.position;
    for (let i = 0; i < fPos.count; i++) {
      const px = fPos.getX(i);
      const py = fPos.getY(i);
      const pz = fPos.getZ(i);
      const scaleZ = finHalfZAt(px, py) / 0.124;
      fPos.setZ(i, pz * scaleZ);
    }
    fPos.needsUpdate = true;
  }
  finGeo.computeVertexNormals();
  // Exact 1:1 physical-meter UV projection on BOTH tapered side faces AND curved leading-edge bevels (ZERO stretching!)
  {
    const fPos = finGeo.attributes.position;
    const fUv = finGeo.attributes.uv;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const fn = new THREE.Vector3();
    for (let i = 0; i < fPos.count; i += 3) {
      a.fromBufferAttribute(fPos, i);
      b.fromBufferAttribute(fPos, i + 1);
      c.fromBufferAttribute(fPos, i + 2);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      fn.crossVectors(ab, ac).normalize();
      const isEdgeFace = Math.abs(fn.z) < 0.38;
      for (let k = 0; k < 3; k++) {
        const vi = i + k;
        const px = fPos.getX(vi);
        const py = fPos.getY(vi);
        const pz = fPos.getZ(vi);
        const halfZ = Math.max(0.025, finHalfZAt(px, py));
        const v = Math.max(0, Math.min(1, (py + 0.496) / 2.88));
        let u: number;
        if (isEdgeFace) {
          // Leading/trailing/bottom edge: span u proportionally across local tapered physical Z width!
          const uSpan = Math.min(0.24, (halfZ * 2) / 1.24);
          u = Math.max(0, Math.min(1, 0.99 - uSpan * 0.5 + (pz / halfZ) * (uSpan * 0.5)));
        } else {
          // Side face & smooth bevel shoulder: advance u continuously around local bevel thickness!
          const bevelArc = Math.max(0, halfZ - Math.abs(pz));
          u = Math.max(0, Math.min(1, (px - 0.72 + bevelArc * 1.15) / 1.24));
        }
        fUv.setXY(vi, u, v);
      }
    }
    fUv.needsUpdate = true;
  }

  // Front-left (-2.76), Front-right (-1.06), Rear-right (+1.04) matching crop_rocket.png
  const finAngles = [-2.76, -1.06, 1.04];
  for (const ang of finAngles) {
    const fin = new THREE.Mesh(finGeo, rustFinMat);
    fin.rotation.y = ang;
    fin.castShadow = true;
    fin.receiveShadow = true;
    group.add(fin);
  }

  // Cast-iron cabin stove exhaust chimney standing cleanly CLEAR of the front-right fin,
  // plumbed horizontally into the rocket fuselage with a bolted hull flange, T-junction collar,
  // deep soot-black hollow flue bore, and conical iron rain-cap hood!
  const frontRightAng = finAngles[1];
  const stackAng = frontRightAng + 0.25; // +0.25 rad clockwise clear of front-right fin (zero fin overlap!)
  const stackDirX = Math.cos(stackAng);
  const stackDirZ = -Math.sin(stackAng);
  const stackR = 1.56;
  const stackX = stackDirX * stackR;
  const stackZ = stackDirZ * stackR;
  const stackBaseY = -0.58;
  const stackH = 1.48;
  const stackTopY = stackBaseY + stackH;

  const sootBoreMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x0c0b0a,
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.04,
    })
  );

  // Tapered open-ended cast-iron vertical chimney stack + bolted base flange
  const stackMesh = new THREE.Mesh(track(new THREE.CylinderGeometry(0.088, 0.106, stackH, 16, 1, true)), deckRustMat);
  stackMesh.position.set(stackX, stackBaseY + stackH * 0.5, stackZ);
  stackMesh.castShadow = true;
  stackMesh.receiveShadow = true;
  group.add(stackMesh);

  const stackBaseCollar = new THREE.Mesh(track(new THREE.CylinderGeometry(0.132, 0.148, 0.14, 16)), weatheredSteelMat);
  stackBaseCollar.position.set(stackX, stackBaseY + 0.22, stackZ);
  stackBaseCollar.castShadow = true;
  stackBaseCollar.receiveShadow = true;
  group.add(stackBaseCollar);

  // Horizontal stove-pipe flue connecting cleanly from rocket cabin wall out into the vertical stack
  const flueY = 0.52;
  const hullRAtFlue = rocketRadiusAtY(flueY);
  const flueStartR = hullRAtFlue - 0.06;
  const flueLen = stackR - flueStartR;
  const flueMidR = (flueStartR + stackR) * 0.5;
  const fluePipe = new THREE.Mesh(track(new THREE.CylinderGeometry(0.066, 0.066, flueLen, 14)), deckRustMat);
  fluePipe.position.set(stackDirX * flueMidR, flueY, stackDirZ * flueMidR);
  fluePipe.rotation.set(0, stackAng, Math.PI / 2);
  fluePipe.castShadow = true;
  fluePipe.receiveShadow = true;
  group.add(fluePipe);

  // Bolted circular hull escutcheon collar where the flue exits the fuselage
  const hullFlueCollar = new THREE.Mesh(track(new THREE.CylinderGeometry(0.098, 0.108, 0.055, 14)), weatheredSteelMat);
  hullFlueCollar.position.set(stackDirX * (hullRAtFlue + 0.008), flueY, stackDirZ * (hullRAtFlue + 0.008));
  hullFlueCollar.rotation.set(0, stackAng, Math.PI / 2);
  hullFlueCollar.castShadow = true;
  group.add(hullFlueCollar);

  // Cast-iron T-junction coupling band around the vertical stack at the flue entry
  const stackTeeBand = new THREE.Mesh(track(new THREE.CylinderGeometry(0.108, 0.108, 0.165, 16)), weatheredSteelMat);
  stackTeeBand.position.set(stackX, flueY, stackZ);
  stackTeeBand.castShadow = true;
  group.add(stackTeeBand);

  // Rolled top rim + deep soot-black hollow interior bore (no flat light cap!)
  const stackRim = new THREE.Mesh(track(new THREE.TorusGeometry(0.092, 0.018, 8, 16)), weatheredSteelMat);
  stackRim.rotation.x = Math.PI / 2;
  stackRim.position.set(stackX, stackTopY, stackZ);
  stackRim.castShadow = true;
  group.add(stackRim);

  const stackThroat = new THREE.Mesh(track(new THREE.CylinderGeometry(0.082, 0.082, 0.03, 14)), sootBoreMat);
  stackThroat.position.set(stackX, stackTopY - 0.025, stackZ);
  group.add(stackThroat);

  // Pitched conical cast-iron rain cap suspended on 3 wrought-iron struts
  const capLift = 0.115;
  for (let si = 0; si < 3; si++) {
    const sa = (si / 3) * Math.PI * 2 + 0.4;
    const strut = new THREE.Mesh(track(new THREE.CylinderGeometry(0.007, 0.008, capLift + 0.02, 6)), weatheredSteelMat);
    strut.position.set(stackX + Math.cos(sa) * 0.082, stackTopY + capLift * 0.5, stackZ + Math.sin(sa) * 0.082);
    group.add(strut);
  }
  const stackCap = new THREE.Mesh(track(new THREE.ConeGeometry(0.155, 0.068, 16)), weatheredSteelMat);
  stackCap.position.set(stackX, stackTopY + capLift + 0.028, stackZ);
  stackCap.castShadow = true;
  stackCap.receiveShadow = true;
  group.add(stackCap);

  yield;

  // =========================================================================
  // 4. HULL-CONFORMING AEROSPACE WINDOWS & RIVETED BULKHEAD AIRLOCK DOORS
  // =========================================================================
  /**
   * Conforms any BufferGeometry authored in local tangent-space (lx = arc width, ly = height, lz = radial offset)
   * directly onto the exact curved, tapered rocket ogive surface so zero square corners ever protrude!
   */
  /** One point of the hull's local frame at (yCenter, thetaCenter), in the tower's frame. */
  const hullPoint = (lx: number, ly: number, lz: number, yCenter: number, thetaCenter: number, out = new THREE.Vector3()) => {
    const y = yCenter + ly;
    const rHull = Math.max(0.18, rocketRadiusAtY(y));
    const th = thetaCenter + lx / rHull;
    const r = rHull + lz;
    return out.set(Math.sin(th) * r, y, Math.cos(th) * r);
  };
  const conformGeoToRocketHull = (
    geo: THREE.BufferGeometry,
    yCenter: number,
    thetaCenter: number
  ): THREE.BufferGeometry => {
    const pos = geo.attributes.position;
    const p = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      hullPoint(pos.getX(i), pos.getY(i), pos.getZ(i), yCenter, thetaCenter, p);
      pos.setXYZ(i, p.x, p.y, p.z);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    return geo;
  };

  /**
   * Generates a densely-sampled rounded-rectangle 2D contour (CCW for outer Shape, CW for inner Path hole)
   * so ExtrudeGeometry bends smoothly around the curved rocket fuselage without flat-edge faceting.
   */
  const roundedRectPoints = (
    w: number,
    h: number,
    rad: number,
    cw = false,
    edgeSubs = 6,
    cornerSubs = 6
  ): THREE.Vector2[] => {
    const hw = w * 0.5;
    const hh = h * 0.5;
    const r = Math.min(rad, hw * 0.92, hh * 0.92);
    const pts: THREE.Vector2[] = [];
    const pushArc = (cx: number, cy: number, a0: number, a1: number) => {
      for (let i = 0; i <= cornerSubs; i++) {
        const a = a0 + (a1 - a0) * (i / cornerSubs);
        pts.push(new THREE.Vector2(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
      }
    };
    const pushSeg = (x0: number, y0: number, x1: number, y1: number) => {
      for (let i = 1; i < edgeSubs; i++) {
        const t = i / edgeSubs;
        pts.push(new THREE.Vector2(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t));
      }
    };
    // CCW: bottom-right -> top-right -> top-left -> bottom-left
    pushArc(hw - r, -hh + r, -Math.PI * 0.5, 0);
    pushSeg(hw, -hh + r, hw, hh - r);
    pushArc(hw - r, hh - r, 0, Math.PI * 0.5);
    pushSeg(hw - r, hh, -hw + r, hh);
    pushArc(-hw + r, hh - r, Math.PI * 0.5, Math.PI);
    pushSeg(-hw, hh - r, -hw, -hh + r);
    pushArc(-hw + r, -hh + r, Math.PI, Math.PI * 1.5);
    pushSeg(-hw + r, -hh, hw - r, -hh);
    if (cw) pts.reverse();
    return pts;
  };

  /** Places a small conformed mesh/part on the curved hull at local (lx, ly, lz). */
  const addHullLocalMesh = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    yCenter: number,
    thetaCenter: number,
    lx: number,
    ly: number,
    lz: number,
    castShadow = false,
    parent: THREE.Object3D = group
  ) => {
    geo.translate(lx, ly, lz);
    conformGeoToRocketHull(geo, yCenter, thetaCenter);
    const m = new THREE.Mesh(track(geo), mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    parent.add(m);
  };

  /** Adds perimeter domed aerospace rivets along a rounded-rectangle flange on the hull. */
  const addHullRivetRing = (
    yCenter: number,
    thetaCenter: number,
    w: number,
    h: number,
    rad: number,
    lz: number,
    count: number,
    rivetR = 0.0085,
    parent: THREE.Object3D = group,
    mat: THREE.Material = hardwareMat
  ) => {
    const pts = roundedRectPoints(w, h, rad, false, 4, 4);
    for (let i = 0; i < count; i++) {
      const idx = Math.floor((i / count) * pts.length) % pts.length;
      const p = pts[idx];
      const rg = new THREE.SphereGeometry(rivetR, 6, 5);
      rg.scale(1, 1, 0.58);
      addHullLocalMesh(rg, mat, yCenter, thetaCenter, p.x, p.y, lz, false, parent);
    }
  };

  /**
   * Builds a curved, beveled, riveted retro-aerospace cabin window molded seamlessly onto the tapered rocket hull!
   */
  const addRocketWindow = (y: number, theta: number, w: number, h: number) => {
    const cr = Math.min(w, h) * 0.24;

    // 1) Riveted outer mounting flange collar hugging the curved rocket skin (cleanly behind bezel — zero coplanar overlap!)
    const flangeShape = new THREE.Shape(roundedRectPoints(w + 0.125, h + 0.125, cr + 0.045, false, 6, 6));
    flangeShape.holes.push(new THREE.Path(roundedRectPoints(w + 0.036, h + 0.036, Math.max(0.02, cr + 0.012), true, 6, 6)));
    const flangeGeo = new THREE.ExtrudeGeometry(flangeShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelSize: 0.005,
      bevelThickness: 0.005,
      bevelSegments: 2,
    });
    flangeGeo.translate(0, 0, -0.006);
    conformGeoToRocketHull(flangeGeo, y, theta);
    const flangeMesh = new THREE.Mesh(track(flangeGeo), weatheredSteelMat);
    flangeMesh.castShadow = true;
    flangeMesh.receiveShadow = true;
    group.add(flangeMesh);

    // 2) Chamfered heavy aerospace viewport housing bezel protruding smoothly from the flange
    const bezelShape = new THREE.Shape(roundedRectPoints(w + 0.068, h + 0.068, cr + 0.026, false, 6, 6));
    bezelShape.holes.push(new THREE.Path(roundedRectPoints(w, h, cr, true, 6, 6)));
    const bezelGeo = new THREE.ExtrudeGeometry(bezelShape, {
      depth: 0.042,
      bevelEnabled: true,
      bevelSize: 0.010,
      bevelThickness: 0.010,
      bevelSegments: 3,
    });
    bezelGeo.translate(0, 0, 0.016);
    conformGeoToRocketHull(bezelGeo, y, theta);
    const bezelMesh = new THREE.Mesh(track(bezelGeo), weatheredSteelMat);
    bezelMesh.castShadow = true;
    bezelMesh.receiveShadow = true;
    group.add(bezelMesh);

    // 3) 12 tiny perimeter dome rivets around the mounting flange
    addHullRivetRing(y, theta, w + 0.098, h + 0.098, cr + 0.036, 0.022, 12, 0.0082);

    // 4) Curved recessed warm amber glowing glass pane nestled INSIDE the chamfered viewport reveal
    const glassGeo = new THREE.PlaneGeometry(w + 0.014, h + 0.014, 10, 8);
    glassGeo.translate(0, 0, 0.020);
    conformGeoToRocketHull(glassGeo, y, theta);
    const glassMesh = new THREE.Mesh(track(glassGeo), windowGlowMat);
    group.add(glassMesh);

    // 5) Slim recessed curved structural cross-mullions tucked inside the viewport + central cast boss
    const vMulGeo = new THREE.BoxGeometry(0.020, h + 0.01, 0.018, 2, 8, 1);
    addHullLocalMesh(vMulGeo, weatheredSteelMat, y, theta, 0, 0, 0.030, false);
    const hMulGeo = new THREE.BoxGeometry(w + 0.01, 0.020, 0.018, 8, 2, 1);
    addHullLocalMesh(hMulGeo, weatheredSteelMat, y, theta, 0, 0, 0.030, false);
    const bossGeo = new THREE.SphereGeometry(0.018, 8, 6);
    bossGeo.scale(1, 1, 0.55);
    addHullLocalMesh(bossGeo, hardwareMat, y, theta, 0, 0, 0.038, false);
  };

  // Upper & Middle glowing curved aerospace cabin windows
  addRocketWindow(4.46, -0.05, 0.34, 0.34);
  addRocketWindow(3.58, -0.16, 0.38, 0.38);

  /**
   * Builds a smooth, high-segment machined brass/iron circular spacecraft porthole with 8 mounting bolts
   * and convex glowing curved glass lens, conformed cleanly onto a door leaf or hull surface.
   */
  const addMachinedPorthole = (
    yCenter: number,
    thetaCenter: number,
    lx: number,
    ly: number,
    lzBase: number,
    innerR: number,
    parent: THREE.Object3D = group
  ) => {
    const outerR = innerR + 0.026;
    const pShape = new THREE.Shape();
    pShape.absarc(0, 0, outerR, 0, Math.PI * 2, false);
    const pHole = new THREE.Path();
    pHole.absarc(0, 0, innerR, 0, Math.PI * 2, true);
    pShape.holes.push(pHole);
    const ringGeo = new THREE.ExtrudeGeometry(pShape, {
      depth: 0.022,
      curveSegments: 28,
      bevelEnabled: true,
      bevelSize: 0.006,
      bevelThickness: 0.007,
      bevelSegments: 3,
    });
    addHullLocalMesh(ringGeo, hardwareMat, yCenter, thetaCenter, lx, ly, lzBase, true, parent);

    // 8 machined perimeter bolts on the porthole ring
    const boltR = (innerR + outerR) * 0.5;
    for (let b = 0; b < 8; b++) {
      const a = (b / 8) * Math.PI * 2 + Math.PI / 8;
      const bGeo = new THREE.SphereGeometry(0.0055, 6, 5);
      bGeo.scale(1, 1, 0.65);
      addHullLocalMesh(
        bGeo,
        weatheredSteelMat,
        yCenter,
        thetaCenter,
        lx + Math.cos(a) * boltR,
        ly + Math.sin(a) * boltR,
        lzBase + 0.028,
        false,
        parent
      );
    }

    // Smooth curved glowing convex lens seated inside the machined bezel
    const lensGeo = new THREE.SphereGeometry(innerR * 1.04, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.38);
    lensGeo.rotateX(Math.PI * 0.5);
    lensGeo.scale(1, 1, 0.36);
    addHullLocalMesh(lensGeo, windowGlowMat, yCenter, thetaCenter, lx, ly, lzBase + 0.004, false, parent);
  };

  // -------------------------------------------------------------------------
  // Doors that open (docs/rocket-doors.md): the leaf on its hinge, the hole in the hull, the nook.
  // -------------------------------------------------------------------------
  const hullOpenings: HullOpening[] = [];
  const hatchSwings: Array<(dt: number) => void> = [];
  const nookLamps: Array<(nightE: number) => void> = [];
  // Hinges stay out of the tower's static merge: their leaves move.
  const hinges = new Set<THREE.Object3D>();

  /**
   * Hangs a door's leaf (built in the tower's frame into `leafRoot`) on the axis through its two
   * barrel hinges, and makes it a walker mover: a click swings it open or shut. The hull tapers, so
   * the axis leans with it, as the barrels do.
   */
  const hangHatchLeaf = (leafRoot: THREE.Object3D, plate: THREE.Mesh, y: number, theta: number, w: number, h: number) => {
    const lo = hullPoint(-w * 0.5, -h * 0.27, 0.054, y, theta);
    const hi = hullPoint(-w * 0.5, h * 0.27, 0.054, y, theta);
    const axis = hi.clone().sub(lo).normalize();
    const mid = lo.clone().add(hi).multiplyScalar(0.5);
    // Hinge frame: Y up the axis, X towards the leaf, Z = X x Y, which is out of the hull. A turn
    // about Y by a negative angle takes X towards Z: the free edge swings out.
    const toLeaf = hullPoint(0, 0, 0.02, y, theta).sub(mid);
    toLeaf.addScaledVector(axis, -toLeaf.dot(axis)).normalize();
    const out = new THREE.Vector3().crossVectors(toLeaf, axis);
    const hinge = new THREE.Group();
    hinge.name = 'rocketHatchHinge';
    hinge.position.copy(mid);
    hinge.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(toLeaf, axis, out));
    hinge.updateMatrix();
    group.add(hinge);
    hinges.add(hinge);

    const leaf = new THREE.Group();
    leaf.name = 'rocketHatchLeaf';
    hinge.add(leaf);
    const toHinge = hinge.matrix.clone().invert();
    for (const m of [...leafRoot.children]) {
      (m as THREE.Mesh).geometry.applyMatrix4(toHinge);
      leaf.add(m);
    }
    mergeStaticRocketMeshes(leaf, track);

    // The walker's solid: the plate's box in the leaf's frame (the lever stays inside its depth).
    plate.geometry.computeBoundingBox();
    const bb = plate.geometry.boundingBox!;
    const size = bb.getSize(new THREE.Vector3());
    const solid = track(new THREE.BoxGeometry(size.x, size.y, Math.max(size.z, 0.05)));
    solid.translate(...bb.getCenter(new THREE.Vector3()).toArray());
    // About 100 degrees: square to the hull and a little past, clear of the frame and the hull.
    const swing = hatchSwing(leaf, -1.75);
    markWalkerMover(leaf, { solid, use: swing.toggle });
    hatchSwings.push(swing.update);
  };

  /**
   * The lit entry nook behind an opening door: a small room inside the hull (floor, walls, ceiling,
   * an inner skin behind the hull with the doorway through it) and the foot of a stair rising along
   * one side into a stairwell. Built in the room's frame (X along the hull at the door, Y up, Z out
   * from the tower's axis) and set into the tower's. Surfaces run LAP past every joint, behind the
   * surface they meet, so no corner can crack open onto the hull's inside (it is not drawn).
   * Returns the lamp's night setter.
   */
  const addHatchNook = (o: HullOpening, spec: NookSpec): ((nightE: number) => void) => {
    const LINER = 0.04; // the inner skin, this far inside the hull
    const LAP = 0.008;
    const tx = new THREE.Vector3(Math.cos(o.theta), 0, -Math.sin(o.theta));
    const nz = new THREE.Vector3(Math.sin(o.theta), 0, Math.cos(o.theta));
    const up = new THREE.Vector3(0, 1, 0);
    const roomToTower = new THREE.Matrix4().makeBasis(tx, up, nz);

    const hw = spec.width / 2;
    const yF = o.y - o.h / 2 + 0.008; // level with the frame's sill lip
    const yC = yF + spec.height;
    const rL = (yy: number) => Math.max(0.18, rocketRadiusAtY(yy)) - LINER;
    const zFront = (x: number, yy: number) => Math.sqrt(rL(yy) ** 2 - x * x);
    const zB = rL(yF) - spec.depth;
    const s = spec.stairSide;
    // The stair: four steps up towards the back on the `s` side, under a stairwell to yS.
    const STEPS = 4, RUN = 0.14, RISE = 0.11, STAIR_W = 0.34;
    const sIn = hw - STAIR_W; // |X| of the stair's open side
    const zStair = zB + STEPS * RUN;
    const zMid = zB + 0.42; // the stairwell's front: the walker's head clears the ceiling on the top step
    const yS = yC + 0.62;

    const u: NookLightUniforms = {
      uNookLamp: { value: new THREE.Vector3() },
      uNookLampColor: { value: new THREE.Color() },
      uNookLampRange: { value: 1 },
      uNookOrigin: { value: new THREE.Vector3() },
      uNookT: { value: tx.clone() },
      uNookN: { value: nz.clone() },
      uNookBox: { value: new THREE.Vector4(-hw, hw, yF, yC) },
      uNookBack: { value: zB },
      uNookSky: { value: 0.42 },
    };
    const nookMat = (mat: THREE.MeshStandardMaterial) => {
      applyNookLight(mat, u);
      return track(mat);
    };
    const wallMat = nookMat(standardMaterial('rocket.nookWall', { map: hatchTex.map, normalMap: hatchTex.normalMap }));
    const trimMat = nookMat(standardMaterial('rocket.nookTrim', { map: hatchTex.map, normalMap: hatchTex.normalMap }));
    const floorMat = nookMat(standardMaterial('rocket.nookFloor', { map: finTex.map, normalMap: finTex.normalMap }));

    const put = (geo: THREE.BufferGeometry, mat: THREE.Material, castShadow = false) => {
      geo.applyMatrix4(roomToTower);
      const m = new THREE.Mesh(track(geo), mat);
      m.castShadow = castShadow;
      m.receiveShadow = true;
      group.add(m);
    };
    const lerp = THREE.MathUtils.lerp;
    // Painted walls: one hatch-steel tile per 0.9 m, the same on every face of a plane so faces
    // that overlap at a joint show the same paint. The rust deck: the fin maps at their own scale
    // (1.15 m x 2.84 m, clamped), a different patch for each piece.
    const wallUv = (a: number, b: number): [number, number] => [a / 0.9, b / 0.9];
    const deckUv = (a: number, b: number, ox: number, oy: number): [number, number] => [ox + a / 1.15, oy + b / 2.84];
    const V = (x: number, yy: number, z: number) => new THREE.Vector3(x, yy, z);

    // Floor, with its front edge along the inner skin.
    put(gridPatch(16, 6, (a, b, p) => { const x = lerp(-hw - LAP, hw + LAP, a); p.set(x, yF, lerp(zFront(x, yF) + LAP, zB - LAP, b)); },
      (p) => deckUv(p.x + hw, p.z - zB, 0.08, 0.1), V(0, 1, 0)), floorMat);
    // Ceiling: the front band across the room, the back band beside the stairwell (they overlap by
    // LAP; the same paint and normal, so the overlap cannot show).
    put(gridPatch(16, 4, (a, b, p) => { const x = lerp(-hw - LAP, hw + LAP, a); p.set(x, yC, lerp(zFront(x, yC) + LAP, zMid - LAP, b)); },
      (p) => wallUv(p.x, p.z), V(0, -1, 0)), wallMat);
    put(gridPatch(4, 4, (a, b, p) => p.set(lerp(-s * (hw + LAP), s * sIn, a), yC, lerp(zMid + LAP, zB - LAP, b)),
      (p) => wallUv(p.x, p.z), V(0, -1, 0)), wallMat);
    // Side walls; the stair side goes on up the stairwell.
    for (const side of [-1, 1]) {
      put(gridPatch(6, 6, (a, b, p) => { const yy = lerp(yF - LAP, yC + LAP, b); p.set(side * hw, yy, lerp(zB - LAP, zFront(side * hw, yy) + LAP, a)); },
        (p) => wallUv(p.z, p.y - yF), V(-side, 0, 0)), wallMat);
    }
    put(gridPatch(3, 4, (a, b, p) => p.set(s * hw, lerp(yC - LAP, yS + LAP, b), lerp(zB - LAP, zMid + LAP, a)),
      (p) => wallUv(p.z, p.y - yF), V(-s, 0, 0)), wallMat);
    // Back wall, and its stairwell part.
    put(gridPatch(6, 6, (a, b, p) => p.set(lerp(-hw - LAP, hw + LAP, a), lerp(yF - LAP, yC + LAP, b), zB),
      (p) => wallUv(p.x + hw, p.y - yF), V(0, 0, 1)), wallMat);
    put(gridPatch(3, 4, (a, b, p) => p.set(lerp(s * (sIn - LAP), s * (hw + LAP), a), lerp(yC - LAP, yS + LAP, b), zB),
      (p) => wallUv(p.x + hw, p.y - yF), V(0, 0, 1)), wallMat);
    // Stairwell: its open side, its front, its top.
    put(gridPatch(3, 4, (a, b, p) => p.set(s * sIn, lerp(yC - LAP, yS + LAP, b), lerp(zB - LAP, zMid + LAP, a)),
      (p) => wallUv(p.z, p.y - yF), V(s, 0, 0)), wallMat);
    put(gridPatch(3, 4, (a, b, p) => p.set(lerp(s * (sIn - LAP), s * (hw + LAP), a), lerp(yC - LAP, yS + LAP, b), zMid),
      (p) => wallUv(p.x + hw, p.y - yF), V(0, 0, -1)), wallMat);
    put(gridPatch(3, 3, (a, b, p) => p.set(lerp(s * (sIn - LAP), s * (hw + LAP), a), yS, lerp(zB - LAP, zMid + LAP, b)),
      (p) => wallUv(p.x, p.z), V(0, -1, 0)), wallMat);

    // The inner skin: the room's front, curved with the hull, with the doorway cut through it. The
    // cut is ragged by at most one cell; the inner coaming below covers it.
    const NU = 30, NV = 32;
    const half = 0.5 * Math.hypot((spec.width + 2 * LAP) / NU, (spec.height + 2 * LAP) / NV);
    const skinX = (a: number) => lerp(-hw - LAP, hw + LAP, a);
    const skinY = (b: number) => lerp(yF - LAP, yC + LAP, b);
    put(gridPatch(NU, NV, (a, b, p) => { const x = skinX(a), yy = skinY(b); p.set(x, yy, zFront(x, yy)); },
      (p) => wallUv(p.x + hw, p.y - yF), V(0, 0, -1),
      (a, b) => {
        const x = skinX(a), yy = skinY(b);
        const lx = Math.asin(x / rL(yy)) * Math.max(0.18, rocketRadiusAtY(yy));
        return roundedRectSdf(lx, yy - o.y, o.w / 2, o.h / 2, o.cr) > half + 0.003;
      }), wallMat);

    // The doorway's reveal: a sleeve round the opening from the inner skin out behind the frame, and
    // a riveted coaming on the inside, like the frame outside.
    const sleeve = new THREE.Shape(roundedRectPoints(o.w + 0.03, o.h + 0.03, o.cr + 0.015, false, 6, 6));
    sleeve.holes.push(new THREE.Path(roundedRectPoints(o.w + 0.002, o.h + 0.002, o.cr + 0.001, true, 6, 6)));
    const sleeveGeo = new THREE.ExtrudeGeometry(sleeve, { depth: 0.062, bevelEnabled: false });
    sleeveGeo.translate(0, 0, -LINER - 0.012);
    addHullLocalMesh(sleeveGeo, trimMat, o.y, o.theta, 0, 0, 0, false);
    const coaming = new THREE.Shape(roundedRectPoints(o.w + 0.13, o.h + 0.13, o.cr + 0.05, false, 6, 6));
    coaming.holes.push(new THREE.Path(roundedRectPoints(o.w + 0.004, o.h + 0.004, o.cr + 0.002, true, 6, 6)));
    const coamingGeo = new THREE.ExtrudeGeometry(coaming, {
      depth: 0.016,
      bevelEnabled: true,
      bevelSize: 0.004,
      bevelThickness: 0.004,
      bevelSegments: 2,
    });
    coamingGeo.translate(0, 0, -LINER - 0.018);
    addHullLocalMesh(coamingGeo, trimMat, o.y, o.theta, 0, 0, 0, false);
    addHullRivetRing(o.y, o.theta, o.w + 0.085, o.h + 0.085, o.cr + 0.035, -LINER - 0.022, 14, 0.0065, group, trimMat);

    // Runs of moulding on a wall: a profile (x out of the wall `outward`, y across the run) swept
    // `len` from `at`, along the wall (outward x up) or, `vertical`, up it.
    const addRun = (shape: THREE.Shape, mat: THREE.Material, at: THREE.Vector3, outward: THREE.Vector3, len: number, vertical = false) => {
      const geo = new THREE.ExtrudeGeometry(shape, { depth: len, bevelEnabled: false, curveSegments: 4 });
      const along = vertical ? up.clone() : new THREE.Vector3().crossVectors(outward, up);
      const across = new THREE.Vector3().crossVectors(along, outward);
      geo.applyMatrix4(new THREE.Matrix4().makeBasis(outward, across, along).setPosition(at));
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 0.9, uv.getY(i) / 0.9);
      put(geo, mat);
    };
    // Rivets: low domes on the trim, `out` proud of the wall.
    const rivet = (at: THREE.Vector3, outward: THREE.Vector3) => {
      const g = new THREE.SphereGeometry(0.0052, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2);
      g.scale(1, 0.6, 1);
      g.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(up, outward).normalize(), outward, new THREE.Vector3().crossVectors(new THREE.Vector3().crossVectors(up, outward).normalize(), outward)).setPosition(at));
      put(g, trimMat);
    };
    // Skirting: 50 mm tall, its top edge rolled, round the floor where it meets the walls.
    const skirt = new THREE.Shape();
    skirt.moveTo(-LAP, 0);
    skirt.lineTo(0.014, 0);
    skirt.lineTo(0.014, 0.036);
    skirt.quadraticCurveTo(0.014, 0.05, 0.0, 0.05);
    skirt.lineTo(-LAP, 0.05);
    skirt.closePath();
    const skirtY = yF - 0.004;
    // Non-stair wall, front to back (along = outward x up points back for the -s wall when s = 1).
    const farX = -s * hw;
    const farFront = zFront(farX, yF) + LAP;
    const sOut = V(s, 0, 0); // out of the far wall, into the room
    const alongFar = new THREE.Vector3().crossVectors(sOut, up).z; // +-1 along Z
    addRun(skirt, trimMat, V(farX, skirtY, alongFar > 0 ? zB - LAP : farFront), sOut, farFront - zB + LAP);
    // Back wall, from the far wall to the stair.
    const backOut = V(0, 0, 1);
    const alongBack = new THREE.Vector3().crossVectors(backOut, up).x; // -1: runs towards -X
    const backLen = hw + sIn + LAP;
    addRun(skirt, trimMat, V(alongBack < 0 ? (s > 0 ? s * sIn : hw + LAP) : (s > 0 ? -hw - LAP : -sIn), skirtY, zB), backOut, backLen);
    // Stair wall, in front of the stair.
    const nearX = s * hw;
    const nearFront = zFront(nearX, yF) + LAP;
    const nOut = V(-s, 0, 0);
    const alongNear = new THREE.Vector3().crossVectors(nOut, up).z;
    addRun(skirt, trimMat, V(nearX, skirtY, alongNear > 0 ? zStair : nearFront), nOut, nearFront - zStair);

    // The walls are plates: a riveted seam strap round the room at mid-height (it stops at the
    // stair) and a framing rib up each side wall, as in a ship's hull.
    const strap = new THREE.Shape();
    strap.moveTo(-LAP, -0.018);
    strap.lineTo(0.004, -0.018);
    strap.quadraticCurveTo(0.01, -0.018, 0.01, -0.012);
    strap.lineTo(0.01, 0.012);
    strap.quadraticCurveTo(0.01, 0.018, 0.004, 0.018);
    strap.lineTo(-LAP, 0.018);
    strap.closePath();
    const strapY = yF + 0.44;
    const runWithRivets = (at: THREE.Vector3, outward: THREE.Vector3, len: number, vertical = false) => {
      addRun(strap, trimMat, at, outward, len, vertical);
      const along = vertical ? up.clone() : new THREE.Vector3().crossVectors(outward, up);
      const n = Math.floor(len / 0.085);
      for (let i = 1; i < n; i++) {
        rivet(at.clone().addScaledVector(along, (i / n) * len).addScaledVector(outward, 0.0095), outward);
      }
    };
    runWithRivets(V(farX, strapY, alongFar > 0 ? zB - LAP : farFront), sOut, farFront - zB + LAP);
    runWithRivets(V(alongBack < 0 ? (s > 0 ? s * sIn : hw + LAP) : (s > 0 ? -hw - LAP : -sIn), strapY, zB), backOut, backLen);
    // On the stair side the strap would cross the treads' height: it starts in front of the stair.
    runWithRivets(V(nearX, strapY, alongNear > 0 ? zStair : nearFront), nOut, nearFront - zStair);
    const ribZ = zStair + (zFront(nearX, yF) - zStair) * 0.5;
    for (const [x, o] of [[farX, sOut], [nearX, nOut]] as const) {
      runWithRivets(V(x, yF - LAP, ribZ), o, yC - yF + 2 * LAP, true);
    }

    // The stair: rust-deck blocks with rolled nosings, a steel stringer along the open side.
    for (let k = 1; k <= STEPS; k++) {
      const z0 = zStair - (k - 1) * RUN + 0.002;
      const z1 = k === STEPS ? zB - LAP : zStair - k * RUN - 0.002;
      const top = yF + k * RISE;
      const bot = yF - LAP;
      const depth = z0 - z1;
      const shape = new THREE.Shape(roundedRectPoints(depth, top - bot, 0.014, false, 2, 4));
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: STAIR_W - 0.008,
        bevelEnabled: true,
        bevelSize: 0.004,
        bevelThickness: 0.004,
        bevelSegments: 2,
        curveSegments: 4,
      });
      geo.translate(0, 0, -(STAIR_W - 0.008) / 2);
      // Shape x runs back (towards -Z), extrusion across the stair: a proper rotation, no mirror.
      geo.applyMatrix4(new THREE.Matrix4().makeBasis(V(0, 0, -1), up, V(1, 0, 0)).setPosition(s * (sIn + hw) / 2 + LAP / 2 * s, (top + bot) / 2, (z0 + z1) / 2));
      // Tread texture: the deck maps at their own scale, a different patch per step.
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5 + uv.getX(i) / 1.15 + k * 0.07, 0.3 + uv.getY(i) / 2.84 + k * 0.05);
      put(geo, floorMat);
      // A rolled steel nosing on the tread's front edge (worn treads keep their edges in steel).
      const nosing = new THREE.CylinderGeometry(0.011, 0.011, STAIR_W - 0.01, 10);
      nosing.rotateZ(Math.PI / 2);
      nosing.translate(s * (sIn + hw) / 2, top - 0.007, z0 - 0.006);
      {
        const nuv = nosing.attributes.uv;
        for (let i = 0; i < nuv.count; i++) nuv.setXY(i, nuv.getX(i) * 0.1 + k * 0.13, nuv.getY(i) * 0.4);
      }
      put(nosing, trimMat);
    }
    const stringer = new THREE.Shape();
    stringer.moveTo(-(zStair + 0.03), yF - LAP);
    stringer.lineTo(-(zStair + 0.03), yF + 0.08);
    stringer.lineTo(-zB, yF + STEPS * RISE + 0.1);
    stringer.lineTo(-(zB - LAP), yF + STEPS * RISE + 0.1);
    stringer.lineTo(-(zB - LAP), yF - LAP);
    stringer.closePath();
    const stringerGeo = new THREE.ExtrudeGeometry(stringer, {
      depth: 0.012,
      bevelEnabled: true,
      bevelSize: 0.004,
      bevelThickness: 0.003,
      bevelSegments: 2,
    });
    // Shape x = -Z, so the basis's first axis is -Z (as for the steps); centred on the open side.
    stringerGeo.translate(0, 0, -0.006);
    stringerGeo.applyMatrix4(new THREE.Matrix4().makeBasis(V(0, 0, -1), up, V(1, 0, 0)).setPosition(s * (sIn - 0.011), 0, 0));
    {
      const uv = stringerGeo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 0.9, uv.getY(i) / 0.9);
    }
    put(stringerGeo, trimMat);
    // Rivets where the stringer is bolted to each step.
    for (let k = 1; k <= STEPS; k++) {
      const zc = zStair - (k - 0.5) * RUN;
      rivet(V(s * (sIn - 0.0205), yF + k * RISE - 0.05, zc), V(-s, 0, 0));
    }

    // The lamp: a caged bulkhead globe on the back wall, on the open side, where the doorway sees it.
    const lampX = -s * 0.2;
    const lampY = yF + 0.56;
    const plate = new THREE.CylinderGeometry(0.03, 0.034, 0.016, 18);
    plate.rotateX(Math.PI / 2);
    plate.translate(lampX, lampY, zB + 0.008);
    put(plate, trimMat);
    const globe = new THREE.SphereGeometry(0.022, 16, 12);
    globe.scale(1, 1.15, 0.85);
    globe.translate(lampX, lampY, zB + 0.03);
    put(globe, windowGlowMat);
    // The cage: two wire hoops over the globe, from the plate and back.
    for (const turn of [0, Math.PI / 2]) {
      const hoop = new THREE.TorusGeometry(0.03, 0.0028, 6, 20, Math.PI);
      hoop.rotateZ(turn);
      hoop.rotateX(Math.PI / 2);
      hoop.scale(1, 1, 1.5);
      hoop.translate(lampX, lampY, zB + 0.01);
      put(hoop, trimMat);
    }
    // The eyelid hood over the globe's top (it shades the ceiling: applyNookLight). A shell of two
    // faces, outside and in, since the walker sees it from below.
    for (const [r, inside] of [[0.038, false], [0.0365, true]] as const) {
      const hood = new THREE.SphereGeometry(r, 16, 6, 0, Math.PI, 0, Math.PI * 0.5);
      hood.scale(1, 0.8, 1.15);
      if (inside) {
        const idx = hood.index!;
        for (let i = 0; i < idx.count; i += 3) {
          const a = idx.getX(i + 1);
          idx.setX(i + 1, idx.getX(i + 2));
          idx.setX(i + 2, a);
        }
        const nrm = hood.attributes.normal;
        for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, -nrm.getX(i), -nrm.getY(i), -nrm.getZ(i));
      }
      hood.translate(lampX, lampY + 0.006, zB + 0.004);
      put(hood, trimMat);
    }
    u.uNookLamp.value.copy(V(lampX, lampY, zB + 0.07).applyMatrix4(roomToTower));

    return lampUniforms('light.rocketNook', u.uNookLampColor, u.uNookLampRange);
  };

  /**
   * Builds a true retro-rocket rounded-corner bulkhead airlock hatch door conformed seamlessly to the hull:
   *   - Riveted outer flange collar + beveled rounded-corner bulkhead coaming frame
   *   - Curved recessed steel hatch plate with stamped upper/lower bulkhead ribs
   *   - Heavy cylindrical barrel hinges (left) + machined dogging lever handle with escutcheon (right)
   *   - Optional machined bolted porthole, rounded transom viewport, and curved rolled-sheet rain visor hood!
   */
  const addHatchDoor = (
    y: number,
    theta: number,
    w: number,
    h: number,
    opts: { transomGlow?: boolean; portholeGlow?: boolean; awning?: boolean; nook?: NookSpec } = {}
  ) => {
    const cr = Math.min(w * 0.24, 0.095);
    // A door that opens builds its leaf and everything on it into its own group, to hang on the hinge.
    const leafRoot: THREE.Object3D = opts.nook ? new THREE.Group() : group;

    // 1) Riveted bulkhead mounting flange wrapping cleanly around the curved hull (non-overlapping inner cutout!)
    const flShape = new THREE.Shape(roundedRectPoints(w + 0.13, h + 0.13, cr + 0.05, false, 6, 6));
    flShape.holes.push(new THREE.Path(roundedRectPoints(w + 0.040, h + 0.040, Math.max(0.02, cr + 0.014), true, 6, 6)));
    const flGeo = new THREE.ExtrudeGeometry(flShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelSize: 0.005,
      bevelThickness: 0.005,
      bevelSegments: 2,
    });
    flGeo.translate(0, 0, -0.006);
    conformGeoToRocketHull(flGeo, y, theta);
    const flMesh = new THREE.Mesh(track(flGeo), weatheredSteelMat);
    flMesh.castShadow = true;
    flMesh.receiveShadow = true;
    group.add(flMesh);

    // 2) Heavy chamfered rounded-corner bulkhead coaming frame (zero boxy sticks, zero coplanar overlap with flange!)
    const frShape = new THREE.Shape(roundedRectPoints(w + 0.072, h + 0.072, cr + 0.028, false, 6, 6));
    frShape.holes.push(new THREE.Path(roundedRectPoints(w, h, cr, true, 6, 6)));
    const frGeo = new THREE.ExtrudeGeometry(frShape, {
      depth: 0.048,
      bevelEnabled: true,
      bevelSize: 0.010,
      bevelThickness: 0.010,
      bevelSegments: 3,
    });
    frGeo.translate(0, 0, 0.016);
    conformGeoToRocketHull(frGeo, y, theta);
    const frMesh = new THREE.Mesh(track(frGeo), weatheredSteelMat);
    frMesh.castShadow = true;
    frMesh.receiveShadow = true;
    group.add(frMesh);

    // 3) 14 perimeter rivets around the mounting flange
    addHullRivetRing(y, theta, w + 0.102, h + 0.102, cr + 0.04, 0.020, 14, 0.0078);

    // 4) Curved recessed steel hatch plate (subdivided rounded-corner leaf conformed to the hull).
    // A fixed leaf sits into the frame's bevel; one that swings needs to clear it, so it is cut 5 mm
    // inside the frame's inner wall all round (the frame's bevel brings that wall 10 mm into the opening).
    const leafInset = opts.nook ? 0.042 : 0.006;
    const leafShape = new THREE.Shape(roundedRectPoints(w - leafInset, h - leafInset, Math.max(0.02, cr - leafInset * 0.7), false, 6, 6));
    const leafGeo = new THREE.ExtrudeGeometry(leafShape, {
      depth: 0.024,
      bevelEnabled: true,
      bevelSize: 0.006,
      bevelThickness: 0.006,
      bevelSegments: 2,
    });
    // Normalize ExtrudeGeometry UVs cleanly into [0, 1] across the door face (eliminates negative-UV clamp streaking!)
    {
      const lPos = leafGeo.attributes.position;
      const lUv = leafGeo.attributes.uv;
      for (let i = 0; i < lPos.count; i++) {
        const px = lPos.getX(i);
        const py = lPos.getY(i);
        lUv.setXY(i, (px + w * 0.5) / w, (py + h * 0.5) / h);
      }
      lUv.needsUpdate = true;
    }
    leafGeo.translate(0, 0, 0.008);
    conformGeoToRocketHull(leafGeo, y, theta);
    const leafMesh = new THREE.Mesh(track(leafGeo), hatchSteelMat);
    leafMesh.castShadow = true;
    leafMesh.receiveShadow = true;
    leafRoot.add(leafMesh);

    // 5) Stamped recessed lower bulkhead stiffening panel (cleanly clear of the lever handle!)
    const panW = w * 0.60;
    const panH = h * 0.26;
    const panY = -h * 0.255;
    const panShape = new THREE.Shape(roundedRectPoints(panW, panH, 0.026, false, 8, 5));
    panShape.holes.push(new THREE.Path(roundedRectPoints(panW - 0.032, panH - 0.032, 0.012, true, 8, 5)));
    const panGeo = new THREE.ExtrudeGeometry(panShape, {
      depth: 0.010,
      bevelEnabled: true,
      bevelSize: 0.003,
      bevelThickness: 0.003,
      bevelSegments: 2,
    });
    addHullLocalMesh(panGeo, weatheredSteelMat, y, theta, 0, panY, 0.034, false, leafRoot);

    // 6) Two heavy cylindrical barrel hinges on the left bulkhead edge with mounting straps
    for (const hy of [-h * 0.27, h * 0.27]) {
      const barrel = new THREE.CylinderGeometry(0.015, 0.015, 0.082, 10);
      addHullLocalMesh(barrel, hardwareMat, y, theta, -w * 0.50, hy, 0.054, true);
      const strap = new THREE.BoxGeometry(0.068, 0.028, 0.012, 3, 1, 1);
      addHullLocalMesh(strap, weatheredSteelMat, y, theta, -w * 0.45, hy, 0.044, false, leafRoot);
    }

    // 7) Real machined spacecraft bulkhead lever handle (bolted escutcheon + rosette boss + horizontal ergonomic lever + rounded end caps!)
    const hx = w * 0.34;
    const hy = -h * 0.01;
    const escShape = new THREE.Shape(roundedRectPoints(0.040, 0.092, 0.016, false, 4, 6));
    const escGeo = new THREE.ExtrudeGeometry(escShape, {
      depth: 0.010,
      bevelEnabled: true,
      bevelSize: 0.003,
      bevelThickness: 0.003,
      bevelSegments: 2,
    });
    addHullLocalMesh(escGeo, weatheredSteelMat, y, theta, hx, hy, 0.036, false, leafRoot);

    // Top & bottom brass mounting screws on the escutcheon backplate
    for (const sy of [-0.032, 0.032]) {
      const screw = new THREE.SphereGeometry(0.0042, 8, 6);
      screw.scale(1, 1, 0.55);
      addHullLocalMesh(screw, hardwareMat, y, theta, hx, hy + sy, 0.049, false, leafRoot);
    }

    // Machined bronze collar rosette + solid spindle shaft
    const rosette = new THREE.CylinderGeometry(0.0145, 0.0165, 0.009, 14);
    rosette.rotateX(Math.PI * 0.5);
    addHullLocalMesh(rosette, hardwareMat, y, theta, hx, hy, 0.049, false, leafRoot);

    const spindle = new THREE.CylinderGeometry(0.0095, 0.0105, 0.026, 12);
    spindle.rotateX(Math.PI * 0.5);
    addHullLocalMesh(spindle, hardwareMat, y, theta, hx, hy, 0.060, false, leafRoot);

    // Smooth knuckle joint sphere seamlessly uniting spindle & lever (zero sharp open-tube cut!)
    const knuckle = new THREE.SphereGeometry(0.0112, 12, 10);
    addHullLocalMesh(knuckle, hardwareMat, y, theta, hx, hy, 0.072, true, leafRoot);

    // Ergonomic horizontal brushed-bronze door lever sweeping cleanly inward toward door center
    const leverCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.0, 0.0, 0.0),
      new THREE.Vector3(-0.028, 0.002, 0.005),
      new THREE.Vector3(-0.062, 0.001, 0.004),
      new THREE.Vector3(-0.082, -0.003, -0.004),
    ]);
    const leverGeo = new THREE.TubeGeometry(leverCurve, 14, 0.0085, 12, false);
    addHullLocalMesh(leverGeo, hardwareMat, y, theta, hx, hy, 0.072, true, leafRoot);

    // Machined rounded end cap closing the lever tip cleanly (no open hollow tube!)
    const tipCap = new THREE.SphereGeometry(0.0086, 10, 8);
    addHullLocalMesh(tipCap, hardwareMat, y, theta, hx - 0.082, hy - 0.003, 0.068, true, leafRoot);

    // 8) Optional rounded-corner bolted transom viewport (lower front entry door)
    if (opts.transomGlow) {
      const tw = w * 0.44;
      const th = h * 0.16;
      const ty = h * 0.22;
      const tCr = th * 0.34;
      const tShape = new THREE.Shape(roundedRectPoints(tw + 0.042, th + 0.042, tCr + 0.016, false, 8, 6));
      tShape.holes.push(new THREE.Path(roundedRectPoints(tw, th, tCr, true, 8, 6)));
      const tGeo = new THREE.ExtrudeGeometry(tShape, {
        depth: 0.022,
        bevelEnabled: true,
        bevelSize: 0.005,
        bevelThickness: 0.005,
        bevelSegments: 2,
      });
      addHullLocalMesh(tGeo, hardwareMat, y, theta, 0, ty, 0.036, true, leafRoot);
      const tGlass = new THREE.PlaneGeometry(tw + 0.008, th + 0.008, 6, 4);
      addHullLocalMesh(tGlass, windowGlowMat, y, theta, 0, ty, 0.044, false, leafRoot);
      addHullRivetRing(y + ty, theta, tw + 0.026, th + 0.026, tCr + 0.009, 0.062, 6, 0.005, leafRoot);
    }

    // 9) Optional smooth machined bolted circular porthole (upper-right door & balcony door!)
    if (opts.portholeGlow) {
      addMachinedPorthole(y, theta, 0, h * 0.19, 0.036, Math.min(w * 0.20, 0.068), leafRoot);
    }

    // 10) Optional curved rolled-steel rain visor hood with clean underside gusset brackets (ZERO pokethrough!)
    if (opts.awning) {
      const hoodW = w + 0.18;
      // Arched sheet-metal cross-section in (z = outward projection, y = vertical curve)
      const hoodProfile = new THREE.Shape();
      hoodProfile.moveTo(0.0, 0.055);
      hoodProfile.quadraticCurveTo(0.18, 0.048, 0.35, -0.028);
      hoodProfile.lineTo(0.365, -0.048); // rolled rain drip lip!
      hoodProfile.lineTo(0.345, -0.056);
      hoodProfile.lineTo(0.330, -0.038);
      hoodProfile.quadraticCurveTo(0.17, 0.028, 0.0, 0.035);
      hoodProfile.closePath();
      const hoodGeo = new THREE.ExtrudeGeometry(hoodProfile, {
        depth: hoodW,
        curveSegments: 14,
        bevelEnabled: true,
        bevelSize: 0.004,
        bevelThickness: 0.004,
        bevelSegments: 2,
      });
      // Rotate so profile X -> +Z (outward), profile Y -> +Y (up), extrude Z -> X (width centered at 0)
      hoodGeo.translate(0, 0, -hoodW * 0.5);
      hoodGeo.rotateY(-Math.PI * 0.5);
      // Normalize visor hood UVs into [0, 1] so curved sheet-iron rust never clamp-streaks!
      {
        const hPos = hoodGeo.attributes.position;
        const hUv = hoodGeo.attributes.uv;
        for (let i = 0; i < hPos.count; i++) {
          hUv.setXY(
            i,
            Math.max(0, Math.min(1, (hPos.getX(i) + hoodW * 0.5) / hoodW)),
            Math.max(0, Math.min(1, hPos.getZ(i) / 0.38))
          );
        }
        hUv.needsUpdate = true;
      }
      addHullLocalMesh(hoodGeo, deckRustMat, y, theta, 0, h * 0.54, 0.005, true);

      // Two clean triangular welded steel gusset brackets tucked strictly UNDERNEATH the visor hood!
      const gusShape = new THREE.Shape();
      gusShape.moveTo(0.02, 0.030);
      gusShape.lineTo(0.24, -0.008);
      gusShape.lineTo(0.02, -0.145);
      gusShape.closePath();
      const gusGeoBase = new THREE.ExtrudeGeometry(gusShape, {
        depth: 0.014,
        bevelEnabled: true,
        bevelSize: 0.002,
        bevelThickness: 0.002,
        bevelSegments: 1,
      });
      gusGeoBase.translate(0, 0, -0.007);
      gusGeoBase.rotateY(-Math.PI * 0.5);
      for (const bx of [-w * 0.44, w * 0.44]) {
        addHullLocalMesh(gusGeoBase.clone(), weatheredSteelMat, y, theta, bx, h * 0.54, 0.005, true);
      }
      gusGeoBase.dispose();
    }

    if (opts.nook) {
      hangHatchLeaf(leafRoot, leafMesh, y, theta, w, h);
      const opening = { y, theta, w, h, cr };
      hullOpenings.push(opening);
      nookLamps.push(addHatchNook(opening, opts.nook));
    }
  };

  // Lower front entry bulkhead hatch door seated cleanly RIGHT ABOVE the threshold stoop (y = 1.00, flange clears stoop top 0.57!)
  // It opens on a click (first person) onto a lit entry nook with the foot of a stair up the right side.
  addHatchDoor(1.00, -0.18, 0.46, 0.72, { transomGlow: true, nook: { width: 0.86, height: 0.88, depth: 0.9, stairSide: 1 } });
  // Mid-right weathered bulkhead hatch door opening onto curved mid-right landing (theta = 0.42)
  addHatchDoor(2.42, 0.42, 0.46, 0.68);
  // Upper-right bulkhead hatch door with machined porthole & curved sheet-metal rain visor (theta = 1.18)
  yield; // a repaint point for slow CPUs (~130 ms tasks on a 4x throttled CPU, measured 2026-12-04)
  addHatchDoor(4.36, 1.18, 0.38, 0.62, { portholeGlow: true, awning: true });
  // Upper-left viewing balcony bulkhead door with glowing machined porthole (theta = -1.46, flange clears deck cleanly!)
  addHatchDoor(4.40, -1.46, 0.38, 0.60, { portholeGlow: true });
  // The doors that open need a real hole in the hull behind them (the lathe is a closed shell).
  if (hullOpenings.length) {
    hullMesh.geometry = track(cutLatheOpenings(hullGeo, HULL_SEGMENTS, hullOpenings, rocketRadiusAtY));
    hullGeo.dispose();
  }

  // Caged marine brass bulkhead porch sconce lamps beside the lower entry & mid-right stairwell doors!
  const addBulkheadSconce = (y: number, theta: number) => {
    const base = new THREE.CylinderGeometry(0.036, 0.042, 0.024, 12);
    base.rotateX(Math.PI * 0.5);
    addHullLocalMesh(base, hardwareMat, y, theta, 0, 0, 0.010, false);
    const bulb = new THREE.SphereGeometry(0.024, 10, 8);
    bulb.scale(1, 1.15, 0.85);
    addHullLocalMesh(bulb, windowGlowMat, y, theta, 0, 0, 0.032, false);
    const cageRing = new THREE.TorusGeometry(0.028, 0.004, 6, 12);
    addHullLocalMesh(cageRing, hardwareMat, y, theta, 0, 0, 0.036, false);
    const hood = new THREE.SphereGeometry(0.034, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.45);
    hood.rotateX(-Math.PI * 0.15);
    addHullLocalMesh(hood, weatheredSteelMat, y, theta, 0, 0.014, 0.028, false);
  };
  addBulkheadSconce(1.18, 0.16);  // beside lowered front entry door
  addBulkheadSconce(2.60, 0.12);  // beside mid-right stairwell door

  yield;

  // =========================================================================
  // 5. UPPER-LEFT VIEWING BALCONY + BOLTED NOSE SERVICE HATCH + REAL CURVED LADDER
  // =========================================================================
  const balconySeat = new THREE.Group();
  balconySeat.name = 'rocketBalconySeat';
  {
    const balcY = 4.02;
    const balcAng = -1.46;
    const bg = new THREE.Group();
    bg.position.set(0, balcY, 0);
    bg.rotation.y = balcAng;

    const rHull = rocketRadiusAtY(balcY);
    const deckOuter = rHull + 0.66;
    const deckW = 0.92;
    const hw = deckW * 0.5;

    // The +X half of the deck is free: the vent and the ladder are on -X, the door is at X = 0.
    // 0.034 is the top of the deck plate. The seat looks out over the rail, turned a little to the door side.
    balconySeat.position.set(0.24, 0.034, rHull + 0.36);
    balconySeat.rotation.y = -0.3;
    bg.add(balconySeat);

    // 1) Hull-conforming extruded balcony deck plate (inner edge follows exact circle r = rHull - 0.05!)
    const deckShape = new THREE.Shape();
    deckShape.moveTo(-hw, deckOuter);
    deckShape.lineTo(hw, deckOuter);
    const innerSteps = 12;
    for (let i = 0; i <= innerSteps; i++) {
      const x = hw - (i / innerSteps) * deckW;
      const zCurve = Math.sqrt(Math.max(0.04, rHull * rHull - x * x)) - 0.045;
      deckShape.lineTo(x, zCurve);
    }
    deckShape.closePath();

    const deckGeo = track(
      new THREE.ExtrudeGeometry(deckShape, {
        depth: 0.052,
        bevelEnabled: true,
        bevelSize: 0.008,
        bevelThickness: 0.008,
        bevelSegments: 2,
      })
    );
    deckGeo.rotateX(Math.PI * 0.5);
    deckGeo.translate(0, 0.026, 0);
    const deckMesh = new THREE.Mesh(deckGeo, deckRustMat);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    bg.add(deckMesh);

    // 2) Proud perimeter dark-steel C-channel edge trim (cleanly taller than deck ±0.034 & non-overlapping corners!)
    const frontTrim = new THREE.Mesh(track(new THREE.BoxGeometry(deckW + 0.048, 0.080, 0.024)), weatheredSteelMat);
    frontTrim.position.set(0, 0.0, deckOuter + 0.018);
    bg.add(frontTrim);
    for (const sx of [-hw - 0.014, hw + 0.014]) {
      const zIn = Math.sqrt(Math.max(0.04, rHull * rHull - hw * hw)) - 0.02;
      const sideLen = Math.max(0.05, deckOuter + 0.004 - zIn);
      const sideTrim = new THREE.Mesh(track(new THREE.BoxGeometry(0.024, 0.080, sideLen)), weatheredSteelMat);
      sideTrim.position.set(sx, 0.0, zIn + sideLen * 0.5);
      bg.add(sideTrim);
    }
    for (const sx of [-0.28, 0.28]) {
      const topP = new THREE.Vector3(sx, -0.02, deckOuter - 0.10);
      const botY = -0.58;
      const botR = rocketRadiusAtY(balcY + botY);
      const botZ = Math.sqrt(Math.max(0.04, botR * botR - sx * sx)) - 0.02;
      const botP = new THREE.Vector3(sx, botY, botZ);
      const dir = new THREE.Vector3().subVectors(topP, botP);
      const brace = new THREE.Mesh(track(new THREE.CylinderGeometry(0.018, 0.018, dir.length(), 8)), weatheredSteelMat);
      brace.position.copy(botP).addScaledVector(dir, 0.5);
      brace.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      brace.castShadow = true;
      bg.add(brace);
      // Welded mounting flange pad on hull at foot of knee brace
      const pad = new THREE.Mesh(track(new THREE.CylinderGeometry(0.044, 0.048, 0.020, 10)), hardwareMat);
      pad.position.copy(botP).add(new THREE.Vector3(0, 0, 0.015));
      pad.rotation.x = Math.PI * 0.5;
      bg.add(pad);
    }

    // 3) Continuous welded tubular steel railing returning cleanly into the rocket hull wall on both sides!
    const railH = 0.30;
    const zSideIn = Math.sqrt(Math.max(0.04, rHull * rHull - (hw - 0.03) * (hw - 0.03))) - 0.02;
    const railPath: THREE.Vector3[] = [
      new THREE.Vector3(-hw + 0.03, railH, zSideIn),
      new THREE.Vector3(-hw + 0.03, railH, deckOuter - 0.03),
      new THREE.Vector3(0, railH, deckOuter - 0.03),
      new THREE.Vector3(hw - 0.03, railH, deckOuter - 0.03),
      new THREE.Vector3(hw - 0.03, railH, zSideIn),
    ];
    for (const [rh, rad] of [[railH, 0.0072], [railH * 0.5, 0.0046]] as Array<[number, number]>) {
      for (let i = 0; i < railPath.length - 1; i++) {
        const p0 = railPath[i].clone().setY(rh);
        const p1 = railPath[i + 1].clone().setY(rh);
        const seg = new THREE.Vector3().subVectors(p1, p0);
        const tube = new THREE.Mesh(track(new THREE.CylinderGeometry(rad, rad, seg.length(), 8)), weatheredSteelMat);
        tube.position.copy(p0).addScaledVector(seg, 0.5);
        tube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), seg.clone().normalize());
        bg.add(tube);
      }
    }
    const stanchionPts: Array<[number, number]> = [
      [-hw + 0.03, zSideIn + 0.10],
      [-hw + 0.03, deckOuter - 0.03],
      [0, deckOuter - 0.03],
      [hw - 0.03, deckOuter - 0.03],
      [hw - 0.03, zSideIn + 0.10],
    ];
    for (const [px, pz] of stanchionPts) {
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0062, 0.0062, railH, 8)), weatheredSteelMat);
      post.position.set(px, railH * 0.5 + 0.02, pz);
      bg.add(post);
      const basePlate = new THREE.Mesh(track(new THREE.CylinderGeometry(0.022, 0.024, 0.012, 8)), hardwareMat);
      basePlate.position.set(px, 0.032, pz);
      bg.add(basePlate);
    }

    // 4) Miniature riveted cast-iron deck ventilation chimney with base collar & conical rain cap
    const vx = -hw + 0.18;
    const vz = deckOuter - 0.16;
    const ventBase = new THREE.Mesh(track(new THREE.CylinderGeometry(0.068, 0.078, 0.026, 14)), hardwareMat);
    ventBase.position.set(vx, 0.04, vz);
    const ventPipe = new THREE.Mesh(track(new THREE.CylinderGeometry(0.048, 0.054, 0.21, 14)), weatheredSteelMat);
    ventPipe.position.set(vx, 0.15, vz);
    ventPipe.castShadow = true;
    const ventCap = new THREE.Mesh(track(new THREE.ConeGeometry(0.082, 0.052, 14)), deckRustMat);
    ventCap.position.set(vx, 0.285, vz);
    ventCap.castShadow = true;
    for (let s = 0; s < 3; s++) {
      const a = (s / 3) * Math.PI * 2;
      const strut = new THREE.Mesh(track(new THREE.CylinderGeometry(0.005, 0.005, 0.042, 5)), hardwareMat);
      strut.position.set(vx + Math.cos(a) * 0.036, 0.26, vz + Math.sin(a) * 0.036);
      bg.add(strut);
    }
    bg.add(ventBase, ventPipe, ventCap);

    group.add(bg);

    // 5) REAL CIRCULAR BOLTED NOSE-CONE SERVICE HATCH (y = 5.14, theta = -1.80) + REAL CURVED ACCESS LADDER!
    //    Ladder rises squarely from inside the balcony deck (between railing & door) cleanly up to the bolted inspection hatch!
    const hatchY = 5.14;
    const hatchTh = -1.80;
    {
      // Heavy circular bolted inspection hatch housing conformed directly to the upper ogive cone
      const hOuter = 0.195;
      const hInner = 0.145;
      const hRing = new THREE.Shape();
      hRing.absarc(0, 0, hOuter, 0, Math.PI * 2, false);
      const hHole = new THREE.Path();
      hHole.absarc(0, 0, hInner, 0, Math.PI * 2, true);
      hRing.holes.push(hHole);
      const hCollarGeo = new THREE.ExtrudeGeometry(hRing, {
        depth: 0.036,
        curveSegments: 24,
        bevelEnabled: true,
        bevelSize: 0.007,
        bevelThickness: 0.007,
        bevelSegments: 2,
      });
      addHullLocalMesh(hCollarGeo, weatheredSteelMat, hatchY, hatchTh, 0, 0, -0.004, true);

      // Domed steel hatch cover lid
      const lidGeo = new THREE.SphereGeometry(hInner * 1.04, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.35);
      lidGeo.rotateX(Math.PI * 0.5);
      lidGeo.scale(1, 1, 0.42);
      addHullLocalMesh(lidGeo, hatchSteelMat, hatchY, hatchTh, 0, 0, 0.010, true);

      // 10 perimeter mounting bolts around the collar
      for (let b = 0; b < 10; b++) {
        const a = (b / 10) * Math.PI * 2;
        const bGeo = new THREE.SphereGeometry(0.007, 6, 5);
        bGeo.scale(1, 1, 0.6);
        addHullLocalMesh(
          bGeo,
          hardwareMat,
          hatchY,
          hatchTh,
          Math.cos(a) * 0.172,
          Math.sin(a) * 0.172,
          0.034,
          false
        );
      }

      // Central bronze spoked dogging handwheel on the inspection hatch
      const wheelRing = new THREE.TorusGeometry(0.062, 0.009, 8, 20);
      addHullLocalMesh(wheelRing, hardwareMat, hatchY, hatchTh, 0, 0, 0.062, true);
      const wheelHub = new THREE.CylinderGeometry(0.015, 0.015, 0.030, 8);
      wheelHub.rotateX(Math.PI * 0.5);
      addHullLocalMesh(wheelHub, hardwareMat, hatchY, hatchTh, 0, 0, 0.050, false);
      for (let sp = 0; sp < 4; sp++) {
        const spoke = new THREE.CylinderGeometry(0.0055, 0.0055, 0.116, 6);
        spoke.rotateZ((sp * Math.PI) / 4);
        addHullLocalMesh(spoke, hardwareMat, hatchY, hatchTh, 0, 0, 0.062, false);
      }
      // Side barrel hinge on the circular hatch
      const hHinge = new THREE.CylinderGeometry(0.014, 0.014, 0.064, 8);
      addHullLocalMesh(hHinge, hardwareMat, hatchY, hatchTh, -hOuter * 0.95, 0, 0.032, false);
    }

    // Real hull-hugging curved tubular access ladder rising squarely off the balcony deck up to the service hatch!
    {
      const ladderTh = hatchTh; // aligned directly underneath the bolted inspection hatch, cleanly inside the balcony rail!
      const halfSpanArc = 0.105; // 21 cm clear rung width
      const standoff = 0.068;
      const yBot = balcY + 0.03;
      const yTop = hatchY - 0.16;
      const sampleStile = (side: -1 | 1): THREE.Vector3[] => {
        const pts: THREE.Vector3[] = [];
        const steps = 12;
        for (let i = 0; i <= steps; i++) {
          const f = i / steps;
          const y = yBot + (yTop - yBot) * f;
          const rHullY = rocketRadiusAtY(y);
          const th = ladderTh + (side * halfSpanArc) / Math.max(0.3, rHullY);
          const r = rHullY + standoff;
          pts.push(new THREE.Vector3(Math.sin(th) * r, y, Math.cos(th) * r));
        }
        // Top ergonomic grab-loop curving cleanly back into the rocket hull beside the hatch!
        const rTop = rocketRadiusAtY(yTop + 0.05);
        const thTop = ladderTh + (side * halfSpanArc) / Math.max(0.3, rTop);
        pts.push(new THREE.Vector3(Math.sin(thTop) * (rTop + standoff * 0.75), yTop + 0.06, Math.cos(thTop) * (rTop + standoff * 0.75)));
        pts.push(new THREE.Vector3(Math.sin(thTop) * (rTop - 0.01), yTop + 0.07, Math.cos(thTop) * (rTop - 0.01)));
        return pts;
      };

      for (const side of [-1, 1] as const) {
        const pts = sampleStile(side);
        const stileGeo = track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 22, 0.010, 8, false));
        const stileMesh = new THREE.Mesh(stileGeo, weatheredSteelMat);
        stileMesh.castShadow = true;
        group.add(stileMesh);

        // Structural standoff mounting brackets bolting the stile cleanly into the hull at 3 heights
        for (const frac of [0.12, 0.50, 0.88]) {
          const y = yBot + (yTop - yBot) * frac;
          const rHullY = rocketRadiusAtY(y);
          const th = ladderTh + (side * halfSpanArc) / Math.max(0.3, rHullY);
          const pIn = new THREE.Vector3(Math.sin(th) * (rHullY - 0.008), y, Math.cos(th) * (rHullY - 0.008));
          const pOut = new THREE.Vector3(Math.sin(th) * (rHullY + standoff), y, Math.cos(th) * (rHullY + standoff));
          const dv = new THREE.Vector3().subVectors(pOut, pIn);
          const brk = new THREE.Mesh(track(new THREE.CylinderGeometry(0.007, 0.007, dv.length(), 6)), hardwareMat);
          brk.position.copy(pIn).addScaledVector(dv, 0.5);
          brk.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
          group.add(brk);
          const pad = new THREE.Mesh(track(new THREE.CylinderGeometry(0.018, 0.018, 0.008, 8)), hardwareMat);
          pad.position.set(Math.sin(th) * (rHullY + 0.002), y, Math.cos(th) * (rHullY + 0.002));
          pad.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
          group.add(pad);
        }
      }

      // 7 crisp cylindrical steel rungs cleanly spanning stile-to-stile
      const rungCount = 7;
      for (let i = 0; i < rungCount; i++) {
        const f = (i + 0.6) / (rungCount + 0.4);
        const y = yBot + (yTop - yBot) * f;
        const rHullY = rocketRadiusAtY(y);
        const r = rHullY + standoff;
        const thL = ladderTh - halfSpanArc / Math.max(0.3, rHullY);
        const thR = ladderTh + halfSpanArc / Math.max(0.3, rHullY);
        const pL = new THREE.Vector3(Math.sin(thL) * r, y, Math.cos(thL) * r);
        const pR = new THREE.Vector3(Math.sin(thR) * r, y, Math.cos(thR) * r);
        const dv = new THREE.Vector3().subVectors(pR, pL);
        const rung = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0075, 0.0075, dv.length(), 8)), weatheredSteelMat);
        rung.position.copy(pL).addScaledVector(dv, 0.5);
        rung.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
        rung.castShadow = true;
        group.add(rung);
      }
    }
  }

  // =========================================================================
  // 6. SPIRAL STAIR: TWO FLIGHTS OF EVEN STEPS BETWEEN THREE CURVED LANDINGS
  // =========================================================================
  {
    const railH = 0.265;

    // Tread width flares from 0.32 on the left/rear flank to 0.48 on the right. 0.32 is the least
    // the walker passes on: its body is 0.28 across (firstPerson.ts PLAYER_RADIUS) between hull and rail.
    const treadWidthAt = (th: number) => {
      const rightness = Math.max(0, Math.sin(th));
      return 0.32 + 0.16 * Math.pow(rightness, 0.72);
    };

    /**
     * Builds ONE monolithic, watertight curved ring-sector landing deck (ZERO overlapping boxes, ZERO z-fighting!)
     * spanning strictly [thStart .. thEnd] at elevation yDeck, plus knee braces underneath.
     */
    const buildSeamlessArcLanding = (yDeck: number, thStart: number, thEnd: number, segs: number) => {
      const rHull = rocketRadiusAtY(yDeck);
      const rIn = rHull - 0.05;
      const shape = new THREE.Shape();
      // ExtrudeGeometry rotated +PI/2 around X maps shape (x, y) -> world (x, z),
      // so shapeX = sin(th)*r, shapeY = cos(th)*r!
      for (let i = 0; i <= segs; i++) {
        const th = thStart + (thEnd - thStart) * (i / segs);
        const rOut = rHull + 0.012 + treadWidthAt(th);
        const sx = Math.sin(th) * rOut;
        const sy = Math.cos(th) * rOut;
        if (i === 0) shape.moveTo(sx, sy);
        else shape.lineTo(sx, sy);
      }
      for (let i = segs; i >= 0; i--) {
        const th = thStart + (thEnd - thStart) * (i / segs);
        shape.lineTo(Math.sin(th) * rIn, Math.cos(th) * rIn);
      }
      shape.closePath();

      const deckGeo = track(
        new THREE.ExtrudeGeometry(shape, {
          depth: 0.044,
          bevelEnabled: true,
          bevelSize: 0.005,
          bevelThickness: 0.005,
          bevelSegments: 2,
        })
      );
      deckGeo.rotateX(Math.PI * 0.5);
      deckGeo.translate(0, yDeck + 0.022, 0);
      // Clean world-meter UVs so weathered plank/iron grain flows smoothly with zero stretching
      {
        const p = deckGeo.attributes.position;
        const u = deckGeo.attributes.uv;
        for (let i = 0; i < p.count; i++) {
          u.setXY(i, p.getX(i) * 0.55 + 0.5, p.getZ(i) * 0.55 + 0.5);
        }
        u.needsUpdate = true;
      }
      const deckMesh = new THREE.Mesh(deckGeo, deckRustMat);
      deckMesh.castShadow = true;
      deckMesh.receiveShadow = true;
      group.add(deckMesh);

      // Diagonal knee braces into the hull: two on a short landing, and about one per 0.6 rad on
      // the long rear one, so no stretch of deck hangs on the stringer alone.
      const braces = Math.max(2, Math.round((thEnd - thStart) / 0.6));
      for (let b = 0; b < braces; b++) {
        const frac = 0.22 + 0.56 * (b / (braces - 1));
        const th = thStart + (thEnd - thStart) * frac;
        const tw = treadWidthAt(th);
        const rTop = rHull + tw * 0.76;
        const botY = yDeck - 0.36;
        const rBot = rocketRadiusAtY(botY) - 0.015;
        const pTop = new THREE.Vector3(Math.sin(th) * rTop, yDeck - 0.02, Math.cos(th) * rTop);
        const pBot = new THREE.Vector3(Math.sin(th) * rBot, botY, Math.cos(th) * rBot);
        const dv = new THREE.Vector3().subVectors(pTop, pBot);
        const brace = new THREE.Mesh(track(new THREE.CylinderGeometry(0.015, 0.015, dv.length(), 7)), weatheredSteelMat);
        brace.position.copy(pBot).addScaledVector(dv, 0.5);
        brace.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.clone().normalize());
        brace.castShadow = true;
        group.add(brace);
      }
    };

    /**
     * Builds a single trapezoidal radial wedge tread matching exact local inner/outer arc widths!
     */
    const addWedgeTread = (sy: number, th0: number, th1: number, rIn: number, rOut: number) => {
      const sh = new THREE.Shape();
      sh.moveTo(Math.sin(th0) * rIn, Math.cos(th0) * rIn);
      sh.lineTo(Math.sin(th0) * rOut, Math.cos(th0) * rOut);
      sh.lineTo(Math.sin(th1) * rOut, Math.cos(th1) * rOut);
      sh.lineTo(Math.sin(th1) * rIn, Math.cos(th1) * rIn);
      sh.closePath();
      const g = track(
        new THREE.ExtrudeGeometry(sh, {
          depth: 0.026,
          bevelEnabled: true,
          bevelSize: 0.003,
          bevelThickness: 0.003,
          bevelSegments: 1,
        })
      );
      g.rotateX(Math.PI * 0.5);
      g.translate(0, sy + 0.013, 0);
      const m = new THREE.Mesh(g, deckRustMat);
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    };

    // Disjoint angular ranges, so no deck or tread lies on another:
    //   1) Lower landing : theta in [0.14 .. 0.70] at y = 2.02 (outside the mid-right door at theta = 0.42)
    //   2) Flight 1, rear landing, flight 2 : theta in [0.70 .. 2*PI + 0.94], y = 2.02 -> 4.00
    //   3) Upper landing : theta in [0.94 .. 1.54] at y = 4.00 (outside the upper-right awning door at theta = 1.18)
    const lowTh0 = 0.14;
    const lowTh1 = 0.70;
    const lowY = 2.02;

    const upTh0 = 0.94;
    const upTh1 = 1.54;
    const upY = 4.00;

    // Every step rises the same: 30 risers of 6.6 cm (the doors are 0.72 high), so each tread
    // is its own step with an open gap under the next. 28 treads of stepTh each; the angle the
    // two flights do not use is the rear landing. stepTh is held by what flight 2 passes:
    //   middle window (flange bottom 3.33 at theta -0.16): top rail 3.14 there, 0.19 under it
    //   mid-right door (top frame 2.76 at theta 0.42): stair underside 3.47 above it, 0.71 clear
    // A wider step lifts the rail into the window, a narrower one brings the stair down onto the door.
    // Flight 1 has 10 treads so the rear landing (deck top 2.77) keeps the walker's head (0.60 tall)
    // under the feet of the balcony's knee braces (3.39 on the hull at theta -1.46).
    // scratch/rocket/stair.mjs measures all of it in the built scene.
    const risers = 30;
    const rise = (upY - lowY) / risers;
    const stepTh = 0.066;
    const flight1Treads = 10;
    const flight2Treads = risers - 2 - flight1Treads;
    const thEnd = Math.PI * 2 + upTh0;
    const midTh0 = lowTh1 + flight1Treads * stepTh;
    const midTh1 = thEnd - flight2Treads * stepTh;
    const midY = lowY + (flight1Treads + 1) * rise;

    buildSeamlessArcLanding(lowY, lowTh0, lowTh1, 10);
    buildSeamlessArcLanding(midY, midTh0, midTh1, Math.ceil((midTh1 - midTh0) / 0.056));
    buildSeamlessArcLanding(upY, upTh0, upTh1, 10);

    // One unbroken top rail, mid rail and outer stringer across all three landings and both flights.
    const outerRailPts: THREE.Vector3[] = [];
    const midRailPts: THREE.Vector3[] = [];
    const stringerPts: THREE.Vector3[] = [];

    const pushPost = (th: number, rOut: number, yBase: number) => {
      const post = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.0052, 0.0052, railH + 0.016, 6)),
        weatheredSteelMat
      );
      post.position.set(Math.sin(th) * rOut, yBase + railH * 0.5, Math.cos(th) * rOut);
      group.add(post);
    };

    // Short horizontal bars that end the two outer rails in the hull wall
    const addRailWallReturn = (th: number, yBase: number) => {
      const rIn = rocketRadiusAtY(yBase) - 0.02;
      const rOut = rocketRadiusAtY(yBase) + 0.012 + treadWidthAt(th);
      const len = rOut - rIn;
      const rMid = (rIn + rOut) * 0.5;
      for (const [rh, rad] of [[railH, 0.0072], [railH * 0.5, 0.0046]] as Array<[number, number]>) {
        const bar = new THREE.Mesh(track(new THREE.CylinderGeometry(rad, rad, len, 6)), weatheredSteelMat);
        bar.position.set(Math.sin(th) * rMid, yBase + rh, Math.cos(th) * rMid);
        bar.rotation.order = 'YXZ';
        bar.rotation.y = th;
        bar.rotation.x = Math.PI * 0.5;
        group.add(bar);
      }
    };

    // Rail points along a landing's rim in even steps over [th0 .. th1], a post at every second
    // point. An end that meets a flight is skipped: the flight brings the point there.
    const pushLandingRim = (th0: number, th1: number, y: number, rimOffset: number, stringerDrop: number, skipStart: boolean, skipEnd: boolean) => {
      const segs = Math.round((th1 - th0) / 0.093);
      for (let i = skipStart ? 1 : 0; i <= segs - (skipEnd ? 1 : 0); i++) {
        const th = th0 + (th1 - th0) * (i / segs);
        const rOut = rocketRadiusAtY(y) + rimOffset + treadWidthAt(th);
        outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, y + railH, Math.cos(th) * rOut));
        midRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, y + railH * 0.5, Math.cos(th) * rOut));
        stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, y - stringerDrop, Math.cos(th) * rOut));
        if (i % 2 === 0) pushPost(th, rOut, y);
      }
    };

    // A flight of `treads` steps from the landing at yFrom (its edge at th0) to the landing one
    // riser above the last tread. The rail and stringer pass each tread edge at the mean of the
    // two levels it divides, so they run parallel to the nosings and ease onto both landings.
    const buildFlight = (th0: number, yFrom: number, treads: number) => {
      for (let i = 0; i <= treads; i++) {
        const th = th0 + i * stepTh;
        const yEdge = yFrom + (i + 0.5) * rise;
        const rIn = rocketRadiusAtY(yEdge) + 0.004;
        const rOut = rIn + treadWidthAt(th);
        outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, yEdge + railH, Math.cos(th) * rOut));
        midRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, yEdge + railH * 0.5, Math.cos(th) * rOut));
        stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, yEdge - 0.014, Math.cos(th) * rOut));
        if (i % 3 === 0) pushPost(th, rOut, yEdge);
        if (i === treads) break;

        // The tread's top sits where a landing deck's top would at its level (deck: y + 0.027).
        const yTread = yFrom + (i + 1) * rise + 0.011;
        const thMid = th + stepTh * 0.5;
        const twMid = treadWidthAt(thMid);
        const rInMid = rocketRadiusAtY(yTread) - 0.015;
        const rOutMid = rocketRadiusAtY(yTread) + 0.008 + twMid;
        // 0.94 of the step: a thin open gap between neighbouring treads
        addWedgeTread(yTread, th + stepTh * 0.03, th + stepTh * 0.97, rInMid, rOutMid);

        if (i % 2 === 0) {
          const brkLen = twMid * 0.85;
          const rBrk = rIn + twMid * 0.40;
          const brk = new THREE.Mesh(track(new THREE.BoxGeometry(0.020, 0.020, brkLen)), weatheredSteelMat);
          brk.position.set(Math.sin(thMid) * rBrk, yTread - 0.026, Math.cos(thMid) * rBrk);
          brk.rotation.y = thMid;
          group.add(brk);
        }
      }
    };

    addRailWallReturn(lowTh0, lowY);
    pushLandingRim(lowTh0, lowTh1, lowY, 0.018, 0.022, false, true);
    buildFlight(lowTh1, lowY, flight1Treads);
    pushLandingRim(midTh0, midTh1, midY, 0.012, 0.014, true, true);
    buildFlight(midTh1, midY, flight2Treads);
    pushLandingRim(upTh0, upTh1, upY, 0.012, 0.014, true, false);
    addRailWallReturn(upTh1, upY);

    // ~4 cm a tube segment over the ~10 m run, fine enough for the eases onto each landing
    const railTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(outerRailPts), 240, 0.0072, 7, false)),
      weatheredSteelMat
    );
    railTube.castShadow = true;
    group.add(railTube);

    const midRailTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(midRailPts), 216, 0.0046, 6, false)),
      weatheredSteelMat
    );
    group.add(midRailTube);

    const strTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stringerPts), 240, 0.0105, 7, false)),
      weatheredSteelMat
    );
    strTube.castShadow = true;
    group.add(strTube);
  }

  yield;

  // =========================================================================
  // 7. MULTI-SCALE ANGULAR CRAG BOULDERS & WORN CURVED FLAGSTONE ENTRY STEPS
  // =========================================================================
  scene.add(group);
  group.updateMatrixWorld(true);

  const cragGroup = new THREE.Group();
  cragGroup.name = 'rocketCragAndSteps';
  const rng = mulberry32(77319);

  // Tightly clustered multi-scale jagged granite crag boulders hugging the rocket base & fins
  const boulderSpecs: Array<[number, number, number, number, number, number]> = [
    // Prominent rocky bluff flanking left side of rocket base & left fin
    [5.18,  0.32, 0.68, 0.96, 0.62, 0.16],
    [5.40, -0.52, 0.72, 1.08, 0.68, 0.14],
    [4.88,  0.96, 0.48, 0.56, 0.46, 0.14],
    [5.42,  1.22, 0.34, 0.34, 0.32, 0.10],
    // Crag outcrops on front-right & right flank (under smoke drift, framing stove chimney cleanly!)
    [7.52,  0.92, 0.72, 0.86, 0.64, 0.14],
    [7.52,  1.86, 0.50, 0.56, 0.48, 0.12],
    [7.78,  0.08, 0.74, 0.94, 0.64, 0.12],
    [7.88,  1.45, 0.46, 0.52, 0.44, 0.10],
    [6.94, -1.16, 0.78, 0.96, 0.70, 0.12],
    [5.86, -1.24, 0.66, 0.84, 0.62, 0.14],
    // Smaller tumbled crag stones flanking BOTH sides of the stone stairway (strictly clear of the steps!)
    [5.22,  1.62, 0.30, 0.28, 0.28, 0.08],
    [7.46,  2.16, 0.36, 0.34, 0.34, 0.08],
    [6.82,  2.05, 0.28, 0.24, 0.26, 0.08],
    [5.08,  2.18, 0.28, 0.24, 0.26, 0.08],
  ];
  boulderSpecs.forEach(([bx, bz, sx, sy, sz, sink], i) => {
    const bGeo = track(createFracturedRockGeo(1.0, 9100 + i * 37, 3, 0.64));
    const bMesh = new THREE.Mesh(bGeo, cragRockMat);
    const by = getTerrainHeight(bx, bz) - sink;
    bMesh.position.set(bx, by + sy * 0.34, bz);
    bMesh.scale.set(sx, sy, sz);
    bMesh.rotation.set((rng() - 0.5) * 0.32, rng() * Math.PI * 2, (rng() - 0.5) * 0.32);
    bMesh.castShadow = true;
    bMesh.receiveShadow = true;
    cragGroup.add(bMesh);
  });

  // 8 weathered mossy fieldstone steps curving organically down from rocket engine base to meadow path!
  const stepMat = track(triplanarMaterial('rocket.step', textures));
  // 7 worn, rounded, hand-hewn mossy fieldstone steps (some naturally cracked/split into two fitted stones!)
  // bedded organically into a mossy rocky hillside bank right up to the lowered rocket entry door!
  const makeWornStepStoneGeo = (w: number, d: number, thick: number, seed: number): THREE.BufferGeometry => {
    const hw = w * 0.5;
    const hd = d * 0.5;
    const pts: THREE.Vector2[] = [];
    const nPts = 28;
    for (let i = 0; i < nPts; i++) {
      const a = (i / nPts) * Math.PI * 2;
      // Softly rounded superellipse contour (n = 3.2 -> worn rounded stone pillow, ZERO sharp 90° corners!)
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 0.62) * hw;
      const sz = Math.sign(sa) * Math.pow(Math.abs(sa), 0.62) * hd;
      const wob =
        1.0 +
        Math.sin(a * 3.0 + seed) * 0.045 +
        Math.cos(a * 5.0 - seed * 1.3) * 0.028 +
        Math.sin(a * 7.0 + seed * 2.1) * 0.016;
      pts.push(new THREE.Vector2(sx * wob, sz * wob));
    }
    const sh = new THREE.Shape(pts);
    const geo = new THREE.ExtrudeGeometry(sh, {
      depth: thick,
      curveSegments: 6,
      bevelEnabled: true,
      bevelSize: 0.036,
      bevelThickness: 0.034,
      bevelSegments: 4,
    });
    geo.rotateX(Math.PI * 0.5);
    geo.translate(0, thick * 0.5, 0);
    // Gentle organic hand-hewn surface undulation & slight foot-worn concavity across top tread
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      const n = (fbm2D(px * 4.5 + seed, pz * 4.5 - seed * 0.7, 3, 409) - 0.5) * 0.022;
      // Subtle center foot-wear dip on top face
      const centerWear = py > 0 ? -Math.exp(-((px / Math.max(0.15, hw)) ** 2) * 2.4) * 0.010 : 0;
      pos.setY(i, py + n + centerWear);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    return geo;
  };

  const stepCount = 7;
  const topStepY = baseY + 0.565; // meets the bottom of the lower front bulkhead door frame flush!
  const botStepY = getTerrainHeight(5.46, 2.86) + 0.035;
  // Split steps: index 2, 3, 5 are naturally cracked/split into two uneven fitted weathered stone halves!
  const splitRatios: Record<number, number> = { 2: 0.58, 3: 0.42, 5: 0.54 };

  for (let s = 0; s < stepCount; s++) {
    const f = s / (stepCount - 1);
    const sx = 6.02 - f * 0.56 + Math.sin(f * Math.PI) * 0.08;
    const sz = 1.28 + f * 1.58;
    const terrainY = getTerrainHeight(sx, sz);
    const syTop = Math.max(terrainY + 0.045, topStepY + (botStepY - topStepY) * f);
    const sw = 0.78 + f * 0.24 + (rng() - 0.5) * 0.05;
    const sd = 0.24 + (rng() - 0.5) * 0.03;
    const yaw = -0.42 + f * 0.16 + (rng() - 0.5) * 0.05;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // Bedded mossy crag-stone rubble pillow tucked organically underneath each step (eliminates boxy stair sides!)
    const riseGap = syTop - terrainY;
    if (riseGap > 0.06) {
      for (const sideOff of [-sw * 0.28, 0, sw * 0.28]) {
        const bx = sx + cosY * sideOff;
        const bz = sz - sinY * sideOff;
        const subGeo = track(createFracturedRockGeo(1.0, 7400 + s * 31 + Math.round(sideOff * 20), 3, 0.52));
        const subMesh = new THREE.Mesh(subGeo, cragRockMat);
        const subH = Math.max(0.14, riseGap * 0.82);
        subMesh.position.set(bx, syTop - 0.08 - subH * 0.34, bz);
        subMesh.scale.set(sw * 0.34, subH * 0.72, sd * 0.84);
        subMesh.rotation.set(0.06 * (rng() - 0.5), yaw + (rng() - 0.5) * 0.5, 0.06 * (rng() - 0.5));
        subMesh.castShadow = true;
        subMesh.receiveShadow = true;
        cragGroup.add(subMesh);
      }
    }

    const slabThick = 0.072; // total visual thickness ~0.14m with 0.034m smooth top & bottom bevels!
    const split = splitRatios[s];
    if (split !== undefined) {
      // Naturally cracked/broken step: two organically fitted worn fieldstone pieces with a narrow mossy crack!
      const crackGap = 0.042;
      const leftW = sw * split - crackGap * 0.5;
      const rightW = sw * (1 - split) - crackGap * 0.5;
      const leftOff = -sw * 0.5 + leftW * 0.5;
      const rightOff = sw * 0.5 - rightW * 0.5;
      const pieces: Array<[number, number, number, number]> = [
        [leftOff, leftW, 0.008, -0.025],
        [rightOff, rightW, -0.010, 0.032],
      ];
      pieces.forEach(([latOff, pw, zShift, tiltZ], pi) => {
        const pGeo = track(makeWornStepStoneGeo(pw, sd * (0.94 + pi * 0.08), slabThick, 12.7 + s * 6.3 + pi * 3.9));
        const pMesh = new THREE.Mesh(pGeo, stepMat);
        const px = sx + cosY * latOff + sinY * zShift;
        const pz = sz - sinY * latOff + cosY * zShift;
        pMesh.position.set(px, syTop - slabThick * 0.5 - 0.022 + (pi === 0 ? 0.006 : -0.004), pz);
        pMesh.rotation.order = 'YXZ';
        pMesh.rotation.set((rng() - 0.5) * 0.035, yaw + (pi === 0 ? -0.03 : 0.04), tiltZ);
        pMesh.castShadow = true;
        pMesh.receiveShadow = true;
        cragGroup.add(pMesh);
      });
    } else {
      // Single wide worn, rounded weathered fieldstone step slab
      const stGeo = track(makeWornStepStoneGeo(sw, sd, slabThick, 5.1 + s * 7.4));
      const stMesh = new THREE.Mesh(stGeo, stepMat);
      stMesh.position.set(sx, syTop - slabThick * 0.5 - 0.022, sz);
      stMesh.rotation.order = 'YXZ';
      stMesh.rotation.set((rng() - 0.5) * 0.03, yaw, (rng() - 0.5) * 0.035);
      stMesh.castShadow = true;
      stMesh.receiveShadow = true;
      cragGroup.add(stMesh);
    }

    // Tuck subtle mossy flanking stones along the exposed right bank of the upper steps
    if (s >= 1 && s <= 5 && s % 2 === 1) {
      const fx = sx + cosY * (sw * 0.52 + 0.10);
      const fz = sz - sinY * (sw * 0.52 + 0.10);
      const fGeo = track(createFracturedRockGeo(1.0, 8810 + s * 43, 3, 0.56));
      const fMesh = new THREE.Mesh(fGeo, cragRockMat);
      const fy = getTerrainHeight(fx, fz);
      const fH = Math.max(0.14, (syTop - fy) * 0.72);
      fMesh.position.set(fx, fy + fH * 0.34, fz);
      fMesh.scale.set(0.24, fH, 0.24);
      fMesh.rotation.set(0.1, rng() * Math.PI * 2, 0.1);
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      cragGroup.add(fMesh);
    }
  }
  scene.add(cragGroup);

  yield; // a repaint point for slow CPUs (~130 ms tasks on a 4x throttled CPU, measured 2026-12-04)
  // =========================================================================
  // 8. REAL 3D SCULPTED VEINED BOTANICAL IVY OVERGROWTH (2 draw calls: stems + 3-lobed veined sprigs!)
  // =========================================================================
  {
    const ivyRng = mulberry32(61423);
    const stemMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x3b3324,
        roughness: 0.92,
        metalness: 0.0,
      })
    );
    const ivySprigGeo = track(createBotanicalIvySprigGeo());
    const ivyLeafMat = createBotanicalIvyLeafMaterial(track);

    const ivyMats: THREE.Matrix4[] = [];
    const ivyCols: THREE.Color[] = [];
    const stemGeos: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const outN = new THREE.Vector3();
    const tmpQ = new THREE.Quaternion();
    const jitE = new THREE.Euler();
    const jitQ = new THREE.Quaternion();

    // Keep glowing window panes, bulkhead doors & bolted nose hatch cleanly unobstructed by ivy!
    const nearWindow = (y: number, th: number): boolean => {
      const wrapD = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
      if (Math.abs(y - 4.46) < 0.30 && wrapD(th, -0.05) < 0.38) return true; // upper glowing window
      if (Math.abs(y - 3.58) < 0.32 && wrapD(th, -0.16) < 0.36) return true; // mid glowing window
      if (Math.abs(y - 0.94) < 0.46 && wrapD(th, -0.18) < 0.34) return true; // lowered front door
      if (Math.abs(y - 4.32) < 0.44 && wrapD(th, 1.18) < 0.40) return true;  // upper-right awning door
      if (Math.abs(y - 2.40) < 0.44 && wrapD(th, 0.42) < 0.36) return true;  // mid-right hatch door
      if (Math.abs(y - 4.34) < 0.44 && wrapD(th, -1.46) < 0.42) return true; // upper-left balcony door
      if (Math.abs(y - 5.14) < 0.28 && wrapD(th, -1.80) < 0.36) return true; // nose service hatch
      return false;
    };

    interface IvyZone {
      yTop: number;
      yBot: number;
      thMin: number;
      thMax: number;
      stems: number;
      hanging?: boolean;
      outOffset?: number;
      sprigsPerStep?: number;
    }

    // Five natural English ivy overgrowth curtains tuned tightly to crop_rocket.png:
    const zones: IvyZone[] = [
      // Zone A: Delicate thin ivy runner climbing along the far-left edge of the nose cone
      { yTop: 5.56, yBot: 4.66, thMin: -1.32, thMax: -0.78, stems: 3, sprigsPerStep: 2 },
      // Zone B: Lush emerald cascade draping between upper window & upper-right door down over spiral stairs
      { yTop: 4.24, yBot: 2.94, thMin: 0.14, thMax: 0.72, stems: 10, sprigsPerStep: 3 },
      // Zone C: Restrained left-flank tendrils creeping down below the viewing balcony onto the left fin
      { yTop: 3.62, yBot: 1.40, thMin: -1.26, thMax: -0.58, stems: 6, sprigsPerStep: 2 },
      // Zone D: Dense hanging ivy curtain spilling below mid-right landing behind the front-right fin
      { yTop: 2.04, yBot: 0.50, thMin: 0.24, thMax: 0.90, stems: 9, hanging: true, outOffset: 0.08, sprigsPerStep: 3 },
      // Zone E: Rear-flank climbing vines for 360° visual richness
      { yTop: 4.35, yBot: 1.55, thMin: 2.10, thMax: 3.40, stems: 5, sprigsPerStep: 2 },
    ];

    for (const z of zones) {
      for (let s = 0; s < z.stems; s++) {
        const frac = z.stems === 1 ? 0.5 : s / (z.stems - 1);
        const thBase = z.thMin + (z.thMax - z.thMin) * frac + (ivyRng() - 0.5) * 0.08;
        const y0 = z.yTop - ivyRng() * 0.18;
        const y1 = z.yBot + ivyRng() * 0.28;
        const pts: THREE.Vector3[] = [];
        const segs = 13;
        const swayPhase = ivyRng() * Math.PI * 2;
        const perStep = z.sprigsPerStep ?? 3;

        for (let k = 0; k <= segs; k++) {
          const t = k / segs;
          const y = y0 + (y1 - y0) * t;
          const th = thBase + Math.sin(t * 5.0 + swayPhase) * 0.10;
          const rHull = rocketRadiusAtY(y);
          const rOut = z.hanging
            ? rHull + (z.outOffset ?? 0.05) + Math.sin(t * Math.PI) * 0.12
            : rHull + 0.024 + (ivyRng() - 0.5) * 0.012;
          pts.push(new THREE.Vector3(Math.sin(th) * rOut, y, Math.cos(th) * rOut));

          if (!nearWindow(y, th)) {
            for (let c = 0; c < perStep; c++) {
              const jTh = th + (ivyRng() - 0.5) * 0.11;
              const jY = y + (ivyRng() - 0.5) * 0.09;
              const jR = rOut + 0.015 + ivyRng() * 0.038;
              outN.set(Math.sin(jTh), 0.12, Math.cos(jTh)).normalize();
              tmpQ.setFromUnitVectors(zAxis, outN);
              jitE.set((ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 1.1);
              jitQ.setFromEuler(jitE);
              tmpQ.multiply(jitQ);

              dummy.position.set(Math.sin(jTh) * jR, jY, Math.cos(jTh) * jR);
              dummy.quaternion.copy(tmpQ);
              const sc = (0.95 + ivyRng() * 0.58) * (1.0 - t * 0.18);
              dummy.scale.set(sc, sc * (0.95 + ivyRng() * 0.25), sc);
              dummy.updateMatrix();
              ivyMats.push(dummy.matrix.clone());
              // Restrained dark English-ivy forest-olive tones matching crop_rocket.png
              ivyCols.push(
                new THREE.Color().setHSL(
                  0.235 + ivyRng() * 0.042,
                  0.42 + ivyRng() * 0.14,
                  0.15 + (1 - t) * 0.08 + ivyRng() * 0.05
                )
              );
            }
          }
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        stemGeos.push(new THREE.TubeGeometry(curve, 14, 0.012, 4, false));
      }
    }

    if (stemGeos.length > 0) {
      const mergedStems = mergeIndexed(stemGeos, false);
      for (const g of stemGeos) g.dispose();
      if (mergedStems) {
        track(mergedStems);
        const stemMesh = new THREE.Mesh(mergedStems, stemMat);
        stemMesh.name = 'rocketIvyStems';
        group.add(stemMesh);
      }
    }

    const ivyInst = new THREE.InstancedMesh(ivySprigGeo, ivyLeafMat, ivyMats.length);
    ivyInst.name = 'rocketIvySculptedLeaves';
    ivyInst.castShadow = false;
    ivyInst.receiveShadow = true;
    for (let i = 0; i < ivyMats.length; i++) {
      ivyInst.setMatrixAt(i, ivyMats[i]);
      ivyInst.setColorAt(i, ivyCols[i]);
    }
    ivyInst.instanceMatrix.needsUpdate = true;
    if (ivyInst.instanceColor) ivyInst.instanceColor.needsUpdate = true;
    group.add(ivyInst);
  }

  // =========================================================================
  // 9. WARM MODERN GARDEN PATH BOLLARD LIGHTS
  // =========================================================================
  const bollardLamp = glowMaterial('glow.bollard');
  const bollardLampMat = track(bollardLamp.material);
  const bollardBodyMat = track(standardMaterial('rocket.bollard'));
  const bollardSpots: Array<[number, number]> = [
    [4.65, 2.38],
    [5.35, 3.68],
    // On the path's edge, ~0.4 inside the island rim: at 7.25, 4.92 it stood past the rim, over the plate.
    [6.70, 4.75],
    [-0.52, 2.15],
  ];
  const bollardLights: Array<(e: number) => void> = [];
  const bollardGroup = new THREE.Group();
  bollardGroup.name = 'modernPathBollards';
  for (let i = 0; i < bollardSpots.length; i++) {
    const [bx, bz] = bollardSpots[i];
    const by = getTerrainHeight(bx, bz);
    const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.040, 0.046, 0.34, 8)), bollardBodyMat);
    post.position.set(bx, by + 0.14, bz);
    post.castShadow = true;
    bollardGroup.add(post);
    const glow = new THREE.Mesh(track(new THREE.CylinderGeometry(0.042, 0.042, 0.092, 8)), bollardLampMat);
    glow.position.set(bx, by + 0.33, bz);
    bollardGroup.add(glow);
    const cap = new THREE.Mesh(track(new THREE.CylinderGeometry(0.050, 0.050, 0.026, 8)), bollardBodyMat);
    cap.position.set(bx, by + 0.39, bz);
    bollardGroup.add(cap);
    if (i === 0 || i === 1) {
      const pt = new THREE.PointLight(0xffffff, 0, 0, 2.0); // colour and level: light.bollard
      pt.position.set(bx, by + 0.42, bz);
      bollardGroup.add(pt);
      bollardLights.push(lampLight('light.bollard', pt));
    }
  }
  scene.add(bollardGroup);
  mergeStaticRocketMeshes(bollardGroup, track);

  const chimneyTopWorld = new THREE.Vector3(stackX, stackTopY + 0.09, stackZ).applyMatrix4(
    group.matrixWorld
  );

  // Physically anchored night-only marine bulkhead sconce lights (placed right at the two glowing sconces,
  // with gentle intensity so they illuminate doors & steps warmly without blowing out the metal hull!)
  const midSconceR = rocketRadiusAtY(2.60) + 0.14;
  const midSconceLight = new THREE.PointLight(0xffffff, 0, 0, 1.8); // colour and level: light.rocketSconce
  const midSconce = lampLight('light.rocketSconce', midSconceLight);
  midSconceLight.position.set(Math.sin(0.12) * midSconceR, 2.60, Math.cos(0.12) * midSconceR);
  group.add(midSconceLight);

  const lowSconceR = rocketRadiusAtY(1.18) + 0.14;
  const lowSconceLight = new THREE.PointLight(0xffffff, 0, 0, 1.8);
  const lowSconce = lampLight('light.rocketSconceLow', lowSconceLight);
  lowSconceLight.position.set(Math.sin(0.16) * lowSconceR, 1.18, Math.cos(0.16) * lowSconceR);
  group.add(lowSconceLight);

  yield; // a repaint point for slow CPUs (~130 ms tasks on a 4x throttled CPU, measured 2026-12-04)
  mergeStaticRocketMeshes(group, track, hinges);
  mergeStaticRocketMeshes(cragGroup, track);

  let nightAmt = 0;

  return {
    group,
    chimneyTopWorld,
    balconySeat,
    rocketRadiusAtY,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      windowGlow.setNight(nightE);
      bollardLamp.setNight(nightE);
      midSconce(nightE);
      lowSconce(nightE);
      for (const at of bollardLights) at(nightE);
      for (const at of nookLamps) at(nightE);
    },
    update: (time: number, dt: number) => {
      const flicker = 1.0 + Math.sin(time * 2.4) * 0.025 + Math.cos(time * 4.1) * 0.012;
      midSconce(nightAmt, flicker);
      lowSconce(nightAmt, flicker);
      for (const swing of hatchSwings) swing(dt);
    },
  };
}
