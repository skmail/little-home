import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { look, watchLook } from './look/layer';
import type { LensLook } from './look/atlas/post';

// Warm vintage 6-bladed hexagonal depth-of-field lens with a focus band.
//
// The lens keeps a band of depth sharp: the depth range of the subject. Only a surface in front
// of the band (foreground) or behind it (background) blurs, so the subject is sharp from front
// to back at any zoom. The blur itself is that of a thin lens focused inside the band.
//
// It follows how cameras and game engines do it:
//   - Distances are handled as reciprocals (dioptres), as in a lens: depth of field is symmetric
//     in 1/distance (focus at H/n holds H/(n+1)..H/(n-1)), so the focal distance is the harmonic
//     middle of the band, and the focus eases in 1/distance.
//   - The subject is read from a centre-weighted zone in the middle of the screen (Hillaire et
//     al., IEEE CG&A 2008; Unreal and Cinemachine read the screen centre).
//   - Two separate behaviours, as on a video camera (Sony: AF transition speed, AF subject shift
//     sensitivity): how fast the focus moves, and how long the lens waits before it takes a new
//     subject that came in front of the old one.
//   - The blur is restrained and eases off while the camera moves: players in the Hillaire
//     study disliked blur that was too strong, and blur while they explored the picture.
//
//   0. focus       Reads a grid of depths in the middle zone of the screen and sorts them into
//                  clusters (a jump in depth starts a new one). The subject is the cluster that
//                  fills most of the zone and lies near the orbit pivot. The lens focuses at its
//                  weighted middle and stops down just enough to hold it, within the limits of
//                  the lens: that depth of field is the band. Each band edge follows on a spring:
//                  fast when the band grows (more gets sharp), slow when it shrinks. Dolly is
//                  compensated 1:1.
//   1. prefilter   Half-res Karis-weighted downsample (pre-multiplied by Unreal AO, so brightness
//                  does not jump across the band), a subtle warm patina on out-of-focus highlights,
//                  and the C2-continuous signed Circle of Confusion (CoC): minus = foreground.
//   2. hex1D (x2)  Background: adaptive CoC-gated 1D sweeps along the 120 degree hex axes v0 (90)
//                  and v1 (210). They reject sharp pixels, so a sharp silhouette gets no halo.
//   3. near1D (x2) Foreground: CoC-aware 1D sweeps along v0 and v1 with scatter coverage, so a
//                  blurred foreground edge spreads softly over the sharp scene behind it.
//   4. hexCombine  Tiles both fields into 3 disjoint 60 degree rhombi each: solid hexagonal bokeh.
//   5. composite   Wide C2-smooth crossfade inside CinematicGradeShader (no cliff at a band edge).
//
// While the camera moves, the blur eases off to a third and comes back when the camera rests.

// Taps per hex axis: one per TAP_SPACING blur texels of the radius, within these limits. A fixed
// count left gaps of 4+ texels in a large blur, seen as copies of the image, and wasted taps on
// a small one.
const FAR_TAPS_MIN = 3;
const FAR_TAPS_MAX = 12;
const NEAR_TAPS_MIN = 3;
const NEAR_TAPS_MAX = 8;
const TAP_SPACING = 1.5;
// The blur buffers, as a share of the canvas, and their widest size. At 360 px, one blur texel
// was 6 screen pixels on a Retina canvas, and the composite shows the full blur from a radius of
// 6 pixels: a small blur was a 6x upscale and read as pixelated.
const BLUR_SCALE = 0.5;
const BLUR_MAX_WIDTH = 1024;
// A depth past this is sky, not a surface the lens can hold (the far side of the table is nearer).
const FOCUS_MAX = 46.0;
// The subject zone: most of the frame, this far from the centre on each axis (in uv), read on a
// ZONE_GRID x ZONE_GRID grid. The eye goes over the whole picture, not only its middle: with a
// small zone, the flowers in front and the forest behind the subject blurred while the viewer
// looked at them.
const ZONE_HALF = 0.36;
const ZONE_GRID = 7;
// Two neighbours in the sorted zone depths belong to two clusters when the farther one is this
// many times the nearer one. A continuous surface on the grid stays under it; a bush at the lens
// in front of a house is far over it.
const CLUSTER_GAP = 1.5;
// The cost of a cluster that lies off the orbit pivot, per e-fold of distance, in zone cover.
// With 0.4, a bush at the lens, 4 times nearer than the pivot, is the subject only when it fills
// about three quarters of the zone; under that, the lens looks past it.
const PIVOT_PULL = 0.4;
// Another cluster must win for this many seconds before the lens leaves its subject for it:
// a sheep that walks past the lens, or grass that waves in front of it, does not pull the focus.
const SHIFT_DELAY = 0.7;
// While the camera moves, the viewer picks a new subject: the delays run this many times faster.
const SHIFT_HURRY = 6.0;
// Dead zone, as in a camera autofocus: a band edge starts a pull only when its target is off
// by more than a threshold (as a ratio of distance), goes to the target of that moment, and the
// pull ends when both edges are within PULL_STOP of theirs. The threshold is small for a target
// outside the band (a part of the subject is not held). For one inside it (the band holds more
// than it must, which blurs nothing) it is large, and the target must also stay there for
// SHRINK_DELAY seconds. So over a subject that moves, the band grows to the full range of the
// motion and then rests. Measured at rest with a bush at the lens: wind and the water wheel move
// a target edge by 13% most of the time and by over 25% for a moment; with one small threshold
// the band never came to rest.
const GROW_START = 0.04;
const SHRINK_START = 0.25;
const SHRINK_DELAY = 1.0;
const PULL_STOP = 0.02;
// Outside the band the blur comes in over this share of the edge distance.
const BAND_ROLL = 0.15;
// Depth of field, as on a lens focused at F with relative reach w: sharp from F/(1+w) to F/(1-w).
// The lens takes the reach the subject needs, between these limits. A flat subject gets the
// least; the most is what the lens can hold in the overview and in the closest view.
const REACH_MIN = 0.08;
// In the overview the whole plate is the subject: the lens holds it from front to back.
const REACH_MAX_WIDE = 0.6;
const REACH_MAX_CLOSE = 0.5;
// The focal distance, as a share of the hero distance, at which a view counts as closest, and
// from which it counts as an overview.
const CLOSE_FOCUS_RATIO = 0.05;
const WIDE_FOCUS_RATIO = 0.95;
// The foreground blur radius, as a share of the background limit.
const NEAR_MAX = 0.44;
// The blur keeps this share of its size while the camera moves.
const MOTION_BLUR = 0.33;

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
  // x = near edge, y = far edge of the sharp band, z = the focal distance (its harmonic middle).
  varying vec3 vFocusBand;
  uniform float uHeroDist;
  uniform float uAperture;
  uniform float uFocusRange;
  uniform float uMaxCoc;
  uniform float uDofStrength;
  uniform float uCamMotion;
  const float CLOSE_FOCUS_RATIO = ${CLOSE_FOCUS_RATIO.toFixed(2)};
  const float WIDE_FOCUS_RATIO = ${WIDE_FOCUS_RATIO.toFixed(2)};
  const float CLOSE_WINDOW = 2.0;
  const float CLOSE_APERTURE = 0.35;
  const float NEAR_WINDOW = 1.25;
  const float NEAR_BOOST = 0.2;
  const float NEAR_MAX = ${NEAR_MAX.toFixed(2)};
  const float BAND_ROLL = ${BAND_ROLL.toFixed(2)};

  // Signed Circle of Confusion from pre-fetched linearized depth z (avoids redundant full-res depth reads):
  // 0 inside the band, minus in front of it, plus behind it.
  float lensCocZ(float z) {
    // Thin-lens defocus relative to the focal distance
    float rawOff = (z - vFocusBand.z) / max(z, 0.38);
    bool isNear = rawOff < 0.0;
    float off = abs(rawOff);

    // 0 in a close view, 1 from the hero overview outward. A close view gets a wider roll-in
    // and a smaller aperture: the relative defocus alone would make its blur stronger.
    float wide = smoothstep(CLOSE_FOCUS_RATIO, WIDE_FOCUS_RATIO, vFocusBand.z / uHeroDist);
    float window = uFocusRange * mix(CLOSE_WINDOW, 1.0, wide) * (isNear ? NEAR_WINDOW : 1.0);

    // Wide C2 Hermite roll-in from the focal distance: no visible line where the blur starts
    float ramp = smoothstep(window * 0.22, window * 2.25, off);
    float smoothOff = off * ramp * ramp * (3.0 - 2.0 * ramp);

    // The band is sharp whatever the thin lens says; the blur comes in just outside its edges.
    float outside = isNear
      ? 1.0 - smoothstep(vFocusBand.x / (1.0 + BAND_ROLL), vFocusBand.x, z)
      : smoothstep(vFocusBand.y, vFocusBand.y * (1.0 + BAND_ROLL), z);

    // The foreground blur is restrained: a large soft shape in front of the subject hides it.
    float aperture = uAperture * mix(CLOSE_APERTURE, 1.0, wide) * (isNear ? NEAR_BOOST : 1.0);
    float coc = min(smoothOff * aperture, uMaxCoc * (isNear ? NEAR_MAX : 1.0)) * outside;
    coc *= uDofStrength * mix(1.0, ${MOTION_BLUR.toFixed(2)}, uCamMotion);
    return isNear ? -coc : coc;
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

/** Vertex shader for full-screen passes that call lensCoc(): reads the focus band once per vertex. */
export const LENS_VERT = /* glsl */ `
  uniform sampler2D tFocus;
  uniform float uCamNear;
  varying vec2 vUv;
  varying vec3 vFocusBand;
  void main() {
    vUv = uv;
    vec4 band = texture2D(tFocus, vec2(1.0 / 6.0, 0.5));
    float bandNear = max(band.r, uCamNear);
    float bandFar = max(band.b, bandNear);
    vFocusBand = vec3(bandNear, bandFar, 2.0 * bandNear * bandFar / (bandNear + bandFar));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Generous, warm vintage 6-bladed hexagonal bokeh ceiling (up to ~48-54 full-res px regular hexagons!)
const MAX_COC = 0.044;
// Each band edge follows its target on a critically damped spring: it starts from rest (no
// lurch) and lands without overshoot. An edge that makes the band shrink is slow (~95% in
// 4.74/omega = ~1.35 s): blur comes in gently. An edge that makes the band grow is fast
// (~0.6 s): until it lands, a part of the subject is outside the band and blurred.
// Dolly/zoom is compensated 1:1 in the shader, so zooming never lags.
const BAND_SPRING_OMEGA_SHRINK = 3.5;
const BAND_SPRING_OMEGA_GROW = 8.0;
// Camera speed, as an angle per second seen from the subject, at which the blur starts to ease
// off and at which it has eased off in full. The showcase auto-orbit (~0.02) counts as rest.
const MOTION_REST = 0.04;
const MOTION_FULL = 0.3;

export class LensBlurPass extends Pass {
  /** Lens state spread into CinematicGradeShader in main.ts. */
  readonly uniforms: {
    tDepth: { value: THREE.DepthTexture | null };
    uCamNear: { value: number };
    uCamFar: { value: number };
    tFocus: { value: THREE.Texture };
    uCamPos: { value: THREE.Vector3 };
    uCamFwd: { value: THREE.Vector3 };
    uHeroDist: { value: number };
    uAperture: { value: number };
    uFocusRange: { value: number };
    uMaxCoc: { value: number };
    uDofStrength: { value: number };
    uCamMotion: { value: number };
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

  private orbitAnchorWorld: THREE.Vector3 | null = null;
  private readonly prevCamPos = new THREE.Vector3();
  private readonly prevCamFwd = new THREE.Vector3(0, 0, -1);
  private hasPrevCamPos = false;
  private motionSmooth = 0;
  private readonly tmpVec = new THREE.Vector3();
  /** The look (atlas entry post.lens), read once; the frame eases from it at low camera angles. */
  private lens: LensLook;

  constructor(
    camera: THREE.PerspectiveCamera,
    heroDist: number,
    strength: number,
    snapFocus: boolean,
    unrealAOTex?: THREE.Texture,
    fogUniforms?: {
      uCamRight: { value: THREE.Vector3 };
      uCamUp: { value: THREE.Vector3 };
      uTanHalfFov: { value: number };
      uAspect: { value: number };
      uSunDir: { value: THREE.Vector3 };
      uNight: { value: number };
      uModernLook: { value: number };
      tVolumetric?: { value: THREE.Texture };
      uVolTexel?: { value: THREE.Vector2 };
    }
  ) {
    super();
    this.snapFocus = snapFocus;
    this.camera = camera;
    this.needsSwap = false;
    this.lens = look('post.lens');
    if (import.meta.hot) watchLook(() => look('post.lens'), (l) => (this.lens = l));

    const focusOpts = {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    } as const;
    // Three texels of lens state, see the focus pass
    this.focusRead = new THREE.WebGLRenderTarget(3, 1, focusOpts);
    this.focusWrite = new THREE.WebGLRenderTarget(3, 1, focusOpts);

    this.uniforms = {
      tDepth: { value: null },
      uCamNear: { value: camera.near },
      uCamFar: { value: camera.far },
      tFocus: { value: this.focusRead.texture },
      uCamPos: { value: new THREE.Vector3() },
      uCamFwd: { value: new THREE.Vector3(0, 0, -1) },
      uHeroDist: { value: heroDist },
      uAperture: { value: this.lens.aperture },
      uFocusRange: { value: this.lens.focusRange },
      uMaxCoc: { value: MAX_COC },
      uDofStrength: { value: strength },
      uCamMotion: { value: 0.0 },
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

    // Pass 0: the focus band. Three texels of state:
    //   left   the band as drawn: r = near edge, g = its speed, b = far edge, a = its speed
    //          (edges in scene units, speeds in dioptres per second)
    //   middle the subject the lens holds: r = near edge, g = far edge, b = seconds for which
    //          another cluster has been the better subject, a = 1 while the band is in a pull
    //   right  the target of the pull in progress: r = near edge, g = far edge; b, a = seconds
    //          for which the target of the near and of the far edge has been well inside the band
    this.focus = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: this.uniforms.tDepth,
        uCamNear: this.uniforms.uCamNear,
        uCamFar: this.uniforms.uCamFar,
        uOrbitFocusDist: { value: heroDist },
        uHeroDist: this.uniforms.uHeroDist,
        uCamMotion: this.uniforms.uCamMotion,
        tPrev: { value: null },
        uDt: { value: 0.016 },
        uSnap: { value: 1.0 },
        uCamDeltaFwd: { value: 0.0 },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tPrev;
        uniform float uDt;
        uniform float uSnap;
        uniform float uCamDeltaFwd;
        uniform float uOrbitFocusDist;
        uniform float uHeroDist;
        uniform float uCamMotion;
        ${LENS_DEPTH_GLSL}

        // One step of a critically damped spring on 1/distance, as a lens focuses: a pull looks
        // even from start to end at any distance. Returns (distance, speed in dioptres per second).
        vec2 follow(float dist, float vel, float target, float w) {
          float pos = 1.0 / dist;
          float v = vel + (w * w * (1.0 / target - pos) - 2.0 * w * vel) * uDt;
          return vec2(1.0 / max(pos + v * uDt, 1.0 / ${FOCUS_MAX.toFixed(1)}), v);
        }

        void main() {
          const int GRID = ${ZONE_GRID};
          const int MAX_TAPS = ${ZONE_GRID * ZONE_GRID};
          // Past this is sky, not a surface the lens can hold.
          const float maxValidZ = ${FOCUS_MAX.toFixed(1)};

          // Depths of the subject zone, sky left out. A tap counts more near the screen centre.
          float zs[MAX_TAPS];
          float ws[MAX_TAPS];
          int count = 0;
          float allCover = 0.0;
          for (int j = 0; j < GRID; j++) {
            for (int i = 0; i < GRID; i++) {
              vec2 g = (vec2(float(i), float(j)) + 0.5) / float(GRID) * 2.0 - 1.0;
              float zi = lensViewZ(vec2(0.5) + g * ${ZONE_HALF.toFixed(3)});
              if (zi < maxValidZ) {
                zs[count] = max(zi, uCamNear);
                ws[count] = exp(-1.2 * dot(g, g));
                allCover += ws[count];
                count++;
              }
            }
          }

          // Sort by depth (insertion sort: one pixel runs this shader)
          for (int i = 1; i < MAX_TAPS; i++) {
            if (i >= count) break;
            float z = zs[i];
            float w = ws[i];
            int j = i - 1;
            for (int k = 0; k < MAX_TAPS; k++) {
              if (j < 0 || zs[j] <= z) break;
              zs[j + 1] = zs[j];
              ws[j + 1] = ws[j];
              j--;
            }
            zs[j + 1] = z;
            ws[j + 1] = w;
          }

          vec4 prev = texture2D(tPrev, vec2(1.0 / 6.0, 0.5));
          vec4 prevHeld = texture2D(tPrev, vec2(0.5, 0.5));
          vec4 prevGoal = texture2D(tPrev, vec2(5.0 / 6.0, 0.5));
          // A primed state holds a near edge at or behind the near plane; the cleared target holds 0.
          bool primed = uSnap < 0.5 && prev.r > 0.5 * uCamNear;
          // Dolly compensation: the state stays on the same surfaces while the camera moves in or out
          float heldNear = clamp(prevHeld.r - uCamDeltaFwd, uCamNear, maxValidZ);
          float heldFar = clamp(prevHeld.g - uCamDeltaFwd, uCamNear, maxValidZ);

          // With too little surface in the zone (the middle looks at sky), the subject is the orbit pivot.
          float pivot = clamp(uOrbitFocusDist, uCamNear, maxValidZ);
          // A cluster: x = near edge, y = far edge, z = its centre-weighted middle (in 1/distance)
          vec3 best = vec3(pivot);
          // The cluster that continues the subject the lens holds now, if it is still in the zone
          vec3 held = vec3(0.0);
          float heldCover = 0.0;
          if (count >= 5) {
            // Walk the sorted depths. A jump of CLUSTER_GAP ends a cluster.
            float bestScore = -1e9;
            float cNear = zs[0];
            float cFar = zs[0];
            float cCover = ws[0];
            float cDioptre = ws[0] / zs[0];
            for (int i = 1; i <= MAX_TAPS; i++) {
              if (i > count) break;
              if (i == count || zs[i] > cFar * ${CLUSTER_GAP.toFixed(2)}) {
                // How far the cluster lies off the pivot, in e-folds (0 when the pivot is inside it)
                float off = log(max(max(cNear / pivot, pivot / cFar), 1.0));
                float score = cCover / allCover - ${PIVOT_PULL.toFixed(2)} * off;
                vec3 cluster = vec3(cNear, cFar, cCover / cDioptre);
                if (score > bestScore) {
                  bestScore = score;
                  best = cluster;
                }
                if (primed && cNear <= heldFar * 1.1 && cFar * 1.1 >= heldNear && cCover > heldCover) {
                  heldCover = cCover;
                  held = cluster;
                }
                if (i == count) break;
                cNear = zs[i];
                cCover = 0.0;
                cDioptre = 0.0;
              }
              cFar = zs[i];
              cCover += ws[i];
              cDioptre += ws[i] / zs[i];
            }
          }

          // Subject shift: the lens stays on its subject until another cluster has been the
          // better one for SHIFT_DELAY, also when that one hides the subject in full.
          vec3 subject = best;
          float waited = 0.0;
          // The subject is hidden and the wait is not over: the band keeps its place.
          bool hidden = false;
          if (primed && (heldCover == 0.0 || held.xy != best.xy)) {
            waited = prevHeld.b + uDt * (1.0 + ${SHIFT_HURRY.toFixed(1)} * uCamMotion);
            if (waited >= ${SHIFT_DELAY.toFixed(2)}) waited = 0.0;
            else if (heldCover > 0.0) subject = held;
            else hidden = true;
          }

          // Depth of field: focus at the middle of the subject, and take the reach that holds
          // it from its near to its far edge, within what the lens can do at this distance.
          float focal = subject.z;
          float wide = smoothstep(${CLOSE_FOCUS_RATIO.toFixed(2)}, ${WIDE_FOCUS_RATIO.toFixed(2)}, focal / uHeroDist);
          float need = max(focal / subject.x - 1.0, 1.0 - focal / subject.y);
          float reach = clamp(need, ${REACH_MIN.toFixed(2)}, mix(${REACH_MAX_CLOSE.toFixed(2)}, ${REACH_MAX_WIDE.toFixed(2)}, wide));
          vec2 band = vec2(focal / (1.0 + reach), min(focal / (1.0 - reach), maxValidZ));

          vec4 next = vec4(band.x, 0.0, band.y, 0.0);
          vec2 goal = band;
          vec2 inside = vec2(0.0);
          float pulling = 0.0;
          if (primed) {
            vec2 prevBand = clamp(vec2(prev.r, prev.b) - uCamDeltaFwd, uCamNear, maxValidZ);
            // A pull in progress keeps its target; at rest the band keeps its place.
            goal = prevHeld.a > 0.5 ? clamp(prevGoal.rg - uCamDeltaFwd, uCamNear, maxValidZ) : prevBand;
            if (hidden) band = goal;
            // How far each target edge lies outside the goal (minus = inside it)
            vec2 outward = vec2(log(goal.x / band.x), log(band.y / goal.y));
            inside = (prevGoal.ba + uDt * (1.0 + ${SHIFT_HURRY.toFixed(1)} * uCamMotion)) * step(${SHRINK_START.toFixed(2)}, -outward);
            if (outward.x > ${GROW_START.toFixed(2)} || inside.x > ${SHRINK_DELAY.toFixed(2)}) goal.x = band.x;
            if (outward.y > ${GROW_START.toFixed(2)} || inside.y > ${SHRINK_DELAY.toFixed(2)}) goal.y = band.y;
            vec2 left = abs(log(goal / prevBand));
            pulling = max(left.x, left.y) > ${PULL_STOP.toFixed(2)} ? 1.0 : 0.0;
            const float GROW = ${BAND_SPRING_OMEGA_GROW.toFixed(2)};
            const float SHRINK = ${BAND_SPRING_OMEGA_SHRINK.toFixed(2)};
            next.rg = follow(prevBand.x, prev.g, goal.x, goal.x < prevBand.x ? GROW : SHRINK);
            next.ba = follow(prevBand.y, prev.a, goal.y, goal.y > prevBand.y ? GROW : SHRINK);
          }
          if (gl_FragCoord.x > 2.0) {
            gl_FragColor = vec4(goal, inside);
            return;
          }
          if (gl_FragCoord.x > 1.0) {
            gl_FragColor = vec4(hidden ? vec2(heldNear, heldFar) : subject.xy, waited, pulling);
            return;
          }
          next.r = max(next.r, uCamNear);
          next.b = max(next.b, next.r);
          gl_FragColor = next;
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
        uCamRight: fogUniforms?.uCamRight ?? { value: new THREE.Vector3(1, 0, 0) },
        uCamUp: fogUniforms?.uCamUp ?? { value: new THREE.Vector3(0, 1, 0) },
        uTanHalfFov: fogUniforms?.uTanHalfFov ?? { value: Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) },
        uAspect: fogUniforms?.uAspect ?? { value: camera.aspect },
        uSunDir: fogUniforms?.uSunDir ?? { value: new THREE.Vector3(0.5, 0.8, -0.3).normalize() },
        uNight: fogUniforms?.uNight ?? { value: 0.0 },
        uModernLook: fogUniforms?.uModernLook ?? { value: 0.0 },
        tVolumetric: fogUniforms?.tVolumetric ?? { value: null },
        uVolTexel: fogUniforms?.uVolTexel ?? { value: new THREE.Vector2(1 / 320, 1 / 180) },
        uHasVolumetric: { value: fogUniforms?.tVolumetric ? 1.0 : 0.0 },
      },
      vertexShader: LENS_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tUnrealAO;
        uniform sampler2D tVolumetric;
        uniform vec2 uVolTexel;
        uniform float uHasAO;
        uniform float uHasVolumetric;
        uniform vec2 uSrcTexel;
        uniform vec3 uCamPos;
        uniform vec3 uCamFwd;
        uniform vec3 uCamRight;
        uniform vec3 uCamUp;
        uniform float uTanHalfFov;
        uniform float uAspect;
        uniform vec3 uSunDir;
        uniform float uNight;
        uniform float uModernLook;
        varying vec2 vUv;
        ${LENS_COC_GLSL}

        // Depth-aware 4-tap bilateral upsample of quarter-res volumetric fog -> zero bleed onto sharp foreground edges!
        vec4 sampleVolBilateral(vec2 uv, float normZ) {
          vec2 h = uVolTexel * 0.5;
          vec4 s0 = texture2D(tVolumetric, clamp(uv + vec2(-h.x, -h.y), vec2(0.001), vec2(0.999)));
          vec4 s1 = texture2D(tVolumetric, clamp(uv + vec2( h.x, -h.y), vec2(0.001), vec2(0.999)));
          vec4 s2 = texture2D(tVolumetric, clamp(uv + vec2(-h.x,  h.y), vec2(0.001), vec2(0.999)));
          vec4 s3 = texture2D(tVolumetric, clamp(uv + vec2( h.x,  h.y), vec2(0.001), vec2(0.999)));
          float w0 = exp(-abs(s0.g - normZ) * 320.0) + 1e-4;
          float w1 = exp(-abs(s1.g - normZ) * 320.0) + 1e-4;
          float w2 = exp(-abs(s2.g - normZ) * 320.0) + 1e-4;
          float w3 = exp(-abs(s3.g - normZ) * 320.0) + 1e-4;
          return (s0 * w0 + s1 * w1 + s2 * w2 + s3 * w3) / (w0 + w1 + w2 + w3);
        }
        void main() {
          vec3 d = uSrcTexel.xyx * vec3(0.5, 0.5, -0.5);
          vec2 uv0 = vUv - d.xy, uv1 = vUv - d.zy, uv2 = vUv + d.zy, uv3 = vUv + d.xy;
          vec3 c0 = texture2D(tDiffuse, uv0).rgb, c1 = texture2D(tDiffuse, uv1).rgb;
          vec3 c2 = texture2D(tDiffuse, uv2).rgb, c3 = texture2D(tDiffuse, uv3).rgb;
          float k0 = lensCoc(uv0), k1 = lensCoc(uv1), k2 = lensCoc(uv2), k3 = lensCoc(uv3);

          // Highlight-only Karis clamping (>0.88): stops 1px specular firefly flicker WITHOUT darkening tree-vs-sky silhouettes!
          float w0 = 1.0 / (max(0.0, max(max(c0.r, c0.g), c0.b) - 0.88) * 0.65 + 1.0);
          float w1 = 1.0 / (max(0.0, max(max(c1.r, c1.g), c1.b) - 0.88) * 0.65 + 1.0);
          float w2 = 1.0 / (max(0.0, max(max(c2.r, c2.g), c2.b) - 0.88) * 0.65 + 1.0);
          float w3 = 1.0 / (max(0.0, max(max(c3.r, c3.g), c3.b) - 0.88) * 0.65 + 1.0);
          vec3 avg = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-5);

          float viewZ = lensViewZ(vUv);
          vec2 ndc = vUv * 2.0 - 1.0;
          vec3 viewRay = normalize(uCamFwd + uCamRight * (ndc.x * uTanHalfFov * uAspect) + uCamUp * (ndc.y * uTanHalfFov));
          vec3 worldPos = uCamPos + viewRay * (viewZ / max(dot(viewRay, uCamFwd), 1e-4));
          float rXZ = length(worldPos.xz);
          float dioramaMask = (1.0 - smoothstep(8.55, 9.25, rXZ)) * (1.0 - smoothstep(uCamFar * 0.85, uCamFar * 0.95, viewZ));
          float contactMask = (1.0 - smoothstep(8.75, 9.85, rXZ)) * (1.0 - smoothstep(uCamFar * 0.85, uCamFar * 0.95, viewZ));

          // Match Unreal GTAO shadow depth inside diorama bokeh only (never darkens sky silhouettes!)
          if (uHasAO > 0.5 && contactMask > 0.001) {
            float farFade = 1.0 - smoothstep(vFocusBand.z + 1.0, vFocusBand.z + 12.0, viewZ) * 0.45;
            float ao = mix(1.0, texture2D(tUnrealAO, vUv).r, 0.72 * contactMask * farFade);
            avg *= mix(vec3(0.86, 0.92, 1.05), vec3(1.0), smoothstep(0.30, 0.92, ao)) * mix(ao, 1.0, 0.14);
          }

          float kMin = min(min(k0, k1), min(k2, k3));
          float kMax = max(max(k0, k1), max(k2, k3));
          float coc = -kMin > kMax ? kMin : 0.25 * (k0 + k1 + k2 + k3);

          // Pre-DoF Atmospheric Depth Cue (lightweight — avoids stacking flat white haze over our 3D volumetric fog!)
          if (dioramaMask > 0.001) {
            float depthNear = max(vFocusBand.z - 6.8, 1.0);
            float depthSpan = smoothstep(depthNear, depthNear + 18.5, viewZ);
            float heightFog = exp(-max(worldPos.y - 0.35, 0.0) * 0.65);
            float sunSide = smoothstep(-5.5, 6.5, worldPos.x * 0.55 - worldPos.z * 0.85);
            float sunAlign = pow(max(dot(viewRay, uSunDir), 0.0), 3.2);
            vec3 shadowMistCol = mix(vec3(0.14, 0.21, 0.30), vec3(0.04, 0.08, 0.17), uNight);
            vec3 sunlitMistCol = mix(vec3(0.50, 0.41, 0.30), vec3(0.10, 0.18, 0.34), uNight);
            vec3 fogCol = mix(shadowMistCol, sunlitMistCol, clamp(sunSide * 0.60 + sunAlign * 0.50, 0.0, 1.0));
            float fogAmt = depthSpan * (0.014 + 0.024 * heightFog) * dioramaMask;

            avg = mix(avg, fogCol, fogAmt);
            avg += vec3(0.68, 0.46, 0.22) * sunAlign * depthSpan * heightFog * 0.022 * (1.0 - uNight * 0.85) * dioramaMask;

            if (uModernLook > 0.5) {
              float farDepth = smoothstep(vFocusBand.z + 1.2, vFocusBand.z + 15.0, viewZ);
              float aerialAmt = clamp(farDepth * 0.048, 0.0, 0.055) * dioramaMask;
              vec3 aerialCol = mix(
                mix(vec3(0.24, 0.30, 0.37), vec3(0.44, 0.40, 0.35), clamp(sunSide * 0.50 + sunAlign * 0.45, 0.0, 1.0)),
                vec3(0.05, 0.09, 0.18),
                uNight
              );
              avg = mix(avg, aerialCol, aerialAmt * mix(1.0, 0.65, uNight));
            }
          }

          // Match true 3D heterogeneous multi-density volumetric fog BEFORE bokeh blur:
          //   - Depth-aware bilateral upsample prevents quarter-res fog leaking onto sharp foreground silhouettes
          //   - DoF-aware separation gently yields fog inside heavily blurred far bokeh (zero milky blur collision!)
          if (uHasVolumetric > 0.5 && dioramaMask > 0.001) {
            vec4 vFog = sampleVolBilateral(vUv, viewZ / uCamFar);
            if (vFog.a > 0.002) {
              float sunA = pow(max(dot(viewRay, uSunDir), 0.0), 2.8);
              float litRatio = clamp(vFog.r / max(vFog.a * 1.15 + 0.08, 0.08), 0.0, 1.0);
              vec3 coolF = mix(vec3(0.12, 0.22, 0.36), vec3(0.032, 0.068, 0.165), uNight);
              vec3 warmF = mix(vec3(0.54, 0.42, 0.26), vec3(0.105, 0.195, 0.385), uNight);
              vec3 hFogCol = mix(coolF, warmF, clamp(litRatio * 0.68 + sunA * 0.42, 0.0, 1.0));
              float fogDofGuard = 1.0 - smoothstep(0.005, 0.026, max(0.0, coc)) * 0.65 * step(0.01, uDofStrength);
              avg = mix(avg, hFogCol, clamp(vFog.a * mix(0.32, 0.54, uNight) * fogDofGuard * dioramaMask, 0.0, mix(0.18, 0.32, uNight)));
            }
          }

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
          vec3 sumCol = vec3(0.0);
          float sumW = 0.0;

          float taps = clamp(ceil(farCoc / (uTexel.y * ${TAP_SPACING.toFixed(2)})), ${FAR_TAPS_MIN.toFixed(1)}, ${FAR_TAPS_MAX.toFixed(1)});
          for (int i = 0; i < ${FAR_TAPS_MAX}; i++) {
            if (float(i) >= taps) break;
            // Cell centres, so no spoke overlaps across the 3 rhombi
            float frac = (float(i) + 0.5) / taps;
            float dist = frac * farCoc;
            vec2 uv = clamp(vUv + axisStep * dist, vec2(0.001), vec2(0.999));
            vec4 tap = texture2D(tSrc, uv);

            // Strict silhouette gate & true tap-bounded scatter radius (prevents distant trees bleeding wide halos into sky!)
            float tapFar = max(tap.a, 0.0);
            float sharpReject = smoothstep(uTexel.y * 0.45, uTexel.y * 2.2, tapFar);
            float tapRad = min(farCoc, tapFar);
            float tapMargin = max(uTexel.y * 1.05, tapRad * 0.16);
            float w = smoothstep(0.0, tapMargin, tapRad - dist + tapMargin * 0.25) * sharpReject;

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

          float taps = clamp(ceil(uNearRadius / (uTexel.y * ${TAP_SPACING.toFixed(2)})), ${NEAR_TAPS_MIN.toFixed(1)}, ${NEAR_TAPS_MAX.toFixed(1)});
          for (int i = 0; i < ${NEAR_TAPS_MAX}; i++) {
            if (float(i) >= taps) break;
            float frac = (float(i) + 0.5) / taps;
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
          float covFrac = clamp(covSum / taps, 0.0, 1.0);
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
        vec4 sweepFarRhombus(sampler2D tAxis, vec2 dir, float farCoc, float aspectInv) {
          vec2 axisStep = vec2(dir.x * aspectInv, dir.y);
          vec3 sumCol = vec3(0.0);
          float sumW = 0.0;
          float taps = clamp(ceil(farCoc / (uTexel.y * ${TAP_SPACING.toFixed(2)})), ${FAR_TAPS_MIN.toFixed(1)}, ${FAR_TAPS_MAX.toFixed(1)});
          for (int i = 0; i < ${FAR_TAPS_MAX}; i++) {
            if (float(i) >= taps) break;
            float frac = (float(i) + 0.5) / taps;
            float dist = frac * farCoc;
            vec2 uv = clamp(vUv + axisStep * dist, vec2(0.001), vec2(0.999));
            vec4 tap = texture2D(tAxis, uv);
            float tapFar = max(tap.a, 0.0);
            float sharpReject = smoothstep(uTexel.y * 0.45, uTexel.y * 2.2, tapFar);
            float tapRad = min(farCoc, tapFar);
            float tapMargin = max(uTexel.y * 1.05, tapRad * 0.16);
            float w = smoothstep(0.0, tapMargin, tapRad - dist + tapMargin * 0.25) * sharpReject;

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
          float taps = clamp(ceil(uNearRadius / (uTexel.y * ${TAP_SPACING.toFixed(2)})), ${NEAR_TAPS_MIN.toFixed(1)}, ${NEAR_TAPS_MAX.toFixed(1)});
          for (int i = 0; i < ${NEAR_TAPS_MAX}; i++) {
            if (float(i) >= taps) break;
            float frac = (float(i) + 0.5) / taps;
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
          covOut = cov / taps;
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
            vec4 rA = sweepFarRhombus(tV0, V1, farCoc, aspectInv); // 90°–150°–210°
            vec4 rC = sweepFarRhombus(tV0, V2, farCoc, aspectInv); // 330°–30°–90°
            vec4 rB = sweepFarRhombus(tV1, V2, farCoc, aspectInv); // 210°–270°–330°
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

  /** Bind the camera's orbit target: the band falls back to it when the middle of the screen sees sky. */
  setOrbitAnchor(anchor: THREE.Vector3 | null): void {
    this.orbitAnchorWorld = anchor;
  }

  /** For a test harness: the band as drawn in the last frame, [near edge, far edge] in scene units. */
  readBand(renderer: THREE.WebGLRenderer): [number, number] {
    const px = new Uint16Array(4);
    renderer.readRenderTargetPixels(this.focusRead, 0, 0, 1, 1, px);
    return [THREE.DataUtils.fromHalfFloat(px[0]), THREE.DataUtils.fromHalfFloat(px[2])];
  }

  /** The blurred image: rgb = warm solid hexagonal bokeh (far & near), a = smooth near-field hex cover. */
  get texture(): THREE.Texture {
    return this.rtOut.texture;
  }

  override setSize(width: number, height: number): void {
    const scale = Math.min(BLUR_SCALE, BLUR_MAX_WIDTH / Math.max(1, width));
    const w = Math.max(1, Math.floor(width * scale));
    const h = Math.max(1, Math.floor(height * scale));
    const nw = Math.max(1, Math.floor(w * 0.65));
    const nh = Math.max(1, Math.floor(h * 0.65));
    this.rtPre.setSize(w, h);
    this.rtV0.setSize(w, h);
    this.rtV1.setSize(w, h);
    this.rtNearV0.setSize(nw, nh);
    this.rtNearV1.setSize(nw, nh);
    this.rtOut.setSize(w, h);
    this.prefilter.uniforms.uSrcTexel.value.set(1 / width, 1 / height);
    this.hex1D.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.near1D.uniforms.uTexel.value.set(1 / nw, 1 / nh);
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
    this.uniforms.uCamNear.value = this.camera.near;
    this.uniforms.uCamFar.value = this.camera.far;
    this.camera.getWorldPosition(this.uniforms.uCamPos.value);
    this.camera.getWorldDirection(this.uniforms.uCamFwd.value);

    // The distance the band falls back to: the orbit pivot along the view axis
    let orbitDist = this.uniforms.uCamPos.value.length();
    if (this.orbitAnchorWorld) {
      const d = this.tmpVec
        .subVectors(this.orbitAnchorWorld, this.uniforms.uCamPos.value)
        .dot(this.uniforms.uCamFwd.value);
      if (d > 1.2) orbitDist = d;
    }

    // Camera dolly along the view axis (for 1:1 zoom tracking) and camera speed as an angle per
    // second seen from the subject: a turn, plus a move measured against the subject distance.
    let camDeltaFwd = 0;
    let camSpeed = 0;
    if (this.hasPrevCamPos) {
      this.tmpVec.subVectors(this.uniforms.uCamPos.value, this.prevCamPos);
      camDeltaFwd = this.tmpVec.dot(this.uniforms.uCamFwd.value);
      const fwdDot = Math.max(-1, Math.min(1, this.uniforms.uCamFwd.value.dot(this.prevCamFwd)));
      camSpeed = (Math.acos(fwdDot) + this.tmpVec.length() / orbitDist) / dt;
    }
    this.prevCamPos.copy(this.uniforms.uCamPos.value);
    this.prevCamFwd.copy(this.uniforms.uCamFwd.value);
    this.hasPrevCamPos = true;

    // The blur eases off fast when the camera starts to move (~0.4 s) and returns in ~1 s at rest.
    const moving = Math.min(1.0, Math.max(0.0, (camSpeed - MOTION_REST) / (MOTION_FULL - MOTION_REST)));
    const targetMotion = this.snapFocus ? 0.0 : moving * moving * (3 - 2 * moving);
    const motionRate = targetMotion > this.motionSmooth ? 8.0 : 3.2;
    this.motionSmooth += (targetMotion - this.motionSmooth) * (1 - Math.exp(-dt * motionRate));
    this.uniforms.uCamMotion.value = this.motionSmooth;

    // Gentle low-angle focal cushion (preserves full 6-bladed hex bokeh while keeping eye-level subjects clean!)
    const camElev = Math.abs(this.uniforms.uCamFwd.value.y);
    const lowAngleFactor = 1.0 - Math.min(1.0, Math.max(0.0, (camElev - 0.10) / 0.30));
    this.uniforms.uFocusRange.value = this.lens.focusRange + lowAngleFactor * 0.08;
    this.uniforms.uAperture.value = this.lens.aperture - lowAngleFactor * 0.006;

    this.focus.uniforms.uOrbitFocusDist.value = orbitDist;
    this.focus.uniforms.tPrev.value = this.focusRead.texture;
    this.focus.uniforms.uCamDeltaFwd.value = camDeltaFwd;
    this.focus.uniforms.uDt.value = dt;
    this.focus.uniforms.uSnap.value = this.snapFocus || !this.focusPrimed ? 1.0 : 0.0;
    this.focusPrimed = true;
    this.quad.material = this.focus;
    renderer.setRenderTarget(this.focusWrite);
    this.quad.render(renderer);
    const swap = this.focusRead;
    this.focusRead = this.focusWrite;
    this.focusWrite = swap;
    this.uniforms.tFocus.value = this.focusRead.texture;

    const nearRad = Math.min(this.uniforms.uMaxCoc.value * this.uniforms.uDofStrength.value * NEAR_MAX, 0.016);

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
