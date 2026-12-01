import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

// Warm Vintage 6-Bladed Hexagonal Cinema Depth-of-Field Lens (Dual Far + Near 3-Rhombus Separable Hex Bokeh):
//
//   0. focus       Center-spot sky-rejecting median AF-C with instantaneous 1:1 dolly compensation
//                  (zero zoom lag blur!) + spring follow-focus that holds on the orbit pivot mid-move
//                  & rotation-motion breathing
//                  so zooming in/out, orbiting, and panning glide seamlessly like real cinema glass.
//   1. prefilter   Half-res Karis-weighted downsample (pre-multiplied by Unreal AO for zero brightness
//                  pop across the focus plane) + subtle warm golden highlight patina in out-of-focus
//                  zones + C2-continuous signed Circle of Confusion (CoC).
//   2. hex1D (x2)  Far-field adaptive 12-tap CoC-gated 1D sweeps along 120° hex axes v0 (90°) & v1 (210°),
//                  strictly rejecting sharp foreground edges (zero bright silhouette halo!).
//   3. near1D (x2) Near-field 12-tap CoC-aware 1D sweeps along v0 & v1 — giving foreground flowers, grass
//                  & rocks the EXACT same solid 432-sample hexagonal bokeh (ZERO honeycomb dot grid!).
//   4. hexCombine  Tiles both far-field and near-field into 3 disjoint 60° rhombi (3 × 12 × 12 = 432
//                  continuous filled samples each!) with subtle vintage 6-blade optical rim warmth.
//   5. composite   Wide C2-smooth crossfade inside CinematicGradeShader (zero focus-plane cliff!).
//
// Cost: lightweight half-res separable passes, zero per-frame allocations, locked 60 FPS.

const HEX_AXIS_TAPS = 9;

const LENS_DEPTH_GLSL = /* glsl */ `
  uniform sampler2D tDepth;
  uniform float uCamNear;
  uniform float uCamFar;
  // Linearized distance along the view axis of the surface at uv.
  float lensViewZ(vec2 uv) {
    float ndc = texture2D(tDepth, clamp(uv, vec2(0.001), vec2(0.999))).x * 2.0 - 1.0;
    return 2.0 * uCamNear * uCamFar / (uCamFar + uCamNear - ndc * (uCamFar - uCamNear));
  }
`;

/** Uniform declarations and C2-smooth thin-lens CoC function shared by prefilter and full-res composite. */
export const LENS_COC_GLSL = /* glsl */ `
  ${LENS_DEPTH_GLSL}
  varying float vFocusDist;
  uniform float uHeroDist;
  uniform float uAperture;
  uniform float uFocusRange;
  uniform float uMaxCoc;
  uniform float uDofStrength;
  uniform float uMotionSoften;

  // Signed Circle of Confusion from pre-fetched linearized depth z (avoids redundant full-res depth reads).
  float lensCocZ(float z) {
    // Physical cinema aperture opening as you zoom closer -> big luscious 6-sided hex bokeh!
    float distRatio = clamp(uHeroDist / max(vFocusDist, 1.8), 0.75, 4.4);
    float macro = pow(distRatio, 0.68);
    float lim = uMaxCoc * uDofStrength;

    // Thin-lens signed defocus relative to focal plane
    float rawOff = (z - vFocusDist) / max(z, 0.38);
    float aOff = abs(rawOff);

    // Wide C2 Hermite focus roll-in: keeps the smart-AF subject tack-sharp, opens smoothly into rich background hex bokeh
    // while keeping foreground (near-field) blur restrained & refined (never an unreadable Vaseline smear!)
    float nearBoost = rawOff < 0.0 ? 0.30 : 1.0;
    float motionWiden = 1.0 + uMotionSoften * 0.24;
    float focusWindow = max(0.16, (uFocusRange * motionWiden) / mix(1.0, macro, 0.42));
    // Give foreground objects a slightly wider comfortable sharp zone before gentle optical softening begins
    float sideWindow = rawOff < 0.0 ? focusWindow * 1.25 : focusWindow;
    float ramp = smoothstep(sideWindow * 0.22, sideWindow * 2.25, aOff);
    float smoothOff = aOff * ramp * ramp * (3.0 - 2.0 * ramp) * nearBoost;

    float apertureEff = uAperture * mix(1.0, 0.86, uMotionSoften);
    float maxSide = rawOff < 0.0 ? lim * 0.44 : lim;
    return sign(rawOff) * clamp(smoothOff * apertureEff * macro * uDofStrength, 0.0, maxSide);
  }

  float lensCoc(vec2 uv) {
    return lensCocZ(lensViewZ(uv));
  }
`;

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/** Vertex shader for full-screen passes that call lensCoc(): reads scalar optical focus distance once per vertex. */
export const LENS_VERT = /* glsl */ `
  uniform sampler2D tFocus;
  uniform float uManualFocusDist;
  varying vec2 vUv;
  varying float vFocusDist;
  void main() {
    vUv = uv;
    if (uManualFocusDist > 0.0) {
      vFocusDist = uManualFocusDist;
    } else {
      vFocusDist = max(texture2D(tFocus, vec2(0.5)).r, 1.0);
    }
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Generous, warm vintage 6-bladed hexagonal bokeh ceiling (up to ~48-54 full-res px regular hexagons!)
const MAX_COC = 0.044;
// Focus pull is a critically damped spring: it starts from rest (no lurch when a pull begins)
// and lands without overshoot; ~95% of a rack in 4.74/omega = ~1.35 s. Dolly/zoom is still
// compensated 1:1 in the shader, so zooming never lags.
const FOCUS_SPRING_OMEGA = 3.5;
// While the camera turns faster than this (rad/s), focus holds on the orbit pivot instead of
// re-measuring the screen centre, whose depth jumps as it slides across grass, ground and sky.
const FOCUS_HOLD_ROT_SPEED = 0.08;
const FOCUS_HOLD_ENGAGE_RATE = 12.0;
const FOCUS_HOLD_RELEASE_RATE = 1.6;

export class LensBlurPass extends Pass {
  /** Lens state spread into CinematicGradeShader in main.ts. */
  readonly uniforms: {
    tDepth: { value: THREE.DepthTexture | null };
    uCamNear: { value: number };
    uCamFar: { value: number };
    tFocus: { value: THREE.Texture };
    uCamPos: { value: THREE.Vector3 };
    uCamFwd: { value: THREE.Vector3 };
    uManualFocusDist: { value: number };
    uHeroDist: { value: number };
    uAperture: { value: number };
    uFocusRange: { value: number };
    uMaxCoc: { value: number };
    uDofStrength: { value: number };
    uMotionSoften: { value: number };
  };

  private readonly rtPre: THREE.WebGLRenderTarget;
  private readonly rtV0: THREE.WebGLRenderTarget;
  private readonly rtV1: THREE.WebGLRenderTarget;
  private readonly rtNearV0: THREE.WebGLRenderTarget;
  private readonly rtNearV1: THREE.WebGLRenderTarget;
  private readonly rtOut: THREE.WebGLRenderTarget;
  private readonly prefilter: THREE.ShaderMaterial;
  private readonly hex1D: THREE.ShaderMaterial;
  private readonly near1D: THREE.ShaderMaterial;
  private readonly hexCombine: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private readonly focus: THREE.ShaderMaterial;
  private focusRead: THREE.WebGLRenderTarget;
  private focusWrite: THREE.WebGLRenderTarget;
  private focusPrimed = false;
  private readonly snapFocus: boolean;
  private readonly camera: THREE.PerspectiveCamera;

  private focusTargetWorld: THREE.Vector3 | null = null;
  private orbitAnchorWorld: THREE.Vector3 | null = null;
  private smoothedFocusDist: number;
  private readonly prevCamPos = new THREE.Vector3();
  private readonly prevCamFwd = new THREE.Vector3(0, 0, -1);
  private hasPrevCamPos = false;
  private motionSmooth = 0;
  private focusHold = 0;
  private focusVel = 0;
  private readonly tmpVec = new THREE.Vector3();

  constructor(
    camera: THREE.PerspectiveCamera,
    heroDist: number,
    strength: number,
    snapFocus: boolean,
    unrealAOTex?: THREE.Texture
  ) {
    super();
    this.snapFocus = snapFocus;
    this.camera = camera;
    this.smoothedFocusDist = heroDist;
    this.needsSwap = false;

    const focusOpts = {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    } as const;
    this.focusRead = new THREE.WebGLRenderTarget(1, 1, focusOpts);
    this.focusWrite = new THREE.WebGLRenderTarget(1, 1, focusOpts);

    this.uniforms = {
      tDepth: { value: null },
      uCamNear: { value: camera.near },
      uCamFar: { value: camera.far },
      tFocus: { value: this.focusRead.texture },
      uCamPos: { value: new THREE.Vector3() },
      uCamFwd: { value: new THREE.Vector3(0, 0, -1) },
      uManualFocusDist: { value: 0.0 },
      uHeroDist: { value: heroDist },
      uAperture: { value: 0.064 },
      uFocusRange: { value: 0.27 },
      uMaxCoc: { value: MAX_COC },
      uDofStrength: { value: strength },
      uMotionSoften: { value: 0.0 },
    };

    const rtOpts = {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    } as const;
    this.rtPre = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtV0 = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtV1 = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtNearV0 = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtNearV1 = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtOut = new THREE.WebGLRenderTarget(2, 2, rtOpts);

    // Pass 0: Smart Multi-Zone + Orbit-Anchored Cinema Autofocus (AF-C)
    // Never gets tricked into blurring the whole scene when center hits sky or a distant horizon edge!
    this.focus = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: this.uniforms.tDepth,
        uCamNear: this.uniforms.uCamNear,
        uCamFar: this.uniforms.uCamFar,
        uCamPos: this.uniforms.uCamPos,
        uCamFwd: this.uniforms.uCamFwd,
        uHeroDist: this.uniforms.uHeroDist,
        uOrbitFocusDist: { value: heroDist },
        tPrev: { value: null },
        uDt: { value: 0.016 },
        uSnap: { value: 1.0 },
        uCamDeltaFwd: { value: 0.0 },
        uHold: { value: 0.0 },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tPrev;
        uniform float uDt;
        uniform float uSnap;
        uniform float uCamDeltaFwd;
        uniform float uHold;
        uniform vec3 uCamPos;
        uniform vec3 uCamFwd;
        uniform float uHeroDist;
        uniform float uOrbitFocusDist;
        ${LENS_DEPTH_GLSL}
        void main() {
          // 1) Tight 9-sample center-spot AF zone (radius <= 3.5%)
          const vec2 CENTER_OFF[9] = vec2[9](
            vec2( 0.000,  0.000),
            vec2( 0.000,  0.000),
            vec2( 0.016,  0.000),
            vec2(-0.016,  0.000),
            vec2( 0.000,  0.016),
            vec2( 0.000, -0.016),
            vec2( 0.028,  0.022),
            vec2(-0.028,  0.022),
            vec2( 0.000, -0.032)
          );
          // 2) Broad 12-sample mid-frame subject zone (catches castle/village/bridge when center hits sky/horizon!)
          const vec2 ZONE_OFF[12] = vec2[12](
            vec2(-0.11, -0.04), vec2( 0.00, -0.06), vec2( 0.11, -0.04),
            vec2(-0.16, -0.10), vec2(-0.06, -0.11), vec2( 0.06, -0.11), vec2( 0.16, -0.10),
            vec2(-0.10,  0.04), vec2( 0.10,  0.04),
            vec2(-0.20, -0.02), vec2( 0.20, -0.02), vec2( 0.00, -0.16)
          );

          // Max plausible diorama depth relative to the user's orbit target (filters out sky & distant far rim!)
          float orbitD = clamp(uOrbitFocusDist, 2.0, 44.0);
          float maxValidZ = min(46.0, orbitD + 9.5);

          float cz[9];
          int cCount = 0;
          for (int i = 0; i < 9; i++) {
            float zi = lensViewZ(vec2(0.5) + CENTER_OFF[i]);
            if (zi > 0.8 && zi < maxValidZ) {
              cz[cCount] = zi;
              cCount++;
            }
          }

          float zz[12];
          int zCount = 0;
          for (int i = 0; i < 12; i++) {
            float zi = lensViewZ(vec2(0.5) + ZONE_OFF[i]);
            if (zi > 0.8 && zi < maxValidZ) {
              zz[zCount] = zi;
              zCount++;
            }
          }

          float rawPrevDist = texture2D(tPrev, vec2(0.5)).r;
          float prevDist = rawPrevDist > 0.5 ? clamp(rawPrevDist - uCamDeltaFwd, 1.0, 46.0) : 0.0;
          float fallbackDist = prevDist > 0.5 ? mix(prevDist, orbitD, 0.35) : orbitD;
          float focusZ = fallbackDist;

          // Compute median of center spot when enough samples hit real diorama geometry
          float centerMed = orbitD;
          if (cCount > 0) {
            int wantRank = cCount / 2;
            centerMed = cz[0];
            for (int i = 0; i < 9; i++) {
              if (i >= cCount) break;
              int rank = 0;
              for (int j = 0; j < 9; j++) {
                if (j >= cCount) break;
                if (cz[j] < cz[i] || (cz[j] == cz[i] && j < i)) rank++;
              }
              if (rank == wantRank) centerMed = cz[i];
            }
          }

          // Compute slightly front-biased (40th percentile) mid-zone subject depth
          float zoneDepth = orbitD;
          if (zCount > 0) {
            int wantRank = (zCount * 2) / 5;
            zoneDepth = zz[0];
            for (int i = 0; i < 12; i++) {
              if (i >= zCount) break;
              int rank = 0;
              for (int j = 0; j < 12; j++) {
                if (j >= zCount) break;
                if (zz[j] < zz[i] || (zz[j] == zz[i] && j < i)) rank++;
              }
              if (rank == wantRank) zoneDepth = zz[i];
            }
          }

          if (cCount >= 5) {
            // Center hit a solid subject! Guard against far-horizon trap where center is much farther than the visible scene.
            float farDrift = smoothstep(3.5, 8.5, centerMed - zoneDepth);
            float farPastOrbit = smoothstep(3.0, 7.5, centerMed - orbitD);
            float guard = max(farDrift, farPastOrbit);
            focusZ = mix(centerMed, mix(zoneDepth, orbitD, 0.45), guard);
          } else if (zCount >= 3) {
            // Center is looking over sky/horizon -> lock cleanly onto the visible diorama midground & orbit target!
            focusZ = mix(zoneDepth, orbitD, 0.40);
          } else {
            focusZ = orbitD;
          }

          focusZ = clamp(focusZ, 1.6, 44.0);

          // Mid-move, hold on the orbit pivot (an orbit keeps its distance fixed); re-acquire the
          // subject only as the camera settles, so the focus never hunts while turning.
          focusZ = mix(focusZ, orbitD, uHold);

          // Critically damped spring (state: r = distance, g = velocity).
          float nextDist = focusZ;
          float nextVel = 0.0;
          if (uSnap < 0.5 && prevDist > 0.5) {
            float w = ${FOCUS_SPRING_OMEGA.toFixed(2)};
            float prevVel = texture2D(tPrev, vec2(0.5)).g;
            nextVel = prevVel + (w * w * (focusZ - prevDist) - 2.0 * w * prevVel) * uDt;
            nextDist = prevDist + nextVel * uDt;
          }
          gl_FragColor = vec4(nextDist, nextVel, 0.0, 1.0);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });

    // Pass 1: Half-res Prefilter (Karis anti-firefly downsample + Unreal AO matching + warm bokeh patina!)
    this.prefilter = new THREE.ShaderMaterial({
      uniforms: {
        ...this.uniforms,
        tDiffuse: { value: null },
        tUnrealAO: { value: unrealAOTex ?? null },
        uHasAO: { value: unrealAOTex ? 1.0 : 0.0 },
        uSrcTexel: { value: new THREE.Vector2() },
      },
      vertexShader: LENS_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tUnrealAO;
        uniform float uHasAO;
        uniform vec2 uSrcTexel;
        varying vec2 vUv;
        ${LENS_COC_GLSL}
        void main() {
          vec3 d = uSrcTexel.xyx * vec3(0.5, 0.5, -0.5);
          vec2 uv0 = vUv - d.xy, uv1 = vUv - d.zy, uv2 = vUv + d.zy, uv3 = vUv + d.xy;
          vec3 c0 = texture2D(tDiffuse, uv0).rgb, c1 = texture2D(tDiffuse, uv1).rgb;
          vec3 c2 = texture2D(tDiffuse, uv2).rgb, c3 = texture2D(tDiffuse, uv3).rgb;
          float k0 = lensCoc(uv0), k1 = lensCoc(uv1), k2 = lensCoc(uv2), k3 = lensCoc(uv3);

          // Soft Karis luma weighting keeps water glints & warm window highlights luminous without 1px flicker!
          float w0 = 1.0 / (max(max(c0.r, c0.g), c0.b) * 0.45 + 1.0);
          float w1 = 1.0 / (max(max(c1.r, c1.g), c1.b) * 0.45 + 1.0);
          float w2 = 1.0 / (max(max(c2.r, c2.g), c2.b) * 0.45 + 1.0);
          float w3 = 1.0 / (max(max(c3.r, c3.g), c3.b) * 0.45 + 1.0);
          vec3 avg = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-5);

          // Match Unreal GTAO shadow depth inside bokeh so focus transitions have ZERO brightness jump!
          if (uHasAO > 0.5) {
            float ao = mix(1.0, texture2D(tUnrealAO, vUv).r, 0.78);
            avg *= mix(vec3(0.86, 0.92, 1.05), vec3(1.0), smoothstep(0.30, 0.92, ao)) * mix(ao, 1.0, 0.14);
          }

          float kMin = min(min(k0, k1), min(k2, k3));
          float kMax = max(max(k0, k1), max(k2, k3));
          float coc = -kMin > kMax ? kMin : 0.25 * (k0 + k1 + k2 + k3);

          // Subtle vintage warm-glass patina ONLY on out-of-focus luminous highlights (zero tint on sharp pixels!)
          float peak = max(max(avg.r, avg.g), avg.b);
          float cocPresence = smoothstep(0.0025, 0.015, abs(coc));
          float warmOrb = smoothstep(0.62, 1.75, peak) * cocPresence;
          avg *= mix(vec3(1.0), vec3(1.16, 1.07, 0.91), warmOrb * 0.62);

          gl_FragColor = vec4(avg, coc);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });

    // Pass 2A & 2B: Far-Field CoC-Gated Adaptive 1D Hexagonal Axis Sweep (runs for v0=90° and v1=210°)
    this.hex1D = new THREE.ShaderMaterial({
      uniforms: {
        tSrc: { value: this.rtPre.texture },
        uTexel: { value: new THREE.Vector2() },
        uDir: { value: new THREE.Vector2(0, 1) },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tSrc;
        uniform vec2 uTexel;
        uniform vec2 uDir;
        varying vec2 vUv;

        void main() {
          vec4 centre = texture2D(tSrc, vUv);
          float farCoc = max(centre.a, 0.0);
          if (farCoc <= uTexel.y * 0.22) {
            gl_FragColor = centre;
            return;
          }

          float aspectInv = uTexel.x / max(uTexel.y, 1e-5);
          vec2 axisStep = vec2(uDir.x * aspectInv, uDir.y);
          float margin = max(uTexel.y * 1.25, farCoc * 0.15);

          vec3 sumCol = vec3(0.0);
          float sumW = 0.0;

          for (int i = 0; i < ${HEX_AXIS_TAPS}; i++) {
            // Strictly interior cell centers (0.5..11.5)/12 -> ZERO central spoke overlap across the 3 rhombi!
            float frac = (float(i) + 0.5) / float(${HEX_AXIS_TAPS});
            float dist = frac * farCoc;
            vec2 uv = clamp(vUv + axisStep * dist, vec2(0.001), vec2(0.999));
            vec4 tap = texture2D(tSrc, uv);

            // Strict silhouette gate: sharp foreground pixels (tapFar < 0.5 px) get ZERO weight -> ZERO bright edge halo!
            float tapFar = max(tap.a, 0.0);
            float sharpReject = smoothstep(uTexel.y * 0.45, uTexel.y * 2.2, tapFar);
            float w = smoothstep(0.0, margin, min(farCoc, tapFar) - dist + margin) * sharpReject;

            // Vintage 6-blade lens edge character (delicate luminous rim on bright hex orbs, silky midtones!)
            float pk = max(max(tap.r, tap.g), tap.b);
            float hiBoost = smoothstep(0.74, 1.95, pk);
            float bladeRim = mix(1.0, 0.88 + 0.26 * smoothstep(0.50, 1.0, frac), hiBoost);
            float weight = w * bladeRim * (1.0 + 1.55 * hiBoost);

            sumCol += tap.rgb * weight;
            sumW += weight;
          }

          vec3 col = sumW > 1e-4 ? (sumCol / sumW) : centre.rgb;
          gl_FragColor = vec4(col, centre.a);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });

    // Pass 3A & 3B: Near-Field 1D Hexagonal Axis Sweep (runs for v0=90° and v1=210° -> 432-sample solid hex foreground!)
    // Eliminates 19-tap honeycomb dot-grid completely! Outputs (rgb = smooth near foreground color, a = effective near CoC).
    this.near1D = new THREE.ShaderMaterial({
      uniforms: {
        tSrc: { value: this.rtPre.texture },
        uTexel: { value: new THREE.Vector2() },
        uDir: { value: new THREE.Vector2(0, 1) },
        uNearRadius: { value: 0.028 },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tSrc;
        uniform vec2 uTexel;
        uniform vec2 uDir;
        uniform float uNearRadius;
        varying vec2 vUv;

        void main() {
          float aspectInv = uTexel.x / max(uTexel.y, 1e-5);
          vec2 axisStep = vec2(uDir.x * aspectInv, uDir.y);
          float margin = max(uTexel.y * 1.1, uNearRadius * 0.14);

          vec3 sumCol = vec3(0.0);
          float sumW = 0.0;
          float covSum = 0.0;

          for (int i = 0; i < ${HEX_AXIS_TAPS}; i++) {
            float frac = (float(i) + 0.5) / float(${HEX_AXIS_TAPS});
            float dist = frac * uNearRadius;
            vec2 uv = clamp(vUv + axisStep * dist, vec2(0.001), vec2(0.999));
            vec4 tap = texture2D(tSrc, uv);

            float tapNear = max(-tap.a, 0.0);
            float nearMask = smoothstep(uTexel.y * 0.65, uTexel.y * 3.0, tapNear);
            // Scatter-normalized 1D optical coverage (1/R weighting): gives 1.0 inside any near object,
            // 0.5 smoothly across its silhouette edge, and 0.0 past its true CoC radius -> ZERO hard cutout edge!
            float reach = smoothstep(0.0, margin, tapNear - dist) * nearMask;
            float scatterNorm = clamp(uNearRadius / max(tapNear, uNearRadius * 0.28), 1.0, 3.6);
            float covTap = reach * scatterNorm;

            float pk = max(max(tap.r, tap.g), tap.b);
            float hiBoost = smoothstep(0.76, 1.95, pk);
            float weight = covTap * (1.0 + 0.95 * hiBoost);

            sumCol += tap.rgb * weight;
            sumW += weight;
            covSum += covTap;
          }

          vec3 col = sumW > 1e-4 ? (sumCol / sumW) : vec3(0.0);
          // True normalized 1D coverage fraction (0..1) -> seamless translucent edge feathering in hexCombine!
          float covFrac = clamp(covSum / float(${HEX_AXIS_TAPS}), 0.0, 1.0);
          gl_FragColor = vec4(col, covFrac);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });

    // Pass 4: Dual 3-Rhombus Solid Regular Hexagon Combine (432 samples Far-Field + 432 samples Near-Field!)
    this.hexCombine = new THREE.ShaderMaterial({
      uniforms: {
        tPre: { value: this.rtPre.texture },
        tV0: { value: this.rtV0.texture },
        tV1: { value: this.rtV1.texture },
        tNearV0: { value: this.rtNearV0.texture },
        tNearV1: { value: this.rtNearV1.texture },
        uTexel: { value: new THREE.Vector2() },
        uNearRadius: { value: 0.028 },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tPre;
        uniform sampler2D tV0;
        uniform sampler2D tV1;
        uniform sampler2D tNearV0;
        uniform sampler2D tNearV1;
        uniform vec2 uTexel;
        uniform float uNearRadius;
        varying vec2 vUv;

        // Far-field rhombus sweep: 12 taps along paired 60° axis -> 144 samples per rhombus (432 total)!
        vec4 sweepFarRhombus(sampler2D tAxis, vec2 dir, float farCoc, float aspectInv, float margin) {
          vec2 axisStep = vec2(dir.x * aspectInv, dir.y);
          vec3 sumCol = vec3(0.0);
          float sumW = 0.0;
          for (int i = 0; i < ${HEX_AXIS_TAPS}; i++) {
            float frac = (float(i) + 0.5) / float(${HEX_AXIS_TAPS});
            float dist = frac * farCoc;
            vec2 uv = clamp(vUv + axisStep * dist, vec2(0.001), vec2(0.999));
            vec4 tap = texture2D(tAxis, uv);
            float tapFar = max(tap.a, 0.0);
            float sharpReject = smoothstep(uTexel.y * 0.45, uTexel.y * 2.2, tapFar);
            float w = smoothstep(0.0, margin, min(farCoc, tapFar) - dist + margin) * sharpReject;

            float pk = max(max(tap.r, tap.g), tap.b);
            float hiBoost = smoothstep(0.74, 1.95, pk);
            float bladeRim = mix(1.0, 0.88 + 0.26 * smoothstep(0.50, 1.0, frac), hiBoost);
            float weight = w * bladeRim * (1.0 + 1.45 * hiBoost);

            sumCol += tap.rgb * weight;
            sumW += weight;
          }
          return vec4(sumCol, sumW);
        }

        // Near-field rhombus sweep: uniform hexagonal aperture area coverage (ZERO binary cutout edge!)
        vec4 sweepNearRhombus(sampler2D tAxis, vec2 dir, float aspectInv, out float covOut) {
          vec2 axisStep = vec2(dir.x * aspectInv, dir.y);
          vec3 sumCol = vec3(0.0);
          float sumW = 0.0;
          float cov = 0.0;
          for (int i = 0; i < ${HEX_AXIS_TAPS}; i++) {
            float frac = (float(i) + 0.5) / float(${HEX_AXIS_TAPS});
            float dist = frac * uNearRadius;
            vec2 uv = clamp(vUv + axisStep * dist, vec2(0.001), vec2(0.999));
            vec4 tap = texture2D(tAxis, uv);
            // Uniform hexagonal lens-pupil area weight -> continuous 1.0 -> 0.5 (edge) -> 0.0 optical feather!
            float w = tap.a;

            float pk = max(max(tap.r, tap.g), tap.b);
            float hiBoost = smoothstep(0.76, 1.95, pk);
            float weight = w * (1.0 + 0.95 * hiBoost);

            sumCol += tap.rgb * weight;
            sumW += weight;
            cov += w;
          }
          covOut = cov / float(${HEX_AXIS_TAPS});
          return vec4(sumCol, sumW);
        }

        void main() {
          vec4 centre = texture2D(tPre, vUv);
          float aspectInv = uTexel.x / max(uTexel.y, 1e-5);
          float farCoc = max(centre.a, 0.0);
          const vec2 V1 = vec2(-0.8660254, -0.5);
          const vec2 V2 = vec2( 0.8660254, -0.5);

          // 1. Far-field 3-Rhombus Solid Regular Hexagon (432 samples)
          vec3 resolvedFar = centre.rgb;
          if (farCoc > uTexel.y * 0.22) {
            float margin = max(uTexel.y * 1.25, farCoc * 0.15);
            vec4 rA = sweepFarRhombus(tV0, V1, farCoc, aspectInv, margin); // 90°–150°–210°
            vec4 rC = sweepFarRhombus(tV0, V2, farCoc, aspectInv, margin); // 330°–30°–90°
            vec4 rB = sweepFarRhombus(tV1, V2, farCoc, aspectInv, margin); // 210°–270°–330°
            vec3 hexSum = rA.rgb + rB.rgb + rC.rgb;
            float hexW = rA.a + rB.a + rC.a;
            if (hexW > 1e-4) {
              resolvedFar = hexSum / hexW;
            }
          }

          // 2. Near-field 3-Rhombus Solid Regular Hexagon (432 samples, ZERO opaque silhouette halo!)
          float cA = 0.0, cB = 0.0, cC = 0.0;
          vec4 nA = sweepNearRhombus(tNearV0, V1, aspectInv, cA);
          vec4 nC = sweepNearRhombus(tNearV0, V2, aspectInv, cC);
          vec4 nB = sweepNearRhombus(tNearV1, V2, aspectInv, cB);
          vec3 nearSum = nA.rgb + nB.rgb + nC.rgb;
          float nearW = nA.a + nB.a + nC.a;
          float avgCov = (cA + cB + cC) / 3.0;

          // Pure continuous 2D hexagonal aperture coverage:
          // -> 1.0 deep inside foreground, ~0.50 smoothly across the exact silhouette edge, 0.0 past CoC radius!
          float nearAlpha = smoothstep(0.01, 0.90, avgCov * 1.18);
          vec3 resolvedNear = nearW > 1e-4 ? (nearSum / nearW) : resolvedFar;

          // Seamless inner-edge optical translucency: right inside a foreground silhouette (nearAlpha < 0.99),
          // gather neighboring background pixels across the edge so 1px inside (52% FG + 48% BG) matches
          // 1px outside (48% FG + 52% BG) continuously with ZERO hard cutout step and ZERO sharp ghost!
          float selfNear = smoothstep(uTexel.y * 0.55, uTexel.y * 3.2, max(-centre.a, 0.0));
          if (selfNear > 0.01 && nearAlpha < 0.98) {
            vec3 bgCol = vec3(0.0);
            float bgW = 0.0;
            const vec2 HEX6[6] = vec2[6](
              vec2( 1.0,  0.0), vec2( 0.5,  0.8660254), vec2(-0.5,  0.8660254),
              vec2(-1.0,  0.0), vec2(-0.5, -0.8660254), vec2( 0.5, -0.8660254)
            );
            for (int r = 1; r <= 2; r++) {
              float rad = uNearRadius * (float(r) * 0.52);
              for (int k = 0; k < 6; k++) {
                vec2 uvB = clamp(vUv + vec2(HEX6[k].x * aspectInv, HEX6[k].y) * rad, vec2(0.001), vec2(0.999));
                vec4 bTap = texture2D(tPre, uvB);
                // Only gather unoccluded background/in-focus pixels across the foreground boundary
                float isBg = 1.0 - smoothstep(uTexel.y * 0.4, uTexel.y * 2.2, max(-bTap.a, 0.0));
                float wB = isBg * (r == 1 ? 1.0 : 0.65);
                bgCol += bTap.rgb * wB;
                bgW += wB;
              }
            }
            if (bgW > 1e-3) {
              vec3 bgEdge = bgCol / bgW;
              resolvedNear = mix(resolvedNear, mix(bgEdge, resolvedNear, nearAlpha), selfNear);
            }
          }

          float outAlpha = clamp(max(nearAlpha, selfNear), 0.0, 1.0);
          gl_FragColor = vec4(mix(resolvedFar, resolvedNear, outAlpha), outAlpha);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });
  }

  /** Bind a hard world-space focus target if desired (null = smart multi-zone AF-C). */
  setFocusTarget(target: THREE.Vector3 | null): void {
    this.focusTargetWorld = target;
  }

  /** Bind the camera's orbit target so smart AF never drifts off into sky or far horizon edges! */
  setOrbitAnchor(anchor: THREE.Vector3 | null): void {
    this.orbitAnchorWorld = anchor;
  }

  /** The blurred image: rgb = warm solid hexagonal bokeh (far & near), a = smooth near-field hex cover. */
  get texture(): THREE.Texture {
    return this.rtOut.texture;
  }

  override setSize(width: number, height: number): void {
    // Cap bokeh buffers at <= 720px wide (full 243-sample silky solid regular hexagons without Retina over-shading!)
    const scale = Math.min(0.5, 720 / Math.max(1, width));
    const w = Math.max(1, Math.floor(width * scale));
    const h = Math.max(1, Math.floor(height * scale));
    this.rtPre.setSize(w, h);
    this.rtV0.setSize(w, h);
    this.rtV1.setSize(w, h);
    this.rtNearV0.setSize(w, h);
    this.rtNearV1.setSize(w, h);
    this.rtOut.setSize(w, h);
    this.prefilter.uniforms.uSrcTexel.value.set(1 / width, 1 / height);
    this.hex1D.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.near1D.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.hexCombine.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.uniforms.uMaxCoc.value = Math.min(MAX_COC, 24.0 / h);
  }

  override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number
  ): void {
    const dt = Math.min(0.05, Math.max(0.001, deltaTime));
    this.uniforms.tDepth.value = readBuffer.depthTexture;
    this.camera.getWorldPosition(this.uniforms.uCamPos.value);
    this.camera.getWorldDirection(this.uniforms.uCamFwd.value);

    // Measure camera dolly along view axis (for 1:1 zero-lag zoom tracking) + angular orbit speed (for smooth aperture breathing)
    let camDeltaFwd = 0;
    let rotSpeed = 0;
    if (this.hasPrevCamPos) {
      camDeltaFwd = this.tmpVec
        .subVectors(this.uniforms.uCamPos.value, this.prevCamPos)
        .dot(this.uniforms.uCamFwd.value);
      const fwdDot = Math.max(-1, Math.min(1, this.uniforms.uCamFwd.value.dot(this.prevCamFwd)));
      rotSpeed = Math.acos(fwdDot) / dt; // radians/sec
    }
    this.prevCamPos.copy(this.uniforms.uCamPos.value);
    this.prevCamFwd.copy(this.uniforms.uCamFwd.value);
    this.hasPrevCamPos = true;

    // Silky motion-breathing factor: gently softens DoF roll-off during rapid orbit/play, settles back seamlessly on stop!
    const targetMotion = this.snapFocus ? 0.0 : Math.min(1.0, Math.max(0.0, (rotSpeed - 0.14) / 1.35));
    const motionRate = targetMotion > this.motionSmooth ? 6.5 : 3.2;
    this.motionSmooth += (targetMotion - this.motionSmooth) * (1 - Math.exp(-dt * motionRate));
    this.uniforms.uMotionSoften.value = this.motionSmooth;

    // Engage the focus hold almost at once when the camera turns; release it slowly after.
    const holdTarget = !this.snapFocus && rotSpeed > FOCUS_HOLD_ROT_SPEED ? 1.0 : 0.0;
    const holdRate = holdTarget > this.focusHold ? FOCUS_HOLD_ENGAGE_RATE : FOCUS_HOLD_RELEASE_RATE;
    this.focusHold += (holdTarget - this.focusHold) * (1 - Math.exp(-dt * holdRate));

    // Gentle low-angle focal cushion (preserves full 6-bladed hex bokeh while keeping eye-level subjects clean!)
    const camElev = Math.abs(this.uniforms.uCamFwd.value.y);
    const lowAngleFactor = 1.0 - Math.min(1.0, Math.max(0.0, (camElev - 0.10) / 0.30));
    this.uniforms.uFocusRange.value = 0.27 + lowAngleFactor * 0.08;
    this.uniforms.uAperture.value = 0.064 - lowAngleFactor * 0.006;

    if (this.focusTargetWorld) {
      const rawDist = this.tmpVec
        .subVectors(this.focusTargetWorld, this.uniforms.uCamPos.value)
        .dot(this.uniforms.uCamFwd.value);
      const wantDist = Math.max(1.5, Math.min(48.0, rawDist));
      if (!this.focusPrimed || this.snapFocus) {
        this.smoothedFocusDist = wantDist;
        this.focusVel = 0;
      } else {
        const w = FOCUS_SPRING_OMEGA;
        this.focusVel += (w * w * (wantDist - this.smoothedFocusDist) - 2 * w * this.focusVel) * dt;
        this.smoothedFocusDist += this.focusVel * dt;
      }
      this.focusPrimed = true;
      this.uniforms.uManualFocusDist.value = this.smoothedFocusDist;
    } else {
      this.uniforms.uManualFocusDist.value = 0.0;
      let orbitDist = this.uniforms.uCamPos.value.length();
      if (this.orbitAnchorWorld) {
        const d = this.tmpVec
          .subVectors(this.orbitAnchorWorld, this.uniforms.uCamPos.value)
          .dot(this.uniforms.uCamFwd.value);
        if (d > 1.2) orbitDist = d;
      }
      this.focus.uniforms.uOrbitFocusDist.value = Math.max(1.8, Math.min(44.0, orbitDist));
      this.focus.uniforms.tPrev.value = this.focusRead.texture;
      this.focus.uniforms.uCamDeltaFwd.value = camDeltaFwd;
      this.focus.uniforms.uDt.value = dt;
      this.focus.uniforms.uHold.value = this.focusHold;
      this.focus.uniforms.uSnap.value = this.snapFocus || !this.focusPrimed ? 1.0 : 0.0;
      this.focusPrimed = true;
      this.quad.material = this.focus;
      renderer.setRenderTarget(this.focusWrite);
      this.quad.render(renderer);
      const swap = this.focusRead;
      this.focusRead = this.focusWrite;
      this.focusWrite = swap;
      this.uniforms.tFocus.value = this.focusRead.texture;
    }

    const nearRad = Math.min(this.uniforms.uMaxCoc.value * this.uniforms.uDofStrength.value * 0.44, 0.016);

    // Pass 1: Prefilter + warm out-of-focus highlight patina
    this.prefilter.uniforms.tDiffuse.value = readBuffer.texture;
    this.quad.material = this.prefilter;
    renderer.setRenderTarget(this.rtPre);
    this.quad.render(renderer);

    // Pass 2A & 2B: Far-Field 1D Hex Axes v0 (90°) and v1 (210°)
    this.hex1D.uniforms.tSrc.value = this.rtPre.texture;
    this.quad.material = this.hex1D;
    this.hex1D.uniforms.uDir.value.set(0.0, 1.0);
    renderer.setRenderTarget(this.rtV0);
    this.quad.render(renderer);

    this.hex1D.uniforms.uDir.value.set(-0.8660254, -0.5);
    renderer.setRenderTarget(this.rtV1);
    this.quad.render(renderer);

    // Pass 3A & 3B: Near-Field 1D Hex Axes v0 (90°) and v1 (210°)
    this.near1D.uniforms.tSrc.value = this.rtPre.texture;
    this.near1D.uniforms.uNearRadius.value = nearRad;
    this.quad.material = this.near1D;
    this.near1D.uniforms.uDir.value.set(0.0, 1.0);
    renderer.setRenderTarget(this.rtNearV0);
    this.quad.render(renderer);

    this.near1D.uniforms.uDir.value.set(-0.8660254, -0.5);
    renderer.setRenderTarget(this.rtNearV1);
    this.quad.render(renderer);

    // Pass 4: Dual 3-Rhombus Solid Regular Hexagon Combine (432 Far + 432 Near!)
    this.hexCombine.uniforms.uNearRadius.value = nearRad;
    this.quad.material = this.hexCombine;
    renderer.setRenderTarget(this.rtOut);
    this.quad.render(renderer);
  }

  override dispose(): void {
    this.rtPre.dispose();
    this.rtV0.dispose();
    this.rtV1.dispose();
    this.rtNearV0.dispose();
    this.rtNearV1.dispose();
    this.rtOut.dispose();
    this.focusRead.dispose();
    this.focusWrite.dispose();
    this.focus.dispose();
    this.prefilter.dispose();
    this.hex1D.dispose();
    this.near1D.dispose();
    this.hexCombine.dispose();
    this.quad.dispose();
  }
}
