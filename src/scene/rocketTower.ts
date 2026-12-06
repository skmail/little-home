import * as THREE from 'three';

import { LAYOUT } from './layout';
import type { ProceduralTextureSet } from './textures';
import { ROCKET_TOTAL_HEIGHT, rocketRadiusAtY } from './rocketPaint';
import { standardMaterial, triplanarMaterial } from '../look/material';
import { glowMaterial, lampLight } from '../look/glow';
import { cutLatheOpenings, hatchSwing, type HullOpening } from './hatchDoor';
import { buildRoundRoom, type RoundRoom } from './rocketRoom';
import { markWalkerMover } from './walkerMover';

export { ROCKET_TOTAL_HEIGHT, rocketRadiusAtY };

export interface RocketTowerHandle {
  group: THREE.Group;
  chimneyTopWorld: THREE.Vector3;
  /** On the viewing balcony deck, right of the hatch door: origin on the deck, +Z is where a seated figure looks. */
  balconySeat: THREE.Object3D;
  rocketRadiusAtY: (y: number) => number;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

import {
  createHatchSteelTextures,
  createRocketHullTextures,
  createRocketWindowGlowTexture,
  createWeatheredFinTextures,
  mergeStaticRocketMeshes,
} from './rocket/rocketAssets';
import { buildRocketHullAndFins } from './rocket/rocketFins';
import { buildRocketExterior } from './rocket/rocketExterior';
import { buildRocketLandscape } from './rocket/rocketLandscape';

export function* buildRocketTower(
  scene: THREE.Object3D,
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

  const { hullGeo, hullMesh, HULL_SEGMENTS, stackX, stackTopY, stackZ } = yield* buildRocketHullAndFins({
    group, track, hullMat, deckRustMat, weatheredSteelMat, rustFinMat,
  });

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
  // Doors that open (docs/rocket-doors.md): the leaf on its hinge, the hole in the hull, the room.
  // -------------------------------------------------------------------------
  const hullOpenings: HullOpening[] = [];
  const hatchSwings: Array<(dt: number) => void> = [];
  const roomLamps: Array<(nightE: number) => void> = [];
  // Out of the tower's static merge: hinges (their leaves move) and rooms (merged in their own frame).
  const unmerged = new Set<THREE.Object3D>();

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
    unmerged.add(hinge);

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
   * The round room behind an opening door (rocketRoom.ts): self-contained in its own group, merged
   * on its own so its meshes stay in its frame. Returns the lamp's night setter.
   */
  const rooms: RoundRoom[] = [];
  const addHatchRoom = (o: HullOpening): ((nightE: number) => void) => {
    const room = buildRoundRoom(o, { wall: hatchTex, deck: finTex }, windowGlowMat, roundedRectPoints, track);
    group.add(room.group);
    unmerged.add(room.group);
    mergeStaticRocketMeshes(room.group, track);
    rooms.push(room);
    return room.setNight;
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
    opts: { transomGlow?: boolean; portholeGlow?: boolean; awning?: boolean; room?: boolean } = {}
  ) => {
    const cr = Math.min(w * 0.24, 0.095);
    // A door that opens builds its leaf and everything on it into its own group, to hang on the hinge.
    const leafRoot: THREE.Object3D = opts.room ? new THREE.Group() : group;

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
    const leafInset = opts.room ? 0.042 : 0.006;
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

    if (opts.room) {
      hangHatchLeaf(leafRoot, leafMesh, y, theta, w, h);
      const opening = { y, theta, w, h, cr };
      hullOpenings.push(opening);
      roomLamps.push(addHatchRoom(opening));
    }
  };

  // Lower front entry bulkhead hatch door seated cleanly RIGHT ABOVE the threshold stoop (y = 1.00, flange clears stoop top 0.57!)
  // It opens on a click (first person) onto the lit round room, its stair curving up on the right.
  addHatchDoor(1.00, -0.18, 0.46, 0.72, { transomGlow: true, room: true });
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

  const { balconySeat } = yield* buildRocketExterior({
    group, track, deckRustMat, weatheredSteelMat, hardwareMat, hatchSteelMat, addHullLocalMesh,
  });

  const { cragGroup, bollardLights, bollardLamp } = yield* buildRocketLandscape({
    scene, group, textures, track, cragRockMat, baseY,
  });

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
  // Fin roots and a boulder reach inside the hull, where the rooms now are.
  for (const room of rooms) room.clearOut([group, cragGroup]);
  mergeStaticRocketMeshes(group, track, unmerged);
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
      for (const at of roomLamps) at(nightE);
    },
    update: (time: number, dt: number) => {
      const flicker = 1.0 + Math.sin(time * 2.4) * 0.025 + Math.cos(time * 4.1) * 0.012;
      midSconce(nightAmt, flicker);
      lowSconce(nightAmt, flicker);
      for (const swing of hatchSwings) swing(dt);
    },
  };
}

if (import.meta.hot) {
  const hot = import.meta.hot;
  import.meta.hot.accept((next) => {
    void import('../dev/hotSection').then((s) => s.updateSection('rocketTower', next, true, (why) => hot.invalidate(why)));
  });
}
