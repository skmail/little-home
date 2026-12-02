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

          // First-person walker push-away bending:
          // Uses exact length-preserving Rodrigues rotation around each plant's root/branch pivot -> ZERO stretching!
          if (uPlayerActive > 0.5 && uPushScale > 0.001) {
            #ifdef USE_INSTANCING
              vec3 instOrigin = (modelMatrix * instanceMatrix * vec4(0.0, uWindAnchorY, 0.0, 1.0)).xyz;
            #else
              vec3 instOrigin = (modelMatrix * vec4(0.0, uWindAnchorY, 0.0, 1.0)).xyz;
            #endif

            float speedNorm = clamp(uPlayerVel.y / 1.5, 0.0, 1.35);

            if (uRadialPush > 0.5) {
              // 360° radiating crowns (fern rosettes & spruce pine whorls):
              // Each frond/bough arm swings smoothly SIDEWAYS around its root/trunk (yaw) and dips gently DOWNWARD
              // — 100% rigid length-preserving rotation per arm, and NEVER flips near fronds upward into the sky!
              vec3 relP = wPos0.xyz - instOrigin;
              float armLen = length(relP.xz);
              if (armLen > 0.015) {
                vec2 armDir = relP.xz / armLen;
                // Sample proximity at the mid-span of THIS arm (constant along the entire frond/bough -> zero stretch!)
                float armSampleR = uWindCanopy > 0.5 ? 0.52 : 0.34;
                vec2 armMidXZ = instOrigin.xz + armDir * armSampleR;
                float pRad = uWindCanopy > 0.5 ? 1.15 : 0.82;
                float pVert = uWindCanopy > 0.5 ? 1.15 : 0.78;

                float vMaskNow = 1.0 - smoothstep(pVert * 0.40, pVert, abs(instOrigin.y - uPlayerPos.y));
                float dNow = length(armMidXZ - uPlayerPos.xz);
                float fNow = pow(1.0 - smoothstep(0.08, pRad, dNow), 1.45) * vMaskNow;

                float vMaskTrail = 1.0 - smoothstep(pVert * 0.45, pVert * 1.05, abs(instOrigin.y - uPlayerTrailPos.y));
                float dTrail = length(armMidXZ - uPlayerTrailPos.xz);
                float fTrail = pow(1.0 - smoothstep(0.08, pRad * 1.05, dTrail), 1.65) * vMaskTrail * 0.50;

                float fTotal = min(1.0, fNow + fTrail);
                if (fTotal > 0.001) {
                  // Direction from player to this arm's midpoint -> determines which side (left vs right) the arm parts!
                  vec2 toArm = armMidXZ - uPlayerPos.xz;
                  vec2 awayDir = length(toArm) > 0.04 ? normalize(toArm) : armDir;
                  // 2D cross product gives exact parting sign so fronds split cleanly around the walker
                  float crossZ = armDir.x * awayDir.y - armDir.y * awayDir.x;
                  float sideSign = crossZ >= 0.0 ? 1.0 : -1.0;
                  float yawScale = smoothstep(0.0, 0.45, abs(crossZ)) * 0.85 + 0.15;

                  float rustle = sin(uWindTime * 16.5 + instOrigin.x * 7.1 + instOrigin.z * 6.3 + armDir.x * 3.0)
                    * fTotal * speedNorm * 0.045 * uPushScale;

                  // 1) Rigid horizontal yaw parting around Y (swings frond/bough cleanly sideways around root/trunk!)
                  float yawAng = -sideSign * fTotal * (uWindCanopy > 0.5 ? 0.46 : 0.56) * uPushScale * yawScale + rustle;
                  float cY = cos(yawAng);
                  float sY = sin(yawAng);
                  vec3 pYaw = vec3(
                    relP.x * cY + relP.z * sY,
                    relP.y,
                    -relP.x * sY + relP.z * cY
                  );

                  // 2) Gentle downward bow around the arm's own horizontal tangent axis (presses frond slightly down, NEVER up!)
                  vec2 yawArmDir = normalize(pYaw.xz);
                  vec3 dipAxis = vec3(yawArmDir.y, 0.0, -yawArmDir.x);
                  float dipAng = fTotal * (uWindCanopy > 0.5 ? 0.20 : 0.34) * uPushScale;
                  float cD = cos(dipAng);
                  float sD = sin(dipAng);
                  vec3 pRot = pYaw * cD + cross(dipAxis, pYaw) * sD + dipAxis * dot(dipAxis, pYaw) * (1.0 - cD);

                  worldDelta += (instOrigin + pRot) - wPos0.xyz;
                }
              }
            } else {
              // Upright rooted plants (grass, flowers, spires, reeds) & bush/deciduous sprigs:
              // Rigid-length Rodrigues tilt away from walker around the ground-tangent root hinge -> ZERO stretching!
              float pRad = uWindCanopy > 0.5 ? 1.02 : 0.82;
              float pVert = uWindCanopy > 0.5 ? 1.08 : 0.78;

              vec2 dNow = instOrigin.xz - uPlayerPos.xz;
              float distNow = length(dNow);
              float vMaskNow = 1.0 - smoothstep(pVert * 0.40, pVert, abs(instOrigin.y - uPlayerPos.y));
              float fNow = pow(1.0 - smoothstep(0.08, pRad, distNow), 1.45) * vMaskNow;

              vec2 dTrail = instOrigin.xz - uPlayerTrailPos.xz;
              float distTrail = length(dTrail);
              float vMaskTrail = 1.0 - smoothstep(pVert * 0.45, pVert * 1.05, abs(instOrigin.y - uPlayerTrailPos.y));
              float fTrail = pow(1.0 - smoothstep(0.08, pRad * 1.05, distTrail), 1.65) * vMaskTrail * 0.52;

              float fTotal = min(1.0, fNow + fTrail);
              if (fTotal > 0.001) {
                vec2 sideBias = vec2(-uPlayerVel.z, uPlayerVel.x);
                vec2 baseDir = distNow > 0.05
                  ? (dNow / distNow)
                  : (distTrail > 0.05
                      ? (dTrail / distTrail)
                      : (length(sideBias) > 0.04 ? normalize(sideBias) : vec2(1.0, 0.0)));
                vec2 dirBlend = normalize(baseDir + uPlayerVel.xz * 0.14);

                vec3 rotAxis = vec3(dirBlend.y, 0.0, -dirBlend.x);
                float rustleAng = sin(uWindTime * 17.5 + instOrigin.x * 7.3 + instOrigin.z * 6.9)
                  * fTotal * speedNorm * 0.05 * uPushScale;

                float maxAng = uWindCanopy > 0.5 ? 0.44 : 0.76;
                float bendAngle = clamp(fTotal * maxAng * uPushScale + rustleAng, 0.0, 0.96);

                vec3 pivotWorld = uWindCanopy > 0.5
                  ? (instOrigin - vec3(dirBlend.x * 0.18, 0.28, dirBlend.y * 0.18))
                  : instOrigin;

                vec3 relP = wPos0.xyz - pivotWorld;
                float cA = cos(bendAngle);
                float sA = sin(bendAngle);
                vec3 rotP = relP * cA + cross(rotAxis, relP) * sA + rotAxis * dot(rotAxis, relP) * (1.0 - cA);
                worldDelta += (pivotWorld + rotP) - wPos0.xyz;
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
  mat.customProgramCacheKey = () => (isStandard ? 'wind_std_v6' : 'wind_lambert_v6');
  return mat;
}
