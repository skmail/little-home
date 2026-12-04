import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

import { getRiverSample, getTerrainHeight } from './terrain';
import { mulberry32 } from './noise';
import { applyTriplanarPBR } from './triplanarPBR';
import type { ProceduralTextureSet } from './textures';
import { mergeIndexed, mergePart } from './mergeParts';

export interface PortalFrame {
  pos: THREE.Vector3;
  tangent: THREE.Vector3; // points OUT of the tunnel along track direction
  right: THREE.Vector3;
  up: THREE.Vector3;
  u: number;
}

export interface TrainTrackSystem {
  group: THREE.Group;
  /** Unified continuous closed 3D grand railway loop connecting high viaduct, mountain tunnel, river trestle & forest climb. */
  trackCurve: THREE.CatmullRomCurve3;
  trackLength: number;
  /** Backwards-compatible aliases pointing to the unified loop. */
  upperCurve: THREE.CatmullRomCurve3;
  upperLength: number;
  /** Exact normalized arc-length parameter u on trackCurve where the hero locomotive nose sits at t = 0. */
  heroLocomotiveU: number;
  tunnelFrontPortal: PortalFrame;
  tunnelRearPortal: PortalFrame;
  /** Centerline polyline samples inside the mountain tunnel (from rear portal through bore to front portal). */
  tunnelSamples: THREE.Vector3[];
  /** Distance from any 3D point to the tunnel bore centerline (used to carve the mountain cleanly!). */
  getTunnelBoreDist: (x: number, y: number, z: number) => number;
  /** Returns true when normalized parameter u is inside the mountain tunnel bore. */
  isInsideTunnelU: (u: number) => boolean;
  /** What carries the rails at u: ground, a timber trestle, the iron viaduct, or the tunnel (TRACK_DECK). */
  deckAtU: (u: number) => TrackDeck;
  setNight: (nightE: number) => void;
}

// =========================================================================
// TRACK CONSTANTS & UNIFIED GRAND LOOP CURVE (Single source of truth!)
// =========================================================================
export const TRACK_GAUGE = 0.34;

/** What carries the rails: the train's wheels sound different on each. */
export const TRACK_DECK = { ground: 0, timber: 1, iron: 2, tunnel: 3 } as const;
export type TrackDeck = (typeof TRACK_DECK)[keyof typeof TRACK_DECK];
export const RAIL_TOP_OFFSET = 0.068; // vertical offset from curve centerline (sleeper top) to rail running top

// Mountain core center (replaces classic castle / modern rocket on LAYOUT.crag)
export const MOUNTAIN_CENTER = { x: 6.08, z: -0.95 } as const;

// Unified Continuous Closed 3D Double-Coil Railway Loop (~73m total, 1 grade-separated overpass with >= 1.31m clearance!)
// Clockwise grand tour traversed by the single 6-car steam train:
//   Leg 1: High diagonal hero viaduct over river & stone pier -> OVER-CROSSING (+1.38m above foreground trestle!)
//   Leg 2: Outer-left horseshoe -> back forest perimeter -> behind upper waterfall & upper river
//   Leg 3: Through the craggy mountain stone tunnel (rear portal -> vaulted stone bore -> front-right portal)
//   Leg 4: Far-right rocky cove -> wildflower sweep -> foreground X-braced wooden river trestle -> UNDER-CROSSING!
//   Leg 5: Scenic inner-left forest clearing climb -> high back-ridge lattice viaduct -> back onto Leg 1!
const MASTER_TRACK_PTS: ReadonlyArray<[number, number, number]> = [
  // Leg 1: Hero High River Viaduct
  [ 4.25, 3.78, -2.35], // 0: smooth back-right bend behind mountain shoulder
  [ 3.18, 3.56, -0.62], // 1: right lattice viaduct pier (rear coach at t=0)
  [ 1.55, 3.28,  0.98], // 2: mid viaduct spanning river above stone arch bridge
  [-0.22, 3.04,  2.46], // 3: hero locomotive nose at t=0
  [-1.12, 2.96,  3.25], // 4: hero dressed-stone masonry viaduct pier
  [-3.32, 2.90,  4.68], // 5: OVER-CROSSING (+1.38m above Leg 4 foreground trestle!)

  // Leg 2: Outer-Left Horseshoe -> Back Forest Perimeter -> Behind Upper River
  [-5.92, 2.74,  4.25], // 6: outer-left front curve
  [-7.80, 2.52,  1.95], // 7: far-left horseshoe apex
  [-7.45, 2.38, -0.60], // 8: outer-left heading back
  [-5.95, 2.28, -3.15], // 9: back-left pines perimeter
  [-3.65, 2.20, -5.25], // 10: deep back-left perimeter
  [-0.35, 2.14, -6.22], // 11: behind back forest & upper waterfall
  [ 3.52, 2.10, -5.15], // 12: behind upper river toward rear of mountain

  // Leg 3: Mountain Stone Tunnel (Rear Portal -> Vaulted Bore -> Front Portal)
  [ 5.88, 2.06, -3.08], // 13: rear stone tunnel portal entrance
  [ 6.72, 2.04, -1.96], // 14: inside curved vaulted mountain bore
  [ 7.36, 2.02, -0.78], // 15: front-right stone tunnel portal exit!

  // Leg 4: Far-Right Cove -> Wildflowers -> Foreground Wooden River Trestle -> Under-Crossing
  [ 7.36, 1.84,  1.78], // 16: far-right cove timber trestle
  [ 5.02, 1.64,  4.62], // 17: front-right wildflower sweep
  [ 2.08, 1.54,  5.60], // 18: front-center-right sweep in front of stone bridge
  [-0.58, 1.52,  5.22], // 19: foreground lower river X-braced timber trestle!
  [-3.32, 1.52,  4.24], // 20: UNDER-CROSSING (-1.38m cleanly under Leg 1 viaduct!)
  [-5.45, 1.80,  2.60], // 21: sweeping behind front-left pines (beginning climb)

  // Leg 5: Scenic Inner-Left Forest Clearing Climb -> High Back Ridge -> Back to Hero Viaduct
  [-5.82, 2.34,  0.35], // 22: inner-left west clearing (clears watchtower at -4.72, 0.22!)
  [-4.95, 2.94, -1.80], // 23: inner-left forest clearing curve
  [-3.68, 3.52, -3.55], // 24: climbing smoothly onto high back-left ridge
  [-2.05, 4.06, -4.55], // 25: high back-left crest
  [-0.05, 4.34, -4.78], // 26: high back-center crest
  [ 2.15, 4.20, -4.42], // 27: high back-right span over upper river
  [ 3.65, 4.02, -3.65], // 28: smooth sweeping turn behind mountain shoulder
];

// Cached unified curve for fast spatial queries from vegetation.ts before/during build
let cachedMasterCurve: THREE.CatmullRomCurve3 | null = null;
let cachedMasterPts2D: Array<[number, number, number]> | null = null;

function ensureTrackCurve(): THREE.CatmullRomCurve3 {
  if (!cachedMasterCurve) {
    cachedMasterCurve = new THREE.CatmullRomCurve3(
      MASTER_TRACK_PTS.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
      true,
      'centripetal',
      0.5
    );
  }
  return cachedMasterCurve;
}

/**
 * Fast 2D clearance check used by vegetation.ts so no tree trunk or tall pine clips through
 * any segment of the unified railway loop, trestle piers, or the mountain rock mass.
 */
export function isNearTrainTrack2D(x: number, z: number, pad = 0.72): boolean {
  const curve = ensureTrackCurve();
  if (!cachedMasterPts2D) {
    cachedMasterPts2D = [];
    for (let i = 0; i < 320; i++) {
      const p = curve.getPointAt(i / 320);
      cachedMasterPts2D.push([p.x, p.y, p.z]);
    }
  }
  const padSq = pad * pad;
  for (let i = 0; i < cachedMasterPts2D.length; i++) {
    const dx = x - cachedMasterPts2D[i][0];
    const dz = z - cachedMasterPts2D[i][2];
    if (dx * dx + dz * dz < padSq) return true;
  }
  return false;
}

/** Returns true if (x, z) is inside the mountain footprint (keeps random vegetation off the sheer rock face). */
export function isInsideTrainMountain2D(x: number, z: number, radius = 2.35): boolean {
  const dx = (x - MOUNTAIN_CENTER.x) * 0.92;
  const dz = (z - MOUNTAIN_CENTER.z) * 1.05;
  return dx * dx + dz * dz < radius * radius;
}

/** Stable world-up-locked track frame (zero banking twist, smooth pitch along grades). */
export function sampleTrackFrame(
  curve: THREE.CatmullRomCurve3,
  u: number,
  outPos = new THREE.Vector3(),
  outTan = new THREE.Vector3(),
  outRight = new THREE.Vector3(),
  outUp = new THREE.Vector3()
): { pos: THREE.Vector3; tan: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3 } {
  const uw = ((u % 1) + 1) % 1;
  curve.getPointAt(uw, outPos);
  curve.getTangentAt(uw, outTan).normalize();
  outRight.set(-outTan.z, 0, outTan.x);
  if (outRight.lengthSq() < 1e-6) outRight.set(1, 0, 0);
  else outRight.normalize();
  outUp.crossVectors(outRight, outTan).normalize();
  return { pos: outPos, tan: outTan, right: outRight, up: outUp };
}

/**
 * Builds a single closed swept tubular geometry from a 2D cross-section profile along a closed 3D curve.
 * Profile points are [rightOffset, upOffset] ordered counter-clockwise looking along +tangent.
 */
function buildSweptRailGeo(
  curve: THREE.CatmullRomCurve3,
  segments: number,
  profiles: ReadonlyArray<ReadonlyArray<[number, number]>>,
  uvScale = 1.0
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const totalLen = curve.getLength();
  const pos = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const nTmp = new THREE.Vector3();

  // Pre-sample frames along closed loop (segments + 1 rings, last == first)
  const ringPos: THREE.Vector3[] = [];
  const ringRight: THREE.Vector3[] = [];
  const ringUp: THREE.Vector3[] = [];
  for (let s = 0; s <= segments; s++) {
    const u = (s % segments) / segments;
    sampleTrackFrame(curve, u, pos, tan, right, up);
    ringPos.push(pos.clone());
    ringRight.push(right.clone());
    ringUp.push(up.clone());
  }

  let vertBase = 0;
  for (const prof of profiles) {
    const m = prof.length;
    // Emit each profile face with crisp flat normals per side (faceted rail/girder edges, zero mushy shading!)
    for (let e = 0; e < m; e++) {
      const a = prof[e];
      const b = prof[(e + 1) % m];
      const dr = b[0] - a[0];
      const du = b[1] - a[1];
      const edgeLen = Math.hypot(dr, du) || 1;
      // Outward 2D normal for CCW profile in (right, up) plane: (du, -dr)
      const nr2 = du / edgeLen;
      const nu2 = -dr / edgeLen;

      for (let s = 0; s <= segments; s++) {
        const rp = ringPos[s];
        const rr = ringRight[s];
        const ru = ringUp[s];
        const vCoord = (s / segments) * totalLen * uvScale;

        nTmp.set(
          rr.x * nr2 + ru.x * nu2,
          rr.y * nr2 + ru.y * nu2,
          rr.z * nr2 + ru.z * nu2
        ).normalize();

        // Vertex A
        positions.push(
          rp.x + rr.x * a[0] + ru.x * a[1],
          rp.y + rr.y * a[0] + ru.y * a[1],
          rp.z + rr.z * a[0] + ru.z * a[1]
        );
        normals.push(nTmp.x, nTmp.y, nTmp.z);
        uvs.push(0, vCoord);

        // Vertex B
        positions.push(
          rp.x + rr.x * b[0] + ru.x * b[1],
          rp.y + rr.y * b[0] + ru.y * b[1],
          rp.z + rr.z * b[0] + ru.z * b[1]
        );
        normals.push(nTmp.x, nTmp.y, nTmp.z);
        uvs.push(1, vCoord);
      }

      for (let s = 0; s < segments; s++) {
        const i0 = vertBase + s * 2;
        const i1 = i0 + 1;
        const i2 = i0 + 2;
        const i3 = i0 + 3;
        // Outward winding checked against (right x up = -tan) -> (i0, i2, i1), (i1, i2, i3)
        indices.push(i0, i2, i1, i1, i2, i3);
      }
      vertBase += (segments + 1) * 2;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/** Helper to push an oriented box strut from point A to point B into an instance matrix array. */
function pushStrutMatrix(
  out: THREE.Matrix4[],
  a: THREE.Vector3,
  b: THREE.Vector3,
  thickX: number,
  thickZ: number
): void {
  const dir = b.clone().sub(a);
  const len = dir.length();
  if (len < 1e-4) return;
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.divideScalar(len));
  const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(thickX, len, thickZ));
  out.push(m);
}

/** Value noise shared by the sleeper and rail shaders. */
const SLP_NOISE_GLSL = /* glsl */ `
        float slpHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float slpNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(slpHash(i), slpHash(i + vec3(1.0, 0.0, 0.0)), f.x),
                mix(slpHash(i + vec3(0.0, 1.0, 0.0)), slpHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
            mix(mix(slpHash(i + vec3(0.0, 0.0, 1.0)), slpHash(i + vec3(1.0, 0.0, 1.0)), f.x),
                mix(slpHash(i + vec3(0.0, 1.0, 1.0)), slpHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
            f.z);
        }`;

/**
 * Pressed-steel trough sleepers, aged the way the house concrete is: a plain body, and stains that
 * each have a cause. The rail sits on steel, the steel on the girders. All in sleeper space (x along
 * the tie +-0.32, top at y 0.022, skirts down to -0.022, spades to -0.034, z +-0.046), so the stains
 * sit at the same place on every tie whatever the curve does; a per-tie seed moves their details.
 *   - body: rust-brown steel, with dark mill scale left in patches where rain does not wash,
 *   - rain runs from the top edge down the skirts dry as orange rust bloom,
 *   - water held under each tie plate corrodes the steel around it hardest, and runs down below it,
 *   - the guard-timber bolts weep a smaller run,
 *   - engines drip oil between the rails, heavy on some ties, none on others,
 *   - the foot of each skirt stays damp over a girder; the hollow underside is dark,
 *   - fine pitting on the top, faded by pixel footprint so it never shimmers.
 */
function ageSleeperMaterial(mat: THREE.MeshLambertMaterial, halfGauge: number, guardX: number): void {
  mat.customProgramCacheKey = () => 'steelSleeperAge';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSlpRail = { value: new THREE.Vector2(halfGauge, guardX) };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSlp;
        varying vec3 vSlpN;
        varying float vSlpSeed;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vSlp = position;
        vSlpN = normal;
        #ifdef USE_INSTANCING
          vSlpSeed = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        #else
          vSlpSeed = 0.5;
        #endif`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec2 uSlpRail;
        varying vec3 vSlp;
        varying vec3 vSlpN;
        varying float vSlpSeed;
        ${SLP_NOISE_GLSL}
        // Short rust runs hanging from a source at (x = cx) down a side face from its top edge.
        float slpRuns(float x, float cx, float halfW, float dTop, float maxLen, float sd, float fine) {
          float dx = abs(x - cx);
          float inBand = 1.0 - smoothstep(halfW * 0.7, halfW * 1.25, dx);
          // Columns about 2.5 mm apart; each its own length.
          float col = x * 380.0;
          float cid = floor(col);
          float cf = fract(col);
          float h = slpHash(vec3(cid, sd * 91.0, cx * 13.0));
          float core = smoothstep(0.5, 0.15, abs(cf - 0.5)) * step(0.35, h);
          float len = maxLen * (0.35 + 0.65 * slpHash(vec3(cid, 3.1, sd * 57.0)));
          float alongRun = 1.0 - smoothstep(len * 0.55, len, dTop);
          // A soft wash under the whole source, shorter than the runs.
          float wash = 1.0 - smoothstep(0.0, maxLen * 0.45, dTop);
          // Under a pixel the columns blend to their mean cover (~1/3), so they never alias.
          float runsAA = mix(0.33 * (1.0 - smoothstep(maxLen * 0.3, maxLen * 0.8, dTop)), core * alongRun, fine);
          return inBand * max(runsAA, wash * 0.55);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 p = vSlp;
          vec3 n = normalize(vSlpN);
          float sd = vSlpSeed;
          float ax = abs(p.x);
          float top = smoothstep(0.6, 0.95, n.y);
          float side = smoothstep(0.6, 0.95, abs(n.z));
          float endF = smoothstep(0.6, 0.95, abs(n.x));
          float dTop = 0.022 - p.y;
          // Pixel footprint: fine detail fades before it can alias.
          float fw = length(fwidth(p));
          float fine = 1.0 - smoothstep(0.0008, 0.003, fw);

          float under = smoothstep(0.3, 0.9, -n.y);
          // Body: rust-brown steel; mill scale survives in dark patches, more on the sheltered skirts.
          float m1 = slpNoise(vec3(p.x * 11.0 + sd * 31.0, p.y * 11.0, p.z * 11.0));
          float m2 = slpNoise(p * 46.0 + sd * 7.0);
          float blot = m1 * 0.7 + m2 * 0.3;
          vec3 col = mix(vec3(0.034, 0.033, 0.032), vec3(0.056, 0.050, 0.045), 0.45 + 0.6 * (m2 - 0.5));
          float millScale = smoothstep(0.52, 0.70, blot) * (top * 0.6 + side + endF);
          col = mix(col, vec3(0.040, 0.038, 0.039), millScale * 0.75);
          col *= diffuseColor.rgb;
          col *= 1.0 - under * 0.55;

          // Rain runs from the top edge down both skirts and the spades dry as orange bloom.
          vec3 bloomCol = vec3(0.150, 0.062, 0.022) * (0.85 + 0.3 * m1);
          // Runs hang straight down (along x on the skirts, z on the spades) in loose groups.
          float rainGroup = smoothstep(0.50, 0.72, slpNoise(vec3(mix(p.x, p.z, endF) * 16.0, sd * 5.0, sign(p.z) + 2.0 * sign(p.x) * endF)));
          float rain = (side + endF) * rainGroup * slpRuns(mix(p.x, p.z, endF), 0.0, 1.0, dTop, 0.050, sd + sign(p.z) * 2.0 + sign(p.x) * endF, fine);
          col = mix(col, bloomCol, rain * 0.35);

          // Damp foot on the skirts, darkest where the tie sits on a girder.
          float onGirder = 1.0 - smoothstep(0.02, 0.06, abs(ax - uSlpRail.x));
          float foot = side * smoothstep(0.020, 0.044, dTop);
          foot *= 0.55 + 0.9 * slpNoise(vec3(p.x * 22.0, sd * 9.0, n.z));
          col *= 1.0 - clamp(foot * (0.18 + 0.18 * onGirder), 0.0, 0.45);

          // Water held under each tie plate eats the steel around it and runs down below it.
          float rustK = 0.35 + 0.65 * slpHash(vec3(sd * 7.0, 1.7, 2.3));
          float pdx = abs(ax - uSlpRail.x);
          float halo = top * (1.0 - smoothstep(0.030, 0.030 + 0.026 * (0.5 + blot), pdx));
          halo *= 0.5 + 0.7 * slpNoise(vec3(p.x * 70.0, p.z * 70.0, sd * 11.0));
          float runs = side * slpRuns(ax, uSlpRail.x, 0.036, dTop, 0.040, sd + sign(p.z), fine);
          float boltRun = side * slpRuns(ax, uSlpRail.y, 0.010, dTop, 0.030, sd + sign(p.z) + 4.0, fine) * 0.7;
          float rust = clamp((halo + runs + boltRun) * rustK, 0.0, 1.0);
          col = mix(col, bloomCol * 1.15, rust * 0.6);

          // Iron dust from wheels and brakes settles near each rail.
          col *= 1.0 - top * 0.12 * (1.0 - smoothstep(0.03, 0.08, pdx));

          // Engines drip oil between the rails; some ties carry a lot, some none.
          float oilK = smoothstep(0.30, 0.85, slpHash(vec3(sd * 3.1, 5.5, 0.7)));
          float oilB = slpNoise(vec3(p.x * 14.0, p.z * 14.0, sd * 23.0)) * 0.6
                     + slpNoise(vec3(p.x * 38.0, p.z * 38.0, sd * 29.0)) * 0.4;
          // Soft-edged soak with a darker core where the drip landed.
          float oil = (1.0 - smoothstep(0.05, 0.13, ax)) * (smoothstep(0.40, 0.60, oilB) * 0.7 + smoothstep(0.58, 0.72, oilB) * 0.3);
          oil *= top + side * (1.0 - smoothstep(0.004, 0.016, dTop));
          col = mix(col, col * vec3(0.38, 0.36, 0.35), clamp(oil * oilK, 0.0, 1.0) * 0.75);

          // Pitting on the top plate.
          float pit = smoothstep(0.80, 0.92, slpNoise(p * 520.0 + sd * 3.0)) * top * fine;
          col *= 1.0 - pit * 0.18;

          // The pressed top edge is rubbed bright by ballast and boots.
          col *= 1.0 + top * 0.10 * fine * smoothstep(0.036, 0.0395, abs(p.z));

          diffuseColor.rgb = col;
        }`
      );
  };
}

/**
 * Matte rails: rust-brown sides and foot, the running top worn to dull steel by the wheels. A shiny
 * metal rail mirrored the bright sky, and its flat head read as a pale strip of concrete.
 * The swept rail geometry has flat per-face normals in track space, so the head top is the only
 * face that points straight up; the foot's top slopes (n.y ~0.96) and stays rusty.
 */
function ageRailMaterial(mat: THREE.MeshLambertMaterial): void {
  mat.customProgramCacheKey = () => 'railAge';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vRailP;
        varying vec3 vRailN;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRailP = position;
        vRailN = normal;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vRailP;
        varying vec3 vRailN;
        ${SLP_NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float run = smoothstep(0.985, 0.997, normalize(vRailN).y);
          vec3 p = vRailP;
          float m = slpNoise(p * 9.0) * 0.6 + slpNoise(p * 31.0) * 0.4;
          // Dark iron sides with only a hint of rust; the worn head is the brightest line on the track.
          vec3 rust = vec3(0.034, 0.029, 0.026) * (0.8 + 0.45 * m);
          vec3 steel = vec3(0.150, 0.152, 0.158) * (0.92 + 0.16 * slpNoise(p * 60.0));
          diffuseColor.rgb = mix(rust, steel, run);
        }`);
  };
}

/**
 * Weathered brushed-rust patina for structural viaduct steel (lattice towers, arch ribs & rock brackets):
 *   - Brushed anisotropic steel grain + subtle per-beam mill-batch variation
 *   - Brushed burnt-sienna & deep ferric-oxide rust streaks along rolled steel grain
 *   - Heavier water-trapped rust crusts at bolted/riveted beam ends (|localY| -> 0.5) & exposed top flanges
 *   - Subtle gravity rain-drip runs & damp lower-pier patina, fwidth-filtered for zero shimmer!
 */
function ageIronLatticeMaterial(mat: THREE.MeshLambertMaterial, isDarkCast = false): void {
  mat.customProgramCacheKey = () => (isDarkCast ? 'castIronRustAge' : 'latticeSteelRustAge');
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vLatL;
        varying vec3 vLatW;
        varying vec3 vLatWN;
        varying float vLatSeed;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vLatL = position;
        #ifdef USE_INSTANCING
          vec4 latWp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vLatWN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
          vLatSeed = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        #else
          vec4 latWp = modelMatrix * vec4(position, 1.0);
          vLatWN = normalize(mat3(modelMatrix) * normal);
          vLatSeed = fract(sin(dot(latWp.xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        #endif
        vLatW = latWp.xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vLatL;
        varying vec3 vLatW;
        varying vec3 vLatWN;
        varying float vLatSeed;
        ${SLP_NOISE_GLSL}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 wp = vLatW;
          vec3 lp = vLatL;
          vec3 wn = normalize(vLatWN);
          float sd = vLatSeed;

          // Distance-adaptive anti-aliasing footprint -> crisp macro brush detail, zero far shimmer!
          float fw = length(fwidth(wp));
          float fine = 1.0 - smoothstep(0.004, 0.022, fw);

          float topMask = smoothstep(0.40, 0.92, wn.y);
          float underMask = smoothstep(0.30, 0.88, -wn.y);

          // 1. Directional brushed-steel mill variation along beam length + per-member tone variance
          float beamTone = 0.88 + 0.22 * sd;
          float brushFine = mix(0.5, slpNoise(vec3(lp.x * 26.0 + sd * 17.0, lp.y * 5.5, lp.z * 26.0)), fine);
          float broadPatina = slpNoise(wp * 2.8 + vec3(0.0, sd * 3.1, 0.0));
          vec3 steelBase = diffuseColor.rgb * beamTone * (0.88 + 0.24 * broadPatina + (brushFine - 0.5) * 0.14);

          // 2. Anisotropic brushed rust strokes (stretched naturally along beam grain + world warp!)
          vec3 brushCoord = vec3(lp.x * 7.5 + wp.x * 2.4, lp.y * 2.1 + wp.y * 1.4, lp.z * 7.5 + wp.z * 2.4);
          float b1 = slpNoise(brushCoord + sd * 13.0);
          float b2 = slpNoise(brushCoord * 2.35 + vec3(b1 * 1.4, -b1 * 0.8, b1 * 1.1));
          float brushedStr = smoothstep(0.46, 0.78, b1 * 0.58 + b2 * 0.42);

          // 3. Water-trapped joint rust at riveted strut ends (|lp.y| -> 0.5) + exposed sky-facing flanges
          float jointEnd = ${isDarkCast ? '0.28' : 'smoothstep(0.28, 0.50, abs(lp.y))'};
          float jointRust = jointEnd * (0.42 + 0.58 * slpNoise(wp * 11.5 + sd * 5.0));
          float topRust = topMask * smoothstep(0.34, 0.72, slpNoise(wp * 6.5 + vec3(sd * 7.0)));

          // 4. Gravity rain-drip rust runs hanging vertically down exposed steel webs
          float dripCols = slpNoise(vec3(wp.x * 24.0, wp.y * 4.2, wp.z * 24.0));
          float dripMask = (1.0 - topMask * 0.6) * (1.0 - underMask) * smoothstep(0.54, 0.82, dripCols) * (0.35 + 0.65 * fine);

          // 5. Damp river-spray / ground-base oxidation near lower bridge footings (y < 1.8)
          float dampBase = (1.0 - smoothstep(1.05, 2.05, wp.y)) * (0.35 + 0.65 * broadPatina);

          // 6. Sharp rolled-flange corner wear & oxide edge catching
          float cornerEdge = ${isDarkCast ? '0.0' : 'smoothstep(0.36, 0.495, max(min(abs(lp.x), abs(lp.z)), min(abs(lp.x), abs(lp.y)))) * fine'};

          // Combine brushed rust coverage (organic mid-span brush strokes + heavier joint oxidation!)
          float rustAmt = clamp(
            brushedStr * ${isDarkCast ? '0.46' : '0.58'} +
            jointRust * ${isDarkCast ? '0.34' : '0.50'} +
            topRust * 0.36 +
            dripMask * 0.38 +
            dampBase * 0.24 +
            cornerEdge * 0.28,
            0.0, 0.92
          );
          // Break up uniform coverage with organic brushed-flake contrast
          float flake = slpNoise(wp * 22.0 + vec3(b2 * 2.0));
          rustAmt = smoothstep(0.20, 0.80, rustAmt + (flake - 0.5) * 0.26 * fine);

          // Authentic multi-tone iron-oxide palette (linear HDR):
          //   Deep ferric-brown crust -> warm brushed burnt-sienna -> subtle ochre bloom on fresh streaks!
          vec3 deepOxide   = vec3(0.072, 0.026, 0.012);
          vec3 burntSienna = vec3(0.235, 0.076, 0.022);
          vec3 ochreBloom  = vec3(0.365, 0.140, 0.036);
          vec3 rustCol = mix(deepOxide, burntSienna, smoothstep(0.18, 0.70, b2 * 0.65 + flake * 0.35));
          rustCol = mix(rustCol, ochreBloom, smoothstep(0.58, 0.88, b1 * 0.5 + dripCols * 0.5) * 0.60);

          vec3 col = mix(steelBase, rustCol, rustAmt * ${isDarkCast ? '0.62' : '0.78'});
          // Subtle sheltered underside grime & dark rivet-corner shading
          col *= 1.0 - underMask * 0.22 - dampBase * 0.14;
          diffuseColor.rgb = col;
        }`
      );
  };
}

/**
 * Silvered timber: the shared wood map is warm brown, and a tint can only darken that brown. This
 * pulls the map sample toward its own grey and scales it back up, so the material colour sets the
 * hue while the grain, seams and stains stay. `sat` keeps that much of the map's own colour.
 */
function silverTimber(mat: THREE.MeshLambertMaterial, sat: number, gain: number): void {
  mat.customProgramCacheKey = () => `silverTimber${sat}_${gain}`;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #ifdef USE_MAP
        vec4 sampledDiffuseColor = texture2D(map, vMapUv);
        float timberLum = dot(sampledDiffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        diffuseColor.rgb *= mix(vec3(timberLum), sampledDiffuseColor.rgb, ${sat.toFixed(3)}) * ${gain.toFixed(3)};
      #endif`);
  };
}

const GIRDER_UV_SCALE = 0.35;

/**
 * Flat, brushed finish for the swept girders and guard timbers. Their UV runs 0..1 across a face
 * only a few cm wide but one unit per ~3 m along the track, so any texture map smears into long
 * streaks. This paints a flat tone with short brush strokes sized in metres instead.
 */
function brushedFlat(mat: THREE.MeshLambertMaterial, uvScale: number): void {
  mat.customProgramCacheKey = () => 'brushedFlat';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec2 vBrushUv;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vBrushUv = uv;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vBrushUv;
        ${SLP_NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          // Metres along the track, and about 5 cm across a face.
          float along = vBrushUv.y / ${uvScale.toFixed(3)};
          float across = vBrushUv.x * 0.05;
          vec2 q = vec2(along, across);
          float fw = length(fwidth(q));
          float fine = 1.0 - smoothstep(0.0015, 0.006, fw);
          // Strokes 2-4 cm long and a few mm wide, in loose overlapping passes.
          float stroke = slpNoise(vec3(along * 38.0, across * 260.0, 0.0)) * 0.6
                       + slpNoise(vec3(along * 90.0, across * 520.0, 3.7)) * 0.4;
          // Broad, soft patches where one pass was laid heavier than the next.
          float pass = slpNoise(vec3(along * 3.0, across * 20.0, 9.1));
          float k = mix(0.5, stroke, fine);
          diffuseColor.rgb *= 0.84 + 0.28 * k + 0.14 * (pass - 0.5);
        }`);
  };
}

/** The arc parameter on `curve` closest to `target` (sampled). */
function findClosestU(curve: THREE.CatmullRomCurve3, target: THREE.Vector3, samples = 640): number {
  let bestU = 0;
  let bestD = Infinity;
  const p = new THREE.Vector3();
  for (let i = 0; i < samples; i++) {
    const u = i / samples;
    curve.getPointAt(u, p);
    const d = p.distanceToSquared(target);
    if (d < bestD) { bestD = d; bestU = u; }
  }
  return bestU;
}

export type TunnelFrames = ReturnType<typeof buildTunnelFrames>;

/** Portal frames and the bore distance along the master curve. Pure, so the sculpt worker can carve
 * the mountain with the same tunnel (trainMountainRock.ts). */
export function buildTunnelFrames(trackCurve: THREE.CatmullRomCurve3) {
  const frontPortalU = findClosestU(trackCurve, new THREE.Vector3(7.36, 2.02, -0.78));
  const rearPortalU = findClosestU(trackCurve, new THREE.Vector3(5.94, 2.06, -3.02));
  const heroLocomotiveU = findClosestU(trackCurve, new THREE.Vector3(0.05, 3.10, 2.25));

  const fp = sampleTrackFrame(trackCurve, frontPortalU);
  const tunnelFrontPortal: PortalFrame = {
    pos: fp.pos.clone(),
    tangent: fp.tan.clone(), // points OUT of front portal (forward along track!)
    right: fp.right.clone(),
    up: fp.up.clone(),
    u: frontPortalU,
  };

  const rp = sampleTrackFrame(trackCurve, rearPortalU);
  const tunnelRearPortal: PortalFrame = {
    pos: rp.pos.clone(),
    tangent: rp.tan.clone().negate(), // points OUT of rear portal (backward along track!)
    right: rp.right.clone().negate(),
    up: rp.up.clone(),
    u: rearPortalU,
  };

  // Wrap-safe arc interval check from rearPortalU -> frontPortalU
  const isInsideTunnelU = (u: number): boolean => {
    const uw = ((u % 1) + 1) % 1;
    if (rearPortalU > frontPortalU) {
      return uw >= rearPortalU || uw <= frontPortalU;
    }
    return uw >= rearPortalU && uw <= frontPortalU;
  };

  // tunnelSamples: STRICTLY inside the tunnel from rearPortalU to frontPortalU (ZERO protrusion past either stone arch!)
  const tunnelSamples: THREE.Vector3[] = [];
  const tunnelSpan = rearPortalU > frontPortalU ? (1.0 - rearPortalU) + frontPortalU : (frontPortalU - rearPortalU);
  for (let i = 0; i <= 20; i++) {
    const frac = i / 20;
    const u = (rearPortalU + frac * tunnelSpan + 1) % 1;
    tunnelSamples.push(trackCurve.getPointAt(u));
  }

  // boreCarveSamples: extends slightly past both portals so the mountain SDF carves cleanly through the full portal arch openings!
  const boreCarveSamples: THREE.Vector3[] = [];
  const carvePadU = 0.014;
  let bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
  for (let i = 0; i <= 18; i++) {
    const frac = i / 18;
    const u = ((rearPortalU - carvePadU) + frac * (tunnelSpan + carvePadU * 2) + 1) % 1;
    const pt = trackCurve.getPointAt(u);
    boreCarveSamples.push(pt);
    if (pt.x < bMinX) bMinX = pt.x; if (pt.x > bMaxX) bMaxX = pt.x;
    if (pt.y < bMinY) bMinY = pt.y; if (pt.y > bMaxY) bMaxY = pt.y;
    if (pt.z < bMinZ) bMinZ = pt.z; if (pt.z > bMaxZ) bMaxZ = pt.z;
  }
  bMinX -= 1.15; bMaxX += 1.15;
  bMinY -= 0.75; bMaxY += 1.72;
  bMinZ -= 1.15; bMaxZ += 1.15;

  const getTunnelBoreDist = (x: number, y: number, z: number): number => {
    if (x < bMinX || x > bMaxX || y < bMinY || y > bMaxY || z < bMinZ || z > bMaxZ) return 9.9;
    let minDSq = Infinity;
    for (let i = 0; i < boreCarveSamples.length - 1; i++) {
      const a = boreCarveSamples[i];
      const b = boreCarveSamples[i + 1];
      const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
      const apx = x - a.x, apy = y - a.y, apz = z - a.z;
      const abLenSq = abx * abx + aby * aby + abz * abz + 1e-8;
      const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / abLenSq));
      const cx = a.x + abx * t;
      const cy = a.y + aby * t + 0.50; // full-clearance center of taller locomotive tunnel bore!
      const cz = a.z + abz * t;
      const dx = x - cx;
      const dy = (y - cy) * 0.80; // taller vertical oval matching springY=0.62 + archR=0.485!
      const dz = z - cz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < minDSq) minDSq = dSq;
    }
    return Math.sqrt(minDSq);
  };
  return { heroLocomotiveU, tunnelFrontPortal, tunnelRearPortal, isInsideTunnelU, tunnelSamples, getTunnelBoreDist };
}

/** The tunnel frames of the one master track (built on demand on either thread). */
export function masterTunnelFrames(): TunnelFrames {
  return buildTunnelFrames(ensureTrackCurve());
}

/** A generator: each `yield` lets the async build repaint. */
export function* buildTrainTrack(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): Generator<void, TrainTrackSystem, void> {
  const trackCurve = ensureTrackCurve();
  const trackLength = trackCurve.getLength();
  const rng = mulberry32(91427);

  const group = new THREE.Group();
  group.name = 'trainRailwaySystem';

  // =========================================================================
  // 1. TUNNEL PORTAL FRAMES & BORE DISTANCE FUNCTION (for Mountain Carving!)
  // =========================================================================
  // Along trackCurve:
  //   Leg 1 (u ~ 0.00..0.15): Hero high river viaduct
  //   Leg 2 (u ~ 0.15..0.44): Outer-left horseshoe & back forest perimeter
  //   Leg 3 (u ~ 0.44..0.49): Mountain stone tunnel (rear portal -> vaulted bore -> front portal)
  //   Leg 4 (u ~ 0.49..0.76): Far-right cove, wildflowers & foreground river timber trestle (passes under Leg 1!)
  //   Leg 5 (u ~ 0.76..1.00): Scenic inner-left forest climb -> high back-ridge lattice viaduct!
  const { heroLocomotiveU, tunnelFrontPortal, tunnelRearPortal, isInsideTunnelU, tunnelSamples, getTunnelBoreDist } =
    buildTunnelFrames(trackCurve);

  // =========================================================================
  // 2. PROCEDURAL MATERIALS (Burnished Steel Rails, Sunlit Oak & Riveted Iron!)
  // =========================================================================
  const railSteelMat = track(new THREE.MeshLambertMaterial());
  ageRailMaterial(railSteelMat);

  const tiePlateIronMat = track(new THREE.MeshLambertMaterial({
    color: 0x3b3835,
  }));
  ageIronLatticeMaterial(tiePlateIronMat, true);

  // A mid weathered tone between the dark steel and the pale stone, so each part of the track reads.
  const girderMat = track(new THREE.MeshLambertMaterial({ color: 0x6a655c }));
  brushedFlat(girderMat, GIRDER_UV_SCALE);

  // Matte pressed-steel sleepers; the shader paints the steel, the instance colour shades each tie.
  const sleeperMat = track(new THREE.MeshLambertMaterial({ color: 0xffffff }));
  ageSleeperMaterial(sleeperMat, TRACK_GAUGE * 0.5, 0.268); // rails, guard-timber bolts

  const ironLatticeMat = track(new THREE.MeshLambertMaterial({
    color: 0x9c8b78,
  }));
  ageIronLatticeMaterial(ironLatticeMat, false);

  const timberTrestleMat = track(new THREE.MeshLambertMaterial({
    color: 0x7f7d76,
    map: textures.woodColor,
  }));
  silverTimber(timberTrestleMat, 0.25, 2.4);

  const pierStoneMat = applyTriplanarPBR(
    track(new THREE.MeshStandardMaterial({
      color: 0xb9b09f,
      roughness: 0.87,
      metalness: 0.02,
      envMapIntensity: 0.34,
    })),
    {
      procMode: 'masonry',
      scale: 2.15,
      topScaleRatio: 0.9,
      masonryMood: 0.22,
      bumpStrength: 0.95,
      pbrNormalScale: 0.95,
      pbrGain: 1.20,
      topMoss: 0.14,
      mossSlope: 0.65,
      microGrain: 0.32,
      pbrSet: textures.pbr.stoneWall,
      topPbrSet: textures.pbr.stoneFlagstone,
    }
  );

  // =========================================================================
  // 3. CONTINUOUS SWEPT VIGNOLES I-BEAM STEEL RAILS + FLANGED DECK GIRDERS
  // =========================================================================
  const halfG = TRACK_GAUGE * 0.5;
  // Authentic 10-point Vignoles T-rail cross-section:
  //   flat wide base foot (resting on cast-iron tie plates at y=0.025) -> narrow vertical web -> crowned steel running head (y=0.068)!
  const makeRailProfile = (cx: number): Array<[number, number]> => [
    [cx - 0.019,  0.025], // bottom-left foot flange
    [cx + 0.019,  0.025], // bottom-right foot flange
    [cx + 0.019,  0.031], // top-right foot edge
    [cx + 0.0055, 0.035], // lower-right web fillet
    [cx + 0.0055, 0.052], // upper-right web fillet
    [cx + 0.0125, 0.055], // lower-right railhead cheek
    [cx + 0.0125, 0.064], // upper-right railhead shoulder
    [cx + 0.0095, 0.068], // crowned running top right (RAIL_TOP_OFFSET = 0.068!)
    [cx - 0.0095, 0.068], // crowned running top left
    [cx - 0.0125, 0.064], // upper-left railhead shoulder
    [cx - 0.0125, 0.055], // lower-left railhead cheek
    [cx - 0.0055, 0.052], // upper-left web fillet
    [cx - 0.0055, 0.035], // lower-left web fillet
    [cx - 0.019,  0.031], // top-left foot edge
  ];
  const railProfiles = [makeRailProfile(-halfG), makeRailProfile(halfG)];

  // Flanged twin longitudinal bridge deck girders strictly BELOW sleepers (y = -0.175 .. -0.022)
  // + outer bolted timber wheel-guard curbs strictly ON TOP OF sleepers (y = +0.022 .. +0.056) -> ZERO interpenetration!
  const makeFlangedGirderProfile = (cx: number, webW: number, flangeW: number, y0: number, y1: number): Array<[number, number]> => {
    const hw = webW * 0.5;
    const hf = flangeW * 0.5;
    const ft = 0.024;
    return [
      [cx - hf, y0],
      [cx + hf, y0],
      [cx + hf, y0 + ft],
      [cx + hw, y0 + ft + 0.008],
      [cx + hw, y1 - ft - 0.008],
      [cx + hf, y1 - ft],
      [cx + hf, y1],
      [cx - hf, y1],
      [cx - hf, y1 - ft],
      [cx - hw, y1 - ft - 0.008],
      [cx - hw, y0 + ft + 0.008],
      [cx - hf, y0 + ft],
    ];
  };
  const makeGuardTimberProfile = (cx: number, w: number, y0: number, y1: number): Array<[number, number]> => {
    const hw = w * 0.5;
    const ch = 0.006;
    return [
      [cx - hw, y0],
      [cx + hw, y0],
      [cx + hw, y1 - ch],
      [cx + hw - ch, y1],
      [cx - hw + ch, y1],
      [cx - hw, y1 - ch],
    ];
  };
  const masterGirderProfiles = [
    makeFlangedGirderProfile(-0.175, 0.056, 0.104, -0.175, -0.022),
    makeFlangedGirderProfile( 0.175, 0.056, 0.104, -0.175, -0.022),
    // Outer chamfered timber wheel-guard curbs resting cleanly ON TOP OF the oak sleepers!
    makeGuardTimberProfile(-0.268, 0.044, 0.022, 0.056),
    makeGuardTimberProfile( 0.268, 0.044, 0.022, 0.056),
  ];

  const masterRailsMesh = new THREE.Mesh(
    track(buildSweptRailGeo(trackCurve, 340, railProfiles, 0.5)),
    railSteelMat
  );
  masterRailsMesh.name = 'unifiedTrackRails';
  masterRailsMesh.castShadow = true;
  masterRailsMesh.receiveShadow = true;

  const masterGirdersMesh = new THREE.Mesh(
    track(buildSweptRailGeo(trackCurve, 300, masterGirderProfiles, GIRDER_UV_SCALE)),
    girderMat
  );
  masterGirdersMesh.name = 'unifiedTrackGirders';
  masterGirdersMesh.castShadow = true;
  masterGirdersMesh.receiveShadow = true;

  group.add(masterRailsMesh, masterGirdersMesh);

  yield;

  // =========================================================================
  // 4. PRESSED-STEEL TROUGH SLEEPERS + IRON TIE PLATES, HOOK CLAMPS & FLOOR DIAPHRAGMS
  // =========================================================================
  const sleeperSpacing = 0.155;
  const totalTies = Math.round(trackLength / sleeperSpacing);

  // Pressed-steel trough sleeper: a 5 mm top plate with sloped skirts, open underneath, closed by a
  // spade at each end that bites down past the girders. The top stays at y 0.022, so the rails,
  // plates and guard timbers keep their seats. Profile drawn in (z, y), extruded along the tie.
  const trough = new THREE.Shape();
  trough.moveTo(-0.046, -0.022);
  trough.lineTo(-0.041, -0.022);
  trough.lineTo(-0.0355, 0.017);
  trough.lineTo(0.0355, 0.017);
  trough.lineTo(0.041, -0.022);
  trough.lineTo(0.046, -0.022);
  trough.lineTo(0.040, 0.022);
  trough.lineTo(-0.040, 0.022);
  trough.closePath();
  const spade = new THREE.Shape();
  spade.moveTo(-0.047, -0.034);
  spade.lineTo(0.047, -0.034);
  spade.lineTo(0.040, 0.022);
  spade.lineTo(-0.040, 0.022);
  spade.closePath();
  const sleeperBody = new THREE.ExtrudeGeometry(trough, { depth: 0.630, bevelEnabled: false });
  const spadeA = new THREE.ExtrudeGeometry(spade, { depth: 0.005, bevelEnabled: false });
  const spadeB = spadeA.clone();
  // rotateY(+90 deg) turns the extrusion axis (z) into the tie axis (x).
  sleeperBody.rotateY(Math.PI * 0.5).translate(-0.315, 0, 0);
  spadeA.rotateY(Math.PI * 0.5).translate(0.315, 0, 0);
  spadeB.rotateY(Math.PI * 0.5).translate(-0.320, 0, 0);
  const sleeperGeo = track(mergeIndexed([sleeperBody, spadeA, spadeB], false)!);
  sleeperBody.dispose();
  spadeA.dispose();
  spadeB.dispose();
  const sleeperInst = new THREE.InstancedMesh(sleeperGeo, sleeperMat, totalTies);
  sleeperInst.name = 'railwaySleepers';
  sleeperInst.castShadow = true;
  sleeperInst.receiveShadow = true;

  // Tie hardware. The plate is a thin bed under the rail foot (sleeper top 0.022 -> foot 0.025), wider
  // than the foot, with a spike head biting the foot on each side; a box as tall as the foot read as
  // a lump of rock on the steel. The guard bolt is a square washer with a nut, seated on the timber.
  const plateGeoParts: THREE.BufferGeometry[] = [];
  const plateBase = new THREE.BoxGeometry(0.058, 0.0045, 0.066);
  const spikeHead = new THREE.BoxGeometry(0.008, 0.005, 0.010);
  const boltWasher = new THREE.BoxGeometry(0.020, 0.0022, 0.020);
  const boltNut = new THREE.BoxGeometry(0.010, 0.0045, 0.010);
  const hookClamp = new THREE.BoxGeometry(0.022, 0.032, 0.024);
  const pushNormPart = (target: THREE.BufferGeometry[], src: THREE.BufferGeometry, px: number, py: number, pz: number) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    g.translate(px, py, pz);
    target.push(g);
  };
  for (const s of [-1, 1]) {
    const rx = s * halfG;
    // Sunk 1 mm into the tie so the joint has no gap; the top meets the rail foot underside.
    pushNormPart(plateGeoParts, plateBase, rx, 0.02275, 0);
    // Spike heads lap 2 mm over the foot edge (foot half-width 0.019), staggered along the track.
    pushNormPart(plateGeoParts, spikeHead, rx - 0.021, 0.0275, -0.016);
    pushNormPart(plateGeoParts, spikeHead, rx + 0.021, 0.0275, 0.016);
    // Washer and nut on the guard timber top (0.056).
    pushNormPart(plateGeoParts, boltWasher, s * 0.268, 0.0569, 0);
    pushNormPart(plateGeoParts, boltNut, s * 0.268, 0.0600, 0);
    // Forged iron bridge-tie hook clamp securing the oak sleeper onto the longitudinal girder top flange!
    pushNormPart(plateGeoParts, hookClamp, s * 0.232, -0.028, 0);
  }
  plateBase.dispose();
  spikeHead.dispose();
  boltWasher.dispose();
  boltNut.dispose();
  hookClamp.dispose();
  const tieHardwareGeo = track(mergeIndexed(plateGeoParts, false)!);
  for (const g of plateGeoParts) g.dispose();

  // Weathered rusty iron, lighter than the girder iron so the small parts read as metal, not holes.
  const tieHardwareMat = track(new THREE.MeshLambertMaterial({ color: 0x5a4636 }));
  const tieHardwareInst = new THREE.InstancedMesh(tieHardwareGeo, tieHardwareMat, totalTies);
  tieHardwareInst.name = 'railwayTiePlatesAndSpikes';
  tieHardwareInst.castShadow = false; // 1cm spikes/plates seated flush on sleepers don't cast visible exterior shadows
  tieHardwareInst.receiveShadow = true;

  // Transverse Bridge Deck Floor Diaphragms + Vertical Girder Web Stiffener Ribs (36 tris/instance vs 324 -> -45k tris!)
  const diaphParts: THREE.BufferGeometry[] = [];
  const crossBeam = new THREE.BoxGeometry(0.32, 0.115, 0.036);
  const webStiff = new THREE.BoxGeometry(0.024, 0.132, 0.032);
  pushNormPart(diaphParts, crossBeam, 0, -0.098, 0);
  for (const s of [-1, 1]) {
    // Exterior vertical girder web stiffener brackets seated cleanly between top & bottom girder flanges!
    pushNormPart(diaphParts, webStiff, s * 0.212, -0.098, 0);
  }
  crossBeam.dispose();
  webStiff.dispose();
  const diaphGeo = track(mergeIndexed(diaphParts, false)!);
  for (const g of diaphParts) g.dispose();

  const diaphStep = 3;
  const diaphCount = Math.ceil(totalTies / diaphStep);
  const diaphInst = new THREE.InstancedMesh(diaphGeo, tiePlateIronMat, diaphCount);
  diaphInst.name = 'railwayDeckDiaphragms';
  diaphInst.castShadow = true;
  diaphInst.receiveShadow = true;

  const pos = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const negTan = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const rotMat = new THREE.Matrix4();
  const instMat = new THREE.Matrix4();
  const tieCol = new THREE.Color();

  let dIdx = 0;
  for (let i = 0; i < totalTies; i++) {
    const u = i / totalTies;
    sampleTrackFrame(trackCurve, u, pos, tan, right, up);
    // CRITICAL: right x up = -tan, so makeBasis(right, up, -tan) guarantees a RIGHT-HANDED matrix (det = +1)
    // and prevents backface-culling / inside-out shading on sleepers, tie plates, and deck diaphragms!
    negTan.copy(tan).negate();
    rotMat.makeBasis(right, up, negTan);
    instMat.copy(rotMat);
    instMat.setPosition(pos.x, pos.y, pos.z);
    sleeperInst.setMatrixAt(i, instMat);
    tieHardwareInst.setMatrixAt(i, instMat);
    if (i % diaphStep === 0 && dIdx < diaphCount) {
      diaphInst.setMatrixAt(dIdx++, instMat);
    }
    // Neighbours differ in shade only; the stains carry the detail.
    const shade = 0.86 + rng() * 0.18;
    tieCol.setRGB(shade, shade * 0.97, shade * 0.93);
    sleeperInst.setColorAt(i, tieCol);
  }
  sleeperInst.instanceMatrix.needsUpdate = true;
  if (sleeperInst.instanceColor) sleeperInst.instanceColor.needsUpdate = true;
  tieHardwareInst.instanceMatrix.needsUpdate = true;
  diaphInst.instanceMatrix.needsUpdate = true;
  group.add(sleeperInst, tieHardwareInst, diaphInst);

  // A repaint point for the async build (one ~57 ms task before, measured 2026-12-04).
  yield;

  // =========================================================================
  // 5. HERO STONE MASONRY PIER + STEEL LATTICE TOWERS + TIMBER TRESTLES
  // =========================================================================
  const ironStrutMatrices: THREE.Matrix4[] = [];
  const timberStrutMatrices: THREE.Matrix4[] = [];
  const footingMatrices: THREE.Matrix4[] = [];

  // Dense centerline lookup used to ensure NO pier or trestle bent EVER drops through a lower track crossing!
  const crossCheckSamples: THREE.Vector3[] = [];
  for (let i = 0; i < 360; i++) crossCheckSamples.push(trackCurve.getPointAt(i / 360));
  const hasLowerTrackBeneath = (x: number, z: number, topY: number, minPad = 0.78): boolean => {
    const padSq = minPad * minPad;
    for (let i = 0; i < crossCheckSamples.length; i++) {
      const s = crossCheckSamples[i];
      if (topY - s.y > 0.35) {
        const dx = x - s.x;
        const dz = z - s.z;
        if (dx * dx + dz * dz < padSq) return true;
      }
    }
    return false;
  };

  // 5a. Hero Dressed-Stone Masonry Viaduct Pier with Beveled Corbels, Cast-Iron Bridge Bearing Shoes & Arch Skewbacks!
  const stonePierU = findClosestU(trackCurve, new THREE.Vector3(-1.12, 2.96, 3.25));
  const spFrame = sampleTrackFrame(trackCurve, stonePierU);
  const spGroundY = Math.min(getTerrainHeight(spFrame.pos.x, spFrame.pos.z), 1.02) - 0.25;
  // Seat stone pier cap cleanly BELOW the lowest downhill edge of the sloped viaduct girders (-0.175)
  // so cast-iron bridge bearing shoes bridge the exact slope without stone clipping into wood!
  const spSeatY = spFrame.pos.y - 0.275;
  const spH = Math.max(0.5, spSeatY - spGroundY);
  const pierYaw = Math.atan2(spFrame.tan.x, spFrame.tan.z);

  const stonePierGroup = new THREE.Group();
  stonePierGroup.name = 'heroStoneViaductPier';
  stonePierGroup.position.set(spFrame.pos.x, spGroundY, spFrame.pos.z);
  stonePierGroup.rotation.y = pierYaw;

  // Merge all 5 dressed-stone blocks + 8 cast-iron bearing shoes into 2 single draw calls (instead of 13!)
  const pierStoneParts: THREE.BufferGeometry[] = [];
  const pierIronParts: THREE.BufferGeometry[] = [];
  const pushPierPart = (target: THREE.BufferGeometry[], src: THREE.BufferGeometry, px: number, py: number, pz: number, rx = 0) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    if (rx !== 0) g.rotateX(rx);
    g.translate(px, py, pz);
    target.push(g);
  };

  // A 4-sided cylinder keeps smooth radial normals: they lean 45 deg at each arris, so the masonry
  // blend projected half the face along an axis parallel to it and smeared the stones. Flat faces.
  const shaftGeo = new THREE.CylinderGeometry(0.28, 0.37, spH, 4).toNonIndexed();
  shaftGeo.deleteAttribute('normal');
  shaftGeo.rotateY(Math.PI * 0.25);
  shaftGeo.scale(1.24, 1.0, 0.90);
  pushPierPart(pierStoneParts, shaftGeo, 0, spH * 0.5, 0);
  shaftGeo.dispose();

  const cap1Geo = new RoundedBoxGeometry(0.68, 0.13, 0.52, 1, 0.018);
  pushPierPart(pierStoneParts, cap1Geo, 0, spH - 0.11, 0);
  cap1Geo.dispose();

  const cap2Geo = new RoundedBoxGeometry(0.76, 0.105, 0.60, 1, 0.020);
  pushPierPart(pierStoneParts, cap2Geo, 0, spH - 0.025, 0);
  cap2Geo.dispose();

  const skewY = spH - 0.72;
  const skewCorbelGeo = new RoundedBoxGeometry(0.62, 0.20, 0.22, 1, 0.020);
  pushPierPart(pierStoneParts, skewCorbelGeo, 0, skewY, -0.25);
  skewCorbelGeo.dispose();

  const plinthGeo = new RoundedBoxGeometry(0.80, 0.30, 0.64, 1, 0.022);
  pushPierPart(pierStoneParts, plinthGeo, 0, 0.18, 0);
  plinthGeo.dispose();

  const trackPitch = Math.atan2(spFrame.tan.y, Math.hypot(spFrame.tan.x, spFrame.tan.z));
  const bedPlateGeo = new THREE.BoxGeometry(0.18, 0.028, 0.34);
  const shoePedestalGeo = new THREE.BoxGeometry(0.125, 0.088, 0.22);
  const solePlateGeo = new THREE.BoxGeometry(0.145, 0.024, 0.30);
  const archShoeGeo = new THREE.BoxGeometry(0.11, 0.11, 0.13);

  for (const side of [-1, 1]) {
    const bx = side * 0.175;
    pushPierPart(pierIronParts, bedPlateGeo, bx, spH + 0.036, 0);
    pushPierPart(pierIronParts, shoePedestalGeo, bx, spH + 0.076, 0);
    pushPierPart(pierIronParts, solePlateGeo, bx, spH + 0.102, 0, -trackPitch);
    pushPierPart(pierIronParts, archShoeGeo, bx, skewY + 0.05, -0.33, 0.55);
  }
  bedPlateGeo.dispose();
  shoePedestalGeo.dispose();
  solePlateGeo.dispose();
  archShoeGeo.dispose();

  const mergedPierStone = track(mergeIndexed(pierStoneParts, false)!);
  for (const g of pierStoneParts) g.dispose();
  const pierStoneMesh = new THREE.Mesh(mergedPierStone, pierStoneMat);
  pierStoneMesh.castShadow = true;
  pierStoneMesh.receiveShadow = true;

  const mergedPierIron = track(mergeIndexed(pierIronParts, false)!);
  for (const g of pierIronParts) g.dispose();
  const pierIronMesh = new THREE.Mesh(mergedPierIron, tiePlateIronMat);
  pierIronMesh.castShadow = true;
  pierIronMesh.receiveShadow = true;

  stonePierGroup.add(pierStoneMesh, pierIronMesh);
  group.add(stonePierGroup);

  // 5b. Tall Iron/Steel Lattice Trestle Towers along the High Viaduct, Outer-Left Horseshoe & High Back Ridge!
  //     Note: The pier hugging sculptedCragMountain's steep cliff shoulder at [4.25, 3.78, -2.35] uses a
  //     custom alpine cliff-anchored stone corbel & forged-iron cantilever bracket instead of a straight tower!
  const rightPierU = findClosestU(trackCurve, new THREE.Vector3(3.18, 3.56, -0.62));
  const cragCorbelU = findClosestU(trackCurve, new THREE.Vector3(4.25, 3.78, -2.35));
  const ironTowerTargets: Array<{ pt: [number, number, number]; stoneCap?: boolean; wide?: boolean }> = [
    { pt: [ 3.18, 3.56, -0.62], stoneCap: true, wide: true }, // Right riverbank hero viaduct pier!
    { pt: [ 2.15, 4.20, -4.42], wide: true },                 // Tall back-right lattice tower beside upper river!
    { pt: [-0.05, 4.34, -4.78], wide: true },                 // Tall back-center lattice tower!
    { pt: [-2.05, 4.06, -4.55], wide: true },                 // Tall back-left-center lattice tower!
    { pt: [-3.68, 3.52, -3.55] },                             // Back-left climbing lattice tower
    { pt: [-4.95, 2.94, -1.80] },                             // Inner-left forest clearing lattice tower
    { pt: [-5.95, 2.28, -3.15] },                             // Outer back-left perimeter tower
    { pt: [-7.45, 2.38, -0.60] },                             // Outer-left back tower
    { pt: [-7.80, 2.52,  1.95] },                             // Far-left horseshoe tower
    { pt: [-6.75, 2.66,  3.60] },                             // Outer-left lower curve tower
    { pt: [-5.15, 2.80,  4.50] },                             // Outer-left front tower (clears lower track!)
    { pt: [-2.18, 2.93,  4.00] },                             // Left of stone pier tower (clears under-crossing!)
  ];

  // Battered tower size at a track frame; the arch span reads it to spring from the tower face.
  const latticeTowerShape = (f: ReturnType<typeof sampleTrackFrame>, wide: boolean) => {
    const topY = f.pos.y - 0.174;
    const h = topY - (getTerrainHeight(f.pos.x, f.pos.z) - 0.24);
    const topHalfW = 0.24;
    const topHalfD = wide ? 0.20 : 0.16;
    const batter = Math.min(0.24, h * 0.065);
    return { topY, h, topHalfW, topHalfD, botHalfW: topHalfW + batter, botHalfD: topHalfD + batter * 0.7 };
  };

  const addLatticeTower = (
    curve: THREE.CatmullRomCurve3,
    u: number,
    outStruts: THREE.Matrix4[],
    opts: { wide?: boolean; stoneCap?: boolean } = {}
  ) => {
    const f = sampleTrackFrame(curve, u);
    if (hasLowerTrackBeneath(f.pos.x, f.pos.z, f.pos.y, 0.85)) return;
    const { topY, h, topHalfW, topHalfD, botHalfW, botHalfD } = latticeTowerShape(f, !!opts.wide);
    if (h < 0.32) return;

    const corners = [
      [-1, -1],
      [ 1, -1],
      [ 1,  1],
      [-1,  1],
    ] as const;

    const makePt = (sx: number, sz: number, fracY: number) => {
      const hw = topHalfW + (botHalfW - topHalfW) * fracY;
      const hd = topHalfD + (botHalfD - topHalfD) * fracY;
      return new THREE.Vector3(
        f.pos.x + f.right.x * (sx * hw) + f.tan.x * (sz * hd),
        topY - h * fracY,
        f.pos.z + f.right.z * (sx * hw) + f.tan.z * (sz * hd)
      );
    };

    // 4 main battered corner posts
    for (const [sx, sz] of corners) {
      pushStrutMatrix(outStruts, makePt(sx, sz, 0), makePt(sx, sz, 1), 0.048, 0.048);
    }

    // Horizontal girts & X-bracing bays every ~0.58m
    const bays = Math.max(1, Math.round(h / 0.58));
    for (let b = 0; b <= bays; b++) {
      const fy = b / bays;
      const pts = corners.map(([sx, sz]) => makePt(sx, sz, fy));
      for (let c = 0; c < 4; c++) {
        pushStrutMatrix(outStruts, pts[c], pts[(c + 1) % 4], 0.030, 0.030);
      }
      if (b < bays) {
        const fyNext = (b + 1) / bays;
        const nextPts = corners.map(([sx, sz]) => makePt(sx, sz, fyNext));
        for (let c = 0; c < 4; c++) {
          const nc = (c + 1) % 4;
          pushStrutMatrix(outStruts, pts[c], nextPts[nc], 0.022, 0.022);
          pushStrutMatrix(outStruts, pts[nc], nextPts[c], 0.022, 0.022);
        }
      }
    }

    // Top cross-cap beam
    const capL = f.pos.clone().addScaledVector(f.right, -0.32).setY(topY + 0.01);
    const capR = f.pos.clone().addScaledVector(f.right,  0.32).setY(topY + 0.01);
    pushStrutMatrix(outStruts, capL, capR, 0.085, 0.14);

    // Optional beveled stone masonry pier cap seated cleanly below the sloped girders with cast-iron bearing shoes!
    if (opts.stoneCap) {
      const mCap = new THREE.Mesh(track(new RoundedBoxGeometry(0.72, 0.24, 0.54, 2, 0.020)), pierStoneMat);
      mCap.position.set(f.pos.x, f.pos.y - 0.355, f.pos.z);
      mCap.rotation.y = Math.atan2(f.tan.x, f.tan.z);
      mCap.castShadow = true;
      mCap.receiveShadow = true;
      group.add(mCap);
      for (const s of [-0.175, 0.175]) {
        const bPos = f.pos.clone().addScaledVector(f.right, s);
        pushStrutMatrix(
          outStruts,
          new THREE.Vector3(bPos.x, f.pos.y - 0.245, bPos.z),
          new THREE.Vector3(bPos.x, f.pos.y - 0.168, bPos.z),
          0.11,
          0.18
        );
      }
    }

    // Small stone footing plinth seated into ground
    const footYaw = Math.atan2(f.tan.x, f.tan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), footYaw);
    const footPos = new THREE.Vector3(f.pos.x, topY - h + 0.14, f.pos.z);
    footingMatrices.push(new THREE.Matrix4().compose(footPos, q, new THREE.Vector3(botHalfW * 2.3, 0.34, botHalfD * 2.3)));
  };

  for (const t of ironTowerTargets) {
    const u = findClosestU(trackCurve, new THREE.Vector3(...t.pt));
    addLatticeTower(trackCurve, u, ironStrutMatrices, { wide: t.wide, stoneCap: t.stoneCap });
  }

  // 5c. Custom Alpine Rock-Bolted Forged-Iron Cantilever Bracket Pier at [4.25, 3.78, -2.35]:
  //     Replaces the straight lattice tower (and bulky masonry blocks) with sleek forged-iron cantilever
  //     brackets & riveted cast-iron anchor shoes bolted directly onto sculptedCragMountain's rock shoulder!
  {
    const f = sampleTrackFrame(trackCurve, cragCorbelU);
    const topY = f.pos.y - 0.174;
    const xAxis = f.right.clone().setY(0).normalize(); // +X = river drop, -X = into mountain cliff shoulder
    const zAxis = f.tan.clone().setY(0).normalize();   // +Z = along track tangent
    const zNeg = zAxis.clone().negate();
    const yAxis = new THREE.Vector3(0, 1, 0);

    // Local-to-world point helper (lx = +river/-mountain, ly = offset from girder underside, lz = along track)
    const ptW = (lx: number, ly: number, lz: number) =>
      new THREE.Vector3(
        f.pos.x + xAxis.x * lx + zAxis.x * lz,
        topY + ly,
        f.pos.z + xAxis.z * lx + zAxis.z * lz
      );

    // Riveted cast-iron rock-anchor plates & girder bearing shoes bolted directly onto the natural crag rock!
    const bracketShoeParts: THREE.BufferGeometry[] = [];
    const pushShoePart = (
      src: THREE.BufferGeometry,
      lx: number,
      ly: number,
      lz: number,
      rz = 0
    ) => {
      const g = mergePart(src);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
      if (rz !== 0) g.rotateZ(rz);
      // makeBasis(xAxis, yAxis, zNeg) maps local +Z to -zAxis, so negate lz for exact placement
      g.translate(lx, ly, -lz);
      bracketShoeParts.push(g);
    };

    // Cast-iron track girder bearing saddles directly under both rails
    const girderShoe = new THREE.BoxGeometry(0.14, 0.055, 0.44);
    pushShoePart(girderShoe, -0.175, -0.020, 0);
    pushShoePart(girderShoe,  0.175, -0.020, 0);
    girderShoe.dispose();

    // Heavy cast-iron rock-bolted anchor plates seated 100% flush onto the upper rock shoulder & cliff face!
    const upperRockPlate = new THREE.BoxGeometry(0.14, 0.055, 0.42);
    pushShoePart(upperRockPlate, -0.15, -0.37, 0, -0.36);
    upperRockPlate.dispose();

    const lowerRockPlate = new THREE.BoxGeometry(0.10, 0.18, 0.42);
    pushShoePart(lowerRockPlate, 0.015, -0.76, 0, 0.18);
    lowerRockPlate.dispose();

    // Riveted rock-anchor bolt bosses on the outer cliff plate for close-up industrial authenticity
    const boltBoss = new THREE.BoxGeometry(0.030, 0.030, 0.030);
    for (const sz of [-0.15, 0.15]) {
      pushShoePart(boltBoss, 0.062, -0.72, sz, 0.18);
      pushShoePart(boltBoss, 0.054, -0.80, sz, 0.18);
    }
    boltBoss.dispose();

    const bracketGroup = new THREE.Group();
    bracketGroup.name = 'cragRockBracketShoes';
    bracketGroup.position.set(f.pos.x, topY, f.pos.z);
    bracketGroup.setRotationFromMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zNeg));

    const mergedShoes = track(mergeIndexed(bracketShoeParts, false)!);
    for (const g of bracketShoeParts) g.dispose();
    const shoeMesh = new THREE.Mesh(mergedShoes, tiePlateIronMat);
    shoeMesh.castShadow = true;
    shoeMesh.receiveShadow = true;
    bracketGroup.add(shoeMesh);
    group.add(bracketGroup);

    // Twin Forged-Iron Rock-Anchored Cantilever Knee-Brace Brackets supporting the curved deck over the cliff!
    for (const sz of [-0.175, 0.175]) {
      // Heavy top cantilever cross-beam supporting both inner & outer track girders
      pushStrutMatrix(ironStrutMatrices, ptW(-0.24, -0.032, sz), ptW(0.28, -0.032, sz), 0.058, 0.068);
      // Short sturdy mountain-side steel leg anchored flush into the upper rock shoulder plate!
      pushStrutMatrix(ironStrutMatrices, ptW(-0.15, -0.38, sz), ptW(-0.175, -0.025, sz), 0.052, 0.052);
      // Primary diagonal compression knee-brace from cliff-face rock-anchor shoe up to outer river girder!
      pushStrutMatrix(ironStrutMatrices, ptW(0.02, -0.78, sz), ptW(0.24, -0.045, sz), 0.054, 0.054);
      // Mid-level horizontal compression strut bracing the knee-brace directly into the upper rock shoulder
      pushStrutMatrix(ironStrutMatrices, ptW(-0.15, -0.37, sz), ptW(0.14, -0.37, sz), 0.038, 0.038);
      // Secondary diagonal web strut bracing the outer tip against vertical shear
      pushStrutMatrix(ironStrutMatrices, ptW(-0.14, -0.37, sz), ptW(0.23, -0.045, sz), 0.030, 0.030);
      // Short outer bearing hanger post right under the river-side girder flange
      pushStrutMatrix(ironStrutMatrices, ptW(0.18, -0.22, sz), ptW(0.18, -0.020, sz), 0.038, 0.038);
    }
    // Lateral wind-bracing ties & X-bracing uniting front & rear rock-anchored steel brackets into a rigid 3D truss!
    pushStrutMatrix(ironStrutMatrices, ptW(-0.16, -0.37, -0.175), ptW(-0.16, -0.37, 0.175), 0.036, 0.036);
    pushStrutMatrix(ironStrutMatrices, ptW(0.24, -0.045, -0.175), ptW(0.24, -0.045, 0.175), 0.042, 0.050);
    pushStrutMatrix(ironStrutMatrices, ptW(0.14, -0.37, -0.175), ptW(0.14, -0.37, 0.175), 0.032, 0.032);
    pushStrutMatrix(ironStrutMatrices, ptW(0.02, -0.78, -0.175), ptW(0.02, -0.78, 0.175), 0.036, 0.036);
    pushStrutMatrix(ironStrutMatrices, ptW(0.14, -0.37, -0.175), ptW(0.24, -0.045, 0.175), 0.022, 0.022);
    pushStrutMatrix(ironStrutMatrices, ptW(0.14, -0.37,  0.175), ptW(0.24, -0.045, -0.175), 0.022, 0.022);
    pushStrutMatrix(ironStrutMatrices, ptW(0.02, -0.78, -0.175), ptW(0.14, -0.37, 0.175), 0.022, 0.022);
    pushStrutMatrix(ironStrutMatrices, ptW(0.02, -0.78,  0.175), ptW(0.14, -0.37, -0.175), 0.022, 0.022);
  }

  // Physically Accurate 3D Braced Twin-Rib Iron Arch Viaduct Span (sampled along ACTUAL trackCurve!)
  // Springs squarely from the right pier's iron springers to the left stone pier's skewback cast-iron shoes,
  // with deep structural arch ribs, exact overhead spandrel columns, haunch X-bracing & lateral wind ties!
  {
    const spanU = stonePierU >= rightPierU ? (stonePierU - rightPierU) : (1.0 - rightPierU + stonePierU);
    // The ribs spring from the right tower's river face. The tower is battered, so its face sits
    // further out at the spring height than at the top; a fixed 0.30 inset left the ribs hanging
    // short of it. A springer beam spans the face from leg to leg, and the ribs bear on it.
    const springDrop = 0.94;
    const rightFr = sampleTrackFrame(trackCurve, rightPierU);
    const rt = latticeTowerShape(rightFr, true);
    const springFrac = Math.min(1, (rightFr.pos.y - springDrop - rt.topY) / -rt.h);
    const springHalfD = rt.topHalfD + (rt.botHalfD - rt.topHalfD) * springFrac;
    const springHalfW = rt.topHalfW + (rt.botHalfW - rt.topHalfW) * springFrac;
    const springY = rightFr.pos.y - springDrop;
    const springerEnd = (sx: number) => rightFr.pos.clone()
      .addScaledVector(rightFr.right, sx * springHalfW)
      .addScaledVector(rightFr.tan, springHalfD)
      .setY(springY);
    pushStrutMatrix(ironStrutMatrices, springerEnd(-1), springerEnd(1), 0.064, 0.072);
    const uStart = (rightPierU + springHalfD / trackLength) % 1;
    const uEnd = (stonePierU - 0.32 / trackLength + 1) % 1;
    const netSpanU = uEnd >= uStart ? (uEnd - uStart) : (1.0 - uStart + uEnd);
    const segs = 14;
    const leftArchPts: THREE.Vector3[] = [];
    const rightArchPts: THREE.Vector3[] = [];
    const leftDeckPts: THREE.Vector3[] = [];
    const rightDeckPts: THREE.Vector3[] = [];

    for (let i = 0; i <= segs; i++) {
      const f = i / segs;
      const u = (uStart + f * netSpanU) % 1;
      const fr = sampleTrackFrame(trackCurve, u);
      // Smooth parabolic arch profile: -0.94m at pier skewbacks -> -0.22m at midspan crown (just beneath girders!)
      const archRise = 4 * f * (1 - f);
      const dropBelowTrack = springDrop - archRise * 0.72;
      const deckY = fr.pos.y - 0.172;
      const archY = fr.pos.y - dropBelowTrack;

      const lDeck = fr.pos.clone().addScaledVector(fr.right, -0.175).setY(deckY);
      const rDeck = fr.pos.clone().addScaledVector(fr.right,  0.175).setY(deckY);
      const lArch = fr.pos.clone().addScaledVector(fr.right, -0.175).setY(archY);
      const rArch = fr.pos.clone().addScaledVector(fr.right,  0.175).setY(archY);
      leftDeckPts.push(lDeck);
      rightDeckPts.push(rDeck);
      leftArchPts.push(lArch);
      rightArchPts.push(rArch);
    }
    void spanU;

    for (let i = 0; i < segs; i++) {
      // Substantial deep twin curved arch-rib chords (upper + inner depth chord for real cast-iron profile!)
      pushStrutMatrix(ironStrutMatrices, leftArchPts[i], leftArchPts[i + 1], 0.056, 0.072);
      pushStrutMatrix(ironStrutMatrices, rightArchPts[i], rightArchPts[i + 1], 0.056, 0.072);

      // Vertical spandrel columns connecting arch ribs cleanly up to the exact underside of the curved deck girders!
      if (i > 0 && i < segs) {
        const colH = leftDeckPts[i].y - leftArchPts[i].y;
        if (colH > 0.08) {
          pushStrutMatrix(ironStrutMatrices, leftArchPts[i], leftDeckPts[i], 0.036, 0.036);
          pushStrutMatrix(ironStrutMatrices, rightArchPts[i], rightDeckPts[i], 0.036, 0.036);
        }
        // Transverse lateral wind-bracing strut tying left & right arch ribs together into a rigid 3D steel bridge!
        pushStrutMatrix(ironStrutMatrices, leftArchPts[i], rightArchPts[i], 0.032, 0.032);
      }

      // Diagonal spandrel X-bracing inside taller haunch bays near both piers!
      const avgH = ((leftDeckPts[i].y - leftArchPts[i].y) + (leftDeckPts[i + 1].y - leftArchPts[i + 1].y)) * 0.5;
      if (avgH > 0.24 && i > 0 && i < segs - 1) {
        pushStrutMatrix(ironStrutMatrices, leftArchPts[i], leftDeckPts[i + 1], 0.020, 0.020);
        pushStrutMatrix(ironStrutMatrices, leftDeckPts[i], leftArchPts[i + 1], 0.020, 0.020);
        pushStrutMatrix(ironStrutMatrices, rightArchPts[i], rightDeckPts[i + 1], 0.020, 0.020);
        pushStrutMatrix(ironStrutMatrices, rightDeckPts[i], rightArchPts[i + 1], 0.020, 0.020);
      }
    }
  }

  // 5c. Weathered Timber X-Braced Trestle Bents along the lower/mid sections of the unified loop!
  //     Covers: back forest behind waterfall, far-right rocky cove, foreground X-braced wooden river bridge,
  //     under-crossing, front-left pines, and lower inner-left climb — automatically skipping the tunnel bore,
  //     high iron viaduct spans, and any lower-track overlap!
  const timberBentCount = 86;
  const riverBentFrames: Array<{ topL: THREE.Vector3; topR: THREE.Vector3; botL: THREE.Vector3; botR: THREE.Vector3; isRiver: boolean }> = [];

  // Arc-length boundaries of the high iron-viaduct sections (where iron lattice towers & stone pier carry the rails)
  const backPerimeterStartU = findClosestU(trackCurve, new THREE.Vector3(-4.60, 2.24, -4.40));
  const innerClimbIronStartU = findClosestU(trackCurve, new THREE.Vector3(-5.25, 2.74, -1.20));

  for (let i = 0; i < timberBentCount; i++) {
    const uw = i / timberBentCount;
    // Skip high viaduct + outer-left horseshoe (u < backPerimeterStartU) and high back ridge (u > innerClimbIronStartU)
    if (uw < backPerimeterStartU || uw > innerClimbIronStartU) continue;
    // Skip trestle posts inside the mountain tunnel bore and immediately inside either stone portal abutment!
    if (isInsideTunnelU(uw) || isInsideTunnelU(uw + 0.015) || isInsideTunnelU(uw - 0.015)) continue;

    const f = sampleTrackFrame(trackCurve, uw);
    if (hasLowerTrackBeneath(f.pos.x, f.pos.z, f.pos.y, 0.80)) continue;

    const topY = f.pos.y - 0.174;
    const terrainY = getTerrainHeight(f.pos.x, f.pos.z);
    const riv = getRiverSample(f.pos.x, f.pos.z);
    const inRiver = riv.dist < riv.halfWidth * 1.18 && f.pos.z > 2.5;
    const gY = (inRiver ? Math.min(terrainY, riv.waterY - 0.35) : terrainY) - 0.18;
    const h = topY - gY;
    if (h < 0.22) continue;

    const topHW = 0.25;
    const batter = Math.min(0.20, h * 0.11);
    const botHW = topHW + batter;

    const topL = f.pos.clone().addScaledVector(f.right, -topHW).setY(topY);
    const topR = f.pos.clone().addScaledVector(f.right,  topHW).setY(topY);
    const botL = f.pos.clone().addScaledVector(f.right, -botHW).setY(gY);
    const botR = f.pos.clone().addScaledVector(f.right,  botHW).setY(gY);

    // Outer battered timber posts
    pushStrutMatrix(timberStrutMatrices, topL, botL, 0.056, 0.056);
    pushStrutMatrix(timberStrutMatrices, topR, botR, 0.056, 0.056);

    // Inner plumb posts on taller / river bents
    if (h > 0.72) {
      const inL0 = f.pos.clone().addScaledVector(f.right, -0.10).setY(topY);
      const inL1 = f.pos.clone().addScaledVector(f.right, -0.10).setY(gY);
      const inR0 = f.pos.clone().addScaledVector(f.right,  0.10).setY(topY);
      const inR1 = f.pos.clone().addScaledVector(f.right,  0.10).setY(gY);
      pushStrutMatrix(timberStrutMatrices, inL0, inL1, 0.044, 0.044);
      pushStrutMatrix(timberStrutMatrices, inR0, inR1, 0.044, 0.044);
    }

    // Transverse heavy timber cap beam
    const capL = f.pos.clone().addScaledVector(f.right, -0.34).setY(topY + 0.01);
    const capR = f.pos.clone().addScaledVector(f.right,  0.34).setY(topY + 0.01);
    pushStrutMatrix(timberStrutMatrices, capL, capR, 0.078, 0.092);

    // Transverse X-bracing across the bent
    if (h > 0.45) {
      const midFrac = 0.84;
      const braceBotL = topL.clone().lerp(botL, midFrac);
      const braceBotR = topR.clone().lerp(botR, midFrac);
      pushStrutMatrix(timberStrutMatrices, topL, braceBotR, 0.036, 0.030);
      pushStrutMatrix(timberStrutMatrices, topR, braceBotL, 0.036, 0.030);
      // Mid horizontal ledger tie
      const midL = topL.clone().lerp(botL, 0.50);
      const midR = topR.clone().lerp(botR, 0.50);
      pushStrutMatrix(timberStrutMatrices, midL, midR, 0.038, 0.038);
    }

    // Track bents along the visible foreground river & far-right curve for longitudinal X-braces!
    const isVisibleSpan = (f.pos.z > 3.6 && f.pos.x > -3.5 && f.pos.x < 4.5) || (f.pos.x > 6.4 && f.pos.z > -0.2);
    riverBentFrames.push({ topL, topR, botL, botR, isRiver: isVisibleSpan });
  }

  // Add longitudinal diagonal X-braces between adjacent foreground river trestle bents (matches front_trestle.png!)
  for (let i = 0; i < riverBentFrames.length - 1; i++) {
    const a = riverBentFrames[i];
    const b = riverBentFrames[i + 1];
    if (!a.isRiver || !b.isRiver) continue;
    if (a.topL.distanceTo(b.topL) > 1.35) continue;
    const aMidL = a.topL.clone().lerp(a.botL, 0.68);
    const bMidL = b.topL.clone().lerp(b.botL, 0.68);
    const aMidR = a.topR.clone().lerp(a.botR, 0.68);
    const bMidR = b.topR.clone().lerp(b.botR, 0.68);
    pushStrutMatrix(timberStrutMatrices, a.topL, bMidL, 0.034, 0.030);
    pushStrutMatrix(timberStrutMatrices, b.topL, aMidL, 0.034, 0.030);
    pushStrutMatrix(timberStrutMatrices, a.topR, bMidR, 0.034, 0.030);
    pushStrutMatrix(timberStrutMatrices, b.topR, aMidR, 0.034, 0.030);
    pushStrutMatrix(timberStrutMatrices, aMidL, bMidL, 0.036, 0.036);
    pushStrutMatrix(timberStrutMatrices, aMidR, bMidR, 0.036, 0.036);
  }

  // Emit batched InstancedMeshes for all iron lattice struts, timber trestles, and stone footings!
  const unitBoxGeo = track(new THREE.BoxGeometry(1, 1, 1));

  const ironInst = new THREE.InstancedMesh(unitBoxGeo, ironLatticeMat, ironStrutMatrices.length);
  ironInst.name = 'railwayIronLatticeTowers';
  ironInst.castShadow = true;
  ironInst.receiveShadow = true;
  ironStrutMatrices.forEach((m, i) => ironInst.setMatrixAt(i, m));
  ironInst.instanceMatrix.needsUpdate = true;
  group.add(ironInst);

  const timberInst = new THREE.InstancedMesh(unitBoxGeo, timberTrestleMat, timberStrutMatrices.length);
  timberInst.name = 'railwayTimberTrestles';
  timberInst.castShadow = true;
  timberInst.receiveShadow = true;
  timberStrutMatrices.forEach((m, i) => timberInst.setMatrixAt(i, m));
  timberInst.instanceMatrix.needsUpdate = true;
  group.add(timberInst);

  if (footingMatrices.length > 0) {
    const footInst = new THREE.InstancedMesh(unitBoxGeo, pierStoneMat, footingMatrices.length);
    footInst.name = 'railwayPierFootings';
    footInst.castShadow = true;
    footInst.receiveShadow = true;
    footingMatrices.forEach((m, i) => footInst.setMatrixAt(i, m));
    footInst.instanceMatrix.needsUpdate = true;
    group.add(footInst);
  }

  // 5d. Deck along the loop, from the same rules that placed the structures: the rails stand on a
  // bridge where the deck is clearly above the ground or water, iron on the viaduct sections the
  // timber bents skip, timber elsewhere.
  const DECK_BINS = 1024;
  const deckTable = new Uint8Array(DECK_BINS);
  const deckP = new THREE.Vector3();
  for (let i = 0; i < DECK_BINS; i++) {
    const u = (i + 0.5) / DECK_BINS;
    if (isInsideTunnelU(u)) {
      deckTable[i] = TRACK_DECK.tunnel;
      continue;
    }
    trackCurve.getPointAt(u, deckP);
    const riv = getRiverSample(deckP.x, deckP.z);
    const terrainY = getTerrainHeight(deckP.x, deckP.z);
    const groundY = riv.dist < riv.halfWidth ? Math.min(terrainY, riv.waterY) : terrainY;
    if (deckP.y - groundY < 0.45) deckTable[i] = TRACK_DECK.ground;
    else deckTable[i] = u < backPerimeterStartU || u > innerClimbIronStartU ? TRACK_DECK.iron : TRACK_DECK.timber;
  }
  const deckAtU = (u: number): TrackDeck =>
    deckTable[Math.min(DECK_BINS - 1, Math.floor((((u % 1) + 1) % 1) * DECK_BINS))] as TrackDeck;

  yield;

  // =========================================================================
  // 6. STORYTELLING RAILWAY PROPS (Detailed Semaphore Signal & Timber Interlocking Watchtowers!)
  // =========================================================================
  const propsGroup = new THREE.Group();
  propsGroup.name = 'railwayProps';

  const signalLampMat = track(new THREE.MeshStandardMaterial({
    color: 0xffd796,
    emissive: new THREE.Color(0xffaa38),
    emissiveIntensity: 0.42,
    roughness: 0.20,
  }));

  const towerCabinGlassMat = track(new THREE.MeshStandardMaterial({
    color: 0x263238,
    emissive: new THREE.Color(0xffb454),
    emissiveIntensity: 0.10,
    roughness: 0.14,
    metalness: 0.34,
    transparent: true,
    opacity: 0.50,
    envMapIntensity: 1.35,
  }));

  const towerTimberMat = track(new THREE.MeshLambertMaterial({
    color: 0x866244,
    map: textures.woodColor,
    bumpMap: textures.woodBump,
    bumpScale: 0.032,
  }));

  // Painted cabin boards: only a key; the prop batcher paints them through the wood map.
  const towerPaintMat = track(new THREE.MeshLambertMaterial());

  const towerTrimMat = track(new THREE.MeshLambertMaterial({
    color: 0x3a5444,
    map: textures.beamWoodColor,
    bumpMap: textures.beamWoodBump,
    bumpScale: 0.028,
  }));

  const towerShingleMat = track(new THREE.MeshLambertMaterial({
    color: 0x5f646b,
    map: textures.roofColor,
    bumpMap: textures.roofBump,
    bumpScale: 0.042,
  }));
  silverTimber(towerShingleMat, 0.35, 2.0);

  const towerIronMat = track(new THREE.MeshStandardMaterial({
    color: 0x33302d,
    roughness: 0.56,
    metalness: 0.68,
    envMapIntensity: 0.72,
  }));

  const towerBrassMat = track(new THREE.MeshStandardMaterial({
    color: 0xd4a652,
    roughness: 0.30,
    metalness: 0.86,
    envMapIntensity: 1.10,
  }));

  const towerLeverRedMat = track(new THREE.MeshStandardMaterial({
    color: 0x9b2c20,
    roughness: 0.55,
    metalness: 0.18,
  }));

  // Consolidate railway prop matte/wood/metal materials via vertex colors inside sharedPropsBatch (-8 draw calls!)
  const propWoodUnifiedMat = track(new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: textures.woodColor,
  }));
  silverTimber(propWoodUnifiedMat, 0.2, 2.4);
  const propMetalUnifiedMat = track(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.48,
    metalness: 0.62,
    envMapIntensity: 0.85,
  }));
  const propPlainMatteMat = track(new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
  }));
  const propMatRedirects = new Map<THREE.Material, { target: THREE.Material; color: THREE.Color }>([
    // Weathered frame, cream cabin, railway-green trim: three tones that separate from the brown train.
    [towerTimberMat,   { target: propWoodUnifiedMat,  color: new THREE.Color(0x9a9890) }],
    [towerPaintMat,    { target: propWoodUnifiedMat,  color: new THREE.Color(0xe6e3da) }],
    [towerTrimMat,     { target: propWoodUnifiedMat,  color: new THREE.Color(0x3a5444) }],
    [towerIronMat,     { target: propMetalUnifiedMat, color: new THREE.Color(0x33302d) }],
    [towerBrassMat,    { target: propMetalUnifiedMat, color: new THREE.Color(0xd4a652) }],
    [towerLeverRedMat, { target: propPlainMatteMat,   color: new THREE.Color(0x9b2c20) }],
  ]);

  // Helper: shared world-space per-material geometry batcher across semaphore, all 3 watchtowers & hay bales
  const createPropBatcher = () => {
    const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const frameMat = new THREE.Matrix4();
    let hasFrame = false;
    const setFrame = (pos: [number, number, number] | null, yaw = 0) => {
      if (!pos) {
        hasFrame = false;
        frameMat.identity();
      } else {
        hasFrame = true;
        frameMat.compose(
          new THREE.Vector3(...pos),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw),
          new THREE.Vector3(1, 1, 1)
        );
      }
    };
    const stampColor = (g: THREE.BufferGeometry, c: THREE.Color) => {
      const cnt = g.attributes.position.count;
      const arr = new Float32Array(cnt * 3);
      for (let i = 0; i < cnt; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    };
    const add = (
      src: THREE.BufferGeometry,
      mat: THREE.Material,
      pos: [number, number, number] = [0, 0, 0],
      rot: [number, number, number] = [0, 0, 0],
      scale: [number, number, number] = [1, 1, 1]
    ) => {
      const redir = propMatRedirects.get(mat);
      const targetMat = redir ? redir.target : mat;
      const g = mergePart(src);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      for (const k of Object.keys(g.attributes)) {
        if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
      }
      if (redir) stampColor(g, redir.color);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(...pos),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
        new THREE.Vector3(...scale)
      );
      if (hasFrame) m.premultiply(frameMat);
      g.applyMatrix4(m);
      let list = buckets.get(targetMat);
      if (!list) { list = []; buckets.set(targetMat, list); }
      list.push(g);
    };
    const addSegment = (
      src: THREE.BufferGeometry,
      mat: THREE.Material,
      a: THREE.Vector3,
      b: THREE.Vector3,
      thickX: number,
      thickZ: number
    ) => {
      const dir = b.clone().sub(a);
      const len = dir.length();
      if (len < 1e-4) return;
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.divideScalar(len));
      const redir = propMatRedirects.get(mat);
      const targetMat = redir ? redir.target : mat;
      const g = mergePart(src);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      for (const k of Object.keys(g.attributes)) {
        if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
      }
      if (redir) stampColor(g, redir.color);
      const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(thickX, len, thickZ));
      if (hasFrame) m.premultiply(frameMat);
      g.applyMatrix4(m);
      let list = buckets.get(targetMat);
      if (!list) { list = []; buckets.set(targetMat, list); }
      list.push(g);
    };
    const flush = (parent: THREE.Object3D) => {
      for (const [mat, geos] of buckets.entries()) {
        if (!geos.length) continue;
        const merged = mergeIndexed(geos, false);
        for (const g of geos) g.dispose();
        if (!merged) continue;
        track(merged);
        const mesh = new THREE.Mesh(merged, mat);
        mesh.castShadow = !(mat as THREE.Material).transparent;
        mesh.receiveShadow = true;
        parent.add(mesh);
      }
      buckets.clear();
    };
    return { setFrame, add, addSegment, flush };
  };

  const sharedPropsBatch = createPropBatcher();
  const softPropBox = track(new RoundedBoxGeometry(1, 1, 1, 1, 0.12));
  const propCyl = track(new THREE.CylinderGeometry(1, 1, 1, 8));
  const propSphere = track(new THREE.SphereGeometry(1, 8, 6));

  // 6a. Detailed Vintage Semaphore Railway Signal Post (placed trackside on Leg 5 right next to the left signal watchtower,
  //     facing the oncoming train climbing from the under-crossing with clean train clearance!)
  {
    const semU = findClosestU(trackCurve, new THREE.Vector3(-5.68, 2.08, 1.42));
    const semPt = trackCurve.getPointAt(semU);
    const semTan = trackCurve.getTangentAt(semU).setY(0).normalize();
    // Right-hand side of the track in train travel direction (local +Z faces oncoming train -semTan, +X extends away from rails!)
    const semRightX = -semTan.z;
    const semRightZ = semTan.x;
    const semLatOffset = 0.66;
    const sx = semPt.x + semRightX * semLatOffset;
    const sz = semPt.z + semRightZ * semLatOffset;
    const sy = getTerrainHeight(sx, sz) - 0.04;
    const semYaw = Math.atan2(-semTan.x, -semTan.z);
    sharedPropsBatch.setFrame([sx, sy, sz], semYaw);
    const sb = sharedPropsBatch;

    const whiteMat = track(new THREE.MeshStandardMaterial({ color: 0xddd6c4, roughness: 0.72 }));
    const emeraldGlassMat = track(new THREE.MeshStandardMaterial({
      color: 0x268854,
      emissive: new THREE.Color(0x28c86a),
      emissiveIntensity: 0.35,
      roughness: 0.20,
    }));

    // Grounded stone base plinth + cast-iron base collar + pull-rod crank box
    sb.add(softPropBox, pierStoneMat, [0, 0.04, 0], [0, 0, 0], [0.22, 0.22, 0.22]);
    sb.add(propCyl, towerIronMat, [0, 0.18, 0], [0, 0, 0], [0.055, 0.12, 0.055]);
    sb.add(softPropBox, towerIronMat, [0.06, 0.22, 0], [0, 0, 0], [0.08, 0.10, 0.06]);

    // Tapered mast + finial spire + painted bands
    const mastGeo = new THREE.CylinderGeometry(0.022, 0.036, 1.88, 10);
    sb.add(mastGeo, towerIronMat, [0, 0.98, 0]);
    mastGeo.dispose();
    const finGeo = new THREE.ConeGeometry(0.026, 0.11, 8);
    sb.add(finGeo, towerBrassMat, [0, 1.97, 0]);
    finGeo.dispose();
    for (let k = 0; k < 3; k++) {
      sb.add(propCyl, whiteMat, [0, 1.12 + k * 0.24, 0], [0, 0, 0], [0.027, 0.13, 0.027]);
    }

    // Iron maintenance climbing ladder on rear of mast + service platform!
    for (const lx of [-0.036, 0.036]) {
      sb.add(propCyl, towerIronMat, [lx, 0.88, -0.048], [0, 0, 0], [0.005, 1.62, 0.005]);
    }
    for (let r = 0; r < 11; r++) {
      sb.add(propCyl, towerIronMat, [0, 0.18 + r * 0.145, -0.048], [0, 0, Math.PI * 0.5], [0.004, 0.072, 0.004]);
    }
    sb.add(softPropBox, towerIronMat, [0, 1.56, -0.055], [0, 0, 0], [0.16, 0.016, 0.12]);
    // Wire pull-rod running up to blade pivot
    sb.add(propCyl, towerIronMat, [0.045, 0.96, 0], [0, 0, 0], [0.004, 1.48, 0.004]);

    // Angled beveled semaphore blade + white band + cast spectacle counterweight with colored lenses!
    sb.add(softPropBox, towerLeverRedMat, [0.19, 1.74, 0.016], [0, 0, 0.34], [0.40, 0.082, 0.018]);
    sb.add(softPropBox, whiteMat, [0.29, 1.775, 0.017], [0, 0, 0.34], [0.052, 0.084, 0.021]);
    // Spectacle counterbalance casting + red & green signal roundels
    sb.add(softPropBox, towerIronMat, [-0.04, 1.68, 0.018], [0, 0, 0.34], [0.14, 0.13, 0.018]);
    sb.add(propCyl, towerLeverRedMat, [-0.05, 1.71, 0.022], [Math.PI * 0.5, 0, 0], [0.024, 0.020, 0.024]);
    sb.add(propCyl, emeraldGlassMat, [-0.06, 1.64, 0.022], [Math.PI * 0.5, 0, 0], [0.024, 0.020, 0.024]);
    // Signal lantern box with conical vent cap!
    sb.add(softPropBox, towerIronMat, [0.01, 1.68, -0.032], [0, 0, 0], [0.075, 0.095, 0.075]);
    sb.add(propSphere, signalLampMat, [0.01, 1.68, 0.008], [0, 0, 0], [0.028, 0.028, 0.022]);
    const capGeo = new THREE.ConeGeometry(0.054, 0.045, 8);
    sb.add(capGeo, towerIronMat, [0.01, 1.75, -0.032]);
    capGeo.dispose();
  }

  // 6b. Museum-Grade 19th-Century Timber Railway Signal / Interlocking Watchtowers!
  //     Grounded fieldstone plinths, heavy chamfered timber trestle with double X-bracing & bolted iron gussets,
  //     climbing ladder, cantilevered planked balcony with balustrade, hollow mullioned-window signal cabin
  //     with interior switch levers & glowing brass oil lantern, and layered shingle hip roof with rafters & stove pipe!
  const addSignalTower = (tx: number, tz: number, totalH: number, baseW: number, yaw: number) => {
    const ty = getTerrainHeight(tx, tz);
    sharedPropsBatch.setFrame([tx, ty, tz], yaw);
    const tb = sharedPropsBatch;

    const deckY = totalH * 0.72;
    const cabinH = Math.max(0.32, totalH * 0.34);
    const cabinW = baseW * 0.94;
    const hwTop = baseW * 0.48;
    const hwBot = baseW * 0.58;
    const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;

    // 1. Grounded fieldstone foundation piers & cast-iron post-shoe base plates!
    for (const [sx, sz] of c) {
      const fx = sx * hwBot;
      const fz = sz * hwBot;
      tb.add(softPropBox, pierStoneMat, [fx, -0.06, fz], [0, 0, 0], [0.12, 0.28, 0.12]);
      tb.add(softPropBox, towerIronMat, [fx, 0.09, fz], [0, 0, 0], [0.088, 0.036, 0.088]);
    }

    // 2. Battered chamfered heavy timber corner posts + full double X-bracing + iron bolted gusset plates!
    for (const [sx, sz] of c) {
      tb.addSegment(
        softPropBox,
        towerTimberMat,
        new THREE.Vector3(sx * hwBot, 0.08, sz * hwBot),
        new THREE.Vector3(sx * hwTop, deckY, sz * hwTop),
        0.048,
        0.048
      );
    }

    const bays = Math.max(1, Math.round(deckY / 0.44));
    for (let b = 0; b < bays; b++) {
      const f0 = b / bays;
      const f1 = (b + 1) / bays;
      const y0 = 0.08 + (deckY - 0.08) * f0;
      const y1 = 0.08 + (deckY - 0.08) * f1;
      const w0 = hwBot + (hwTop - hwBot) * f0;
      const w1 = hwBot + (hwTop - hwBot) * f1;

      for (let k = 0; k < 4; k++) {
        const [ax, az] = c[k];
        const [bx, bz] = c[(k + 1) % 4];
        const pA0 = new THREE.Vector3(ax * w0, y0, az * w0);
        const pB0 = new THREE.Vector3(bx * w0, y0, bz * w0);
        const pA1 = new THREE.Vector3(ax * w1, y1, az * w1);
        const pB1 = new THREE.Vector3(bx * w1, y1, bz * w1);

        // Horizontal ledger girt at top of bay + bottom tie on ground bay
        tb.addSegment(softPropBox, towerTimberMat, pA1, pB1, 0.034, 0.034);
        if (b === 0) tb.addSegment(softPropBox, towerTimberMat, pA0, pB0, 0.032, 0.032);

        // FULL DOUBLE X-BRACING on all 4 faces!
        tb.addSegment(softPropBox, towerTrimMat, pA0, pB1, 0.022, 0.020);
        tb.addSegment(softPropBox, towerTrimMat, pB0, pA1, 0.022, 0.020);

        // Cast-iron bolted center X-cross tie plate & corner gusset brackets!
        const xMid = pA0.clone().add(pB1).multiplyScalar(0.5);
        tb.add(softPropBox, towerIronMat, [xMid.x, xMid.y, xMid.z], [0, 0, 0], [0.036, 0.036, 0.036]);
        tb.add(softPropBox, towerIronMat, [pA1.x, pA1.y, pA1.z], [0, 0, 0], [0.062, 0.044, 0.062]);
      }
    }

    // 3. Cantilevered Planked Observation Gallery Deck + Knee-Braces + Balustrade Railing!
    const deckW = cabinW + 0.24;
    const deckHW = deckW * 0.5;
    // Supporting floor joists & diagonal timber knee-braces under the cantilevered balcony!
    for (const side of [-1, 1]) {
      tb.add(softPropBox, towerTrimMat, [side * hwTop, deckY - 0.015, 0], [0, 0, 0], [0.042, 0.046, deckW + 0.02]);
      tb.add(softPropBox, towerTrimMat, [0, deckY - 0.015, side * hwTop], [0, 0, 0], [deckW + 0.02, 0.046, 0.042]);
    }
    for (const [sx, sz] of c) {
      tb.addSegment(
        softPropBox,
        towerTrimMat,
        new THREE.Vector3(sx * hwTop, deckY - 0.16, sz * hwTop),
        new THREE.Vector3(sx * deckHW * 0.92, deckY - 0.01, sz * deckHW * 0.92),
        0.028,
        0.028
      );
    }
    // Individual planked wooden balcony deck boards!
    const plankN = 7;
    const plankW = deckW / plankN;
    for (let p = 0; p < plankN; p++) {
      const px = -deckHW + (p + 0.5) * plankW;
      tb.add(softPropBox, towerTimberMat, [px, deckY + 0.018, 0], [0, 0, 0], [plankW - 0.008, 0.022, deckW]);
    }

    // Perimeter wooden safety balustrade (corner newel posts + top/mid rails + balusters, leaving front-right ladder opening!)
    const railH = 0.175;
    for (const [sx, sz] of c) {
      tb.add(softPropBox, towerTrimMat, [sx * (deckHW - 0.02), deckY + railH * 0.5 + 0.02, sz * (deckHW - 0.02)], [0, 0, 0], [0.032, railH + 0.02, 0.032]);
      tb.add(softPropBox, towerTimberMat, [sx * (deckHW - 0.02), deckY + railH + 0.038, sz * (deckHW - 0.02)], [0, 0, 0], [0.042, 0.016, 0.042]);
    }
    const rOff = deckHW - 0.02;
    for (let sideIdx = 0; sideIdx < 4; sideIdx++) {
      const [ax, az] = c[sideIdx];
      const [bx, bz] = c[(sideIdx + 1) % 4];
      const pA = new THREE.Vector3(ax * rOff, deckY + railH + 0.02, az * rOff);
      const pB = new THREE.Vector3(bx * rOff, deckY + railH + 0.02, bz * rOff);
      // Leave a clean ladder arrival opening on side 0 (+Z/-Z) if tall tower
      const skipMid = sideIdx === 0 && deckY > 0.55;
      if (!skipMid) {
        tb.addSegment(softPropBox, towerTimberMat, pA, pB, 0.026, 0.020);
        tb.addSegment(softPropBox, towerTrimMat, pA.clone().setY(deckY + railH * 0.52 + 0.02), pB.clone().setY(deckY + railH * 0.52 + 0.02), 0.016, 0.014);
        for (let bal = 1; bal <= 3; bal++) {
          const bp = pA.clone().lerp(pB, bal / 4);
          tb.add(softPropBox, towerTrimMat, [bp.x, deckY + railH * 0.5 + 0.02, bp.z], [0, 0, 0], [0.014, railH, 0.014]);
        }
      }
    }

    // Wooden access climbing ladder ascending side 0 from ground straight onto the balcony!
    if (deckY > 0.45) {
      const ladZ0 = -hwBot - 0.06;
      const ladZ1 = -deckHW + 0.02;
      for (const lx of [-0.065, 0.065]) {
        tb.addSegment(
          softPropBox,
          towerTrimMat,
          new THREE.Vector3(lx, 0.0, ladZ0),
          new THREE.Vector3(lx, deckY + 0.10, ladZ1),
          0.020,
          0.016
        );
      }
      const rungs = Math.max(4, Math.round(deckY / 0.14));
      for (let r = 1; r <= rungs; r++) {
        const rf = r / (rungs + 0.5);
        const ry = rf * deckY;
        const rz = ladZ0 + (ladZ1 - ladZ0) * rf;
        tb.add(propCyl, towerTimberMat, [0, ry, rz], [0, 0, Math.PI * 0.5], [0.008, 0.135, 0.008]);
      }
    }

    // 4. GENUINE HOLLOW TIMBER SIGNAL CABIN (Extruded walls with real multi-pane observation windows & interior!)
    const cabY0 = deckY + 0.028;
    const cabHW = cabinW * 0.5;
    const wallT = 0.026;
    const winY0 = cabinH * 0.42;
    const winH = cabinH * 0.44;
    const winW = cabinW * 0.68;

    // Build reusable hollow windowed cabin wall via ExtrudeGeometry!
    const wallShape = new THREE.Shape();
    wallShape.moveTo(-cabHW, 0);
    wallShape.lineTo(cabHW, 0);
    wallShape.lineTo(cabHW, cabinH);
    wallShape.lineTo(-cabHW, cabinH);
    wallShape.closePath();
    const hole = new THREE.Path();
    hole.moveTo(-winW * 0.5, winY0);
    hole.lineTo(winW * 0.5, winY0);
    hole.lineTo(winW * 0.5, winY0 + winH);
    hole.lineTo(-winW * 0.5, winY0 + winH);
    hole.closePath();
    wallShape.holes.push(hole);
    const cabWallGeo = new THREE.ExtrudeGeometry(wallShape, {
      depth: wallT,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.003,
      bevelSegments: 2,
    });
    cabWallGeo.translate(0, 0, -wallT * 0.5);

    for (let s = 0; s < 4; s++) {
      const ang = (s * Math.PI) * 0.5;
      const nx = Math.sin(ang);
      const nz = Math.cos(ang);
      const dist = cabHW - wallT * 0.5;
      tb.add(cabWallGeo, towerPaintMat, [nx * dist, cabY0, nz * dist], [0, ang, 0]);

      // Beveled exterior window sill + top lintel + vertical & horizontal window muntin crossbars!
      const sDist = cabHW + 0.006;
      tb.add(softPropBox, towerTrimMat, [nx * sDist, cabY0 + winY0 - 0.008, nz * sDist], [0, ang, 0], [winW + 0.04, 0.020, 0.028]);
      tb.add(softPropBox, towerTrimMat, [nx * sDist, cabY0 + winY0 + winH + 0.008, nz * sDist], [0, ang, 0], [winW + 0.04, 0.018, 0.024]);
      // 3-pane vertical muntins + center horizontal transom bar
      for (const mx of [-winW * 0.17, winW * 0.17]) {
        tb.add(
          softPropBox,
          towerTrimMat,
          [nx * dist + Math.cos(ang) * mx, cabY0 + winY0 + winH * 0.5, nz * dist - Math.sin(ang) * mx],
          [0, ang, 0],
          [0.011, winH, 0.016]
        );
      }
      tb.add(softPropBox, towerTrimMat, [nx * dist, cabY0 + winY0 + winH * 0.54, nz * dist], [0, ang, 0], [winW, 0.010, 0.016]);
      // Semi-transparent glossy glass pane recessed cleanly inside the hollow wall!
      tb.add(softPropBox, towerCabinGlassMat, [nx * dist, cabY0 + winY0 + winH * 0.5, nz * dist], [0, ang, 0], [winW, winH, 0.006]);
    }
    cabWallGeo.dispose();

    // Vertical beveled corner trim boards framing the signal cabin
    for (const [sx, sz] of c) {
      tb.add(softPropBox, towerTrimMat, [sx * cabHW, cabY0 + cabinH * 0.5, sz * cabHW], [0, 0, 0], [0.026, cabinH + 0.01, 0.026]);
    }

    // REAL VISIBLE CABIN INTERIOR: oak floor, interlocking crimson/brass switch lever bank & hanging brass lantern!
    tb.add(softPropBox, towerTrimMat, [0, cabY0 + 0.01, 0], [0, 0, 0], [cabinW - 0.03, 0.018, cabinW - 0.03]);
    // Row of 4 miniature railway interlocking signal levers inside the cabin!
    for (let lv = 0; lv < 4; lv++) {
      const lx = -cabinW * 0.24 + lv * (cabinW * 0.16);
      const tilt = (lv % 2 === 0 ? 0.22 : -0.18);
      tb.add(propCyl, lv % 2 === 0 ? towerLeverRedMat : towerBrassMat, [lx, cabY0 + cabinH * 0.34, 0.02], [tilt, 0, 0], [0.008, cabinH * 0.44, 0.008]);
    }
    // Hanging brass oil lantern suspended from the rafters inside the cabin!
    tb.add(propCyl, towerIronMat, [0, cabY0 + cabinH - 0.03, 0], [0, 0, 0], [0.006, 0.06, 0.006]);
    tb.add(propSphere, signalLampMat, [0, cabY0 + cabinH - 0.075, 0], [0, 0, 0], [0.036, 0.042, 0.036]);
    tb.add(propCyl, towerBrassMat, [0, cabY0 + cabinH - 0.048, 0], [0, 0, 0], [0.042, 0.014, 0.042]);

    // 5. LAYERED WEATHERED CEDAR-SHINGLE HIP ROOF + EXPOSED RAFTER TAILS + RIDGE CAPS + FINIAL + STOVEPIPE!
    const roofY0 = cabY0 + cabinH;
    const roofOverW = cabinW + 0.28;
    const roofH = Math.max(0.22, baseW * 0.68);

    // Exposed carved timber eave rafter tails peeking out underneath all 4 roof overhangs!
    const raftN = 5;
    for (let r = 0; r < raftN; r++) {
      const off = -(cabinW * 0.44) + (r / (raftN - 1)) * (cabinW * 0.88);
      tb.add(softPropBox, towerTrimMat, [off, roofY0 - 0.008, 0], [0, 0, 0], [0.016, 0.022, roofOverW - 0.02]);
      tb.add(softPropBox, towerTrimMat, [0, roofY0 - 0.008, off], [0, 0, 0], [roofOverW - 0.02, 0.022, 0.016]);
    }

    // 6 stepped overlapping courses of beveled weathered shingle hip tiers (NO raw ConeGeometry pyramid!)
    const courses = 6;
    for (let tier = 0; tier < courses; tier++) {
      const f0 = tier / courses;
      const f1 = (tier + 1) / courses;
      const wTier = roofOverW * (1.0 - f0 * 0.86);
      const hTier = (roofH / courses) * 1.18;
      const yTier = roofY0 + f0 * roofH + hTier * 0.42;
      // Gently concave pagoda/Victorian bell-cast hip curve for authentic period charm!
      const curveScale = 1.0 - Math.pow(f0, 1.15) * 0.08;
      tb.add(softPropBox, towerShingleMat, [0, yTier, 0], [0, 0, 0], [wTier * curveScale, hTier, wTier * curveScale]);
      // Subtle darker trim shadow drip-edge under lowest eave course
      if (tier === 0) {
        tb.add(softPropBox, towerTrimMat, [0, roofY0 + 0.006, 0], [0, 0, 0], [roofOverW + 0.012, 0.018, roofOverW + 0.012]);
      }
      void f1;
    }

    // 4 Beveled corner hip ridge-caps running from eave corners cleanly up to the rooftop finial!
    const apex = new THREE.Vector3(0, roofY0 + roofH + 0.015, 0);
    for (const [sx, sz] of c) {
      tb.addSegment(
        softPropBox,
        towerTrimMat,
        new THREE.Vector3(sx * (roofOverW * 0.5), roofY0 + 0.012, sz * (roofOverW * 0.5)),
        apex,
        0.024,
        0.024
      );
    }

    // Turned copper/brass rooftop finial spire!
    tb.add(propSphere, towerBrassMat, [0, roofY0 + roofH + 0.032, 0], [0, 0, 0], [0.024, 0.024, 0.024]);
    tb.add(propCyl, towerBrassMat, [0, roofY0 + roofH + 0.075, 0], [0, 0, 0], [0.007, 0.078, 0.007]);

    // Tiny cast-iron potbelly stove chimney pipe with conical rain cap rising from one roof slope!
    const stX = cabinW * 0.24, stZ = -cabinW * 0.22;
    tb.add(propCyl, towerIronMat, [stX, roofY0 + roofH * 0.68, stZ], [0, 0, 0], [0.016, 0.16, 0.016]);
    const stCapGeo = new THREE.ConeGeometry(0.032, 0.026, 8);
    tb.add(stCapGeo, towerIronMat, [stX, roofY0 + roofH * 0.68 + 0.095, stZ]);
    stCapGeo.dispose();
  };

  addSignalTower(-4.72, 0.22, 1.62, 0.44, 0.25); // Left clearing watchtower (u=0.27, v=0.45)
  // Right of the stone bridge on the east bank, 0.9 past its landing and 0.6 off its axis: on the
  // landing it stood in front of the bridge's end (scratch/train/tower_spot.mjs measures the spot).
  addSignalTower( 4.34, 3.49, 1.24, 0.40, -0.35); // Right-of-bridge signal interlocking tower
  addSignalTower( 1.25, 6.28, 0.72, 0.30, 0.18);  // Front-right watchman booth (u=0.58, v=0.79)

  yield; // a repaint point for slow CPUs (~150 ms task on a 4x throttled CPU, measured 2026-12-04)

  // 6c. Realistic Baler-Pressed Golden-Straw Hay Bales on Level Timber Dunnage Pallet!
  //     (512x512 sun-bleached straw texture + exact-fit braided sisal twine!)
  {
    const hayRand = mulberry32(44921);
    const sz = 512;
    const cCol = document.createElement('canvas'); cCol.width = sz; cCol.height = sz;
    const cBmp = document.createElement('canvas'); cBmp.width = sz; cBmp.height = sz;
    const ctxC = cCol.getContext('2d')!;
    const ctxB = cBmp.getContext('2d')!;

    // Warm dry chaff base (natural sun-dried oat/timothy hay, never dark burnt brown!)
    ctxC.fillStyle = '#8b713b';
    ctxC.fillRect(0, 0, sz, sz);
    ctxB.fillStyle = '#383838';
    ctxB.fillRect(0, 0, sz, sz);

    // Subtle horizontal baler-flake stratification bands (real hay bales are compressed in layered slices!)
    for (let b = 0; b < 14; b++) {
      const by0 = (b / 14) * sz;
      const bh0 = sz / 14;
      const shade = b % 2 === 0 ? 'rgba(65, 50, 22, 0.14)' : 'rgba(235, 212, 148, 0.10)';
      ctxC.fillStyle = shade;
      ctxC.fillRect(0, by0, sz, bh0);
    }

    // Paint 2,400 crisp fine layered golden-straw, sun-bleached wheat & dry olive-hay stalks (wrappable!)
    for (let i = 0; i < 2400; i++) {
      const x = hayRand() * sz;
      const y = hayRand() * sz;
      const len = 26 + hayRand() * 88;
      const thick = 0.9 + hayRand() * 1.9;
      // Tightly packed horizontal baler orientation with realistic criss-crossing scatter stalks
      const ang = (hayRand() - 0.5) * (i < 1850 ? 0.22 : 0.85);
      const tone = hayRand();
      const col = tone < 0.12
        ? '#6c5628'
        : tone < 0.30
          ? '#a68b48'
          : tone < 0.56
            ? '#c9ac5f'
            : tone < 0.82
              ? '#dfc57a'
              : '#efe0a4';
      const lum = Math.round(78 + tone * 165);
      const bmpCol = `rgb(${lum},${lum},${lum})`;

      for (const ox of [-sz, 0, sz]) {
        for (const oy of [-sz, 0, sz]) {
          const px = x + ox;
          const py = y + oy;
          if (px + len < -8 || px - len > sz + 8 || py + len < -8 || py - len > sz + 8) continue;
          ctxC.save();
          ctxC.translate(px, py);
          ctxC.rotate(ang);
          ctxC.fillStyle = col;
          ctxC.fillRect(-len * 0.5, -thick * 0.5, len, thick);
          ctxC.restore();

          ctxB.save();
          ctxB.translate(px, py);
          ctxB.rotate(ang);
          ctxB.fillStyle = bmpCol;
          ctxB.fillRect(-len * 0.5, -thick * 0.5, len, thick);
          ctxB.restore();
        }
      }
    }

    const hayColorTex = track(new THREE.CanvasTexture(cCol));
    hayColorTex.colorSpace = THREE.SRGBColorSpace;
    hayColorTex.wrapS = hayColorTex.wrapT = THREE.RepeatWrapping;
    hayColorTex.repeat.set(1.6, 1.1);
    hayColorTex.anisotropy = 8;

    const hayBumpTex = track(new THREE.CanvasTexture(cBmp));
    hayBumpTex.wrapS = hayBumpTex.wrapT = THREE.RepeatWrapping;
    hayBumpTex.repeat.set(1.6, 1.1);
    hayBumpTex.anisotropy = 8;

    // Pallet placement constants (shared with hayMat triplanar projection so straw stalks align seamlessly along the bales!)
    const stackCenterX = -4.74;
    const stackCenterZ = 0.74;
    const palletTopY = Math.max(
      getTerrainHeight(-4.95, 0.68),
      getTerrainHeight(-4.53, 0.80),
      getTerrainHeight(stackCenterX, stackCenterZ)
    ) + 0.026;
    const palletYaw = 0.14;
    const cP = Math.cos(palletYaw), sP = Math.sin(palletYaw);

    const hayMat = track(new THREE.MeshLambertMaterial({
      color: 0xe6d3a0,
      map: hayColorTex,
      bumpMap: hayBumpTex,
      bumpScale: 0.024,
    }));
    hayMat.customProgramCacheKey = () => 'hayBaleTriplanarSoftV1';
    hayMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vHayLocalPos;
          varying vec3 vHayLocalNormal;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            vec3 hayWp = (modelMatrix * vec4(transformed, 1.0)).xyz - vec3(${stackCenterX.toFixed(4)}, ${palletTopY.toFixed(4)}, ${stackCenterZ.toFixed(4)});
            vec3 hayWn = normalize(mat3(modelMatrix) * objectNormal);
            vHayLocalPos = vec3(hayWp.x * ${cP.toFixed(6)} - hayWp.z * ${sP.toFixed(6)}, hayWp.y, hayWp.x * ${sP.toFixed(6)} + hayWp.z * ${cP.toFixed(6)});
            vHayLocalNormal = normalize(vec3(hayWn.x * ${cP.toFixed(6)} - hayWn.z * ${sP.toFixed(6)}, hayWn.y, hayWn.x * ${sP.toFixed(6)} + hayWn.z * ${cP.toFixed(6)}));
          }`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vHayLocalPos;
          varying vec3 vHayLocalNormal;`
        )
        .replace(
          '#include <bumpmap_pars_fragment>',
          `#include <bumpmap_pars_fragment>
          #ifdef USE_BUMPMAP
            float sampleHayBumpTri( vec3 pL, vec3 w ) {
              float bx = texture2D( bumpMap, pL.zy * vec2( 4.2, 4.6 ) + vec2( 0.37, 0.19 ) ).x;
              float by = texture2D( bumpMap, pL.xz * vec2( 3.6, 3.8 ) ).x;
              float bz = texture2D( bumpMap, pL.xy * vec2( 3.6, 4.6 ) ).x;
              return bx * w.x + by * w.y + bz * w.z;
            }
          #endif`
        )
        .replace(
          '#include <map_fragment>',
          `#ifdef USE_MAP
            vec3 hayTriN = abs( normalize( vHayLocalNormal ) );
            vec3 hayTriW = pow( hayTriN, vec3( 2.8 ) );
            hayTriW /= max( hayTriW.x + hayTriW.y + hayTriW.z, 1e-4 );
            // Seamless triplanar golden-straw projection across rounded bale bevels & corners (ZERO UV edge seams!)
            vec3 hayColX = texture2D( map, vHayLocalPos.zy * vec2( 4.2, 4.6 ) + vec2( 0.37, 0.19 ) ).rgb * 0.91;
            vec3 hayColY = texture2D( map, vHayLocalPos.xz * vec2( 3.6, 3.8 ) ).rgb;
            vec3 hayColZ = texture2D( map, vHayLocalPos.xy * vec2( 3.6, 4.6 ) ).rgb * 0.97;
            vec3 hayBlendCol = hayColX * hayTriW.x + hayColY * hayTriW.y + hayColZ * hayTriW.z;
            // Subtle warm fiber variation & soft micro-cavity depth along compressed straw stalks
            float hayEdgeMix = 1.0 - max( hayTriW.x, max( hayTriW.y, hayTriW.z ) );
            float hayLum = dot( hayBlendCol, vec3( 0.299, 0.587, 0.114 ) );
            hayBlendCol *= mix( 0.94, 1.05, smoothstep( 0.22, 0.72, hayLum ) );
            hayBlendCol *= mix( 1.0, 1.03, hayEdgeMix * 0.5 );
            diffuseColor.rgb *= hayBlendCol;
          #endif`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_BUMPMAP
            vec3 hayBN = abs( normalize( vHayLocalNormal ) );
            vec3 hayBW = pow( hayBN, vec3( 2.8 ) );
            hayBW /= max( hayBW.x + hayBW.y + hayBW.z, 1e-4 );
            vec3 hayDpX = dFdx( vHayLocalPos );
            vec3 hayDpY = dFdy( vHayLocalPos );
            float hayH0 = sampleHayBumpTri( vHayLocalPos, hayBW );
            float hayHx = sampleHayBumpTri( vHayLocalPos + hayDpX, hayBW );
            float hayHy = sampleHayBumpTri( vHayLocalPos + hayDpY, hayBW );
            vec2 hayDh = vec2( hayHx - hayH0, hayHy - hayH0 ) * bumpScale;
            normal = perturbNormalArb( - vViewPosition, normal, hayDh, faceDirection );
          #endif`
        )
        .replace(
          'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );\n\tvec3 irradiance = dotNL * directLight.color;',
          `float rawDotNL = dot( geometryNormal, directLight.direction );
          // Soft fibrous dry-straw wrap-diffuse + subtle grazing fiber sheen so sunlight rolls softly over rounded bale shoulders!
          float wrapNL = saturate( ( rawDotNL + 0.30 ) / 1.30 );
          float hayRim = pow( 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ), 2.6 ) * saturate( rawDotNL + 0.45 ) * 0.14;
          vec3 irradiance = ( mix( saturate( rawDotNL ), wrapNL, 0.55 ) + hayRim ) * directLight.color;`
        );
    };

    // Natural pale braided hemp/sisal baling twine (contrasts cleanly without looking like dark brown worms!)
    const twineMat = track(new THREE.MeshLambertMaterial({
      color: 0xb6955c,
      bumpMap: hayBumpTex,
      bumpScale: 0.015,
    }));

    const bw = 0.44, bh = 0.23, bd = 0.29;
    // Shared exact deformation function so BOTH the welded rounded bale mesh AND the baling-twine loops match 1:1!
    const deformBalePoint = (x0: number, y0: number, z0: number, seed: number): [number, number, number] => {
      const hx = bw * 0.5, hy = bh * 0.5, hz = bd * 0.5;
      // Generous C1 rounded-box bevel (R = 4.2 cm) eliminating sharp 90-degree brick edges & corners!
      const bevelR = 0.042;
      const cx = hx - bevelR, cy = hy - bevelR, cz = hz - bevelR;
      const qx = Math.max(-cx, Math.min(cx, x0));
      const qy = Math.max(-cy, Math.min(cy, y0));
      const qz = Math.max(-cz, Math.min(cz, z0));
      const dx = x0 - qx, dy = y0 - qy, dz = z0 - qz;
      const dLen = Math.hypot(dx, dy, dz);
      let x = dLen > 1e-6 ? qx + (dx / dLen) * bevelR : x0;
      let y = dLen > 1e-6 ? qy + (dy / dLen) * bevelR : y0;
      let z = dLen > 1e-6 ? qz + (dz / dLen) * bevelR : z0;

      // Smooth outward normal direction (continuous everywhere, zero discontinuity across midlines!)
      const onx = x / hx, ony = y / hy, onz = z / hz;
      const onLen = Math.hypot(onx, ony, onz) || 1;
      const ux = onx / onLen, uy = ony / onLen, uz = onz / onLen;

      // Soft pillowed twin baling-twine cinch indentations at x = +-0.125 + natural belly & weight slump
      const dRopeL = Math.abs(x + 0.125);
      const dRopeR = Math.abs(x - 0.125);
      const cinch = Math.exp(-(dRopeL * dRopeL) / 0.00042) + Math.exp(-(dRopeR * dRopeR) / 0.00042);
      const radialCinch = 1.0 - cinch * 0.068;
      const nx = x / hx;
      const belly = 1.0 + (1.0 - Math.min(1, nx * nx)) * 0.036;
      const slump = 1.0 - (y / hy) * 0.022;
      y *= radialCinch * belly;
      z *= radialCinch * belly * slump;

      // Organic compressed-straw cluster & baler-flake irregularity so NO edge reads as a ruler-straight CAD bevel!
      const clump =
        Math.sin(x * 16.0 + z * 13.0 + seed * 3.1) * 0.0044 +
        Math.cos(y * 19.0 - x * 14.0 + z * 11.0 + seed * 5.7) * 0.0036;
      const flake =
        Math.sin(x * 46.0 + Math.sin(z * 17.0 + seed) * 1.4 + seed * 2.3) * 0.0019 +
        Math.cos(z * 38.0 + y * 29.0 + seed * 4.9) * 0.0016;
      const organic = clump + flake;
      x += ux * organic * 0.85;
      y += uy * organic;
      z += uz * organic;
      return [x, y, z];
    };

    // Weld coincident BoxGeometry face vertices BEFORE computing vertex normals -> 100% smooth continuous edges!
    const weldBaleGeometry = (src: THREE.BufferGeometry): THREE.BufferGeometry => {
      const pos = src.attributes.position;
      const uv = src.attributes.uv;
      const idxAttr = src.index;
      const invTol = 1e4;
      const map = new Map<string, number>();
      const newPos: number[] = [];
      const newUv: number[] = [];
      const remap = new Int32Array(pos.count);

      for (let i = 0; i < pos.count; i++) {
        const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
        const key = `${Math.round(px * invTol)}_${Math.round(py * invTol)}_${Math.round(pz * invTol)}`;
        let ni = map.get(key);
        if (ni === undefined) {
          ni = newPos.length / 3;
          map.set(key, ni);
          newPos.push(px, py, pz);
          newUv.push(uv.getX(i), uv.getY(i));
        }
        remap[i] = ni;
      }

      const newIndices: number[] = [];
      if (idxAttr) {
        for (let i = 0; i < idxAttr.count; i++) {
          newIndices.push(remap[idxAttr.getX(i)]);
        }
      } else {
        for (let i = 0; i < pos.count; i++) newIndices.push(remap[i]);
      }

      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.Float32BufferAttribute(newPos, 3));
      out.setAttribute('uv', new THREE.Float32BufferAttribute(newUv, 2));
      out.setIndex(newIndices);
      src.dispose();
      return out;
    };

    const createSculptedHayBaleGeo = (seed: number): THREE.BufferGeometry => {
      const raw = new THREE.BoxGeometry(bw, bh, bd, 28, 16, 18);
      const g = weldBaleGeometry(raw);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const [x, y, z] = deformBalePoint(p.getX(i), p.getY(i), p.getZ(i), seed);
        p.setXYZ(i, x, y, z);
      }
      g.computeVertexNormals();
      return g;
    };

    // Exact surface-hugging braided sisal twine loop tracing the EXACT rounded bale perimeter through deformBalePoint!
    const makeExactTwineLoopGeo = (xRope: number, seed: number): THREE.TubeGeometry => {
      const hy = bh * 0.5;
      const hz = bd * 0.5;
      const samples = 64;
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k < samples; k++) {
        const a = (k / samples) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const boxScale = 1.0 / Math.max(Math.abs(ca), Math.abs(sa), 1e-4);
        const sy = sa * boxScale * hy;
        const sz = ca * boxScale * hz;
        const [dx, dy, dz] = deformBalePoint(xRope, sy, sz, seed);
        const nl = Math.hypot(dy, dz) || 1;
        pts.push(new THREE.Vector3(dx, dy + (dy / nl) * 0.0034, dz + (dz / nl) * 0.0034));
      }
      const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
      return new THREE.TubeGeometry(curve, 64, 0.0036, 6, true);
    };

    sharedPropsBatch.setFrame(null);
    const hb = sharedPropsBatch;

    // Level rough-hewn weathered timber dunnage pallet seated solidly into the sloped ground (zero floating bales!)
    // Two sturdy longitudinal ground runners (deep enough to embed cleanly into the slope!)
    for (const szOff of [-0.15, 0.15]) {
      const rx = stackCenterX + szOff * sP;
      const rz = stackCenterZ + szOff * cP;
      hb.add(softPropBox, towerTimberMat, [rx, palletTopY - 0.055, rz], [0, palletYaw, 0], [0.88, 0.09, 0.062]);
    }
    // Four cross deck slats forming a crisp flat hay pallet surface at y = palletTopY!
    for (const sxOff of [-0.34, -0.11, 0.11, 0.34]) {
      const sx = stackCenterX + sxOff * cP;
      const sz = stackCenterZ - sxOff * sP;
      hb.add(softPropBox, towerTimberMat, [sx, palletTopY - 0.008, sz], [0, palletYaw, 0], [0.095, 0.018, 0.40]);
    }

    // Three cleanly stacked hay bales resting squarely on the level pallet (2 bottom side-by-side + 1 bridging on top!)
    const bales: Array<[number, number, number, number, number]> = [
      [stackCenterX - 0.235 * cP, stackCenterZ + 0.235 * sP, palletTopY + bh * 0.49, palletYaw + 0.04, 1.1],
      [stackCenterX + 0.235 * cP, stackCenterZ - 0.235 * sP, palletTopY + bh * 0.49, palletYaw - 0.05, 2.3],
      [stackCenterX + 0.015 * cP, stackCenterZ - 0.015 * sP, palletTopY + bh * 1.44, palletYaw + 0.09, 3.7],
    ];

    for (const [hx, hz, by, rot, seed] of bales) {
      const baleGeo = createSculptedHayBaleGeo(seed);
      hb.add(baleGeo, hayMat, [hx, by, hz], [0, rot, 0]);
      baleGeo.dispose();

      // Exact surface-hugging twin pale sisal baling-twine loops (zero clipping or burying!)
      for (const rx of [-0.125, 0.125]) {
        const loopGeo = makeExactTwineLoopGeo(rx, seed);
        hb.add(loopGeo, twineMat, [hx, by, hz], [0, rot, 0]);
        loopGeo.dispose();
      }
    }
  }
  sharedPropsBatch.flush(propsGroup);

  yield; // a repaint point for slow CPUs (~150 ms task on a 4x throttled CPU, measured 2026-12-04)

  // 6d. Front-Right Weathered Wooden Split-Rail Fence along wildflower meadow rim!
  {
    const fencePts: Array<[number, number]> = [
      [1.45, 6.65],
      [2.18, 6.62],
      [2.95, 6.45],
      [3.72, 6.18],
      [4.48, 5.82],
      [5.18, 5.42],
    ];
    const fenceMats: THREE.Matrix4[] = [];
    for (let i = 0; i < fencePts.length; i++) {
      const [fx, fz] = fencePts[i];
      const fy = getTerrainHeight(fx, fz);
      pushStrutMatrix(fenceMats, new THREE.Vector3(fx, fy - 0.08, fz), new THREE.Vector3(fx, fy + 0.34, fz), 0.044, 0.044);
      if (i < fencePts.length - 1) {
        const [nx, nz] = fencePts[i + 1];
        const ny = getTerrainHeight(nx, nz);
        pushStrutMatrix(fenceMats, new THREE.Vector3(fx, fy + 0.26, fz), new THREE.Vector3(nx, ny + 0.26, nz), 0.032, 0.022);
        pushStrutMatrix(fenceMats, new THREE.Vector3(fx, fy + 0.13, fz), new THREE.Vector3(nx, ny + 0.13, nz), 0.032, 0.022);
      }
    }
    const fenceInst = new THREE.InstancedMesh(unitBoxGeo, timberTrestleMat, fenceMats.length);
    fenceInst.name = 'trainFrontRightFence';
    fenceInst.castShadow = true;
    fenceInst.receiveShadow = true;
    fenceMats.forEach((m, i) => fenceInst.setMatrixAt(i, m));
    fenceInst.instanceMatrix.needsUpdate = true;
    propsGroup.add(fenceInst);
  }

  group.add(propsGroup);
  scene.add(group);

  return {
    group,
    trackCurve,
    trackLength,
    upperCurve: trackCurve,
    upperLength: trackLength,
    heroLocomotiveU,
    tunnelFrontPortal,
    tunnelRearPortal,
    tunnelSamples,
    getTunnelBoreDist,
    isInsideTunnelU,
    deckAtU,
    setNight: (nightE: number) => {
      signalLampMat.emissiveIntensity = 0.42 + nightE * 3.4;
      towerCabinGlassMat.emissiveIntensity = 0.10 + nightE * 1.65;
    },
  };
}
