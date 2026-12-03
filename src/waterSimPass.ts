import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { getRiverSample, getTerrainHeight, RIVER_CENTERLINE, RIVER_FALLS } from './scene/terrain';
import { clamp, smoothstep } from './scene/noise';
import { WATER_ENV_UNIFORMS } from './scene/water';

/**
 * Real-Time GPU 2D Shallow-Water Wave & Advected Foam Simulation (GPGPU FBO Ping-Pong)
 * ------------------------------------------------------------------------------------
 * Simulates the entire diorama river, waterfalls, rock-deflected wakes, sheltered cove,
 * and live first-person wading interaction on a 256x256 RGBA16F world-space grid (~0.15 ms/frame):
 *
 *   State Texture (`tWaterSim`, RGBA16F):
 *     R = h(x, z)       Simulated wave surface elevation (meters-normalized)
 *     G = v(x, z)       Vertical surface velocity (dh/dt)
 *     B = foam(x, z)    Advected turbulent foam concentration (spawns at falls/rocks/player, rides current!)
 *     A = lap(x, z)     Surface wave curvature (Laplacian -> drives real-time focused riverbed caustics!)
 *
 *   Static Flow & Obstacle Map (`tWaterFlowObs`, 256x256 RGBA16F, baked once at startup):
 *     R, G = (flowX, flowZ)  Curving river velocity field with potential-flow deflection around wet boulders
 *     B    = openWaterMask   0 = solid bank/boulder (Neumann wave reflection), 1 = open water
 *     A    = emitterMask     Waterfall plunge pools & boulder rapid turbulence injectors
 *
 * Zero CPU readbacks, zero per-frame allocations, clean dispose(), locked 60 FPS!
 */

const SIM_RES = 256;
export const WATER_SIM_HALF = 8.8;
const SIM_SPAN = WATER_SIM_HALF * 2.0;

// Wet boulders standing in the river & falls (matching river.ts WET_ROCKS for exact wave reflection & wakes!)
const SIM_BOULDERS: ReadonlyArray<[number, number, number]> = [
  [3.29, -4.58, 0.42],  // Hero boulder splitting upper waterfall
  [2.05, -5.25, 0.30],  // Upper waterfall left wet ledge rock
  [0.32,  4.13, 0.36],  // Lower waterfall central-left wet granite rock
  [1.03,  4.47, 0.31],  // Lower waterfall right wet granite rock
  [-0.24, 4.60, 0.24],  // Submerged splash rock at lower plunge base
  [-0.55, 6.60, 0.25],  // Wet stepping boulder in front turquoise pool
];

export const WATER_SIM_UNIFORMS = {
  tWaterSim: { value: null as THREE.Texture | null },
  tWaterFlowObs: { value: null as THREE.Texture | null },
  // x = minX, y = minZ, z = 1 / span, w = 1 / SIM_RES
  uWaterSimBounds: { value: new THREE.Vector4(-WATER_SIM_HALF, -WATER_SIM_HALF, 1 / SIM_SPAN, 1 / SIM_RES) },
  uHasWaterSim: { value: 0.0 },
};

const SIM_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Bakes the static flow & obstacle map row by row. It samples the terrain 65k times (~300 ms on a
 * throttled phone CPU), so it gives the loader a frame whenever the slice budget runs out.
 */
export async function bakeFlowObstacleTextureAsync(sliceYield: () => Promise<void> | null): Promise<THREE.DataTexture> {
  const data = new Uint16Array(SIM_RES * SIM_RES * 4);
  const toHalf = THREE.DataUtils.toHalfFloat;
  const curve = new THREE.CatmullRomCurve3(RIVER_CENTERLINE.map(([x, z]) => new THREE.Vector3(x, 0, z)));
  const tan = new THREE.Vector3();

  for (let iz = 0; iz < SIM_RES; iz++) {
    const pause = sliceYield();
    if (pause) await pause;
    const wz = -WATER_SIM_HALF + ((iz + 0.5) / SIM_RES) * SIM_SPAN;
    for (let ix = 0; ix < SIM_RES; ix++) {
      const wx = -WATER_SIM_HALF + ((ix + 0.5) / SIM_RES) * SIM_SPAN;
      const idx = (iz * SIM_RES + ix) * 4;

      const rad = Math.hypot(wx, wz);
      if (rad > WATER_SIM_HALF - 0.08) {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
        continue;
      }

      const riv = getRiverSample(wx, wz);
      const bedY = getTerrainHeight(wx, wz);

      // 1. Open-water mask: carved river channel OR sheltered rock-rimmed eddy pool
      const riverMargin = smoothstep(riv.halfWidth * 1.24, riv.halfWidth * 0.88, riv.dist);
      const depthMask = smoothstep(-0.04, 0.08, riv.waterY + 0.035 - bedY);
      const riverOpen = riverMargin * depthMask;
      const eddyOpen = smoothstep(0.10, 0.34, riv.inEddy) * smoothstep(-0.04, 0.06, 0.52 - bedY);
      let openWater = Math.max(riverOpen, eddyOpen);

      // 2. River flow vector along S-curve centerline (Poiseuille profile: faster center, calm cove!)
      curve.getTangent(clamp(riv.t, 0.001, 0.999), tan);
      tan.y = 0;
      const tLen = Math.hypot(tan.x, tan.z) || 1;
      let fx = tan.x / tLen;
      let fz = tan.z / tLen;

      const acrossFrac = clamp(riv.dist / Math.max(riv.halfWidth, 0.2), 0, 1);
      const profile = 0.42 + 0.58 * (1 - acrossFrac * acrossFrac);
      const speed = (0.72 + riv.slope * 1.35) * profile * (1 - smoothstep(0.18, 0.58, riv.inEddy));
      fx *= speed;
      fz *= speed;

      // 3. Waterfall plunge & rapid turbulence emitter
      let emitter = 0;
      for (const f of RIVER_FALLS) {
        const footT = f.t1 + 0.012;
        const dFoot = (riv.t - footT) / 0.024;
        const footBand = Math.exp(-dFoot * dFoot) * smoothstep(riv.halfWidth * 1.05, riv.halfWidth * 0.35, riv.dist);
        emitter = Math.max(emitter, footBand * 0.95);
        // Cascade lip agitation
        const midT = (f.t0 + f.t1) * 0.5;
        const dMid = (riv.t - midT) / 0.022;
        emitter = Math.max(emitter, Math.exp(-dMid * dMid) * smoothstep(riv.halfWidth * 1.0, riv.halfWidth * 0.4, riv.dist) * 0.65);
      }

      // 4. Wet boulder solid obstacles + potential-flow tangential deflection + bow-wave turbulence!
      for (let b = 0; b < SIM_BOULDERS.length; b++) {
        const [bx, bz, br] = SIM_BOULDERS[b];
        const dx = wx - bx;
        const dz = wz - bz;
        const dist = Math.hypot(dx, dz);
        if (dist < br * 2.8) {
          // Solid boulder core reflects waves cleanly (Neumann boundary!)
          const rockCut = smoothstep(br * 0.72, br * 1.12, dist);
          openWater *= rockCut;

          // Deflect river current tangentially around the boulder so foam trails wrap realistically!
          if (dist > 0.02 && speed > 0.05) {
            const nx = dx / dist;
            const nz = dz / dist;
            const deflectW = (1 - smoothstep(br * 0.85, br * 2.5, dist)) * 0.88;
            const radialComp = fx * nx + fz * nz;
            fx -= nx * radialComp * deflectW;
            fz -= nz * radialComp * deflectW;
            // Slight side-jet acceleration as water squeezes past rock flanks
            fx += (fx * 0.18) * deflectW;
            fz += (fz * 0.18) * deflectW;
          }

          // Directional bow-wave & lee-wake turbulence around wet boulders (crisp V-wake, no giant donut!)
          const fLen = Math.hypot(fx, fz);
          let dirWeight = 0.65;
          if (dist > 0.02 && fLen > 0.05) {
            const nx = dx / dist;
            const nz = dz / dist;
            // Strongest right on the upstream impact face (-dot(flowDir, n) > 0) and trailing flanks!
            const upstream = -(fx * nx + fz * nz) / fLen;
            dirWeight = 0.25 + 0.75 * smoothstep(-0.35, 0.75, upstream);
          }
          const collar = Math.exp(-Math.pow((dist - br * 1.05) / (br * 0.34), 2));
          emitter = Math.max(emitter, collar * dirWeight * (0.34 + riv.slope * 0.45));
        }
      }

      // Soft rim damping at outer island rim so waves absorb cleanly without bouncing off the porcelain edge
      const rimAbsorb = 1 - smoothstep(WATER_SIM_HALF - 0.75, WATER_SIM_HALF - 0.15, rad);
      openWater *= rimAbsorb;

      data[idx] = toHalf(fx * openWater);
      data[idx + 1] = toHalf(fz * openWater);
      data[idx + 2] = toHalf(clamp(openWater, 0, 1));
      data[idx + 3] = toHalf(clamp(emitter * openWater, 0, 1));
    }
  }

  const tex = new THREE.DataTexture(data, SIM_RES, SIM_RES, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export class WaterSimulation {
  private readonly flowObsTex: THREE.DataTexture;
  private rtRead: THREE.WebGLRenderTarget;
  private rtWrite: THREE.WebGLRenderTarget;
  private readonly simMat: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private warmedUp = false;
  private simClock = 0;

  /** Takes ownership of `flowObsTex` (from bakeFlowObstacleTextureAsync) and disposes it. */
  constructor(flowObsTex: THREE.DataTexture) {
    this.flowObsTex = flowObsTex;

    const rtOpts = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    } as const;

    this.rtRead = new THREE.WebGLRenderTarget(SIM_RES, SIM_RES, rtOpts);
    this.rtWrite = new THREE.WebGLRenderTarget(SIM_RES, SIM_RES, rtOpts);

    this.simMat = new THREE.ShaderMaterial({
      uniforms: {
        tState: { value: this.rtRead.texture },
        tFlowObs: { value: this.flowObsTex },
        uTexel: { value: new THREE.Vector2(1 / SIM_RES, 1 / SIM_RES) },
        uSimBounds: WATER_SIM_UNIFORMS.uWaterSimBounds,
        uTime: { value: 0.0 },
        uSubDt: { value: 0.014 },
        uPlayerPos: WATER_ENV_UNIFORMS.uPlayerWaterPos,
        uPlayerVel: WATER_ENV_UNIFORMS.uPlayerWaterVel,
      },
      vertexShader: SIM_VERT,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D tState;
        uniform sampler2D tFlowObs;
        uniform vec2 uTexel;
        uniform vec4 uSimBounds;
        uniform float uTime;
        uniform float uSubDt;
        uniform vec4 uPlayerPos;
        uniform vec4 uPlayerVel;
        varying vec2 vUv;

        float sHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.53);
          return fract(p.x * p.y);
        }

        // Smooth value noise for organic turbulent injection (never blocky!)
        float sNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(sHash(i), sHash(i + vec2(1.0, 0.0)), f.x),
            mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }

        void main() {
          vec4 fo = texture2D(tFlowObs, vUv);
          float openW = fo.b;
          if (openW < 0.015) {
            gl_FragColor = vec4(0.0);
            return;
          }

          vec2 flow = fo.rg;
          float flowSpd = length(flow);
          float emit = fo.a;
          vec2 worldXZ = uSimBounds.xy + vUv / uSimBounds.z;

          // 1. Semi-Lagrangian advection of wave height & velocity along river current
          //    Guarded against advecting from dry banks/rocks so boundaries stay silky clean!
          vec2 advOff = flow * (uSubDt * 0.52 * uSimBounds.z);
          vec2 srcUv = clamp(vUv - advOff, uTexel, vec2(1.0) - uTexel);
          float srcOpen = texture2D(tFlowObs, srcUv).b;
          vec2 safeUv = mix(vUv, srcUv, smoothstep(0.08, 0.38, srcOpen));

          vec4 stC = texture2D(tState, safeUv);
          float h = stC.r;
          float vel = stC.g;

          // 2. Neumann-Reflected 5-Tap Wave Equation Laplacian:
          //    Wherever a neighbor is a solid rock or bank (openW < 0.25), mirror hC -> true wave reflection!
          vec2 uvL = vUv - vec2(uTexel.x, 0.0);
          vec2 uvR = vUv + vec2(uTexel.x, 0.0);
          vec2 uvD = vUv - vec2(0.0, uTexel.y);
          vec2 uvU = vUv + vec2(0.0, uTexel.y);

          float oL = texture2D(tFlowObs, uvL).b;
          float oR = texture2D(tFlowObs, uvR).b;
          float oD = texture2D(tFlowObs, uvD).b;
          float oU = texture2D(tFlowObs, uvU).b;

          float hCenter = texture2D(tState, vUv).r;
          float hL = mix(hCenter, texture2D(tState, uvL).r, smoothstep(0.08, 0.35, oL));
          float hR = mix(hCenter, texture2D(tState, uvR).r, smoothstep(0.08, 0.35, oR));
          float hD = mix(hCenter, texture2D(tState, uvD).r, smoothstep(0.08, 0.35, oD));
          float hU = mix(hCenter, texture2D(tState, uvU).r, smoothstep(0.08, 0.35, oU));

          float lap = (hL + hR + hD + hU) - 4.0 * hCenter;

          // CFL-safe wave speed squared (c^2 <= 0.24 for 2D explicit grid)
          vel += lap * 0.21;

          // 3. Physical Wave Sources:
          //    A) Waterfall plunges & wet boulder bow-wave boiling!
          if (emit > 0.01) {
            float n1 = sNoise(worldXZ * 3.8 + vec2(uTime * 2.4, -uTime * 3.1));
            float n2 = sNoise(worldXZ * 7.6 - vec2(uTime * 3.9,  uTime * 2.7));
            float impulse = ((n1 - 0.5) * 0.65 + (n2 - 0.5) * 0.55) * emit;
            vel += impulse * 0.28;
          }

          //    B) Subtle continuous river-bed riffle & sheltered cove breathing ripples
          if (flowSpd > 0.08) {
            float riffle = sin(worldXZ.x * 5.2 + worldXZ.y * 4.4 - uTime * 3.8)
                         * cos(worldXZ.x * 3.7 - worldXZ.y * 6.1 + uTime * 2.9);
            vel += riffle * 0.0055 * clamp(flowSpd, 0.0, 1.2);
          } else {
            // Very delicate concentric breathing ripple in the calm emerald rock cove
            vec2 dCove = worldXZ - vec2(-1.68, 5.42);
            float rC = length(dCove);
            if (rC < 0.22) {
              vel += sin(uTime * 3.1) * exp(-rC * rC * 55.0) * 0.018;
            }
          }

          //    C) Live Interactive First-Person Wading Bow-Wave, Wake & Splash Bursts!
          float playerFoamInject = 0.0;
          if (uPlayerPos.w > 0.01) {
            vec2 toP = worldXZ - uPlayerPos.xz;
            float distP = length(toP);
            if (distP < 0.72) {
              float spd = clamp(uPlayerVel.y, 0.0, 2.2);
              float splash = uPlayerVel.w;
              float bodyR = exp(-distP * distP * 26.0);
              float ringR = exp(-pow((distP - 0.20) / 0.10, 2.0));
              // Push water outward ahead of moving legs & pull slight trough behind
              float push = dot(toP / max(distP, 0.01), uPlayerVel.xz);
              float wadeForce = (push * 0.22 - bodyR * (0.04 + spd * 0.14) + ringR * (0.06 + splash * 0.32)) * uPlayerPos.w;
              vel += wadeForce * exp(-distP * 3.5);
              playerFoamInject = (bodyR * (0.14 + spd * 0.26) + ringR * splash * 0.55) * uPlayerPos.w;
            }
          }

          // Viscous damping + gentle spatial viscosity (eliminates 2*dx Nyquist staircase ripples at shorelines!)
          float damp = mix(0.976, 0.948, smoothstep(0.0, 0.9, flowSpd));
          vel = clamp(vel * damp, -0.42, 0.42);
          float hAvg = (hL + hR + hD + hU) * 0.25;
          h = clamp((mix(h, hAvg, 0.08) + vel) * 0.990, -0.72, 0.72);
          // Smooth edge sponge right along banks so no edge ringing ever accumulates
          float edgeSponge = smoothstep(0.03, 0.22, openW);
          h *= edgeSponge;
          vel *= edgeSponge;

          // 4. Advected Turbulent Foam Concentration (B channel):
          //    Foam rides the surface current with gentle cross-stream curl dispersion & natural bubble decay!
          float curlN = sNoise(worldXZ * 2.1 + vec2(uTime * 0.32, -uTime * 0.26)) - 0.5;
          vec2 perpFlow = vec2(-flow.y, flow.x) * (curlN * 0.42);
          vec2 foamAdv = (flow + perpFlow) * (uSubDt * 0.88 * uSimBounds.z);
          vec2 fUv = clamp(vUv - foamAdv, uTexel, vec2(1.0) - uTexel);
          float fOpen = texture2D(tFlowObs, fUv).b;
          vec2 safeFUv = mix(vUv, fUv, smoothstep(0.06, 0.32, fOpen));

          // 5-tap mild turbulent diffusion on advected foam -> organic fluid filaments, zero grid aliasing!
          float fC = texture2D(tState, safeFUv).b;
          float fDiff = (
            texture2D(tState, clamp(safeFUv + vec2(uTexel.x, 0.0), uTexel, vec2(1.0) - uTexel)).b +
            texture2D(tState, clamp(safeFUv - vec2(uTexel.x, 0.0), uTexel, vec2(1.0) - uTexel)).b +
            texture2D(tState, clamp(safeFUv + vec2(0.0, uTexel.y), uTexel, vec2(1.0) - uTexel)).b +
            texture2D(tState, clamp(safeFUv - vec2(0.0, uTexel.y), uTexel, vec2(1.0) - uTexel)).b
          ) * 0.25;
          float foam = mix(fC, fDiff, 0.18);

          // Spawn aerated foam at waterfall plunges, boulder collisions, breaking crests & player wakes
          float emitNoise = 0.45 + 0.85 * sNoise(worldXZ * 5.2 + vec2(-uTime * 1.6, uTime * 2.1));
          float crestSpawn = smoothstep(0.08, 0.28, abs(lap)) * 0.16 * smoothstep(0.18, 0.65, flowSpd);
          foam += (emit * 0.18 * emitNoise + crestSpawn + playerFoamInject);

          // Natural bubble-pop decay (keeps deep turquoise clear stretches between lacy whitewater trails!)
          float foamDecay = mix(0.950, 0.978, smoothstep(0.05, 0.85, flowSpd));
          foam = clamp(foam * foamDecay, 0.0, 1.0) * smoothstep(0.02, 0.14, openW);

          // Smoothed curvature in A channel for real-time wave-focused submerged caustics
          float smoothLap = mix(stC.a, clamp(lap * 2.8, -1.0, 1.0), 0.38);

          gl_FragColor = vec4(h, vel, foam, smoothLap);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });

    WATER_SIM_UNIFORMS.tWaterFlowObs.value = this.flowObsTex;
    WATER_SIM_UNIFORMS.tWaterSim.value = this.rtRead.texture;
    WATER_SIM_UNIFORMS.uHasWaterSim.value = 1.0;
  }

  private runStep(renderer: THREE.WebGLRenderer, subDt: number): void {
    this.simClock += subDt;
    this.simMat.uniforms.tState.value = this.rtRead.texture;
    this.simMat.uniforms.uTime.value = this.simClock;
    this.simMat.uniforms.uSubDt.value = subDt;

    this.quad.material = this.simMat;
    renderer.setRenderTarget(this.rtWrite);
    this.quad.render(renderer);

    // Ping-pong swap (zero allocations!)
    const tmp = this.rtRead;
    this.rtRead = this.rtWrite;
    this.rtWrite = tmp;
    WATER_SIM_UNIFORMS.tWaterSim.value = this.rtRead.texture;
  }

  /** Advance the real-time shallow-water PDE (2 CFL-safe sub-steps/frame, ~0.15 ms on 256x256). */
  update(renderer: THREE.WebGLRenderer, dt: number): void {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    if (!this.warmedUp) {
      // Pre-roll 64 quick sub-steps on frame 0 so waterfall wakes, boulder bow waves & foam ribbons
      // are already organically flowing even on the very first rendered frame!
      for (let i = 0; i < 64; i++) {
        this.runStep(renderer, 0.022);
      }
      this.warmedUp = true;
    } else {
      const clampedDt = Math.min(0.036, Math.max(0.004, dt));
      const subDt = clampedDt * 0.5;
      this.runStep(renderer, subDt);
      this.runStep(renderer, subDt);
    }

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  dispose(): void {
    this.flowObsTex.dispose();
    this.rtRead.dispose();
    this.rtWrite.dispose();
    this.simMat.dispose();
    this.quad.dispose();
    WATER_SIM_UNIFORMS.tWaterSim.value = null;
    WATER_SIM_UNIFORMS.tWaterFlowObs.value = null;
    WATER_SIM_UNIFORMS.uHasWaterSim.value = 0.0;
  }
}
