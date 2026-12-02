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
        uniform float uPushScale;`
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

          // First-person walker push-away bending (roots stay planted; stems, fronds & boughs arc cleanly aside!)
          if (uPlayerActive > 0.5 && uPushScale > 0.001) {
            float pRad = uWindCanopy > 0.5 ? 0.96 : 0.72;
            float pVert = uWindCanopy > 0.5 ? 1.08 : 0.74;

            vec2 dNow = wPos0.xz - uPlayerPos.xz;
            float distNow = length(dNow);
            float vMaskNow = 1.0 - smoothstep(pVert * 0.38, pVert, abs(wPos0.y - uPlayerPos.y));
            float fNow = pow(1.0 - smoothstep(0.05, pRad, distNow), 1.55) * vMaskNow;

            // Trailing elastic wake so plants rebound organically behind the walker instead of snapping back!
            vec2 dTrail = wPos0.xz - uPlayerTrailPos.xz;
            float distTrail = length(dTrail);
            float vMaskTrail = 1.0 - smoothstep(pVert * 0.42, pVert * 1.05, abs(wPos0.y - uPlayerTrailPos.y));
            float fTrail = pow(1.0 - smoothstep(0.06, pRad * 1.05, distTrail), 1.75) * vMaskTrail * 0.58;

            float fTotal = min(1.35, fNow + fTrail);
            if (fTotal > 0.001) {
              // Part outward radially; if directly underfoot, part cleanly sideways relative to movement direction
              vec2 sideBias = vec2(-uPlayerVel.z, uPlayerVel.x);
              vec2 pushDir = distNow > 0.04 ? (dNow / distNow) : (length(sideBias) > 0.05 ? normalize(sideBias) : vec2(1.0, 0.0));
              // Slight sideways sweep when brushing past fast
              float speedNorm = clamp(uPlayerVel.y / 1.5, 0.0, 1.35);
              vec2 dirBlend = normalize(pushDir + uPlayerVel.xz * 0.16);

              float basePush = uWindCanopy > 0.5 ? 0.34 : 0.38;
              float pushMag = fTotal * basePush * uPushScale * pushPivot;
              // Lively high-frequency bristle/leaf tremor while actively brushing through vegetation!
              float rustleVib = sin(uWindTime * 19.0 + wPos0.x * 11.3 + wPos0.z * 9.7 + wPos0.y * 7.1)
                * fTotal * speedNorm * 0.024 * uPushScale * pushPivot;
              vec2 perpDir = vec2(-dirBlend.y, dirBlend.x);

              worldDelta.x += dirBlend.x * pushMag + perpDir.x * rustleVib;
              worldDelta.z += dirBlend.y * pushMag + perpDir.y * rustleVib;
              // Arc-preserving downward bow (rooted stems pivot smoothly instead of stretching!)
              worldDelta.y -= pushMag * (uWindCanopy > 0.5 ? 0.18 : 0.38);
            }
          }

          // Convert world wind + player-push delta back into local/instance space cleanly!
          #ifdef USE_INSTANCING
            mat3 instRot = mat3(instanceMatrix);
            vec3 localDelta = vec3(
              dot(instRot[0], worldDelta) / max(0.01, dot(instRot[0], instRot[0])),
              dot(instRot[1], worldDelta) / max(0.01, dot(instRot[1], instRot[1])),
              dot(instRot[2], worldDelta) / max(0.01, dot(instRot[2], instRot[2]))
            );
            transformed += localDelta;
          #else
            transformed += worldDelta;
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
  mat.customProgramCacheKey = () => (isStandard ? 'wind_std_v4' : 'wind_lambert_v4');
  return mat;
}
