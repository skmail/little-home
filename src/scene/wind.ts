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
            // Skip whole plants beyond any reach (lead 0.85 + reach + wake and release ~1.1, plus a
            // spruce tier's radius): every foliage vertex in the scene runs this block otherwise.
            // One instance shares the answer, so the branch is coherent. Non-instanced meshes (ivy)
            // have their origin far from their leaves and are always evaluated.
            #ifdef USE_INSTANCING
              bool pushNear = length(instOrigin.xz - uPlayerPos.xz) < (uWindCanopy > 0.5 ? 3.0 : 2.0);
            #else
              bool pushNear = true;
            #endif
            if (pushNear) {

            // The body is a segment from just ahead of the walker back to its trail point, which
            // follows on a fixed leash of walked path (firstPerson.ts). At eye height 0.5 the plants
            // at the feet are out of view, so the segment reaches 0.85 ahead along the last heading:
            // plants in front part sideways into a corridor you can see. Heading and leash both hold
            // while standing, so plants close only once the walker leaves them. uPlayerPos is damped
            // and trails the feet by ~v/14 s, so it is also led by that lag.
            float moving = length(uPlayerHeading);
            vec2 heading = uPlayerHeading / max(moving, 1e-4);
            vec2 bodyA = uPlayerPos.xz + uPlayerVel.xz * 0.07 + uPlayerHeading * 0.85;
            vec2 bodyAB = uPlayerTrailPos.xz - bodyA;
            float segLen2 = max(dot(bodyAB, bodyAB), 1e-5);
            float along = clamp(dot(wPos0.xz - bodyA, bodyAB) / segLen2, 0.0, 1.0);
            vec2 dBody = wPos0.xz - (bodyA + bodyAB * along);
            float rBody = length(dBody);

            // Contact radius = body (0.14) + how far a plant of this kind reaches into you.
            float reach0 = uWindCanopy > 0.5 ? 0.68 : (uRadialPush > 0.5 ? 0.58 : 0.52);
            float reach = reach0 * (1.0 - 0.35 * along);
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

            // Where the plant's root sits on the walked path. All bounce comes from this position
            // changing while the walker walks, so nothing moves while it stands (no per-plant state).
            float alongR = clamp(dot(instOrigin.xz - bodyA, bodyAB) / segLen2, 0.0, 1.0);
            float pathR = alongR * sqrt(segLen2);                           // distance behind the front tip
            float pastR = dot(uPlayerTrailPos.xz - instOrigin.xz, heading); // > 0: left behind the wake
            vec2 latR = (instOrigin.xz - uPlayerTrailPos.xz) - heading * dot(instOrigin.xz - uPlayerTrailPos.xz, heading);
            float speedNorm = clamp(uPlayerVel.y / 1.6, 0.0, 1.0);
            // Release: as the wake passes, the plant swings once past rest toward the path and
            // settles (damped, ~0.17 units of walking per half swing).
            float wob = pastR > 0.0 ? -sin(6.2832 * pastR / 0.34) * exp(-pastR / 0.22) : 0.0;
            float release = wob * speedNorm * (1.0 - smoothstep(0.0, reach0, length(latR)));

            // Plants tilt as rigid pieces: one push amount per plant, from where its root sits, and a
            // rotation about the root. Per-vertex weights move the near side more than the far side,
            // which shears and distorts the plant instead of tilting it.
            vec2 dRootFull = instOrigin.xz - (bodyA + bodyAB * alongR);
            float reachR = reach0 * (1.0 - 0.35 * alongR);
            float wLevelR = smoothstep(feetY - 0.20, feetY + 0.02, instOrigin.y) * (1.0 - smoothstep(feetY + 0.56, feetY + 0.86, instOrigin.y));
            float amtR = (1.0 - smoothstep(0.0, reachR, length(dRootFull))) * wLevelR;
            // Spruce tiers are rings round the trunk and cannot tilt whole: their outer boughs bend
            // on their own, per vertex. Everything smaller than that tilts rigidly.
            float ownDir = uWindCanopy > 0.5 ? smoothstep(0.45, 0.80, length(relP.xz)) : 0.0;
            float amtV = wReach * wLevel * flex * ownDir;
            float releaseR = release * wLevelR;
            if (amtR + amtV + abs(releaseR) > 0.0005) {
              // Push only sideways off the path. A forward part pushes a plant ahead away, then
              // snaps it back toward the walker as the walker overtakes it. Before the first step
              // the push is radial. d/(r+eps) is continuous through r = 0: no flips.
              vec2 dRoot = dRootFull - heading * (dot(dRootFull, heading) * moving);
              vec2 dirRoot = dRoot / (length(dRoot) + 0.02);
              // Entry: in the first 0.5 units behind the front tip (still ahead of the walker, in
              // view) the plant swings 25 % past its pushed pose, then settles onto it.
              float overshoot = 1.0 + 0.25 * speedNorm * sin(3.1416 * min(pathR / 0.5, 1.0));

              // Rigid tilt about the root, tip toward dirRoot. Grass ~50 deg, ferns ~32, shrubs ~23.
              float maxAng = (uWindCanopy > 0.5 ? 0.40 : (uRadialPush > 0.5 ? 0.55 : 0.87)) * min(uPushScale, 1.15);
              float ang = clamp((amtR * overshoot + releaseR * 0.35) * maxAng, -0.35, 1.0) * (1.0 - ownDir);
              vec3 axis = vec3(dirRoot.y, 0.0, -dirRoot.x);
              float axisLen = length(axis);
              if (axisLen > 1e-4 && abs(ang) > 1e-4) {
                axis /= axisLen;
                float cA = cos(ang);
                float sA = sin(ang);
                vec3 rotP = relP * cA + cross(axis, relP) * sA + axis * dot(axis, relP) * (1.0 - cA);
                // Scale by the smoothed axis length so a root right on the path line eases in.
                worldDelta += (rotP - relP) * min(axisLen, 1.0);
              }

              // Spruce outer boughs: bend aside from the walker, per vertex, and dip (never lift).
              if (amtV > 0.0005) {
                vec2 dSide = dBody - heading * (dot(dBody, heading) * moving);
                vec2 dirVert = dSide / (length(dSide) + 0.03);
                // Peak below 0.67 x reach keeps r -> r + disp(r) monotonic: boughs never fold through.
                float dispV = amtV * reach * min(0.60 * uPushScale, 0.64);
                worldDelta += vec3(dirVert.x * dispV, -dispV * 0.18, dirVert.y * dispV);
              }

              // Contact shiver: touched leaves tremble (~2 Hz) while the walker moves through them.
              // Phase varies smoothly across the plant, so a leaf flexes and never tears.
              float ph = dot(wPos0.xyz, vec3(9.0, 7.0, 11.0));
              float trem = max(amtR, amtV) * flex * speedNorm * 0.012;
              worldDelta += vec3(sin(uWindTime * 14.0 + ph), 0.6 * sin(uWindTime * 17.0 + ph * 1.3), cos(uWindTime * 12.0 + ph * 0.7)) * trem;
            }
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
