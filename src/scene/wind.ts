import * as THREE from 'three';
import { glsl, look, watchLook, watchProgram } from '../look/layer';
import type { FoliageId, FoliageLook } from '../look/atlas/foliage';

/**
 * Shared GPU Wind Flow System (zero CPU allocations per frame!).
 * Injects traveling multi-octave world-space wind gust waves + leaf flutter
 * directly into vertex shaders of trees, shrubs, ferns, grass, flowers & ivy.
 */
export const WIND_UNIFORMS = {
  uWindTime: { value: 0 },
  uWindDir: { value: new THREE.Vector2(0.84, 0.54).normalize() },
  uWindStrength: { value: 1.0 },
  // Instantaneous valley gust surge (0 calm lull .. 1 sweeping gust front)
  uWindGust: { value: 0.35 },
  // First-person walker foliage push-away interaction (inactive uPlayerActive=0 in orbit mode!)
  uPlayerPos: { value: new THREE.Vector3(0, -100, 0) },
  uPlayerTrailPos: { value: new THREE.Vector3(0, -100, 0) },
  uPlayerVel: { value: new THREE.Vector3(0, 0, 0) }, // (vx, horizontalSpeed, vz)
  // Last walking direction (x, z); length 0 before the first step, then 1. Kept while standing, so
  // parted plants stay parted until the walker leaves them, not the moment it stops.
  uPlayerHeading: { value: new THREE.Vector2(0, 0) },
  uPlayerActive: { value: 0.0 },
};

export interface WindOptions {
  /** Maximum horizontal sway amplitude in local/world units. */
  amplitude: number;
  /** Flutter frequency multiplier for fine leaf/petal vibration. */
  flutter?: number;
  /** Local Y below which the object is anchored (roots stay planted!). */
  anchorY?: number;
  /** Local height over which bend ramps from 0 -> 1. */
  heightSpan?: number;
  /** If true, bends smoothly from instance center (for crossed foliage cards / canopies). */
  canopyMode?: boolean;
  /** Multiplier on white dielectric GGX specular (low for needles/leaves to prevent chalky white back-view glare!). */
  foliageSpec?: number;
  /** How strongly the first-person walker pushes/bends this foliage aside (0 for solid trunks, ~0.85..1.25 for plants/boughs). */
  pushScale?: number;
  /** True for 360-deg radiating crowns (fern rosettes, spruce whorls) whose arms part sideways & dip instead of tilting opposite sides upward. */
  radialPush?: boolean;
  /**
   * How a canopy instance yields to the walker. 'self' (default): it tilts about its own centre (ivy
   * leaves on a wall). 'ground': it tilts about the ground under it, so the many sprigs of one bush
   * lean away together like a bush bending at its base. 'ring': it is a ring of boughs round a trunk
   * (spruce tier) that can never tilt whole; only its outer boughs bend.
   */
  crownPivot?: 'self' | 'ground' | 'ring';
  /** 'ring' only: the ring's outer rim in local units (radius, height). The body touches a ring where it meets the rim. */
  ringRim?: { radius: number; y: number };
}

/**
 * Makes a plant material sway, and gives it the look of its kind (atlas entry foliage.*: colour,
 * translucency, the tint an effect's foliage slot reads).
 */
export function applyWindSway<T extends THREE.MeshStandardMaterial | THREE.MeshLambertMaterial>(mat: T, kind: FoliageId, opts: WindOptions): T {
  const amp = opts.amplitude;
  const flutter = opts.flutter ?? 1.0;
  const anchorY = opts.anchorY ?? 0.0;
  const heightSpan = opts.heightSpan ?? 0.35;
  const canopyMode = opts.canopyMode ? 1.0 : 0.0;
  const foliageSpec = opts.foliageSpec ?? 0.22;
  const pushScale = opts.pushScale ?? 1.0;
  const radialPush = opts.radialPush ? 1.0 : 0.0;
  const crownPivot = opts.crownPivot === 'ground' ? 1.0 : opts.crownPivot === 'ring' ? 2.0 : 0.0;
  if (opts.crownPivot === 'ring' && !opts.ringRim) throw new Error(`applyWindSway(${kind}): a 'ring' crown needs ringRim`);
  const ringRim = opts.ringRim ?? { radius: 0, y: 0 };
  const isStandard = mat instanceof THREE.MeshStandardMaterial;
  // Bush and tree foliage (canopy) is solid to walking animals; ground plants (grass, ferns, flowers) are not.
  mat.userData.windCanopy = canopyMode === 1.0;
  // Read by foliageSprings.ts to simulate each plant's push spring with the same parameters.
  mat.userData.windPush = { pushScale, anchorY, canopy: canopyMode === 1.0, radial: radialPush === 1.0, crownPivot: opts.crownPivot ?? 'self', ringRim };

  // Look chunks (src/look/atlas/glsl.ts), resolved once here at build (and again on a dev hot swap).
  const readSlot = () => glsl('#include "glsl.foliage.color"');
  let colorSlot = readSlot();
  // The kind's look. Its uniforms are made here, so a dev hot swap can set them on the live program.
  const sss = { value: 0 };
  const tint = { value: new THREE.Vector4() };
  const dress = (f: FoliageLook) => {
    mat.color.set(f.color);
    sss.value = f.translucency;
    const t = f.tint ?? { color: 0xffffff, amount: 0 };
    const c = new THREE.Color(t.color);
    tint.value.set(c.r, c.g, c.b, t.amount);
  };
  dress(look(kind));
  // Names the look for the dev picker (src/dev/lookIds.ts).
  mat.userData.foliageKind = kind;
  if (import.meta.hot) watchLook(() => look(kind), dress);

  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);

    shader.uniforms.uWindTime = WIND_UNIFORMS.uWindTime;
    shader.uniforms.uWindDir = WIND_UNIFORMS.uWindDir;
    shader.uniforms.uWindStrength = WIND_UNIFORMS.uWindStrength;
    shader.uniforms.uWindGust = WIND_UNIFORMS.uWindGust;
    shader.uniforms.uPlayerPos = WIND_UNIFORMS.uPlayerPos;
    shader.uniforms.uPlayerTrailPos = WIND_UNIFORMS.uPlayerTrailPos;
    shader.uniforms.uPlayerVel = WIND_UNIFORMS.uPlayerVel;
    shader.uniforms.uPlayerHeading = WIND_UNIFORMS.uPlayerHeading;
    shader.uniforms.uPlayerActive = WIND_UNIFORMS.uPlayerActive;
    shader.uniforms.uWindAmp = { value: amp };
    shader.uniforms.uWindFlutter = { value: flutter };
    shader.uniforms.uWindAnchorY = { value: anchorY };
    shader.uniforms.uWindHeightSpan = { value: heightSpan };
    shader.uniforms.uWindCanopy = { value: canopyMode };
    shader.uniforms.uPushScale = { value: pushScale };
    shader.uniforms.uRadialPush = { value: radialPush };
    shader.uniforms.uCrownPivot = { value: crownPivot };
    shader.uniforms.uRingRim = { value: new THREE.Vector2(ringRim.radius, ringRim.y) };
    shader.uniforms.uFoliageSpec = { value: foliageSpec };
    shader.uniforms.uFoliageSSS = sss;
    shader.uniforms.uFoliageTint = tint;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWindTime;
        uniform vec2 uWindDir;
        uniform float uWindStrength;
        uniform float uWindGust;
        uniform vec3 uPlayerPos;
        uniform vec3 uPlayerTrailPos;
        uniform vec3 uPlayerVel;
        uniform vec2 uPlayerHeading;
        uniform float uPlayerActive;
        uniform float uWindAmp;
        uniform float uWindFlutter;
        uniform float uWindAnchorY;
        uniform float uWindHeightSpan;
        uniform float uWindCanopy;
        uniform float uPushScale;
        uniform float uRadialPush;
        uniform float uCrownPivot;
        uniform vec2 uRingRim;
        #ifdef USE_INSTANCING
          // Per-plant push spring state from foliageSprings.ts: (tiltX, tiltZ, motion 0..1).
          attribute vec3 aPushTilt;
        #endif
        // 2D rolling turbulent gust cell field (replaces rigid 1D planar sine stripe -> organic valley gusts!)
        // Returns vec3(gustEnvelope 0..1, crossEddy -1..1, recoilWave -1..1)
        vec3 evalAlpineWind2D(vec2 xz, vec2 dir, vec2 perp, float t, float seed) {
          float along = dot(xz, dir);
          float across = dot(xz, perp);
          float fMod = 0.90 + 0.22 * seed;
          // Primary sweeping gust cells (2D rolling patches traveling downwind with cross-wind undulation!)
          float p1 = along * 0.44 - t * 1.48 + sin(across * 0.38 - t * 0.42) * 1.15;
          float c1 = cos(across * 0.52 + sin(along * 0.24 - t * 0.35) * 0.85);
          float p2 = along * 0.86 - t * 2.32 + across * 0.31 + 1.7;
          float raw = 0.62 * sin(p1) * (0.68 + 0.32 * c1) + 0.38 * sin(p2);
          float env = clamp(0.5 + 0.5 * raw, 0.0, 1.0);
          float sharp = env * env * (3.0 - 2.0 * env);
          // Cross-wind vortex eddy & secondary elastic branch recoil
          float eddy = sin(along * 0.72 + across * 0.95 - t * (1.85 * fMod) + seed * 6.283) * 0.65
                     + cos(across * 1.35 - t * (2.45 * fMod) + seed * 4.1) * 0.35;
          float recoil = sin(t * (2.65 * fMod) - along * 0.65 + seed * 6.283);
          return vec3(sharp, eddy, recoil);
        }`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        // Evaluate 2D rolling gust field, height weight & inverse basis ONCE per vertex and share with begin_vertex!
        vec4 wPos0 = vec4(position, 1.0);
        vec3 instRootW = vec3(0.0);
        float instSeed = 0.5;
        #ifdef USE_INSTANCING
          wPos0 = instanceMatrix * wPos0;
          instRootW = (modelMatrix * instanceMatrix * vec4(0.0, uWindAnchorY, 0.0, 1.0)).xyz;
          instSeed = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          mat3 windInvBasis = inverse(mat3(modelMatrix) * mat3(instanceMatrix));
        #else
          instRootW = (modelMatrix * vec4(0.0, uWindAnchorY, 0.0, 1.0)).xyz;
          mat3 windInvBasis = inverse(mat3(modelMatrix));
        #endif
        wPos0 = modelMatrix * wPos0;

        float hWeight;
        float pushPivot;
        if (uWindCanopy > 0.5) {
          hWeight = clamp((wPos0.y - 0.65) * 0.42, 0.14, 1.25);
          pushPivot = 1.0;
        } else {
          float hNorm = clamp((position.y - uWindAnchorY) / max(0.01, uWindHeightSpan), 0.0, 1.25);
          hWeight = hNorm * hNorm;
          pushPivot = clamp(hNorm, 0.0, 1.35);
        }

        vec2 windPerp = vec2(-uWindDir.y, uWindDir.x);
        vec2 gustSampleXZ = uWindCanopy > 0.5 ? wPos0.xz : instRootW.xz;
        vec3 wf = evalAlpineWind2D(gustSampleXZ, uWindDir, windPerp, uWindTime, instSeed);
        float localGust = clamp(wf.x * (0.65 + 0.55 * uWindGust), 0.0, 1.40);
        float windScaleW = uWindAmp * uWindStrength * hWeight;

        // Rolling sunlight shimmer waves: tilt foliage normals subtly with each passing gust front!
        {
          float normTilt = (0.18 + 0.88 * localGust) * windScaleW * 3.4;
          vec2 tiltXZ = uWindDir * normTilt + windPerp * (wf.y * windScaleW * 1.4);
          objectNormal = normalize(objectNormal + windInvBasis * vec3(tiltXZ.x, 0.0, tiltXZ.y) * 0.48);
        }`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float stiffVar = 0.84 + 0.32 * instSeed;

          // Tier 1: Asymmetric downwind lean + sweeping 2D gust surge + elastic stem recoil (no metronome swing!)
          float mainBend = (0.20 + 0.98 * localGust + 0.16 * wf.z * (0.35 + 0.65 * localGust)) * stiffVar;
          // Tier 2: Elliptical 3D cross-wind eddy whip (natural figure-8 bough & reed sway)
          float crossWhip = wf.y * (0.26 + 0.48 * localGust) * stiffVar;
          // Tier 3: Gust-coupled high-frequency leaf/petal edge flutter (serene in lulls, lively shimmer in gusts!)
          float flutFreq = (4.2 * uWindFlutter) * (0.90 + 0.20 * instSeed);
          float flutPhase = uWindTime * flutFreq + dot(wPos0.xyz, vec3(5.3, 3.1, 4.7));
          float leafFlutter = (sin(flutPhase) * 0.62 + cos(flutPhase * 1.47 + 1.2) * 0.38)
                            * (0.14 + 0.42 * localGust) * min(uWindFlutter, 1.6);

          vec2 windOffset = uWindDir * ((mainBend + leafFlutter * 0.55) * windScaleW)
                          + windPerp * ((crossWhip + leafFlutter * 0.72) * windScaleW);
          // Arc-length conserving downward bend drop (real bending stems arc down instead of stretching!)
          float horizSq = dot(windOffset, windOffset);
          float bendDrop = -min(horizSq * 0.65 / max(0.18, uWindHeightSpan), length(windOffset) * 0.38);
          float flutterLift = leafFlutter * windScaleW * 0.18 * (uWindCanopy > 0.5 ? 1.0 : 0.45);
          vec3 worldDelta = vec3(windOffset.x, bendDrop + flutterLift, windOffset.y);

          // First-person walker foliage push.
          // Plants (grass, flowers, ferns, bush sprigs, ivy) tilt rigidly about their root by a
          // per-plant spring (aPushTilt, integrated on the CPU in foliageSprings.ts): the walker sets
          // a target and the spring follows it with momentum and damping, so plants part, swing once
          // and settle smoothly instead of snapping with the walker's every step and turn.
          // Spruce tiers are rings round a trunk that cannot tilt whole: their outer boughs bend per
          // vertex from the walker's body segment instead.
          #ifdef USE_INSTANCING
          if (uPlayerActive > 0.5 && uPushScale > 0.001) {
            vec3 instOrigin = (modelMatrix * instanceMatrix * vec4(0.0, uWindAnchorY, 0.0, 1.0)).xyz;
            vec3 relP = wPos0.xyz - instOrigin;
            float feetY = uPlayerPos.y - 0.30;

            // How free this vertex is to move: roots, stems and the trunk side of a whorl stay put.
            float flex;
            if (uWindCanopy > 0.5) {
              flex = smoothstep(0.04, 0.55, length(relP.xz));
            } else if (uRadialPush > 0.5) {
              flex = smoothstep(0.02, 0.32, length(relP));
            } else {
              flex = min(pushPivot, 1.2);
            }
            // Leaves tremble (~2 Hz) while the plant is in motion. Phase varies smoothly across the
            // plant, so a leaf flexes and never tears.
            float ph = dot(wPos0.xyz, vec3(9.0, 7.0, 11.0));
            vec3 shiver = vec3(sin(uWindTime * 14.0 + ph), 0.6 * sin(uWindTime * 17.0 + ph * 1.3), cos(uWindTime * 12.0 + ph * 0.7));

            if (uCrownPivot < 1.5) {
              // Rigid tilt: aPushTilt.xy = tilt vector (direction the tip moves, length = angle in rad).
              float ang = length(aPushTilt.xy);
              if (ang > 1e-4) {
                // Pivot: the root for ground plants; for bush sprigs the ground under the sprig, so
                // a bush's sprigs bend together and none swings its lower half toward the walker.
                vec3 pivot = instOrigin;
                if (uCrownPivot > 0.5) pivot.y = min(instOrigin.y, feetY);
                vec3 relPv = wPos0.xyz - pivot;
                vec3 axis = vec3(aPushTilt.y, 0.0, -aPushTilt.x) / ang;
                float cA = cos(ang);
                float sA = sin(ang);
                vec3 rotP = relPv * cA + cross(axis, relPv) * sA + axis * dot(axis, relPv) * (1.0 - cA);
                worldDelta += rotP - relPv;
              }
              // aPushTilt.z = 0..1 spring motion, so leaves tremble only while the plant swings.
              worldDelta += shiver * (aPushTilt.z * flex * 0.012);
            } else if (length(instOrigin.xz - uPlayerPos.xz) < 3.0) {
              // Spruce tier: one continuous disc of boughs round the trunk, so there are no separate
              // boughs to tilt, and a push that varies per vertex across the walker's path tears the
              // disc's large triangles into streaks. The tier yields as a whole instead: the boughs
              // facing the walker swing aside round the trunk and dip. Each vertex turns about the
              // trunk by angles smooth round the ring, so the disc bends and never tears; where it
              // parts it stretches at most 2x.
              // touch matches the ring's touch in foliageSprings.ts (its sound): the body is a segment
              // from 0.85 ahead of the walker back to its trail point; the ring is touched once that
              // segment reaches its rim, if the rim is level with the body.
              mat4 ringM = modelMatrix * instanceMatrix;
              float ringR = uRingRim.x * length(ringM[0].xz);
              float rimY = (ringM * vec4(0.0, uRingRim.y, 0.0, 1.0)).y;
              vec2 bodyA = uPlayerPos.xz + uPlayerVel.xz * 0.07 + uPlayerHeading * 0.85;
              vec2 bodyAB = uPlayerTrailPos.xz - bodyA;
              float along = clamp(dot(instOrigin.xz - bodyA, bodyAB) / max(dot(bodyAB, bodyAB), 1e-5), 0.0, 1.0);
              float dist = length(instOrigin.xz - (bodyA + bodyAB * along));
              float reach = 0.68 * (1.0 - 0.35 * along);
              float touch = (1.0 - smoothstep(0.0, reach, max(0.0, dist - ringR)))
                          * smoothstep(feetY - 0.20, feetY + 0.02, rimY) * (1.0 - smoothstep(feetY + 0.56, feetY + 0.86, rimY));
              // The boughs part round the walker's side of the trunk (the walker is never at the trunk).
              vec2 toWalker = uPlayerPos.xz - instOrigin.xz;
              float wd = length(toWalker);
              touch *= smoothstep(0.02, 0.12, wd);
              float r = length(relP.xz);
              if (touch > 0.0005 && r > 1e-4) {
                vec2 c = toWalker / wd;
                vec2 u = relP.xz / r;
                float cosD = dot(u, c);
                float sinD = c.x * u.y - c.y * u.x;
                float h = 0.5 + 0.5 * cosD;
                // The trunk side stays put; the outer boughs bend.
                float bend = touch * smoothstep(0.15, 0.7, r / ringR);
                // The boughs swing aside, left and right of the walker: up to ~30 deg, largest ~50 deg
                // round the ring from the walker, zero facing it and behind the trunk.
                // d(yaw)/d(angle) stays in -0.5..1: the disc never folds over itself.
                float yaw = bend * 1.2 * uPushScale * sinD * h * h;
                // A rim below the torso also dips a little under the body; none lifts or sags into view.
                float dip = bend * 0.12 * uPushScale * h * h * h * clamp((uPlayerPos.y - rimY) / 0.25, 0.0, 1.0);
                float cy = cos(yaw);
                float sy = sin(yaw);
                vec2 xz = vec2(relP.x * cy - relP.z * sy, relP.x * sy + relP.z * cy);
                float cb = cos(dip);
                float sb = sin(dip);
                float rNew = r * cb + relP.y * sb;
                vec3 moved = vec3(xz.x * (rNew / r), relP.y * cb - r * sb, xz.y * (rNew / r));
                worldDelta += moved - relP;
                worldDelta += shiver * (bend * h * h * clamp(uPlayerVel.y / 1.6, 0.0, 1.0) * 0.012);
              }
            }
          }
          #endif

          // Convert world wind + push delta cleanly back into local space (reuses pre-computed windInvBasis -> 0 extra inverse()!)
          transformed += windInvBasis * worldDelta;
        }`
      );

    shader.fragmentShader = shader.fragmentShader
      // The slot is inserted only when an effect fills it, so the default program is unchanged.
      .replace('#include <color_fragment>', colorSlot === '' ? '#include <color_fragment>' : `#include <color_fragment>\n${colorSlot}`)
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uFoliageSpec;
        uniform float uFoliageSSS;${colorSlot === '' ? '' : '\n        uniform vec4 uFoliageTint;'}`
      )
      .replace(
        '#include <lights_fragment_end>',
        glsl(`#include <lights_fragment_end>
        ${isStandard ? `
        // Botanical specular control: diffuses harsh white GGX forward-angle glare when orbiting behind trees toward the sun!
        reflectedLight.directSpecular *= uFoliageSpec;
        reflectedLight.indirectSpecular *= mix(0.24, 1.0, uFoliageSpec);` : ''}
        #include "glsl.foliage.translucency"`)
      );
  };
  // All parameters are shader uniforms -> share ONE compiled GPU program per material class!
  // A filled slot is part of the key, so new slot text compiles new programs (the default key is unchanged).
  mat.customProgramCacheKey = () => (isStandard ? 'wind_std_v14' : 'wind_lambert_v14') + (colorSlot === '' ? '' : `|${colorSlot}`);
  if (import.meta.hot) {
    watchProgram(readSlot, (text) => {
      colorSlot = text;
      mat.needsUpdate = true;
    });
  }
  return mat;
}
