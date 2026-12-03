import * as THREE from 'three';

/**
 * Shared GPU Wind Flow System (zero CPU allocations per frame!).
 * Injects traveling multi-octave world-space wind gust waves + leaf flutter
 * directly into vertex shaders of trees, shrubs, ferns, grass, flowers & ivy.
 */
export const WIND_UNIFORMS = {
  uWindTime: { value: 0 },
  uWindDir: { value: new THREE.Vector2(0.84, 0.54).normalize() },
  uWindStrength: { value: 1.0 },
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
  /** Subtle warm chlorophyll backlit subsurface leaf glow (0 for bark/trunks, 0.14..0.28 for leaves/ferns/grass). */
  translucency?: number;
  /** How strongly the first-person walker pushes/bends this foliage aside (0 for solid trunks, ~0.85..1.25 for plants/boughs). */
  pushScale?: number;
  /** True for 360-deg radiating crowns (fern rosettes, spruce whorls) whose arms part sideways & dip instead of tilting opposite sides upward. */
  radialPush?: boolean;
}

export function applyWindSway<T extends THREE.MeshStandardMaterial | THREE.MeshLambertMaterial>(mat: T, opts: WindOptions): T {
  const amp = opts.amplitude;
  const flutter = opts.flutter ?? 1.0;
  const anchorY = opts.anchorY ?? 0.0;
  const heightSpan = opts.heightSpan ?? 0.35;
  const canopyMode = opts.canopyMode ? 1.0 : 0.0;
  const foliageSpec = opts.foliageSpec ?? 0.22;
  const translucency = opts.translucency ?? 0.0;
  const pushScale = opts.pushScale ?? 1.0;
  const radialPush = opts.radialPush ? 1.0 : 0.0;
  const isStandard = mat instanceof THREE.MeshStandardMaterial;
  // Bush and tree foliage (canopy) is solid to walking animals; ground plants (grass, ferns, flowers) are not.
  mat.userData.windCanopy = canopyMode === 1.0;

  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);

    shader.uniforms.uWindTime = WIND_UNIFORMS.uWindTime;
    shader.uniforms.uWindDir = WIND_UNIFORMS.uWindDir;
    shader.uniforms.uWindStrength = WIND_UNIFORMS.uWindStrength;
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
    shader.uniforms.uFoliageSpec = { value: foliageSpec };
    shader.uniforms.uFoliageSSS = { value: translucency };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWindTime;
        uniform vec2 uWindDir;
        uniform float uWindStrength;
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
        uniform float uRadialPush;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // Compute coherent world position of this instance/vertex for sweeping gust waves
          vec4 wPos0 = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            wPos0 = instanceMatrix * wPos0;
          #endif
          wPos0 = modelMatrix * wPos0;

          float hWeight;
          float pushPivot;
          if (uWindCanopy > 0.5) {
            // Canopies & tree whorls sway smoothly proportional to elevation above meadow floor!
            hWeight = clamp((wPos0.y - 0.65) * 0.42, 0.14, 1.25);
            pushPivot = 1.0;
          } else {
            // Rooted plants (grass, ferns, flowers, trunks): strictly 0 at base, quadratic bend to tip!
            float hNorm = clamp((position.y - uWindAnchorY) / max(0.01, uWindHeightSpan), 0.0, 1.25);
            hWeight = hNorm * hNorm;
            pushPivot = clamp(hNorm, 0.0, 1.35);
          }

          float phase = dot(wPos0.xz, uWindDir) * 0.52 - uWindTime * 1.75;
          float gust = 0.65 * sin(phase) + 0.35 * sin(phase * 1.85 + 1.3);
          float detail = sin(uWindTime * (3.8 * uWindFlutter) + wPos0.x * 4.7 + wPos0.z * 3.9 + wPos0.y * 2.1) * 0.28;

          float sway = (gust + detail) * uWindAmp * uWindStrength * hWeight;
          vec2 windOffset = uWindDir * sway + vec2(-uWindDir.y, uWindDir.x) * (detail * uWindAmp * 0.42 * hWeight);
          vec3 worldDelta = vec3(windOffset.x, -abs(sway) * 0.16, windOffset.y);

          // First-person walker foliage push: a per-vertex field around the walker's body, so boughs and
          // blades part around you instead of whole plants and spruce tiers tilting as rigid blocks.
          if (uPlayerActive > 0.5 && uPushScale > 0.001) {
            #ifdef USE_INSTANCING
              vec3 instOrigin = (modelMatrix * instanceMatrix * vec4(0.0, uWindAnchorY, 0.0, 1.0)).xyz;
            #else
              vec3 instOrigin = (modelMatrix * vec4(0.0, uWindAnchorY, 0.0, 1.0)).xyz;
            #endif
            vec3 relP = wPos0.xyz - instOrigin;

            // The body is a segment from just ahead of the walker back to its trail point, which
            // follows on a fixed leash of walked path (firstPerson.ts). At eye height 0.5 the plants
            // at the feet are out of view, so the segment reaches 0.55 ahead along the last heading:
            // plants in front part sideways into a corridor you can see. Heading and leash both hold
            // while standing, so plants close only once the walker leaves them. uPlayerPos is damped
            // and trails the feet by ~v/14 s, so it is also led by that lag.
            float moving = length(uPlayerHeading);
            vec2 heading = uPlayerHeading / max(moving, 1e-4);
            vec2 bodyA = uPlayerPos.xz + uPlayerVel.xz * 0.07 + uPlayerHeading * 0.55;
            vec2 bodyAB = uPlayerTrailPos.xz - bodyA;
            float along = clamp(dot(wPos0.xz - bodyA, bodyAB) / max(dot(bodyAB, bodyAB), 1e-5), 0.0, 1.0);
            vec2 dBody = wPos0.xz - (bodyA + bodyAB * along);
            float rBody = length(dBody);

            // Contact radius = body (0.14) + how far a plant of this kind reaches into you.
            float reach = (uWindCanopy > 0.5 ? 0.58 : (uRadialPush > 0.5 ? 0.48 : 0.42)) * (1.0 - 0.35 * along);
            float wReach = 1.0 - smoothstep(0.0, reach, rBody);
            // Only what is level with the body is touched (feet to just above the head, eye is 0.5).
            float feetY = uPlayerPos.y - 0.30;
            float wLevel = smoothstep(feetY - 0.20, feetY + 0.02, wPos0.y) * (1.0 - smoothstep(feetY + 0.56, feetY + 0.86, wPos0.y));

            // How free this vertex is to move: roots, stems and the trunk side of a whorl stay put.
            float flex;
            if (uWindCanopy > 0.5) {
              flex = smoothstep(0.04, 0.55, length(relP.xz));
            } else if (uRadialPush > 0.5) {
              flex = smoothstep(0.02, 0.32, length(relP));
            } else {
              flex = min(pushPivot, 1.2);
            }

            float amt = wReach * wLevel * flex;
            if (amt > 0.0005) {
              // Push only sideways off the path. A forward part pushes a plant ahead away, then
              // snaps it back toward the walker as the walker overtakes it. Before the first step
              // the push is radial. d/(r+eps) is continuous through r = 0: no flips.
              vec2 dSide = dBody - heading * (dot(dBody, heading) * moving);
              vec2 dirVert = dSide / (length(dSide) + 0.03);
              // A per-vertex direction splits a plant that straddles the path (left half left,
              // right half right), so it stretches wide like a scale-up. Plants lean as one piece,
              // away from where their root sits. Only the outer boughs of a wide crown (a spruce
              // tier is a ring round the trunk) take their own direction, so the ring never slides.
              float alongR = clamp(dot(instOrigin.xz - bodyA, bodyAB) / max(dot(bodyAB, bodyAB), 1e-5), 0.0, 1.0);
              vec2 dRoot = instOrigin.xz - (bodyA + bodyAB * alongR);
              dRoot -= heading * (dot(dRoot, heading) * moving);
              vec2 dirRoot = dRoot / (length(dRoot) + 0.02);
              float ownDir = uWindCanopy > 0.5 ? smoothstep(0.30, 0.70, length(relP.xz)) : 0.0;
              vec2 pushDir = mix(dirRoot, dirVert, ownDir);
              // Peak below 0.67 x reach keeps r -> r + disp(r) monotonic: foliage never folds through itself.
              float speedNorm = clamp(uPlayerVel.y / 1.6, 0.0, 1.0);
              float rustle = 1.0 + 0.12 * speedNorm * sin(uWindTime * 5.5 + instOrigin.x * 3.7 + instOrigin.z * 3.1);
              float disp = amt * reach * min(0.62 * uPushScale, 0.64) * rustle;
              float dropY;
              if (uWindCanopy > 0.5 || uRadialPush > 0.5) {
                // Boughs and fronds dip as they are pushed aside, never lift toward the walker.
                dropY = -disp * (uWindCanopy > 0.5 ? 0.18 : 0.30);
              } else {
                // Rooted blade keeps its length: lean the tip on a circle around the root, never under it.
                float hgt = max(relP.y, 0.0);
                disp = min(disp, hgt * 0.85);
                dropY = sqrt(max(hgt * hgt - disp * disp, 0.0)) - hgt;
              }
              worldDelta += vec3(pushDir.x * disp, dropY, pushDir.y * disp);
            }
          }

          // Convert world wind + push delta cleanly back into local space (exact even under non-uniform scale!)
          #ifdef USE_INSTANCING
            mat3 worldBasis = mat3(modelMatrix) * mat3(instanceMatrix);
            transformed += inverse(worldBasis) * worldDelta;
          #else
            transformed += inverse(mat3(modelMatrix)) * worldDelta;
          #endif
        }`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uFoliageSpec;
        uniform float uFoliageSSS;`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        ${isStandard ? `
        // Botanical specular control: diffuses harsh white GGX forward-angle glare when orbiting behind trees toward the sun!
        reflectedLight.directSpecular *= uFoliageSpec;
        reflectedLight.indirectSpecular *= mix(0.24, 1.0, uFoliageSpec);` : ''}
        // Subtle sunlit chlorophyll subsurface translucency (warm golden-green glow through thin leaves & ferns!)
        if (uFoliageSSS > 0.001) {
          float sunLum = dot(reflectedLight.directDiffuse, vec3(0.30, 0.58, 0.12));
          vec3 sssTint = diffuseColor.rgb * vec3(1.18, 1.32, 0.42);
          reflectedLight.directDiffuse += sssTint * (0.28 + 0.72 * smoothstep(0.02, 0.45, sunLum)) * uFoliageSSS;
        }`
      );
  };
  // All parameters are shader uniforms -> share ONE compiled GPU program per material class!
  mat.customProgramCacheKey = () => (isStandard ? 'wind_std_v10' : 'wind_lambert_v10');
  return mat;
}
