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
          float gust = 0.55 * sin(phase) + 0.30 * sin(phase * 1.85 + 1.3) + 0.15 * sin(dot(wPos0.xz, vec2(-uWindDir.y, uWindDir.x)) * 0.9 - uWindTime * 2.4);
          float detail = sin(uWindTime * (3.8 * uWindFlutter) + wPos0.x * 4.7 + wPos0.z * 3.9 + wPos0.y * 2.1) * 0.28;

          float sway = (gust + detail) * uWindAmp * uWindStrength * hWeight;
          vec2 windOffset = uWindDir * sway + vec2(-uWindDir.y, uWindDir.x) * (detail * uWindAmp * 0.42 * hWeight);
          vec3 worldDelta = vec3(windOffset.x, -abs(sway) * 0.16, windOffset.y);

          // First-person walker foliage push:
          // 100% C1-continuous regularized radial vector field (ZERO sign flips, ZERO velocity-threshold snaps,
          // ZERO per-vertex tearing!). Plants glide smoothly aside as you approach and elastically rebound behind you.
          if (uPlayerActive > 0.5 && uPushScale > 0.001) {
            #ifdef USE_INSTANCING
              vec3 instOrigin = (modelMatrix * instanceMatrix * vec4(0.0, uWindAnchorY, 0.0, 1.0)).xyz;
            #else
              vec3 instOrigin = (modelMatrix * vec4(0.0, uWindAnchorY, 0.0, 1.0)).xyz;
            #endif

            float pRad = uWindCanopy > 0.5 ? 1.42 : (uRadialPush > 0.5 ? 0.92 : 0.78);
            float pVert = uWindCanopy > 0.5 ? 1.35 : 0.85;

            // Smooth bell weight + regularized radial vector d / (r + eps) -> glides continuously through 0, NEVER flips!
            vec2 d0 = instOrigin.xz - uPlayerPos.xz;
            float r0 = length(d0);
            float v0 = 1.0 - smoothstep(pVert * 0.42, pVert, abs(instOrigin.y - uPlayerPos.y));
            float w0 = 1.0 - smoothstep(0.0, pRad, r0);
            w0 = w0 * w0 * v0;
            vec2 pushVec = (d0 / (r0 + 0.18)) * w0;

            // Elastic trailing wake from lagging uPlayerTrailPos so foliage rebounds naturally behind you
            vec2 d1 = instOrigin.xz - uPlayerTrailPos.xz;
            float r1 = length(d1);
            float v1 = 1.0 - smoothstep(pVert * 0.45, pVert * 1.06, abs(instOrigin.y - uPlayerTrailPos.y));
            float w1 = 1.0 - smoothstep(0.0, pRad * 1.08, r1);
            w1 = w1 * w1 * v1;
            pushVec += (d1 / (r1 + 0.18)) * (w1 * 0.52);

            float pushMag = length(pushVec);
            if (pushMag > 0.0005) {
              vec2 pushDir = pushVec / pushMag;
              float pushAmt = min(1.0, pushMag) * uPushScale;
              vec3 rotAxis = vec3(pushDir.y, 0.0, -pushDir.x);

              // Slow, organic elastic sway ripple while brushing through (calm 5.5 rad/s, never nervous jitter!)
              float speedNorm = clamp(uPlayerVel.y / 1.6, 0.0, 1.0);
              float swayBreath = sin(uWindTime * 5.5 + instOrigin.x * 3.7 + instOrigin.z * 3.1) * pushAmt * speedNorm * 0.035;

              if (uWindCanopy > 0.5) {
                // Bushes, deciduous leaf sprigs & pine boughs:
                // Smooth, weighty whole-instance yield (gentle ~12° tilt + silky horizontal sway, zero tearing/sinking!)
                float tiltAng = clamp(pushAmt * 0.22 + swayBreath, 0.0, 0.28);
                vec3 relP = wPos0.xyz - instOrigin;
                float cA = cos(tiltAng);
                float sA = sin(tiltAng);
                vec3 rotP = relP * cA + cross(rotAxis, relP) * sA + rotAxis * dot(rotAxis, relP) * (1.0 - cA);
                float horizYield = pushAmt * 0.18;
                worldDelta += (instOrigin + rotP) - wPos0.xyz + vec3(pushDir.x * horizYield, 0.0, pushDir.y * horizYield);
              } else if (uRadialPush > 0.5) {
                // Fern rosettes: smooth gentle whole-rosette yield (14°) + subtle outward frond tip deflection
                // (root stays 100% planted, leaflets keep rigid crisp shape, zero splitting or flicker!)
                vec3 relP = wPos0.xyz - instOrigin;
                float tiltAng = clamp(pushAmt * 0.24 + swayBreath, 0.0, 0.30);
                float cA = cos(tiltAng);
                float sA = sin(tiltAng);
                vec3 rotP = relP * cA + cross(rotAxis, relP) * sA + rotAxis * dot(rotAxis, relP) * (1.0 - cA);
                float tipW = smoothstep(0.04, 0.48, length(relP.xz));
                float tipSlide = pushAmt * tipW * 0.11;
                worldDelta += (instOrigin + rotP) - wPos0.xyz + vec3(pushDir.x * tipSlide, -tipSlide * 0.18, pushDir.y * tipSlide);
              } else {
                // Grass, wildflowers, spires & reeds: silky root-hinge Rodrigues lean (0° -> 32°, zero stretch/burial!)
                float bendAngle = clamp(pushAmt * 0.54 + swayBreath, 0.0, 0.60);
                vec3 relP = wPos0.xyz - instOrigin;
                float cA = cos(bendAngle);
                float sA = sin(bendAngle);
                vec3 rotP = relP * cA + cross(rotAxis, relP) * sA + rotAxis * dot(rotAxis, relP) * (1.0 - cA);
                worldDelta += (instOrigin + rotP) - wPos0.xyz;
              }
            }
          }

          // Convert world wind + rigid push-rotation delta cleanly back into local space (exact even under non-uniform scale!)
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
