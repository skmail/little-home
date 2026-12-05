precision highp float;
precision highp sampler2DShadow;

uniform sampler2D tDepth;
uniform sampler2D tDiffuse;
uniform sampler2DShadow tShadowMap;
uniform mat4 uShadowMatrix;
uniform vec3 uCamPos;
uniform vec3 uCamFwd;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uCamNear;
uniform float uCamFar;
uniform vec2 uTexelSize;
uniform float uTime;
uniform float uHasShadow;
in vec2 vUv;
out vec4 fragColor;

float linearViewZ(vec2 uv) {
  float ndc = texture(tDepth, clamp(uv, vec2(0.001), vec2(0.999))).x * 2.0 - 1.0;
  return 2.0 * uCamNear * uCamFar / (uCamFar + uCamNear - ndc * (uCamFar - uCamNear));
}

// Clean periodic 2x2 Bayer dither -> completely erased into silk by our 7x7 separable bilateral blur (zero shimmer!)
float bayer2x2(vec2 p) {
  vec2 c = mod(floor(p), 2.0);
  return (c.x * 2.0 + c.y * 3.0 - c.x * c.y * 2.0) * 0.25 + 0.125;
}

// Fast 2-octave animated 3D drifting fog-bank noise (0 texture fetches -> organic patchy mist ribbons!)
float fogWisp3D(vec3 p, float t) {
  vec3 q1 = p * 0.62 + vec3(t * 0.085, -t * 0.022, t * 0.060);
  float n1 = sin(q1.x + cos(q1.z * 1.18 + q1.y * 0.72)) * cos(q1.z * 0.94 - sin(q1.x * 1.08 - q1.y * 0.58));
  vec3 q2 = p * 1.38 - vec3(t * 0.115, t * 0.035, -t * 0.085);
  float n2 = sin(q2.x * 1.12 + q2.y * 0.88) * cos(q2.z * 1.04 - q2.y * 0.76);
  return clamp(0.5 + 0.36 * n1 + 0.22 * n2, 0.0, 1.0);
}

void main() {
  float z = linearViewZ(vUv);

  // 1. Quarter-res anti-aliased HDR log2-luminance for UE5 Local Exposure (B channel)
  vec2 ho = uTexelSize * 0.35;
  vec3 cAvg = 0.25 * (
    texture(tDiffuse, clamp(vUv + vec2(-ho.x, -ho.y), vec2(0.001), vec2(0.999))).rgb +
    texture(tDiffuse, clamp(vUv + vec2( ho.x, -ho.y), vec2(0.001), vec2(0.999))).rgb +
    texture(tDiffuse, clamp(vUv + vec2(-ho.x,  ho.y), vec2(0.001), vec2(0.999))).rgb +
    texture(tDiffuse, clamp(vUv + vec2( ho.x,  ho.y), vec2(0.001), vec2(0.999))).rgb
  );
  float luma = max(dot(max(cAvg, vec3(0.0)), vec3(0.2126, 0.7152, 0.0722)), 1e-4);
  float logL = clamp(log2(luma), -9.0, 5.0);

  // 2. True 3D Heterogeneous Volumetric Fog (A) + Shadow-Map God Rays (R)
  //    Distinct spatial density zones:
  //      - Dense billowing waterfall plunge spray (upper & lower cascades)
  //      - Medium-dense cool river-canyon ground mist
  //      - Patchy drifting morning mist banks in the shaded spruce pine hollow
  //      - Crisp clear alpine air around the elevated steam train & upper viaduct!
  float litScatter = 0.0;
  float fogOpacity = 0.0;
  if (uHasShadow > 0.5) {
    vec2 ndc = vUv * 2.0 - 1.0;
    vec3 viewRay = normalize(uCamFwd + uCamRight * (ndc.x * uTanHalfFov * uAspect) + uCamUp * (ndc.y * uTanHalfFov));
    float cosRay = max(dot(viewRay, uCamFwd), 1e-4);
    float sceneDist = z / cosRay;

    // Analytic ray-sphere intersection with diorama atmospheric volume (center (0, 2.2, 0), R = 9.2)
    // Skips ~40% empty studio backdrop pixels with 0 shadow fetches & focuses all 16 steps inside the valley!
    vec3 oc = uCamPos - vec3(0.0, 2.2, 0.0);
    float b = dot(oc, viewRay);
    float c = dot(oc, oc) - 9.2 * 9.2;
    float disc = b * b - c;
    if (disc > 0.0) {
      float sq = sqrt(disc);
      float tEntry = max(uCamNear + 0.08, -b - sq);
      float tExit = min(sceneDist, min(-b + sq, tEntry + 15.0));
      float marchSpan = tExit - tEntry;
      if (marchSpan > 0.08) {
        const int STEPS = 16;
        float stepLen = marchSpan / float(STEPS);
        float dither = bayer2x2(gl_FragCoord.xy);
        float opticalDepth = 0.0;
        float rayScatterAcc = 0.0;

        for (int i = 0; i < STEPS; i++) {
          float t = tEntry + (float(i) + dither) * stepLen;
          vec3 wp = uCamPos + viewRay * t;
          if (wp.y < 0.05 || wp.y > 6.8) continue;

          float rXZ = length(wp.xz);
          float islandMask = 1.0 - smoothstep(6.7, 8.55, rXZ);
          if (islandMask < 0.01) continue;

          // Real 3D hardware shadow-map visibility test (cuts live shafts & cools shaded fog pockets!)
          vec4 sc = uShadowMatrix * vec4(wp, 1.0);
          vec3 sc3 = sc.xyz / sc.w;
          float lit = 1.0;
          if (sc3.x > 0.002 && sc3.x < 0.998 && sc3.y > 0.002 && sc3.y < 0.998 && sc3.z > 0.0 && sc3.z <= 1.0) {
            lit = texture(tShadowMap, vec3(sc3.xy, sc3.z - 0.0018));
          }

          #include "glsl.volumetric.density"

          float curT = exp(-opticalDepth);
          opticalDepth += fogDens * stepLen;
          rayScatterAcc += lit * shaftDens * curT * stepLen;
        }

        // Strictly keep dense fog on diorama terrain/geometry (never smear milky clouds onto empty studio sky!)
        float geomMask = 1.0 - smoothstep(uCamFar * 0.72, uCamFar * 0.88, z);
        // Physically bounded Beer-Lambert fog opacity (A) & sunlit volumetric in-scattering (R)
        fogOpacity = clamp(1.0 - exp(-opticalDepth), 0.0, 0.46) * geomMask;
        litScatter = (1.0 - exp(-rayScatterAcc * 0.14)) * (0.25 + 0.75 * geomMask);
      }
    }
  }

  fragColor = vec4(litScatter, z / uCamFar, logL, fogOpacity);
}

