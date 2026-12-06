// Lens blur / depth-of-field constants and shared GLSL CoC & vertex shaders.
export const FAR_TAPS_MIN = 3;
export const FAR_TAPS_MAX = 12;
export const NEAR_TAPS_MIN = 3;
export const NEAR_TAPS_MAX = 8;
export const TAP_SPACING = 1.5;
// The blur buffers, as a share of the canvas, and their widest size. At 360 px, one blur texel
// was 6 screen pixels on a Retina canvas, and the composite shows the full blur from a radius of
// 6 pixels: a small blur was a 6x upscale and read as pixelated.
export const BLUR_SCALE = 0.5;
export const BLUR_MAX_WIDTH = 1024;
// A depth past this is sky, not a surface the lens can hold.
export const FOCUS_MAX = 46.0;
// The subject zone: most of the frame, this far from the centre on each axis (in uv), read on a
// ZONE_GRID x ZONE_GRID grid. The eye goes over the whole picture, not only its middle: with a
// small zone, the flowers in front and the forest behind the subject blurred while the viewer
// looked at them.
export const ZONE_HALF = 0.36;
export const ZONE_GRID = 7;
// Two neighbours in the sorted zone depths belong to two clusters when the farther one is this
// many times the nearer one. A continuous surface on the grid stays under it; a bush at the lens
// in front of a house is far over it.
export const CLUSTER_GAP = 1.5;
// The cost of a cluster that lies off the orbit pivot, per e-fold of distance, in zone cover.
// With 0.4, a bush at the lens, 4 times nearer than the pivot, is the subject only when it fills
// about three quarters of the zone; under that, the lens looks past it.
export const PIVOT_PULL = 0.4;
// Another cluster must win for this many seconds before the lens leaves its subject for it:
// a sheep that walks past the lens, or grass that waves in front of it, does not pull the focus.
export const SHIFT_DELAY = 0.7;
// While the camera moves, the viewer picks a new subject: the delays run this many times faster.
export const SHIFT_HURRY = 6.0;
// Dead zone, as in a camera autofocus: a band edge starts a pull only when its target is off
// by more than a threshold (as a ratio of distance), goes to the target of that moment, and the
// pull ends when both edges are within PULL_STOP of theirs. The threshold is small for a target
// outside the band (a part of the subject is not held). For one inside it (the band holds more
// than it must, which blurs nothing) it is large, and the target must also stay there for
// SHRINK_DELAY seconds. So over a subject that moves, the band grows to the full range of the
// motion and then rests. Measured at rest with a bush at the lens: wind and the water wheel move
// a target edge by 13% most of the time and by over 25% for a moment; with one small threshold
// the band never came to rest.
export const GROW_START = 0.04;
export const SHRINK_START = 0.25;
export const SHRINK_DELAY = 1.0;
export const PULL_STOP = 0.02;
// Outside the band the blur comes in over this share of the edge distance.
export const BAND_ROLL = 0.15;
// Depth of field, as on a lens focused at F with relative reach w: sharp from F/(1+w) to F/(1-w).
// The lens takes the reach the subject needs, between these limits. A flat subject gets the
// least; the most is what the lens can hold in the overview and in the closest view.
export const REACH_MIN = 0.08;
// In the overview the whole plate is the subject: the lens holds it from front to back.
export const REACH_MAX_WIDE = 0.6;
export const REACH_MAX_CLOSE = 0.5;
// The focal distance, as a share of the hero distance, at which a view counts as closest, and
// from which it counts as an overview.
export const CLOSE_FOCUS_RATIO = 0.05;
export const WIDE_FOCUS_RATIO = 0.95;
// The foreground blur radius, as a share of the background limit.
export const NEAR_MAX = 0.44;
// The blur keeps this share of its size while the camera moves.
export const MOTION_BLUR = 0.33;

export const LENS_DEPTH_GLSL = /* glsl */ `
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

export const VERT = /* glsl */ `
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

