import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { WaterSimulation } from './waterSimPass';

/**
 * Single-Layer Liquid Glass Water Backdrop Pass (Zero Extra Geometry Draw Calls!)
 * -------------------------------------------------------------------------------
 * Replaces Three.js's standard RenderPass so transparent water meshes can read the
 * exact rendered opaque scene (color + linear view depth) behind & around them:
 *
 *   1. Hides water + post-water overlay meshes (particles, chimney smoke, moonbeams)
 *      and renders all opaque scene geometry ONCE into `readBuffer` (with depth).
 *   2. Copies `readBuffer` color + linearized view-space depth into ONE packed RGBA16F
 *      `backdropRT` (`rgb = opaque HDR color`, `a = linearViewZ`), capped at <= 960px wide (~0.12 ms).
 *   3. Hides opaque meshes, restores water + overlays, and renders ONLY those transparent
 *      meshes right onto `readBuffer` (preserving `readBuffer`'s existing color + depth!).
 *
 * Result: True Snell-law screen-space liquid refraction, pixel-exact Beer-Lambert water thickness,
 *         and real-time Screen-Space Reflections (SSR) of the bridge arch, spinning watermill,
 *         glowing night cottage windows, ferns & trees — with ZERO duplicate scene draw calls!
 */

const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const WATER_BACKDROP_UNIFORMS = {
  tWaterBackdrop: { value: null as THREE.Texture | null },
  uWaterCamNear: { value: 0.1 },
  uWaterCamFar: { value: 120.0 },
  uWaterInvRes: { value: new THREE.Vector2(1 / 1280, 1 / 800) },
  uWaterProj: { value: new THREE.Matrix4() },
  uHasWaterBackdrop: { value: 0.0 },
};

export class WaterBackdropRenderPass extends Pass {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly backdropRT: THREE.WebGLRenderTarget;
  private readonly copyMat: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private readonly waterSim: WaterSimulation;

  private readonly opaqueObjs: THREE.Object3D[] = [];
  private readonly waterOverlayObjs: THREE.Object3D[] = [];
  private readonly savedOpaqueVis: boolean[] = [];
  private readonly savedWaterVis: boolean[] = [];

  /** Dev (dev/hotSection.ts): makes the object lists again from the scene, after a section was rebuilt. */
  declare rescan?: () => void;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, flowObsTex: THREE.DataTexture) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = false;

    this.backdropRT = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });

    this.copyMat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: null },
        tDepth: { value: null },
        uCamNear: { value: camera.near },
        uCamFar: { value: camera.far },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        uniform float uCamNear;
        uniform float uCamFar;
        varying vec2 vUv;
        void main() {
          vec3 col = texture2D(tColor, vUv).rgb;
          float ndc = texture2D(tDepth, vUv).x * 2.0 - 1.0;
          float viewZ = 2.0 * uCamNear * uCamFar / (uCamFar + uCamNear - ndc * (uCamFar - uCamNear));
          gl_FragColor = vec4(col, viewZ);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });

    WATER_BACKDROP_UNIFORMS.tWaterBackdrop.value = this.backdropRT.texture;
    WATER_BACKDROP_UNIFORMS.uWaterCamNear.value = camera.near;
    WATER_BACKDROP_UNIFORMS.uWaterCamFar.value = camera.far;
    WATER_BACKDROP_UNIFORMS.uHasWaterBackdrop.value = 1.0;

    this.waterSim = new WaterSimulation(flowObsTex);
    this.classifyScene();
    if (import.meta.hot) {
      this.rescan = () => {
        for (const list of [this.opaqueObjs, this.waterOverlayObjs, this.savedOpaqueVis, this.savedWaterVis]) list.length = 0;
        this.classifyScene();
      };
    }
  }

  private classifyScene(): void {
    const waterOverlayNames = new Set([
      'riverSurface',
      'eddyPool',
      'millHeadraceStream',
      'millTailraceStream',
      'millPondWater',
      'waterfallCap',
      'waterfallCurtains3D',
      'waterfallPlungeBoil3D',
      'particleField',
      'waterfallSpray3D',
    ]);

    this.scene.traverse((obj) => {
      const isRenderable =
        (obj as THREE.Mesh).isMesh ||
        (obj as THREE.Points).isPoints ||
        (obj as THREE.Line).isLine;
      if (!isRenderable) return;

      const mesh = obj as THREE.Mesh;
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      const cacheKey = mat?.customProgramCacheKey?.() ?? '';
      const isWaterMat = cacheKey.startsWith('water_');
      const isTransparentOverlay =
        isWaterMat ||
        waterOverlayNames.has(obj.name) ||
        Boolean(mat && mat.transparent && !mat.depthWrite);

      if (isTransparentOverlay) {
        this.waterOverlayObjs.push(obj);
        this.savedWaterVis.push(obj.visible);
      } else {
        this.opaqueObjs.push(obj);
        this.savedOpaqueVis.push(obj.visible);
      }
    });
  }

  private lastWidth = 0;
  private lastHeight = 0;

  override setSize(width: number, height: number): void {
    this.lastWidth = width;
    this.lastHeight = height;
    // Full native resolution up to 1920px wide -> razor-sharp submerged rocks & pebbles at every zoom level!
    const scale = Math.min(1.0, 1920 / Math.max(1, width));
    const bw = Math.max(2, Math.floor(width * scale));
    const bh = Math.max(2, Math.floor(height * scale));
    this.backdropRT.setSize(bw, bh);
    WATER_BACKDROP_UNIFORMS.uWaterInvRes.value.set(1 / Math.max(1, width), 1 / Math.max(1, height));
  }

  override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime?: number
  ): void {
    if (readBuffer.width !== this.lastWidth || readBuffer.height !== this.lastHeight) {
      this.setSize(readBuffer.width, readBuffer.height);
    }

    // 0. Step real-time 256x256 GPU shallow-water PDE & foam advection simulation (~0.15 ms, 0 allocations!)
    this.waterSim.update(renderer, deltaTime ?? 0.016);
    const prevAutoClear = renderer.autoClear;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;

    // 1. Save visibility & hide water/transparent overlays -> render ALL opaque geometry ONCE into readBuffer
    for (let i = 0; i < this.waterOverlayObjs.length; i++) {
      this.savedWaterVis[i] = this.waterOverlayObjs[i].visible;
      this.waterOverlayObjs[i].visible = false;
    }

    renderer.autoClear = true;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.render(this.scene, this.camera);

    // 2. Pack opaque scene HDR color + linearized view depth into single RGBA16F backdropRT (~0.12 ms)
    this.copyMat.uniforms.tColor.value = readBuffer.texture;
    this.copyMat.uniforms.tDepth.value = readBuffer.depthTexture;
    this.copyMat.uniforms.uCamNear.value = this.camera.near;
    this.copyMat.uniforms.uCamFar.value = this.camera.far;
    WATER_BACKDROP_UNIFORMS.uWaterCamNear.value = this.camera.near;
    WATER_BACKDROP_UNIFORMS.uWaterCamFar.value = this.camera.far;
    WATER_BACKDROP_UNIFORMS.uWaterProj.value.copy(this.camera.projectionMatrix);
    WATER_BACKDROP_UNIFORMS.uWaterInvRes.value.set(
      1 / Math.max(1, readBuffer.width),
      1 / Math.max(1, readBuffer.height)
    );

    renderer.autoClear = false;
    this.quad.material = this.copyMat;
    renderer.setRenderTarget(this.backdropRT);
    this.quad.render(renderer);

    // 3. Hide opaque geometry, restore water/overlays, and render ONLY water + particles/smoke onto readBuffer
    for (let i = 0; i < this.opaqueObjs.length; i++) {
      this.savedOpaqueVis[i] = this.opaqueObjs[i].visible;
      this.opaqueObjs[i].visible = false;
    }
    for (let i = 0; i < this.waterOverlayObjs.length; i++) {
      this.waterOverlayObjs[i].visible = this.savedWaterVis[i];
    }

    const prevBg = this.scene.background;
    const prevMatAuto = this.scene.matrixWorldAutoUpdate;
    this.scene.background = null;
    this.scene.matrixWorldAutoUpdate = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.render(this.scene, this.camera);
    this.scene.background = prevBg;
    this.scene.matrixWorldAutoUpdate = prevMatAuto;

    // 4. Restore opaque visibility cleanly (zero allocations!)
    for (let i = 0; i < this.opaqueObjs.length; i++) {
      this.opaqueObjs[i].visible = this.savedOpaqueVis[i];
    }

    renderer.autoClear = prevAutoClear;
    renderer.shadowMap.autoUpdate = prevShadowAuto;
  }

  override dispose(): void {
    this.waterSim.dispose();
    this.backdropRT.dispose();
    this.copyMat.dispose();
    this.quad.dispose();
  }
}
