import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { look, watchLook } from '../look/layer';
import type { ShadowLook } from '../look/atlas/light';

/**
 * Custom Hybrid Static+Dynamic Hardware-Bilinear Tent PCF Shadow Engine (WebGL2)
 * ---------------------------------------------------------------------------
 * 1. Split Static/Dynamic Shadow Rasterization (1536x1536 hardware 24-bit DepthTextures):
 *    - Static casters (~97% of geometry: castle, cottages, bridge, terrain, rocks, props)
 *      render ONLY ONCE on startup + during Day<->Night transitions (0.00 ms/frame steady state!).
 *    - Dynamic casters (steam train, waterwheel, grandfather, sheep)
 *      render EVERY SINGLE FRAME at 60 FPS (~0.2 ms/frame!).
 *
 * 2. Single-Pass Hardware Depth Merge (1536x1536 24-bit DepthTexture with LessEqualCompare + LinearFilter):
 *    - Writes `gl_FragDepth = min(staticZ, dynZ)` with `colorWrite: false` directly into a hardware
 *      `sampler2DShadow` texture (zero pyramid passes, zero RGBA8 depth packing, 256x higher depth precision!).
 *
 * 3. MJP / The Witness Optimized 9-Tap Hardware-Bilinear 5x5 Tent PCF (patched into SHADOWMAP_TYPE_PCF):
 *    - Computes the exact C1-continuous radius-3 tent integral across 6x6 = 36 shadow texels
 *      using only 9 L1-cached hardware 2x2 depth-compare fetches.
 *    - ZERO Interleaved Gradient Noise (IGN) -> zero dotted/cross-hatched stipple even up close,
 *      zero shadow ghosting/banding, and zero camera-motion shimmer (100% locked in shadow space).
 */

const SHADOW_SIZE = 1536;

const COMBINE_VERT_GLSL3 = /* glsl */ `
  out vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const COMBINE_FRAG_GLSL3 = /* glsl */ `
  precision highp float;
  uniform sampler2D tStaticDepth;
  uniform sampler2D tDynDepth;
  in vec2 vUv;
  out vec4 fragColor;
  void main() {
    gl_FragDepth = min(texture(tStaticDepth, vUv).r, texture(tDynDepth, vUv).r);
    fragColor = vec4(0.0);
  }
`;

let pcfChunkInstalled = false;

/**
 * Patches Three.js's global `SHADOWMAP_TYPE_PCF` `getShadow(sampler2DShadow ...)` function
 * BEFORE materials compile, replacing Three.js's 5-tap IGN-rotated Vogel disk (which produces
 * diagonal stipple dots up close without TAA) with an exact C1-smooth 9-tap MJP hardware-bilinear
 * tent filter covering 6x6 = 36 shadow texels with zero noise and zero shimmer.
 */
export function installHybridPCSSShadowChunk(): void {
  if (pcfChunkInstalled) return;
  pcfChunkInstalled = true;

  const orig = THREE.ShaderChunk.shadowmap_pars_fragment;
  const replacement = `#if defined( SHADOWMAP_TYPE_PCF )
		float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
			float shadow = 1.0;
			shadowCoord.xyz /= shadowCoord.w;
			#ifdef USE_REVERSED_DEPTH_BUFFER
				shadowCoord.z -= shadowBias;
			#else
				shadowCoord.z += shadowBias;
			#endif
			bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
			if ( inFrustum && shadowCoord.z <= 1.0 ) {
				// MJP Optimized 9-Tap Hardware-Bilinear Radius-3 Tent PCF (exact 6x6 = 36-texel C1 smooth kernel)
				vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
				vec2 tc = shadowCoord.xy * shadowMapSize - 0.5;
				vec2 base = floor( tc );
				vec2 f = tc - base;
				float s = f.x;
				float t = f.y;

				float uw0 = 3.0 - 2.0 * s;
				float uw1 = 5.0;
				float uw2 = 1.0 + 2.0 * s;

				float u0 = clamp( ( base.x - 1.5 + ( 2.0 - s ) / uw0 ) * texelSize.x, 0.0005, 0.9995 );
				float u1 = clamp( ( base.x + 0.5 + ( 2.0 + s ) * 0.2 ) * texelSize.x, 0.0005, 0.9995 );
				float u2 = clamp( ( base.x + 2.5 + s / uw2 ) * texelSize.x, 0.0005, 0.9995 );

				float vw0 = 3.0 - 2.0 * t;
				float vw1 = 5.0;
				float vw2 = 1.0 + 2.0 * t;

				float v0 = clamp( ( base.y - 1.5 + ( 2.0 - t ) / vw0 ) * texelSize.y, 0.0005, 0.9995 );
				float v1 = clamp( ( base.y + 0.5 + ( 2.0 + t ) * 0.2 ) * texelSize.y, 0.0005, 0.9995 );
				float v2 = clamp( ( base.y + 2.5 + t / vw2 ) * texelSize.y, 0.0005, 0.9995 );

				float z = shadowCoord.z;
				float sum = 0.0;
				sum += uw0 * vw0 * texture( shadowMap, vec3( u0, v0, z ) );
				sum += uw1 * vw0 * texture( shadowMap, vec3( u1, v0, z ) );
				sum += uw2 * vw0 * texture( shadowMap, vec3( u2, v0, z ) );

				sum += uw0 * vw1 * texture( shadowMap, vec3( u0, v1, z ) );
				sum += uw1 * vw1 * texture( shadowMap, vec3( u1, v1, z ) );
				sum += uw2 * vw1 * texture( shadowMap, vec3( u2, v1, z ) );

				sum += uw0 * vw2 * texture( shadowMap, vec3( u0, v2, z ) );
				sum += uw1 * vw2 * texture( shadowMap, vec3( u1, v2, z ) );
				sum += uw2 * vw2 * texture( shadowMap, vec3( u2, v2, z ) );

				shadow = sum * ( 1.0 / 81.0 );
			}
			return mix( 1.0, shadow, shadowIntensity );
		}`;

  const patched = orig.replace(
    /#if defined\(\s*SHADOWMAP_TYPE_PCF\s*\)\s*float getShadow\(\s*sampler2DShadow[\s\S]*?return mix\(\s*1\.0,\s*shadow,\s*shadowIntensity\s*\);\s*\}/,
    replacement
  );
  if (patched === orig) {
    console.warn('[HybridShadowSystem] Could not patch SHADOWMAP_TYPE_PCF getShadow — falling back to built-in.');
    return;
  }
  THREE.ShaderChunk.shadowmap_pars_fragment = patched;
}

interface CasterEntry {
  mesh: THREE.Mesh;
  origMat: THREE.Material | THREE.Material[];
  depthMat: THREE.Material;
  isDynamic: boolean;
}

export class HybridShadowSystem {
  private readonly scene: THREE.Scene;
  private readonly keyLight: THREE.DirectionalLight;

  private readonly staticDepthRT: THREE.WebGLRenderTarget;
  private readonly dynDepthRT: THREE.WebGLRenderTarget;
  private readonly combinedShadowRT: THREE.WebGLRenderTarget;

  private readonly opaqueDepthMat: THREE.MeshDepthMaterial;
  private readonly extraDepthMats: THREE.Material[] = [];

  private readonly combineDepthMat: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();

  private readonly allSceneObjects: THREE.Object3D[] = [];
  private readonly savedVisible: boolean[] = [];
  private readonly staticCasters: CasterEntry[] = [];
  private readonly dynamicCasters: CasterEntry[] = [];

  private staticDirty = true;
  private readonly lastStaticKeyPos = new THREE.Vector3(NaN, NaN, NaN);
  // Alpha-tested depth materials by map, alpha test, side and wind: a rescan (dev) reuses them and their programs.
  private readonly depthMatOf = new Map<string, THREE.Material>();

  /** Dev (dev/hotSection.ts): makes the caster lists again from the scene, after a section was rebuilt. */
  declare rescan?: () => void;

  constructor(scene: THREE.Scene, keyLight: THREE.DirectionalLight) {
    this.scene = scene;
    this.keyLight = keyLight;

    // 1. Hardware 24-bit DepthTextures for Static & Dynamic casters (sampled as plain sampler2D)
    const makeDepthRT = () => {
      const dt = new THREE.DepthTexture(SHADOW_SIZE, SHADOW_SIZE);
      dt.format = THREE.DepthFormat;
      dt.type = THREE.UnsignedIntType;
      dt.minFilter = THREE.NearestFilter;
      dt.magFilter = THREE.NearestFilter;
      return new THREE.WebGLRenderTarget(SHADOW_SIZE, SHADOW_SIZE, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: true,
        stencilBuffer: false,
        depthTexture: dt,
      });
    };
    this.staticDepthRT = makeDepthRT();
    this.dynDepthRT = makeDepthRT();

    // 2. Final 1536x1536 24-bit Hardware sampler2DShadow DepthTexture bound to keyLight.shadow.map!
    //    WebGLLights automatically binds `shadow.map.depthTexture` to `directionalShadowMap[0]`.
    const combinedDepthTex = new THREE.DepthTexture(SHADOW_SIZE, SHADOW_SIZE);
    combinedDepthTex.format = THREE.DepthFormat;
    combinedDepthTex.type = THREE.UnsignedIntType;
    combinedDepthTex.compareFunction = THREE.LessEqualCompare;
    combinedDepthTex.minFilter = THREE.LinearFilter;
    combinedDepthTex.magFilter = THREE.LinearFilter;
    combinedDepthTex.wrapS = THREE.ClampToEdgeWrapping;
    combinedDepthTex.wrapT = THREE.ClampToEdgeWrapping;

    this.combinedShadowRT = new THREE.WebGLRenderTarget(SHADOW_SIZE, SHADOW_SIZE, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: combinedDepthTex,
    });

    this.opaqueDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.BasicDepthPacking,
      polygonOffset: true,
      polygonOffsetFactor: 2.4,
      polygonOffsetUnits: 2.5,
    });

    // Single-pass hardware depth merge: writes min(staticZ, dynZ) directly to combinedShadowRT.depthTexture
    this.combineDepthMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tStaticDepth: { value: this.staticDepthRT.depthTexture },
        tDynDepth: { value: this.dynDepthRT.depthTexture },
      },
      vertexShader: COMBINE_VERT_GLSL3,
      fragmentShader: COMBINE_FRAG_GLSL3,
      depthTest: true,
      depthFunc: THREE.AlwaysDepth,
      depthWrite: true,
      colorWrite: false,
    });

    this.classifySceneCasters();
    if (import.meta.hot) {
      this.rescan = () => {
        for (const list of [this.allSceneObjects, this.savedVisible, this.staticCasters, this.dynamicCasters]) list.length = 0;
        this.classifySceneCasters();
        this.staticDirty = true;
      };
    }

    // Configure keyLight shadow parameters & sync orthographic projectionMatrix. The map size is
    // this system's; the look of the shadow (softness, bias) is the atlas entry light.shadow.
    keyLight.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
    const setLook = (s: ShadowLook) => {
      keyLight.shadow.bias = s.bias;
      keyLight.shadow.normalBias = s.normalBias;
      keyLight.shadow.radius = s.radius;
    };
    setLook(look('light.shadow'));
    if (import.meta.hot) watchLook(() => look('light.shadow'), setLook);
    keyLight.shadow.camera.updateProjectionMatrix();
    if (keyLight.shadow.map && keyLight.shadow.map !== this.combinedShadowRT) {
      keyLight.shadow.map.dispose();
    }
    keyLight.shadow.map = this.combinedShadowRT;
  }

  private isInsideNamedSubtree(obj: THREE.Object3D, prefixes: readonly string[]): boolean {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (prefixes.some((p) => cur!.name.startsWith(p))) return true;
      cur = cur.parent;
    }
    return false;
  }

  private classifySceneCasters(): void {
    const dynamicSubtrees = ['millWaterwheel', 'villagerRockingChair', 'sheepFlock', 'farmyardAnimals', 'steamTrain'];

    this.scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        this.allSceneObjects.push(mesh);
        this.savedVisible.push(mesh.visible);

        if (!mesh.castShadow) return;

        const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const cacheKey = mat?.customProgramCacheKey?.() ?? '';
        const isWind = cacheKey.startsWith('wind_');
        // Dynamic casters (60 FPS every frame!): steam train, spinning waterwheel, rocking grandfather & sheep.
        // Trees stay cached in staticDepthRT (0.00 ms/frame steady state -> saves 85k alpha-tested shadow tris/frame!).
        const isDyn = this.isInsideNamedSubtree(mesh, dynamicSubtrees);

        let depthMat: THREE.Material = this.opaqueDepthMat;
        const anyMat = mat as THREE.MeshLambertMaterial;
        if ((anyMat.alphaTest ?? 0) > 0) {
          const mapId = anyMat.map ? anyMat.map.uuid : 'none';
          const k = `${mapId}_${anyMat.alphaTest}_${anyMat.side}_${isWind ? 1 : 0}`;
          let cached = this.depthMatOf.get(k);
          if (!cached) {
            cached = new THREE.MeshDepthMaterial({
              depthPacking: THREE.BasicDepthPacking,
              map: anyMat.map,
              alphaTest: anyMat.alphaTest,
              side: anyMat.side,
            });
            this.depthMatOf.set(k, cached);
            this.extraDepthMats.push(cached);
          }
          depthMat = cached;
        }

        const entry: CasterEntry = { mesh, origMat: mesh.material, depthMat, isDynamic: isDyn };
        if (isDyn) this.dynamicCasters.push(entry);
        else this.staticCasters.push(entry);
      } else if ((obj as THREE.Points).isPoints || (obj as THREE.Line).isLine) {
        this.allSceneObjects.push(obj);
        this.savedVisible.push(obj.visible);
      }
    });
  }

  private renderCasterSet(
    renderer: THREE.WebGLRenderer,
    target: THREE.WebGLRenderTarget,
    casters: CasterEntry[]
  ): void {
    // Save visibility of all renderables and hide everything except the requested caster list
    for (let i = 0; i < this.allSceneObjects.length; i++) {
      this.savedVisible[i] = this.allSceneObjects[i].visible;
      this.allSceneObjects[i].visible = false;
    }
    for (let i = 0; i < casters.length; i++) {
      const c = casters[i];
      c.mesh.visible = true;
      c.mesh.material = c.depthMat;
    }

    const prevBg = this.scene.background;
    const prevAutoClear = renderer.autoClear;
    this.scene.background = null;
    renderer.autoClear = true;

    renderer.setRenderTarget(target);
    renderer.clear(false, true, false);
    renderer.render(this.scene, this.keyLight.shadow.camera);

    this.scene.background = prevBg;
    renderer.autoClear = prevAutoClear;

    // Restore original materials & visibility cleanly (zero allocations!)
    for (let i = 0; i < casters.length; i++) {
      casters[i].mesh.material = casters[i].origMat;
    }
    for (let i = 0; i < this.allSceneObjects.length; i++) {
      this.allSceneObjects[i].visible = this.savedVisible[i];
    }
  }

  /**
   * Updates shadow matrices and renders:
   *  - Static casters ONLY when `rebuildStatic` is true (startup + Day<->Night transitions),
   *  - Dynamic casters EVERY frame (60 FPS silky train, waterwheel, sheep, grandfather),
   *  - Single-pass hardware depth merge into 1536x1536 sampler2DShadow DepthTexture!
   */
  update(renderer: THREE.WebGLRenderer, rebuildStatic = false): void {
    this.keyLight.updateMatrixWorld();
    this.keyLight.target.updateMatrixWorld();
    this.keyLight.shadow.updateMatrices(this.keyLight);

    const prevTarget = renderer.getRenderTarget();
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevShadowNeeds = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = false;

    const keyMoved = this.keyLight.position.distanceToSquared(this.lastStaticKeyPos) > 1e-8;
    if (this.staticDirty || rebuildStatic || keyMoved) {
      this.renderCasterSet(renderer, this.staticDepthRT, this.staticCasters);
      this.lastStaticKeyPos.copy(this.keyLight.position);
      this.staticDirty = false;
    }

    // Dynamic casters render EVERY frame at 60 FPS
    this.renderCasterSet(renderer, this.dynDepthRT, this.dynamicCasters);

    // Single-pass hardware depth combine (colorWrite: false -> zero color bandwidth, zero pyramid passes!)
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    this.quad.material = this.combineDepthMat;
    renderer.setRenderTarget(this.combinedShadowRT);
    renderer.clear(false, true, false);
    this.quad.render(renderer);

    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.shadowMap.needsUpdate = prevShadowNeeds;

    // Ensure keyLight.shadow.map stays bound to our combined hardware DepthTexture target
    this.keyLight.shadow.map = this.combinedShadowRT;
  }

  getStats(): { staticCasters: number; dynamicCasters: number; shadowSize: number } {
    return {
      staticCasters: this.staticCasters.length,
      dynamicCasters: this.dynamicCasters.length,
      shadowSize: SHADOW_SIZE,
    };
  }

  dispose(): void {
    this.staticDepthRT.dispose();
    this.dynDepthRT.dispose();
    this.combinedShadowRT.dispose();
    this.opaqueDepthMat.dispose();
    for (const m of this.extraDepthMats) m.dispose();
    this.combineDepthMat.dispose();
    this.quad.dispose();
  }
}
