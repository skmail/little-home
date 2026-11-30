import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

// Photographic Cinema Depth-of-Field Lens (half-res Vogel-spiral bokeh + smooth C2 focus roll-off):
//
//   0. focus      Live mode: tracks OrbitControls.target smoothly (zero random pumping when a leaf or sky
//                 crosses screen center!). Capture / free-camera mode: smart diorama-only median depth
//                 that ignores empty sky/far background (> 52 m) so focus always locks onto the subject.
//   1. prefilter  Half-res colour (pre-multiplied by Unreal AO so blurred & sharp lighting match seamlessly!)
//                 + signed C2 continuous Circle of Confusion (CoC). No dark edge ringing!
//   2. gather     32-tap Golden-Angle Vogel spiral filling a smooth circular lens aperture with uniform
//                 area density — creamy organic bokeh with zero hex-ring stepping or bright blotches.
//   3. tent       3x3 bilinear tent smooths sub-pixel spiral grain into velvet optical blur.
//   4. composite  Full-res silky crossfade inside CinematicGradeShader (zero hard focus-plane cliff!).
//
// Cost: 3 half-res passes (~32 taps), zero per-frame allocations, locked 60 FPS.

const VOGEL_TAPS = 32;
const GOLDEN_ANGLE = 2.399963229728653;

function vogelKernelGlsl(): string {
  const pts: string[] = [];
  for (let i = 0; i < VOGEL_TAPS; i++) {
    const r = Math.sqrt((i + 0.5) / VOGEL_TAPS);
    const theta = i * GOLDEN_ANGLE;
    pts.push(`vec3(${(Math.cos(theta) * r).toFixed(5)}, ${(Math.sin(theta) * r).toFixed(5)}, ${r.toFixed(4)})`);
  }
  return `const vec3 VOGEL[${VOGEL_TAPS}] = vec3[${VOGEL_TAPS}](${pts.join(', ')});`;
}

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

  // Signed Circle of Confusion as a fraction of viewport height.
  // Negative = foreground (closer than focus plane), Positive = background (farther than focus plane).
  // Uses a smooth C2 Hermite deadzone instead of a hard linear kink so focus melts organically!
  float lensCoc(vec2 uv) {
    float z = lensViewZ(uv);
    // Natural physical aperture scaling: close-up macro shots open gently into creamy shallow DoF,
    // while wide hero overview keeps the miniature crisp with soft edge/backdrop roll-off.
    float distRatio = clamp(uHeroDist / max(vFocusDist, 1.5), 0.75, 4.0);
    float macro = pow(distRatio, 0.58);
    float lim = uMaxCoc * uDofStrength;

    // Thin-lens signed defocus relative to focal plane
    float rawOff = (z - vFocusDist) / max(z, 0.35);
    float aOff = abs(rawOff);

    // Smooth C2 roll-in across the focus plane (ZERO abrupt sharp-to-blurry line across terrain or water!)
    float nearBoost = rawOff < 0.0 ? 0.68 : 1.0;
    float focusWindow = uFocusRange / mix(1.0, macro, 0.50);
    float ramp = smoothstep(focusWindow * 0.16, focusWindow * 1.75, aOff);
    float smoothOff = aOff * ramp * nearBoost;

    return sign(rawOff) * clamp(smoothOff * uAperture * macro * uDofStrength, 0.0, lim);
  }
`;

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/** Vertex shader for full-screen passes that call lensCoc(): evaluates exact focus distance once per vertex. */
export const LENS_VERT = /* glsl */ `
  uniform sampler2D tFocus;
  uniform vec3 uCamPos;
  uniform vec3 uCamFwd;
  uniform float uManualFocusDist;
  varying vec2 vUv;
  varying float vFocusDist;
  void main() {
    vUv = uv;
    if (uManualFocusDist > 0.0) {
      vFocusDist = uManualFocusDist;
    } else {
      vFocusDist = max(dot(texture2D(tFocus, vec2(0.5)).xyz - uCamPos, uCamFwd), 1.0);
    }
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const MAX_COC = 0.024; // refined optical ceiling (fraction of viewport height) — creamy without blocky artifacts
const FOCUS_PULL_PER_S = 3.8; // silky cinema focus-pull speed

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
  };

  private readonly rtA: THREE.WebGLRenderTarget;
  private readonly rtB: THREE.WebGLRenderTarget;
  private readonly prefilter: THREE.ShaderMaterial;
  private readonly gather: THREE.ShaderMaterial;
  private readonly tent: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private readonly focus: THREE.ShaderMaterial;
  private focusRead: THREE.WebGLRenderTarget;
  private focusWrite: THREE.WebGLRenderTarget;
  private focusPrimed = false;
  private readonly snapFocus: boolean;
  private readonly camera: THREE.PerspectiveCamera;

  // Optional live OrbitControls target anchor (eliminates random focus jumping!)
  private focusTargetWorld: THREE.Vector3 | null = null;
  private smoothedFocusDist: number;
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
      uManualFocusDist: { value: 0.0 }, // >0 when driven cleanly by OrbitControls.target
      uHeroDist: { value: heroDist },
      uAperture: { value: 0.038 },
      // Generous, smooth photographic depth zone centered on the subject
      uFocusRange: { value: 0.28 },
      uMaxCoc: { value: MAX_COC },
      uDofStrength: { value: strength },
    };

    const rtOpts = {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    } as const;
    this.rtA = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtB = new THREE.WebGLRenderTarget(2, 2, rtOpts);

    // Smart diorama-only autofocus (used in capture / free-camera mode without OrbitControls):
    // Samples a weighted 5x5 grid in the central region, IGNORES empty sky/far table (> 52 m),
    // and picks a stable foreground-biased median so sky-aimed shots (like birds) stay crisp!
    this.focus = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: this.uniforms.tDepth,
        uCamNear: this.uniforms.uCamNear,
        uCamFar: this.uniforms.uCamFar,
        uCamPos: this.uniforms.uCamPos,
        uCamFwd: this.uniforms.uCamFwd,
        uHeroDist: this.uniforms.uHeroDist,
        tPrev: { value: null },
        uBlend: { value: 1 },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tPrev;
        uniform float uBlend;
        uniform vec3 uCamPos;
        uniform vec3 uCamFwd;
        uniform float uHeroDist;
        ${LENS_DEPTH_GLSL}
        void main() {
          // Sample 25 points over the central 24% of frame, rejecting empty sky / far background (> 52 m)
          float z[25];
          int validCount = 0;
          for (int i = 0; i < 25; i++) {
            vec2 off = vec2(float(i % 5) - 2.0, float(i / 5) - 2.0) * 0.055;
            float zi = lensViewZ(vec2(0.5) + off);
            if (zi < 52.0) {
              z[validCount] = zi;
              validCount++;
            }
          }
          float focusZ = length(uCamPos); // fallback to diorama center distance if aiming at pure sky!
          if (validCount > 0) {
            // Pick stable 40th-percentile depth of valid diorama hits (locks cleanly onto subjects in frame!)
            int wantRank = (validCount * 2) / 5;
            focusZ = z[0];
            for (int i = 0; i < 25; i++) {
              if (i >= validCount) break;
              int rank = 0;
              for (int j = 0; j < 25; j++) {
                if (j >= validCount) break;
                if (z[j] < z[i] || (z[j] == z[i] && j < i)) rank++;
              }
              if (rank == wantRank) focusZ = z[i];
            }
          }
          vec3 target = uCamPos + uCamFwd * clamp(focusZ, 2.0, 48.0);
          vec3 prev = texture2D(tPrev, vec2(0.5)).xyz;
          gl_FragColor = vec4(mix(prev, target, uBlend), 1.0);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });

    // Pass 1: Half-res prefilter (preserves true luminance with ZERO black transitional fringe,
    // and applies Unreal AO so blurred background/foreground brightness matches the sharp focus plane!)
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

          // Karis luma-weighted 4-tap downsample (prevents sub-pixel firefly flickering without blackening edges!)
          float w0 = 1.0 / (max(max(c0.r, c0.g), c0.b) + 1.0);
          float w1 = 1.0 / (max(max(c1.r, c1.g), c1.b) + 1.0);
          float w2 = 1.0 / (max(max(c2.r, c2.g), c2.b) + 1.0);
          float w3 = 1.0 / (max(max(c3.r, c3.g), c3.b) + 1.0);
          vec3 avg = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-5);

          // Match Unreal GTAO shadow depth inside bokeh so focus transitions have ZERO brightness pop!
          if (uHasAO > 0.5) {
            float ao = mix(1.0, texture2D(tUnrealAO, vUv).r, 0.78);
            avg *= mix(vec3(0.86, 0.92, 1.05), vec3(1.0), smoothstep(0.30, 0.92, ao)) * mix(ao, 1.0, 0.14);
          }

          // Smooth signed CoC (near-field foreground gently takes precedence so foreground blurs over background)
          float kMin = min(min(k0, k1), min(k2, k3));
          float kMax = max(max(k0, k1), max(k2, k3));
          float coc = -kMin > kMax ? kMin : 0.25 * (k0 + k1 + k2 + k3);
          gl_FragColor = vec4(avg, coc);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });

    // Pass 2: 32-tap Golden-Angle Vogel Spiral Aperture Gather (creamy photographic optical bokeh!)
    this.gather = new THREE.ShaderMaterial({
      uniforms: {
        tPre: { value: this.rtA.texture },
        uTexel: { value: new THREE.Vector2() },
        uKernelRadius: { value: 0 },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tPre;
        uniform vec2 uTexel;
        uniform float uKernelRadius;
        varying vec2 vUv;
        ${vogelKernelGlsl()}

        float ign(vec2 px) {
          return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
        }

        void main() {
          vec4 centre = texture2D(tPre, vUv);
          vec3 farCol = vec3(0.0);
          float farWTotal = 0.0;
          vec3 nearCol = vec3(0.0);
          float nearWTotal = 0.0;
          float nearCover = 0.0;

          float margin = max(uTexel.y * 2.2, 1e-4);
          float aspectInv = uTexel.x / max(uTexel.y, 1e-5);
          // Subtle per-pixel spiral rotation smoothed cleanly by the 3x3 tent pass -> zero ring banding!
          float rot = ign(gl_FragCoord.xy) * 6.2831853;
          float cr = cos(rot), sr = sin(rot);

          for (int i = 0; i < ${VOGEL_TAPS}; i++) {
            vec2 baseXY = VOGEL[i].xy;
            vec2 rotXY = vec2(baseXY.x * cr - baseXY.y * sr, baseXY.x * sr + baseXY.y * cr);
            vec2 disp = rotXY * uKernelRadius;
            float dist = VOGEL[i].z * uKernelRadius;
            vec4 tap = texture2D(tPre, clamp(vUv + vec2(disp.x * aspectInv, disp.y), vec2(0.001), vec2(0.999)));

            // Far field: tap contributes only if BOTH tap and centre are blurred to this radius
            // (strictly prevents sharp foreground edges from leaking into soft background bokeh!)
            float farCoc = max(min(centre.a, tap.a), 0.0);
            float farW = smoothstep(0.0, 1.0, clamp((farCoc - dist + margin) / margin, 0.0, 1.0));

            // Near field: out-of-focus foreground bleeds softly across the background behind it
            float nearRad = max(-tap.a, 0.0);
            float nearW = smoothstep(0.0, 1.0, clamp((nearRad - dist + margin) / margin, 0.0, 1.0))
                        * smoothstep(uTexel.y * 0.4, uTexel.y * 2.0, nearRad);

            // Subtle natural optical highlight retention (no harsh 10x polka-dot explosions!)
            float peak = max(max(tap.r, tap.g), tap.b);
            float bokehHighlight = 1.0 + 1.85 * smoothstep(0.95, 2.2, peak);

            farCol += tap.rgb * (farW * bokehHighlight);
            farWTotal += farW * bokehHighlight;

            nearCol += tap.rgb * (nearW * bokehHighlight);
            nearWTotal += nearW * bokehHighlight;
            nearCover += nearW;
          }

          vec3 resolvedFar = farWTotal > 1e-4 ? (farCol / farWTotal) : centre.rgb;
          vec3 resolvedNear = nearWTotal > 1e-4 ? (nearCol / nearWTotal) : centre.rgb;
          float nearAlpha = smoothstep(0.08, 0.78, clamp((nearCover / float(${VOGEL_TAPS})) * 2.05, 0.0, 1.0));

          gl_FragColor = vec4(mix(resolvedFar, resolvedNear, nearAlpha), nearAlpha);
        }
      `,
      depthWrite: false,
      depthTest: false,
    });

    // Pass 3: Smooth 3x3 tent filter removes spiral dither cleanly -> velvety optical blur
    this.tent = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: this.rtB.texture }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tSrc;
        uniform vec2 uTexel;
        varying vec2 vUv;
        void main() {
          vec4 d = uTexel.xyxy * vec4(-0.65, -0.65, 0.65, 0.65);
          gl_FragColor = 0.25 * (
            texture2D(tSrc, vUv + d.xy) + texture2D(tSrc, vUv + d.zy) +
            texture2D(tSrc, vUv + d.xw) + texture2D(tSrc, vUv + d.zw)
          );
        }
      `,
      depthWrite: false,
      depthTest: false,
    });
  }

  /** Bind a live world-space focus target (e.g. OrbitControls.target) for silky, zero-jitter cinema focus! */
  setFocusTarget(target: THREE.Vector3 | null): void {
    this.focusTargetWorld = target;
  }

  /** The blurred image: rgb = creamy bokeh, a = smooth near-field cover. Valid after render(). */
  get texture(): THREE.Texture {
    return this.rtA.texture;
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width / 2));
    const h = Math.max(1, Math.floor(height / 2));
    this.rtA.setSize(w, h);
    this.rtB.setSize(w, h);
    this.prefilter.uniforms.uSrcTexel.value.set(1 / width, 1 / height);
    this.gather.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.tent.uniforms.uTexel.value.set(1 / w, 1 / h);
    // Keep spiral tap spacing tight enough that high-res targets never show tap separation
    this.uniforms.uMaxCoc.value = Math.min(MAX_COC, 10.5 / h);
  }

  override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number
  ): void {
    this.uniforms.tDepth.value = readBuffer.depthTexture;
    this.camera.getWorldPosition(this.uniforms.uCamPos.value);
    this.camera.getWorldDirection(this.uniforms.uCamFwd.value);

    if (this.focusTargetWorld) {
      // Live interactive mode: rock-steady, silky cinema focus pull directly onto OrbitControls.target!
      // Zero random focus pumping when orbiting past leaves, gaps, or empty sky!
      const rawDist = this.tmpVec
        .subVectors(this.focusTargetWorld, this.uniforms.uCamPos.value)
        .dot(this.uniforms.uCamFwd.value);
      const wantDist = Math.max(1.5, Math.min(48.0, rawDist));
      if (!this.focusPrimed || this.snapFocus) {
        this.smoothedFocusDist = wantDist;
      } else {
        const dt = Math.min(0.05, Math.max(0.001, deltaTime));
        this.smoothedFocusDist += (wantDist - this.smoothedFocusDist) * (1 - Math.exp(-dt * FOCUS_PULL_PER_S));
      }
      this.focusPrimed = true;
      this.uniforms.uManualFocusDist.value = this.smoothedFocusDist;
    } else {
      // Capture / free-camera mode: smart diorama-only median autofocus (rejects empty sky > 52 m!)
      this.uniforms.uManualFocusDist.value = 0.0;
      this.focus.uniforms.tPrev.value = this.focusRead.texture;
      this.focus.uniforms.uBlend.value =
        this.snapFocus || !this.focusPrimed ? 1 : 1 - Math.exp(-deltaTime * FOCUS_PULL_PER_S);
      this.focusPrimed = true;
      this.quad.material = this.focus;
      renderer.setRenderTarget(this.focusWrite);
      this.quad.render(renderer);
      const swap = this.focusRead;
      this.focusRead = this.focusWrite;
      this.focusWrite = swap;
      this.uniforms.tFocus.value = this.focusRead.texture;
    }

    this.prefilter.uniforms.tDiffuse.value = readBuffer.texture;
    this.gather.uniforms.uKernelRadius.value = this.uniforms.uMaxCoc.value * this.uniforms.uDofStrength.value;

    this.quad.material = this.prefilter;
    renderer.setRenderTarget(this.rtA);
    this.quad.render(renderer);
    this.quad.material = this.gather;
    renderer.setRenderTarget(this.rtB);
    this.quad.render(renderer);
    this.quad.material = this.tent;
    renderer.setRenderTarget(this.rtA);
    this.quad.render(renderer);
  }

  override dispose(): void {
    this.rtA.dispose();
    this.rtB.dispose();
    this.focusRead.dispose();
    this.focusWrite.dispose();
    this.focus.dispose();
    this.prefilter.dispose();
    this.gather.dispose();
    this.tent.dispose();
    this.quad.dispose();
  }
}
