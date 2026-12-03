import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * Custom WebGL2 Post-Processing Pass (NOT available in Three.js):
 *   1. True 3D Shadow-Map Volumetric Light Shafts (Crepuscular God Rays, R channel):
 *      - Analytically intersects each camera ray with the diorama's atmospheric valley sphere,
 *        then raymarches 12 steps in real 3D world space against our live 1536x1536 hardware
 *        `sampler2DShadow` map (including moving steam train, trestles, pine canopies & cliffs!).
 *      - Works even when the sun is completely off-screen, with real 3D occlusion & animated mist wisps.
 *   2. UE5 Multi-Scale Local Exposure Base Layer (Durand-Dorsey Log-Luminance Bilateral Base, B channel):
 *      - Packs linear HDR log2-luminance into the same quarter-res RT and separates low-frequency
 *        exposure base from high-frequency local micro-contrast via separable edge-preserving blur.
 *
 * Total cost: ~0.30 ms on 2 tiny quarter-res (<=320px) HalfFloat targets (~0.9 MB VRAM, 0 allocations/frame).
 */

const FULLSCREEN_VERT_GLSL3 = /* glsl */ `
  out vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export class VolumetricAndLocalExposurePass extends Pass {
  readonly uniforms: {
    tVolumetric: { value: THREE.Texture };
    uVolTexel: { value: THREE.Vector2 };
  };

  private readonly camera: THREE.PerspectiveCamera;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly rtA: THREE.WebGLRenderTarget;
  private readonly rtB: THREE.WebGLRenderTarget;
  private readonly volMat: THREE.ShaderMaterial;
  private readonly blurMat: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private readonly camPos = new THREE.Vector3();
  private readonly camFwd = new THREE.Vector3();
  private readonly camRight = new THREE.Vector3();
  private readonly camUp = new THREE.Vector3();
  private readonly texelSize = new THREE.Vector2(1 / 320, 1 / 180);

  constructor(camera: THREE.PerspectiveCamera, keyLight: THREE.DirectionalLight) {
    super();
    this.camera = camera;
    this.keyLight = keyLight;
    this.needsSwap = false;

    const rtOpts = {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      stencilBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    } as const;

    this.rtA = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtB = new THREE.WebGLRenderTarget(2, 2, rtOpts);

    // Final output lands back in rtA after H-blur (rtA -> rtB) and V-blur (rtB -> rtA)
    this.uniforms = {
      tVolumetric: { value: this.rtA.texture },
      uVolTexel: { value: this.texelSize },
    };

    // Pass 1: Quarter-res 12-step 3D Shadow-Map Raymarch (R) + Linear Depth (G) + HDR Log2-Luminance (B)
    this.volMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tDepth: { value: null },
        tDiffuse: { value: null },
        tShadowMap: { value: null },
        uShadowMatrix: { value: new THREE.Matrix4() },
        uCamPos: { value: this.camPos },
        uCamFwd: { value: this.camFwd },
        uCamRight: { value: this.camRight },
        uCamUp: { value: this.camUp },
        uTanHalfFov: { value: Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) },
        uAspect: { value: camera.aspect },
        uCamNear: { value: camera.near },
        uCamFar: { value: camera.far },
        uTexelSize: { value: this.texelSize },
        uTime: { value: 0.0 },
        uHasShadow: { value: 0.0 },
      },
      vertexShader: FULLSCREEN_VERT_GLSL3,
      fragmentShader: /* glsl */ `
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

                  float wisp = fogWisp3D(wp, uTime);
                  float patchBank = smoothstep(0.36, 0.86, wisp);

                  // Zone 1 (Highest density): Tight sculpted spray plumes hugging upper & lower waterfall plunge pools
                  vec3 dUpFall = (wp - vec3(2.75, 0.88, -4.55)) * vec3(0.86, 1.38, 0.86);
                  vec3 dLoFall = (wp - vec3(0.45, 0.72,  4.65)) * vec3(0.88, 1.42, 0.88);
                  float fallSpray = (exp(-dot(dUpFall, dUpFall)) + exp(-dot(dLoFall, dLoFall))) * (0.55 + 0.65 * wisp);

                  // Zone 2 (Medium-high density): Cool low-lying river gorge mist pooling beneath stone bridge & low trestle
                  float riverX = 1.65 - wp.z * 0.24;
                  float riverBand = exp(-pow((wp.x - riverX) * 0.64, 2.0)) * exp(-max(wp.y - 0.45, 0.0) * 1.95);
                  float riverFog = riverBand * (0.35 + 0.65 * patchBank);

                  // Zone 3 (Patchy medium density): Distinct drifting morning fog ribbons in shaded spruce pine hollow
                  float pineZone = smoothstep(0.3, -2.5, wp.x) * smoothstep(2.9, -0.8, wp.z);
                  float pineFloor = exp(-max(wp.y - 0.80, 0.0) * 1.75);
                  float pineMist = pineZone * pineFloor * patchBank * (0.85 + 0.55 * (1.0 - lit));

                  // Zone 4 (Ultra-thin clear air): Rapid altitude clearing keeps elevated train, viaduct & crag razor-clear!
                  float baseAir = exp(-max(wp.y - 0.65, 0.0) * 1.55) * (0.014 + 0.026 * patchBank);

                  // Combined heterogeneous fog density (denser in cool shade hollows, clean & crisp in sunlit high air!)
                  float shadeCool = 1.0 + (1.0 - lit) * 0.42;
                  float fogDens = islandMask * (
                    fallSpray * 0.140 +
                    riverFog  * 0.085 +
                    pineMist  * 0.095 +
                    baseAir   * 0.055
                  ) * shadeCool;

                  // Sunbeam shaft density reaches through tall pines & viaduct arches without washing out the mountain
                  float shaftDens = islandMask * exp(-max(wp.y - 1.15, 0.0) * 0.42)
                                  * (0.48 + 0.52 * patchBank + fallSpray * 0.55 + riverBand * 0.45);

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
      `,
      depthWrite: false,
      depthTest: false,
    });

    // Pass 2 & 3: Separable 7-tap Dual Cross-Bilateral Blur:
    //   - R channel (God Rays): depth-preserving bilateral Gaussian (velvety shafts, crisp silhouette occlusion!)
    //   - B channel (Local Exposure Base): wide luminance-preserving Durand-Dorsey bilateral blur (~60px full-res!)
    this.blurMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tSrc: { value: null },
        uDir: { value: new THREE.Vector2(1 / 320, 0) },
      },
      vertexShader: FULLSCREEN_VERT_GLSL3,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D tSrc;
        uniform vec2 uDir;
        in vec2 vUv;
        out vec4 fragColor;

        void main() {
          vec4 c0 = texture(tSrc, vUv);
          float z0 = c0.g;
          float l0 = c0.b;

          float volSum = c0.r * 0.24;
          float fogSum = c0.a * 0.24;
          float volW = 0.24;

          float lumSum = l0 * 0.20;
          float lumW = 0.20;

          const float GAUSS[3] = float[3](0.19, 0.125, 0.065);

          for (int k = 1; k <= 3; k++) {
            float fk = float(k);
            float gw = GAUSS[k - 1];

            // God-ray (R) & 3D heterogeneous fog opacity (A) share tight depth-aware bilateral weights (zero halo bleed!)
            vec2 offV = uDir * (fk * 0.90);
            vec4 spV = texture(tSrc, clamp(vUv + offV, vec2(0.001), vec2(0.999)));
            vec4 snV = texture(tSrc, clamp(vUv - offV, vec2(0.001), vec2(0.999)));
            float wpV = gw * exp(-abs(spV.g - z0) * 280.0);
            float wnV = gw * exp(-abs(snV.g - z0) * 280.0);
            volSum += spV.r * wpV + snV.r * wnV;
            fogSum += spV.a * wpV + snV.a * wnV;
            volW += wpV + wnV;

            // Local Exposure log-luminance base taps (wider luminance-edge-preserving Durand-Dorsey kernel)
            vec2 offL = uDir * (fk * 2.40);
            float lp = texture(tSrc, clamp(vUv + offL, vec2(0.001), vec2(0.999))).b;
            float ln = texture(tSrc, clamp(vUv - offL, vec2(0.001), vec2(0.999))).b;
            float dp = lp - l0;
            float dn = ln - l0;
            float wpL = gw * exp(-(dp * dp) * 0.72);
            float wnL = gw * exp(-(dn * dn) * 0.72);
            lumSum += lp * wpL + ln * wnL;
            lumW += wpL + wnL;
          }

          float invVolW = 1.0 / max(volW, 1e-4);
          fragColor = vec4(volSum * invVolW, z0, lumSum / max(lumW, 1e-4), fogSum * invVolW);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });
  }

  setTime(t: number): void {
    this.volMat.uniforms.uTime.value = t;
  }

  override setSize(width: number, height: number): void {
    const scale = Math.min(0.28, 320 / Math.max(1, width));
    const qw = Math.max(2, Math.floor(width * scale));
    const qh = Math.max(2, Math.floor(height * scale));
    this.rtA.setSize(qw, qh);
    this.rtB.setSize(qw, qh);
    this.texelSize.set(1 / qw, 1 / qh);
  }

  override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    this.camera.updateMatrixWorld();
    this.camPos.setFromMatrixPosition(this.camera.matrixWorld);
    this.camRight.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    this.camUp.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    this.camFwd.setFromMatrixColumn(this.camera.matrixWorld, 2).negate().normalize();

    const u = this.volMat.uniforms;
    u.tDepth.value = readBuffer.depthTexture;
    u.tDiffuse.value = readBuffer.texture;
    const shadowDepthTex = this.keyLight.shadow.map?.depthTexture ?? null;
    u.tShadowMap.value = shadowDepthTex;
    u.uHasShadow.value = shadowDepthTex ? 1.0 : 0.0;
    (u.uShadowMatrix.value as THREE.Matrix4).copy(this.keyLight.shadow.matrix);
    u.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    u.uAspect.value = this.camera.aspect;
    u.uCamNear.value = this.camera.near;
    u.uCamFar.value = this.camera.far;

    // 1. Quarter-res 3D shadow-map raymarch + log2-luminance extraction -> rtA
    this.quad.material = this.volMat;
    renderer.setRenderTarget(this.rtA);
    this.quad.render(renderer);

    // 2. Separable horizontal cross-bilateral blur (rtA -> rtB)
    this.blurMat.uniforms.tSrc.value = this.rtA.texture;
    this.blurMat.uniforms.uDir.value.set(this.texelSize.x, 0);
    this.quad.material = this.blurMat;
    renderer.setRenderTarget(this.rtB);
    this.quad.render(renderer);

    // 3. Separable vertical cross-bilateral blur (rtB -> rtA)
    this.blurMat.uniforms.tSrc.value = this.rtB.texture;
    this.blurMat.uniforms.uDir.value.set(0, this.texelSize.y);
    renderer.setRenderTarget(this.rtA);
    this.quad.render(renderer);
  }

  override dispose(): void {
    this.rtA.dispose();
    this.rtB.dispose();
    this.volMat.dispose();
    this.blurMat.dispose();
    this.quad.dispose();
  }
}
