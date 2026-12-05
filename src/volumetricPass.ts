import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { glsl, look, watchLook } from './look/layer';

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

    // Pass 1: Quarter-res 12-step 3D Shadow-Map Raymarch (R) + Linear Depth (G) + HDR Log2-Luminance (B).
    // The shader is the atlas entry post.volumetric (src/look/glsl/volumetric/); an effect's uniforms
    // get new wrappers, so the pass never writes into the effect.
    const vol = look('post.volumetric');
    this.volMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        ...Object.fromEntries(Object.entries(vol.uniforms).map(([k, u]) => [k, { value: u.value }])),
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
      fragmentShader: glsl(vol.fragmentShader),
      depthWrite: false,
      depthTest: false,
    });
    if (import.meta.hot) {
      // Hot swap: new uniform values go on the live uniforms; new text recompiles this one program.
      const volMat = this.volMat;
      watchLook(
        () => {
          const v = look('post.volumetric');
          return { uniforms: v.uniforms, fragmentShader: glsl(v.fragmentShader) };
        },
        ({ uniforms, fragmentShader }) => {
          for (const [name, u] of Object.entries(uniforms)) volMat.uniforms[name] = { value: u.value };
          if (fragmentShader !== volMat.fragmentShader) {
            volMat.dispose();
            volMat.fragmentShader = fragmentShader;
            volMat.needsUpdate = true;
          }
        }
      );
    }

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
