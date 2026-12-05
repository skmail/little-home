import * as THREE from 'three';
import { getIslandRadiusAtAngle, getRiverSample, getTerrainHeight, RIVER_CENTERLINE, RIVER_FALLS } from './terrain';
import { plateTopHeightAt } from './plateAndTable';
import { clamp, distanceToPolyline, fbm2D, mulberry32, smoothstep } from './noise';
import { createFracturedRockGeo } from './triplanarPBR';
import { triplanarMaterial } from '../look/material';
import type { ProceduralTextureSet } from './textures';
import { HEADRACE, HEADRACE_HALF_WIDTH, LAYOUT } from './layout';
import { WATER_ENV_UNIFORMS, glslNumber, glslRgb, watchFragment, type WaterMaterial } from './water';
import { look } from '../look/layer';
import type { WaterBoilLook, WaterCurtainLook, WaterCutawayLook, WaterSprayLook } from '../look/atlas/water';
import type { ParticleField } from './particles';
import { splitTwoPassTransparent } from './transparentTwoPass';
import { hotSection, recordSplashes, sliced, type SplashSink } from '../dev/hotSection';

export interface RiverSystem {
  update: (time: number) => void;
}

// Boulders that stand in the falls: [x, y, z, scaleX, scaleY, scaleZ]. The water reads these for foam wakes.
// The fall boulders stand on the lip line (the middle of each RIVER_FALLS window), so the water pours past them.
const WET_ROCKS: ReadonlyArray<[number, number, number, number, number, number]> = [
  [3.29, 0.94, -4.58, 1.34, 1.38, 1.14], // Hero boulder splitting upper waterfall (deeply rooted into plunge bed!)
  [2.05, 0.92, -5.25, 0.95, 0.95, 0.92], // Upper waterfall left wet ledge rock
  [0.32, 0.54, 4.13, 1.12, 1.32, 1.04],  // Lower waterfall CENTRAL-LEFT wet granite rock (rooted firmly into lower bed!)
  [1.03, 0.60, 4.54, 0.98, 1.28, 0.94],  // Lower waterfall RIGHT wet granite rock (stands cleanly splitting the right chutes!)
  [-0.24, 0.50, 4.6, 0.70, 0.62, 0.72],  // Submerged splash rock at lower plunge base
  [-0.55, 0.40, 6.6, 0.66, 0.50, 0.70],  // Wet stepping boulder in front turquoise pool
];

// Length of a fall face in river t (~0.42 world units) with C2 quintic roll-over so the brink curves
// smoothly like pouring liquid instead of snapping at a sharp bent-glass corner!
const FALL_RUN = 0.024;
const PILE_RUN = 0.018;
// Quiet clear mountain river baseline (turbulence concentrates cleanly at the waterfalls & wet boulders)
const RAPIDS_TURB = 0.08;

interface WaterSurface {
  y: number;
  face: number; // 0 off the fall face .. 1 at mid face
  prog: number; // 0 above the lip .. 1 at the foot and below it
  pile: number; // 1 at the foot of a fall, fading over PILE_RUN downstream
  slope: number;
}

function waterSurface(x: number, z: number): WaterSurface {
  const s = getRiverSample(x, z);
  // Natural curved horseshoe stone-ledge contour (bows gently forward mid-stream + organic rock irregularity,
  // eliminating any straight concrete-weir edge across the waterfall brink!)
  const acrossFrac = clamp(s.dist / Math.max(s.halfWidth, 0.25), 0, 1);
  const horseshoeBow = (1.0 - acrossFrac * acrossFrac) * 0.008;
  const jitter = (fbm2D(x * 2.1, z * 2.1, 2, 97) - 0.5) * 0.022 + horseshoeBow;
  // Taper the waterfall lip overhang smoothly down toward s.waterY along outer grassy side banks
  // so water never pokes out above sloped terrain as a boxy glass wedge!
  const bankBlend = 1.0 - smoothstep(s.halfWidth * 0.68, s.halfWidth * 1.02, s.dist);
  let y = s.waterY;
  let face = 0;
  let prog = 0;
  let pile = 0;
  for (const f of RIVER_FALLS) {
    const lip = (f.t0 + f.t1) / 2 + jitter - FALL_RUN / 2;
    const d = clamp((s.t - lip) / FALL_RUN, 0, 1);
    // C2 quintic roll-over eliminates the harsh 90-degree bent-glass crease at the waterfall brink!
    const dQuintic = d * d * d * (d * (d * 6 - 15) + 10);
    y += f.drop * (smoothstep(f.t0, f.t1, s.t) - dQuintic) * bankBlend;
    if (d > 0 && d < 1) {
      face = Math.max(face, 4 * d * (1 - d));
      prog = Math.max(prog, d);
    } else if (d >= 1) {
      const after = (s.t - lip - FALL_RUN) / PILE_RUN;
      pile = Math.max(pile, Math.exp(-after * after));
    }
  }
  return { y, face, prog, pile, slope: s.slope };
}

type Track = <T extends { dispose: () => void }>(obj: T) => T;

/** The river with a repaint between sections: one ~160 ms task on a 4x throttled CPU before
 * (measured 2026-12-04). */
export async function buildRiverAsync(
  yieldFrame: () => Promise<void>,
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: Track,
  water: WaterMaterial,
  particles: ParticleField
): Promise<RiverSystem> {
  // Dev: a save to this file builds the section again in place (dev/hotSection.ts); the walk grid
  // follows. The file patches no shader itself (the triplanar patch is look/material.ts's), so the
  // new materials share the old programs.
  const section = import.meta.hot ? hotSection<typeof import('./river')>('river', track, true, false) : undefined;
  const splashes: unknown[][] = [];
  const steps = buildRiverSection(textures, section ? section.track : track, water, import.meta.hot ? recordSplashes(splashes, particles) : particles);
  let r = steps.next();
  for (; !r.done; r = steps.next()) await yieldFrame();
  const root = r.value.root;
  scene.add(root);
  // The render loop holds this object: a rebuild gives it the new section's update.
  const system: RiverSystem = { update: r.value.update };
  if (import.meta.hot) {
    // The particle field is built once, after the architecture: a section that moves a splash or a
    // mist needs a reload.
    const atLoad = JSON.stringify(splashes);
    section!.built(root, async (mod, t) => {
      const sp: unknown[][] = [];
      const next = await sliced(mod.buildRiverSection(textures, t, water, recordSplashes(sp)));
      if (JSON.stringify(sp) !== atLoad) return { root: next.root, reload: 'river: a splash or mist moved' };
      // The load splits the scene's two-pass water after the walk grid; the walk grid follow finds
      // the split water by its back half.
      splitTwoPassTransparent(next.root, t);
      return {
        root: next.root,
        apply() {
          // Its motion is a function of the clock (no state of its own), so it shows no jump.
          system.update = next.update;
        },
      };
    });
  }
  return system;
}

/** What this module builds, under one root: the section that a save to this file builds again (dev). */
interface RiverSection {
  root: THREE.Group;
  update: (time: number) => void;
}

/** Each `yield` is a point where the async build may repaint. */
export function* buildRiverSection(
  textures: ProceduralTextureSet,
  track: Track,
  water: WaterMaterial,
  particles: SplashSink
): Generator<void, RiverSection, void> {
  const group = new THREE.Group();
  group.name = 'river';
  const curvePts = RIVER_CENTERLINE.map(([x, z]) => new THREE.Vector3(x, 0, z));
  const curve = new THREE.CatmullRomCurve3(curvePts);

  // Sculpted water surface: standing waves, sharp fall faces, and a foam pile at the foot of each fall.
  const lengthSegs = 240;
  const widthSegs = 30;

  // Rows are packed at the falls (8x), so the short drop gets a smooth face instead of three facets.
  const rowT = new Float32Array(lengthSegs + 1);
  {
    const fine = 1200;
    const cum = new Float32Array(fine + 1);
    const q = new THREE.Vector3();
    let px = 0;
    let pz = 0;
    let pw = 1;
    for (let i = 0; i <= fine; i++) {
      curve.getPoint(i / fine, q);
      const ft = getRiverSample(q.x, q.z).t;
      let w = 1;
      for (const f of RIVER_FALLS) w += 7 * Math.exp(-Math.pow((ft - (f.t0 + f.t1) / 2) / 0.02, 2));
      if (i > 0) cum[i] = cum[i - 1] + Math.hypot(q.x - px, q.z - pz) * (w + pw) * 0.5;
      px = q.x;
      pz = q.z;
      pw = w;
    }
    let k = 0;
    for (let r = 0; r <= lengthSegs; r++) {
      const target = (cum[fine] * r) / lengthSegs;
      while (k < fine - 1 && cum[k + 1] < target) k++;
      const span = cum[k + 1] - cum[k];
      rowT[r] = (k + (span > 0 ? (target - cum[k]) / span : 0)) / fine;
    }
    rowT[lengthSegs] = 1;
  }
  const rowArc = new Float32Array(lengthSegs + 1);
  const vCount = (lengthSegs + 1) * (widthSegs + 1);
  const positions = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const depths = new Float32Array(vCount);
  const turb = new Float32Array(vCount);
  const fall = new Float32Array(vCount);
  const riverUV = new Float32Array(vCount * 2);

  const p = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const side = new THREE.Vector3();

  let vp = 0;
  let uvP = 0;
  let sp = 0;
  let arc = 0;
  let prevX = 0;
  let prevZ = 0;

  // Yields once 12 ms of rows have run (one ~90 ms task on a 4x throttled CPU before, measured
  // 2026-12-04); the rows hold no random draws, so the result is the same.
  let sliceStart = performance.now();
  for (let i = 0; i <= lengthSegs; i++) {
    if (performance.now() - sliceStart > 12) {
      yield;
      sliceStart = performance.now();
    }
    const t = rowT[i];
    curve.getPoint(t, p);
    curve.getTangent(t, tan);
    tan.y = 0;
    tan.normalize();
    side.set(-tan.z, 0, tan.x);

    const sample = getRiverSample(p.x, p.z);
    // Extend water ribbon solidly past the carved bank slopes (especially at rear inlet) so water always tucks
    // cleanly into the grass/soil with ZERO empty air gap (aDepth <= 0 feathers edges smoothly inside banks!)
    const rearWiden = 1.0 - smoothstep(0.0, 0.28, t);
    const hw = sample.halfWidth * (1.28 + rearWiden * 0.34);
    if (i > 0) arc += Math.hypot(p.x - prevX, p.z - prevZ);
    rowArc[i] = arc;
    prevX = p.x;
    prevZ = p.z;

    for (let j = 0; j <= widthSegs; j++) {
      const u = j / widthSegs;
      const across = (u - 0.5) * 2;
      const wx = p.x + side.x * across * hw;
      const wz = p.z + side.z * across * hw;
      const surf = waterSurface(wx, wz);

      // Smooth base river contour with zero static lumps
      const radW = Math.hypot(wx, wz);
      let wy = surf.y + 0.035;
      // Gently taper front river outlet down to kiss the ceramic plate rim seamlessly (eliminates boxy dam wall!)
      if (wz > 5.0 && radW > 7.85) {
        const frontMeniscus = smoothstep(7.85, 8.60, radW);
        const plateKissY = plateTopHeightAt(radW) + 0.018;
        wy = wy + (plateKissY - wy) * frontMeniscus * frontMeniscus;
      }

      // Exact signed depth above riverbed (negative where mesh tucks inside sloped bank -> vDepth == 0 right at the bank line!)
      // Also fade out cleanly where the river ribbon wing meets the side eddy pool OR the carved headrace leat opening!
      const bedY = getTerrainHeight(wx, wz);
      const eddyOverlap = getRiverSample(wx, wz).inEddy;
      const rawDepth = Math.max(-0.28, wy - bedY);
      const eddyCut = smoothstep(0.04, 0.36, eddyOverlap);
      let waterDepth = eddyOverlap > 0.04 ? rawDepth * (1 - eddyCut) - 0.08 * eddyCut : rawDepth;

      // Feather river outer polygon boundary smoothly where the headrace leat carves through the left bank
      // (eliminates any exposed straight whitewater polygon edge at the sluice headgate junction!)
      const hrSample = distanceToPolyline(wx, wz, HEADRACE);
      const hrOpening = (1 - smoothstep(HEADRACE_HALF_WIDTH * 1.1, HEADRACE_HALF_WIDTH * 2.4, hrSample.dist))
                      * smoothstep(0.02, 0.14, hrSample.t);
      const wingEdge = smoothstep(0.58, 0.96, Math.abs(across));
      const junctionFade = Math.max(hrOpening * smoothstep(0.42, 0.88, Math.abs(across)), smoothstep(0.88, 1.0, Math.abs(across)));
      if (junctionFade > 0.001 && waterDepth > -0.06) {
        waterDepth = waterDepth * (1 - junctionFade) - 0.08 * junctionFade;
      }
      // Also calm foam right along the feathered wing edge so bright whitewater never terminates in a hard line
      const wingCalm = 1 - Math.max(hrOpening * 0.92, wingEdge * 0.85);

      positions[vp] = wx;
      positions[vp + 1] = wy;
      positions[vp + 2] = wz;

      uvs[uvP] = u;
      uvs[uvP + 1] = t;

      depths[sp] = waterDepth;
      riverUV[sp * 2] = across * hw;
      riverUV[sp * 2 + 1] = arc;

      // Turbulence sources: quick water on the approach, the fall face (smooth at the lip, breaking toward
      // the foot), the pile at the foot, and the water piling up on each boulder.
      // The foot of a fall throws droplets, and mist rises from it and drifts downstream.
      if (surf.pile > 0.8 && Math.abs(across) < 0.8) {
        particles.addSplash(wx, wy, wz, 0.06, 3, 1.0, tan.x, tan.z);
        // Mist starts downstream of the foot, so it never veils the falling sheet or the boulders on the lip.
        // Mid-river only: over the dark banks a mist sprite reads as a grey smudge.
        if (sp % 6 === 0 && Math.abs(across) < 0.5) particles.addMist(wx + tan.x * 0.25, wy + 0.05, wz + tan.z * 0.25, 0.15, 1, tan.x, tan.z);
      }

      let tb = Math.max(RAPIDS_TURB, surf.slope * 0.22, surf.prog > 0 ? 0.18 + 0.62 * surf.prog : 0, surf.pile * 0.72);
      fall[sp] = surf.face;
      for (const [rx, , rz, rsx] of WET_ROCKS) {
        const d = Math.hypot(wx - rx, wz - rz) / (0.34 * rsx);
        if (d < 1.8) tb = Math.max(tb, 0.80 * (1 - smoothstep(0.9, 1.8, d)));
      }
      if (eddyOverlap > 0.04) tb *= (1 - eddyCut);
      turb[sp] = tb * wingCalm;

      vp += 3;
      uvP += 2;
      sp++;
    }
  }

  const indices: number[] = [];
  const stride = widthSegs + 1;
  for (let i = 0; i < lengthSegs; i++) {
    for (let j = 0; j < widthSegs; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  // Quiet river baseline: keep open river crystal clear and restrict whitewater turbulence to waterfalls & rocks!
  const FOAM_DRIFT = 0.78;
  const stride0 = widthSegs + 1;
  for (let j = 0; j <= widthSegs; j++) {
    const acrossJ = Math.abs((j / widthSegs - 0.5) * 2);
    const edgeFoamMask = 1 - smoothstep(0.76, 0.98, acrossJ);
    let carry = 0;
    for (let i = 0; i <= lengthSegs; i++) {
      const k = i * stride0 + j;
      if (i > 0) carry *= Math.exp(-(rowArc[i] - rowArc[i - 1]) / FOAM_DRIFT);
      carry = Math.max(turb[k], carry);
      turb[k] = depths[k] <= 0 ? 0 : carry * edgeFoamMask * smoothstep(0.0, 0.10, depths[k]);
    }
  }

  const geo = track(new THREE.BufferGeometry());
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aTurb', new THREE.BufferAttribute(turb, 1));
  geo.setAttribute('aDepth', new THREE.BufferAttribute(depths, 1));
  geo.setAttribute('aFall', new THREE.BufferAttribute(fall, 1));
  geo.setAttribute('aFlow', new THREE.BufferAttribute(new Float32Array(vCount).fill(1), 1));
  geo.setAttribute('aRiverUV', new THREE.BufferAttribute(riverUV, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = water.material;

  const riverMesh = new THREE.Mesh(geo, mat);
  riverMesh.name = 'riverSurface';
  riverMesh.receiveShadow = true;
  riverMesh.renderOrder = 1;
  group.add(riverMesh);

  // Museum-grade poured crystal-resin cutaway cross-section at the back river inlet:
  // True Beer-Lambert optical clarity (submerged riverbed & wet pebbles visible right through the glass!),
  // sparkling top meniscus bead, dancing underwater caustic light shafts, suspended micro-bubbles,
  // and physical Schlick Fresnel glass reflections!
  const capUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(-5.5, 10.5, 5.5).normalize() },
  };
  const cutawayFragment = (c: WaterCutawayLook) => /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vColH;

      float cHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }
      float cNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(cHash(i), cHash(i + vec2(1.0, 0.0)), f.x),
          mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        // Feather smoothly at the very tips of the U-notch where water depth meets the soil bank
        float bankFeather = smoothstep(0.008, 0.065, vColH);
        if (bankFeather < 0.004) discard;

        // vUv.y = 0 at wet riverbed bottom, 1 at top water surface meniscus
        float depthFromTop = (1.0 - vUv.y) * vColH;

        vec3 N = normalize(vWorldNormal);
        // Subtle vertical glass-ripple normal undulation near the top meniscus
        float topWave = sin(vUv.x * 26.0 + uTime * 1.8) * 0.045 + cos(vUv.x * 43.0 - uTime * 1.3) * 0.025;
        N = normalize(N + vec3(0.0, topWave * smoothstep(0.55, 1.0, vUv.y), 0.0));

        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndv = max(dot(N, V), 0.0);

        // True Beer-Lambert optical jewel-teal absorption (crystal clear near top -> deep emerald-indigo near bed)
        vec3 shallowGlass = ${glslRgb(c.shallow)};
        vec3 deepGlass    = ${glslRgb(c.deep)};
        float depthFactor = clamp(1.0 - exp(-depthFromTop * 2.8), 0.0, 1.0);
        vec3 waterCol = mix(shallowGlass, deepGlass, depthFactor);

        // Dancing sunlit underwater caustic rays streaming down from the top surface ripples
        float caust1 = cNoise(vec2(vUv.x * 16.0 + uTime * 0.35, vUv.y * 4.5 - uTime * 0.18));
        float caust2 = cNoise(vec2(vUv.x * 27.0 - uTime * 0.48, vUv.y * 7.0 + uTime * 0.22));
        float caustic = pow(clamp(1.0 - abs(caust1 - caust2) * 2.6, 0.0, 1.0), 3.0);
        float rayFade = smoothstep(0.05, 0.85, vUv.y);
        waterCol += ${glslRgb(c.caustics)} * caustic * rayFade * 0.42;

        // Subtle delicate suspended micro-bubbles inside the crystal water volume
        vec2 bubCell = vec2(vUv.x * 48.0, vUv.y * 16.0 - uTime * 0.12);
        vec2 bId = floor(bubCell);
        vec2 bF = fract(bubCell) - 0.5;
        float bRnd = cHash(bId);
        float bDist = length(bF - vec2((bRnd - 0.5) * 0.45, (fract(bRnd * 7.3) - 0.5) * 0.45));
        float bubble = smoothstep(0.11, 0.03, bDist) * step(0.84, bRnd) * smoothstep(0.15, 0.85, vUv.y);
        waterCol += ${glslRgb(c.bubbles)} * bubble * 0.32;

        // Crisp glossy sunlit surface meniscus bead right at the top water-air edge (vUv.y ~ 0.94..1.0)
        float meniscus = smoothstep(0.90, 0.992, vUv.y);
        float meniscusSpec = smoothstep(0.955, 0.998, vUv.y);
        waterCol = mix(waterCol, ${glslRgb(c.meniscus)}, meniscus * 0.48);
        waterCol += ${glslRgb(c.meniscusSheen)} * meniscusSpec * 0.45;

        // Dark wet-soil contact shadow right along the bottom bed edge (grounds water into the soil cutaway!)
        float bedContact = 1.0 - smoothstep(0.0, 0.14, vUv.y);
        waterCol *= mix(1.0, 0.48, bedContact);

        // Physical Schlick Fresnel glass reflection (catches cool sky & warm sun glints on curved crystal face)
        float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 4.2);
        vec3 skyRefl = mix(${glslRgb(c.sky)}, ${glslRgb(c.skySun)}, smoothstep(-0.2, 0.8, dot(reflect(-V, N), uSunDir)));
        vec3 H = normalize(V + uSunDir);
        float spec = pow(max(dot(N, H), 0.0), 96.0);
        waterCol = mix(waterCol, skyRefl, fresnel * 0.62);
        waterCol += ${glslRgb(c.sheen)} * spec * 0.42;

        // Crystal-clear optical alpha: genuinely transparent glass in top/mid so submerged rocks & bed show through!
        float baseAlpha = mix(0.26, 0.68, depthFactor);
        float alpha = clamp(baseAlpha + fresnel * 0.30 + meniscus * 0.24 + bedContact * 0.16, 0.0, 0.88) * bankFeather;
        gl_FragColor = vec4(waterCol, alpha);
      }
    `;
  const capMat = track(new THREE.ShaderMaterial({
    uniforms: capUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      attribute float aColH;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vColH;
      void main() {
        vUv = uv;
        vColH = aColH;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: cutawayFragment(look('water.cutaway')),
  }));
  watchFragment(capMat, () => cutawayFragment(look('water.cutaway')));

  const capPos: number[] = [];
  const capUv: number[] = [];
  const capColH: number[] = [];
  const capIdx: number[] = [];
  const addWaterEndCap = (angStart: number, angEnd: number, steps = 72, vSegs = 6) => {
    const baseV = capPos.length / 3;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const ang = angStart + u * (angEnd - angStart);
      const rad = getIslandRadiusAtAngle(ang) + 0.002;
      const wx = Math.cos(ang) * rad;
      const wz = Math.sin(ang) * rad;
      const s = getRiverSample(wx, wz);
      const surfY = waterSurface(wx, wz).y + 0.036;
      const terrainY = getTerrainHeight(wx, wz);
      const bedY = terrainY - 0.025;
      // Let actual physical water-vs-terrain elevation (surfY > terrainY) taper colH naturally to 0
      // right into both sloped grassy banks — ZERO sharp diagonal cliff or empty air gap!
      const inRiver = s.dist < s.halfWidth * 1.85 && surfY > terrainY;
      const topY = inRiver ? surfY : bedY;
      const colH = Math.max(0, topY - bedY);
      for (let j = 0; j <= vSegs; j++) {
        const v = j / vSegs;
        const y = bedY + colH * v;
        capPos.push(wx, y, wz);
        capUv.push(u, v);
        capColH.push(colH);
      }
    }
    const strideV = vSegs + 1;
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < vSegs; j++) {
        const a = baseV + i * strideV + j;
        const b = a + strideV;
        // Outward-facing normal pointing radially away from island center (+rad)
        capIdx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  };
  // Back river inlet arc (~atan2(-8.5, 4.18) = -1.11 rad) with generous bank search window (-1.52..-0.72)
  addWaterEndCap(-1.52, -0.72, 72, 6);
  const capGeo = track(new THREE.BufferGeometry());
  capGeo.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
  capGeo.setAttribute('uv', new THREE.Float32BufferAttribute(capUv, 2));
  capGeo.setAttribute('aColH', new THREE.Float32BufferAttribute(capColH, 1));
  capGeo.setIndex(capIdx);
  capGeo.computeVertexNormals();
  const capMesh = new THREE.Mesh(capGeo, capMat);
  capMesh.name = 'riverWaterEndCaps';
  capMesh.renderOrder = 2;
  group.add(capMesh);

  yield;

  // =========================================================================
  // 2. VOLUMETRIC 3D WATERFALL CURTAINS, PLUNGE BOIL CUSHIONS & SUNLIT SPRAY!
  // =========================================================================
  // 2A. Sculpted 2-Layer 3D Arching Parabolic Waterfall Curtains (1 draw call!)
  //     Each chute launches off the rock lip along a true gravity parabola with an inner
  //     glossy aquamarine liquid sheet + detached outer frothy lace veil for unmistakable 3D depth!
  interface ChuteSpec {
    tLip: number;
    across0: number;
    across1: number;
    run: number;
    archOut: number;
    seed: number;
  }
  const WATERFALL_CHUTES: ReadonlyArray<ChuteSpec> = [
    // Upper Waterfall — splits cleanly around hero boulder (3.29, 1.0, -4.58) & stays clear of masonry pier
    { tLip: 0.207, across0: 0.04, across1: 0.72, run: 0.42, archOut: 0.18, seed: 1.1 },
    { tLip: 0.208, across0: -0.78, across1: -0.44, run: 0.38, archOut: 0.16, seed: 2.7 },
    // Lower Waterfall — splits dramatically into 3 chutes around both wet granite boulders!
    { tLip: 0.739, across0: -0.22, across1: 0.18, run: 0.46, archOut: 0.22, seed: 4.3 },
    { tLip: 0.740, across0: 0.54, across1: 0.78, run: 0.39, archOut: 0.18, seed: 5.9 },
    { tLip: 0.741, across0: -0.76, across1: -0.52, run: 0.38, archOut: 0.17, seed: 7.5 },
  ];

  const wfPos: number[] = [];
  const wfUv: number[] = [];
  const wfLayer: number[] = [];
  const wfSeed: number[] = [];
  const wfIdx: number[] = [];

  // Impact footprints collected for the 3D churning plunge-pool boil cushions & crisp droplets
  const plungeImpacts: Array<{
    cx: number; cy: number; cz: number;
    tx: number; tz: number; sx: number; sz: number;
    halfW: number; seed: number;
  }> = [];

  const wfP = new THREE.Vector3();
  const wfTan = new THREE.Vector3();
  const wfSide = new THREE.Vector3();

  for (const ch of WATERFALL_CHUTES) {
    curve.getPoint(ch.tLip, wfP);
    curve.getTangent(ch.tLip, wfTan);
    wfTan.y = 0;
    wfTan.normalize();
    wfSide.set(-wfTan.z, 0, wfTan.x);

    const cAcross = 0.5 * (ch.across0 + ch.across1);
    const halfW = Math.abs(ch.across1 - ch.across0) * 0.5;
    const impX = wfP.x + wfSide.x * cAcross + wfTan.x * (ch.run - 0.04);
    const impZ = wfP.z + wfSide.z * cAcross + wfTan.z * (ch.run - 0.04);
    const impY = waterSurface(impX, impZ).y + 0.036;
    plungeImpacts.push({
      cx: impX, cy: impY, cz: impZ,
      tx: wfTan.x, tz: wfTan.z, sx: wfSide.x, sz: wfSide.z,
      halfW, seed: ch.seed,
    });

    // Crisp sparkling ballistic droplets launching from each chute lip & impact line
    particles.addSplash(impX, impY + 0.02, impZ, halfW * 1.4, 24, 1.05, wfTan.x, wfTan.z);
    const lipMidX = wfP.x + wfSide.x * cAcross + wfTan.x * 0.05;
    const lipMidZ = wfP.z + wfSide.z * cAcross + wfTan.z * 0.05;
    particles.addSplash(lipMidX, waterSurface(lipMidX, lipMidZ).y + 0.04, lipMidZ, halfW * 1.1, 10, 0.58, wfTan.x, wfTan.z);

    const uSegs = 14;
    const vSegs = 18;
    for (let layer = 0; layer < 2; layer++) {
      const baseV = wfPos.length / 3;
      const runL = ch.run + layer * 0.052;
      const archL = ch.archOut + layer * 0.044;
      for (let iv = 0; iv <= vSegs; iv++) {
        const v = iv / vSegs; // 0 = curling upper brink, 1 = deep inside lower plunge pool
        const horizFrac = Math.sin(v * Math.PI * 0.5);
        const bellyArch = Math.sin(v * Math.PI) * archL * 0.44;
        for (let iu = 0; iu <= uSegs; iu++) {
          const u = iu / uSegs;
          const across = ch.across0 + (ch.across1 - ch.across0) * u;
          const archBell = 0.62 + 0.38 * Math.sin(u * Math.PI);
          // Organic curved rock-brink start offset following the natural horseshoe contour
          const uArch = Math.sin(u * Math.PI) * 0.055;
          const lipWave = Math.sin(u * Math.PI * 3.0 + ch.seed) * 0.028 + uArch;
          const startX = wfP.x + wfSide.x * across + wfTan.x * (-0.15 + lipWave);
          const startZ = wfP.z + wfSide.z * across + wfTan.z * (-0.15 + lipWave);
          const endX = startX + wfTan.x * runL;
          const endZ = startZ + wfTan.z * runL;

          const yTop = waterSurface(startX, startZ).y + 0.036 + layer * 0.005;
          const yBot = waterSurface(endX, endZ).y - 0.068; // plunges deeply beneath lower water surface (zero cutoff line!)

          const fwd = runL * horizFrac + bellyArch * archBell;
          const wx = startX + wfTan.x * fwd;
          const wz = startZ + wfTan.z * fwd;
          // Smooth C2 tangent-horizontal launch curving naturally into gravity fall (zero harsh top kink!)
          const wy = yTop - (yTop - yBot) * Math.pow(v, 2.05);

          wfPos.push(wx, wy, wz);
          wfUv.push(u, v);
          wfLayer.push(layer);
          wfSeed.push(ch.seed);
        }
      }
      const strideU = uSegs + 1;
      for (let iv = 0; iv < vSegs; iv++) {
        for (let iu = 0; iu < uSegs; iu++) {
          const a = baseV + iv * strideU + iu;
          const b = a + strideU;
          wfIdx.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
    }
  }

  const wfGeo = track(new THREE.BufferGeometry());
  wfGeo.setAttribute('position', new THREE.Float32BufferAttribute(wfPos, 3));
  wfGeo.setAttribute('uv', new THREE.Float32BufferAttribute(wfUv, 2));
  wfGeo.setAttribute('aLayer', new THREE.Float32BufferAttribute(wfLayer, 1));
  wfGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(wfSeed, 1));
  wfGeo.setIndex(wfIdx);
  wfGeo.computeVertexNormals();

  const curtainFragment = (c: WaterCurtainLook) => /* glsl */ `
      uniform float uTime;
      uniform float uNight;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying float vLayer;
      varying float vSeed;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      float wfHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }
      float wfNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(wfHash(i), wfHash(i + vec2(1.0, 0.0)), f.x),
          mix(wfHash(i + vec2(0.0, 1.0)), wfHash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        // Gravity-accelerating flow coordinate computed first so top/bottom/side edges erode organically with water noise!
        float yGrav = vUv.y * (0.72 + 0.85 * vUv.y);
        float speed = 2.55 + vLayer * 0.75;
        float lateralSway = sin(yGrav * 5.2 - uTime * 4.4 + vSeed * 3.0) * 0.14;
        vec2 st = vec2(vUv.x * 6.8 + lateralSway + vSeed * 4.3, yGrav * 2.2 - uTime * speed);

        float n1 = wfNoise(st);
        float n2 = wfNoise(vec2(st.x * 2.35 + 3.1, st.y * 1.75 - uTime * 1.35));
        float n3 = wfNoise(vec2(st.x * 4.8 - 1.9, st.y * 2.9 - uTime * 2.15));
        float strands = n1 * 0.44 + n2 * 0.36 + n3 * 0.20;
        float fineThread = smoothstep(0.42, 0.78, n2 * 0.6 + n3 * 0.4);

        // Organic noise-eroded top, bottom & flank feathering (ZERO straight horizontal top bar or bottom comb edge!)
        float sideDist = min(vUv.x, 1.0 - vUv.x);
        float sideEdge = smoothstep(0.01, 0.24, sideDist + (n1 - 0.5) * 0.08);
        float topEntry = smoothstep(0.08, 0.38, vUv.y + (n1 - 0.5) * 0.14);
        float botEntry = 1.0 - smoothstep(0.74, 0.98, vUv.y + (n2 - 0.5) * 0.14);
        float edgeMask = sideEdge * topEntry * botEntry;
        if (edgeMask < 0.005) discard;

        vec3 N = normalize(vWorldNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        vec3 H = normalize(V + L);

        // Smooth curling liquid brink (no artificial bright horizontal white stripe!)
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 3.8);
        float sunDiff = max(dot(N, L), 0.0) * 0.62 + 0.38;
        float spec = pow(max(dot(N, H), 0.0), 82.0) * 0.55 * (1.0 - uNight * 0.75);

        // Natural aeration increases smoothly downward without barcode stripes
        float aerate = smoothstep(0.18, 0.85, vUv.y);
        vec3 aquaCore = mix(${glslRgb(c.sheet.deep)}, ${glslRgb(c.sheet.lit)}, smoothstep(0.26, 0.80, strands));
        vec3 foamWhite = ${glslRgb(c.foam)};
        vec3 sunWarm = ${glslRgb(c.sun)};

        if (vLayer < 0.5) {
          // INNER LAYER: Silky backlit aquamarine liquid sheet seamlessly curving off the upper river!
          float ribbon = smoothstep(0.58 - aerate * 0.18, 0.88 - aerate * 0.12, strands);
          vec3 col = mix(aquaCore, foamWhite, ribbon * 0.68);
          float sss = pow(max(dot(V, -L), 0.0), 2.0) * 0.45 + 0.55;
          col += ${glslRgb(c.scatter)} * (1.0 - ribbon * 0.7) * sss * (1.0 - uNight * 0.82);
          col *= mix(sunDiff * sunWarm, ${glslRgb(c.night.sheet)}, uNight);
          col += ${glslRgb(c.sheen)} * (spec * 0.48 + fresnel * 0.18 * (1.0 - uNight * 0.6));
          float alpha = clamp((0.44 + ribbon * 0.38 + fresnel * 0.14) * edgeMask, 0.0, 0.86);
          gl_FragColor = vec4(col, alpha);
        } else {
          // OUTER LAYER: Soft frothy whitewater veil with clear gaps showing the glassy aqua sheet behind!
          float veilMask = smoothstep(0.56 - aerate * 0.16, 0.86 - aerate * 0.10, strands) * (0.45 + 0.55 * fineThread);
          float alpha = veilMask * (0.22 + 0.74 * aerate) * edgeMask * 0.78;
          if (alpha < 0.01) discard;
          vec3 col = mix(${glslRgb(c.veil)}, foamWhite, smoothstep(0.35, 0.85, strands));
          col *= mix((0.74 + 0.32 * sunDiff) * sunWarm, ${glslRgb(c.night.veil)}, uNight);
          col += ${glslRgb(c.veilSheen)} * spec * 0.32;
          gl_FragColor = vec4(col, alpha);
        }
      }
    `;
  const wfMat = track(new THREE.ShaderMaterial({
    uniforms: {
      uTime: WATER_ENV_UNIFORMS.uWaterTime,
      uNight: WATER_ENV_UNIFORMS.uWaterNight,
      uSunDir: WATER_ENV_UNIFORMS.uWaterSunDir,
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      attribute float aLayer;
      attribute float aSeed;
      varying vec2 vUv;
      varying float vLayer;
      varying float vSeed;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vLayer = aLayer;
        vSeed = aSeed;
        // Subtle live hydrodynamic flutter along the pouring parabolic water sheets!
        float midMask = sin(uv.y * 3.14159265) * sin(uv.x * 3.14159265);
        float flutter = sin(uTime * 11.5 - uv.y * 16.0 + uv.x * 11.0 + aSeed * 5.0) * 0.65
                      + cos(uTime * 17.0 - uv.y * 23.0 - uv.x * 7.5 + aSeed * 3.1) * 0.35;
        vec3 p = position + normal * (flutter * (0.006 + aLayer * 0.009) * midMask);
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: curtainFragment(look('water.curtain')),
  }));
  watchFragment(wfMat, () => curtainFragment(look('water.curtain')));
  const wfCurtainsMesh = new THREE.Mesh(wfGeo, wfMat);
  wfCurtainsMesh.name = 'waterfallCurtains3D';
  wfCurtainsMesh.renderOrder = 3;
  group.add(wfCurtainsMesh);

  // 2B. Sleek Low-Profile 3D Plunge-Pool Foam Cushions (tucked tightly at chute impact, NEVER overlapping dark boulders!)
  const boilPos: number[] = [];
  const boilUv: number[] = [];
  const boilSeed: number[] = [];
  const boilIdx: number[] = [];
  for (const imp of plungeImpacts) {
    const baseV = boilPos.length / 3;
    const rings = 5;
    const segs = 20;
    const radAcross = imp.halfW * 1.05;
    const radAlong = 0.28;
    const domeH = 0.032;
    const shiftX = imp.cx + imp.tx * 0.07;
    const shiftZ = imp.cz + imp.tz * 0.07;
    boilPos.push(shiftX, imp.cy + domeH, shiftZ);
    boilUv.push(0.5, 0.5);
    boilSeed.push(imp.seed);
    for (let ir = 1; ir <= rings; ir++) {
      const rf = ir / rings;
      const hFrac = Math.cos(rf * Math.PI * 0.5);
      for (let is = 0; is <= segs; is++) {
        const ang = (is / segs) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const alongStretch = sa > 0 ? radAlong * 1.25 : radAlong * 0.65;
        const wx = shiftX + imp.sx * (ca * radAcross * rf) + imp.tx * (sa * alongStretch * rf);
        const wz = shiftZ + imp.sz * (ca * radAcross * rf) + imp.tz * (sa * alongStretch * rf);
        const wy = imp.cy + domeH * hFrac * hFrac - 0.006 * rf;
        boilPos.push(wx, wy, wz);
        boilUv.push(0.5 + ca * 0.5 * rf, 0.5 + sa * 0.5 * rf);
        boilSeed.push(imp.seed);
      }
    }
    const strideB = segs + 1;
    for (let is = 0; is < segs; is++) {
      boilIdx.push(baseV, baseV + 1 + is + 1, baseV + 1 + is);
    }
    for (let ir = 1; ir < rings; ir++) {
      const r0 = baseV + 1 + (ir - 1) * strideB;
      const r1 = baseV + 1 + ir * strideB;
      for (let is = 0; is < segs; is++) {
        boilIdx.push(r0 + is, r0 + is + 1, r1 + is, r0 + is + 1, r1 + is + 1, r1 + is);
      }
    }
  }
  const boilGeo = track(new THREE.BufferGeometry());
  boilGeo.setAttribute('position', new THREE.Float32BufferAttribute(boilPos, 3));
  boilGeo.setAttribute('uv', new THREE.Float32BufferAttribute(boilUv, 2));
  boilGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(boilSeed, 1));
  boilGeo.setIndex(boilIdx);
  boilGeo.computeVertexNormals();

  const boilFragment = (b: WaterBoilLook) => /* glsl */ `
      uniform float uTime;
      uniform float uNight;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying float vSeed;
      varying vec3 vWorldNormal;

      float bHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }
      float bNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(bHash(i), bHash(i + vec2(1.0, 0.0)), f.x),
          mix(bHash(i + vec2(0.0, 1.0)), bHash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        vec2 d = (vUv - 0.5) * 2.0;
        float r = length(d);
        if (r > 1.0) discard;
        vec2 dir = r > 0.001 ? d / r : vec2(0.0, 1.0);

        // Domain-warped organic boiling whitewater froth radiating outward (zero artificial smooth concentric rings!)
        vec2 pAdv = d * 4.4 - dir * (uTime * 2.5) + vec2(vSeed * 3.7, -vSeed * 2.1);
        float w0 = bNoise(pAdv * 0.85 + vec2(uTime * 0.6, -uTime * 0.8));
        float n1 = bNoise(pAdv + vec2(w0 * 1.4 - 0.7, -w0 * 1.3 + 0.6));
        float n2 = bNoise(pAdv * 2.4 + vec2(n1 * 1.5, -n1 * 1.3) - dir * (uTime * 1.6));
        float n3 = bNoise(pAdv * 4.8 - vec2(n2 * 1.1, n1 * 1.2));
        float froth = n1 * 0.36 + n2 * 0.38 + n3 * 0.26;

        // Irregular noise-eroded perimeter so the cushion dissolves organically into lacy river bubbles
        float rWarped = r + (w0 - 0.5) * 0.24 + (n2 - 0.5) * 0.16;
        float radialFade = 1.0 - smoothstep(0.18, 0.94, rWarped);
        float coreBoil = (1.0 - smoothstep(0.0, 0.48, rWarped)) * (0.58 + 0.42 * froth);
        float outerLace = smoothstep(0.42, 0.76, froth) * radialFade;
        float alpha = clamp(max(coreBoil * 0.82, outerLace * 0.74), 0.0, 0.86);
        if (alpha < 0.01) discard;

        float sunLit = max(dot(normalize(vWorldNormal), normalize(uSunDir)), 0.0) * 0.45 + 0.55;
        vec3 col = mix(${glslRgb(b.thin)}, ${glslRgb(b.dense)}, smoothstep(0.28, 0.78, coreBoil * 0.7 + froth * 0.6));
        col *= mix(vec3(${b.sun.map((n) => `sunLit * ${glslNumber(n)}`).join(', ')}), ${glslRgb(b.night)}, uNight);
        gl_FragColor = vec4(col, alpha);
      }
    `;
  const boilMat = track(new THREE.ShaderMaterial({
    uniforms: {
      uTime: WATER_ENV_UNIFORMS.uWaterTime,
      uNight: WATER_ENV_UNIFORMS.uWaterNight,
      uSunDir: WATER_ENV_UNIFORMS.uWaterSunDir,
    },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float uTime;
      attribute float aSeed;
      varying vec2 vUv;
      varying float vSeed;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vSeed = aSeed;
        vec2 d = (uv - 0.5) * 2.0;
        float r = length(d);
        float centerW = 1.0 - smoothstep(0.15, 0.95, r);
        // Live undulating aerated plunge cushion boil!
        float pulse = sin(uTime * 7.8 - r * 8.0 + aSeed * 4.0) * 0.6
                    + cos(uTime * 11.4 + d.x * 6.5 - d.y * 5.2 + aSeed * 2.1) * 0.4;
        vec3 p = position + vec3(0.0, pulse * 0.015 * centerW, 0.0);
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: boilFragment(look('water.boil')),
  }));
  watchFragment(boilMat, () => boilFragment(look('water.boil')));
  const plungeBoilMesh = new THREE.Mesh(boilGeo, boilMat);
  plungeBoilMesh.name = 'waterfallPlungeBoil3D';
  plungeBoilMesh.renderOrder = 3;
  group.add(plungeBoilMesh);

  // 2C. Sunlit Rising Waterfall Mist Plumes (1 draw call, preserves exact 138-item RNG stream for bank boulders!)
  const rng = mulberry32(5511);
  const sprayCoords: number[] = [];
  const spraySizes: number[] = [];
  const sprayAlphas: number[] = [];

  const pushSprayCluster = (cx: number, cz: number, spreadX: number, spreadZ: number, count: number, baseSize: number, maxAlpha: number, yBoost = 0.07) => {
    for (let i = 0; i < count; i++) {
      const fx = cx + (rng() - 0.5) * spreadX;
      const fz = cz + (rng() - 0.5) * spreadZ;
      sprayCoords.push(fx, waterSurface(fx, fz).y + yBoost + (rng() - 0.2) * 0.09, fz);
      spraySizes.push(baseSize * (0.65 + rng() * 0.85));
      sprayAlphas.push(maxAlpha * (0.55 + rng() * 0.45));
    }
  };

  // Mist sits tightly over the sunlit plunging impact cores and drifts downstream (never grey smudges over dark banks!).
  // The particle total stays at 138: the boulders below draw from the same random stream, so a different
  // total would re-roll every bank rock.
  // Lower waterfall: strictly over the churning plunge pool downstream of both wet boulders (never occluding dark rocks!)
  pushSprayCluster(0.42, 4.72, 0.28, 0.22, 16, 0.20, 0.18, 0.06);
  pushSprayCluster(0.28, 4.86, 0.32, 0.24, 16, 0.21, 0.20, 0.06);
  pushSprayCluster(0.64, 4.90, 0.22, 0.20, 10, 0.19, 0.16, 0.05);
  pushSprayCluster(0.34, 5.02, 0.62, 0.30, 32, 0.24, 0.20, 0.05);
  pushSprayCluster(0.16, 5.26, 0.44, 0.36, 14, 0.20, 0.14, 0.04);
  // Upper waterfall: strictly centered over the plunge water (well clear of the dark mossy right-bank rocks!)
  pushSprayCluster(2.62, -4.34, 0.36, 0.20, 18, 0.19, 0.17, 0.05);
  pushSprayCluster(3.16, -4.08, 0.22, 0.18, 12, 0.17, 0.14, 0.05);
  pushSprayCluster(2.82, -4.04, 0.56, 0.26, 20, 0.21, 0.16, 0.05);

  // Animated rising waterfall mist plumes (zero allocations per frame!)
  const sprayCount = sprayCoords.length / 3;
  const sprayBaseCoords = new Float32Array(sprayCoords);
  const sprayLiveCoords = new Float32Array(sprayCoords);
  const sprayBaseSizes = new Float32Array(spraySizes);
  const sprayLiveSizes = new Float32Array(spraySizes);
  const sprayBaseAlphas = new Float32Array(sprayAlphas);
  const sprayLiveAlphas = new Float32Array(sprayAlphas);
  const sprayPhases = new Float32Array(sprayCount);
  for (let i = 0; i < sprayCount; i++) sprayPhases[i] = rng();

  const sprayGeo = track(new THREE.BufferGeometry());
  const sprayPosAttr = new THREE.BufferAttribute(sprayLiveCoords, 3);
  const spraySizeAttr = new THREE.BufferAttribute(sprayLiveSizes, 1);
  const sprayAlphaAttr = new THREE.BufferAttribute(sprayLiveAlphas, 1);
  sprayGeo.setAttribute('position', sprayPosAttr);
  sprayGeo.setAttribute('aSize', spraySizeAttr);
  sprayGeo.setAttribute('aAlpha', sprayAlphaAttr);

  function updateWaterfallSpray(time: number) {
    for (let i = 0; i < sprayCount; i++) {
      const ph = (sprayPhases[i] + time * 0.72) % 1.0;
      const bx = sprayBaseCoords[i * 3];
      const by = sprayBaseCoords[i * 3 + 1];
      const bz = sprayBaseCoords[i * 3 + 2];
      // Billowing sunlit mist rising gracefully from plunge impact and drifting slightly downstream
      sprayLiveCoords[i * 3] = bx + Math.sin(ph * 6.28 + i) * 0.045 - ph * 0.06;
      sprayLiveCoords[i * 3 + 1] = by + Math.sin(ph * Math.PI * 0.85) * 0.22;
      sprayLiveCoords[i * 3 + 2] = bz + ph * 0.22;
      sprayLiveSizes[i] = sprayBaseSizes[i] * (0.70 + ph * 0.85);
      sprayLiveAlphas[i] = sprayBaseAlphas[i] * Math.sin(ph * Math.PI);
    }
    sprayPosAttr.needsUpdate = true;
    spraySizeAttr.needsUpdate = true;
    sprayAlphaAttr.needsUpdate = true;
  }

  const sprayFragment = (m: WaterSprayLook) => /* glsl */ `
      uniform sampler2D uMap;
      uniform float uNight;
      varying float vAlpha;
      void main() {
        vec2 pc = gl_PointCoord - 0.5;
        float r2 = dot(pc, pc);
        if (r2 > 0.25) discard;
        vec4 tex = texture2D(uMap, gl_PointCoord);
        // Ultra-soft sunlit airy mist strictly over the plunge water (zero blurry dots over boulders!)
        float radialFeather = exp(-r2 * 16.0) * smoothstep(0.25, 0.06, r2);
        float a = tex.a * radialFeather * vAlpha * 0.42;
        if (a < 0.008) discard;
        vec3 col = mix(${glslRgb(m.thin)}, ${glslRgb(m.dense)}, tex.a);
        col *= mix(vec3(1.0), ${glslRgb(m.night)}, uNight);
        gl_FragColor = vec4(col, a);
      }
    `;
  const sprayMat = track(new THREE.ShaderMaterial({
    uniforms: { uMap: { value: textures.smokeSprite }, uNight: WATER_ENV_UNIFORMS.uWaterNight },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vAlpha = aAlpha;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (980.0 / max(1.0, -mvPos.z));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: sprayFragment(look('water.spray')),
  }));
  watchFragment(sprayMat, () => sprayFragment(look('water.spray')));
  const sprayPoints = new THREE.Points(sprayGeo, sprayMat);
  sprayPoints.name = 'waterfallSpray3D';
  sprayPoints.renderOrder = 4;
  group.add(sprayPoints);

  const dummy = new THREE.Object3D();

  // =========================================================================
  // 3. OPEN ROCK-RIMMED FRONT-LEFT EDDY POOL (-1.92, 4.45) — 3D Optical Rippled Water with Feathered Bank!
  // =========================================================================
  const eddyGeo = track(new THREE.BufferGeometry());
  {
    const eRings = 5;
    const eSegs = 40;
    const ePos: number[] = [];
    const eNor: number[] = [];
    const eTurb: number[] = [];
    const eDepth: number[] = [];
    const eFall: number[] = [];
    const eFlow: number[] = [];
    const eUV: number[] = [];
    const eIdx: number[] = [];
    const eddyY = 0.52;
    const pushEddyVert = (lx: number, lz: number, radFrac: number) => {
      ePos.push(lx, 0, lz);
      eNor.push(0, 1, 0);
      const wx = LAYOUT.eddy.x + lx * 1.02;
      const wz = LAYOUT.eddy.z + lz * 0.86;
      const rawD = Math.max(-0.25, eddyY - getTerrainHeight(wx, wz));
      // Deep jewel-like dark emerald-teal optical depth in the cove center while smoothly feathering the rim!
      const rimFade = 1.0 - smoothstep(0.72, 1.0, radFrac);
      const centerDeep = 1.0 + 2.35 * (1.0 - smoothstep(0.0, 0.76, radFrac));
      eDepth.push(rawD > 0 ? rawD * centerDeep * rimFade : rawD);
      eTurb.push(0.0); // completely still calm sheltered pool (zero rapids / zero sliding!)
      eFall.push(0);
      eFlow.push(0);   // aFlow = 0 -> strictly still water!
      eUV.push(lx, lz);
    };
    pushEddyVert(0, 0, 0);
    for (let ir = 1; ir <= eRings; ir++) {
      const rf = ir / eRings;
      const rad = rf * 0.94;
      for (let is = 0; is <= eSegs; is++) {
        const a = (is / eSegs) * Math.PI * 2;
        pushEddyVert(Math.cos(a) * rad, Math.sin(a) * rad, rf);
      }
    }
    const strideE = eSegs + 1;
    for (let is = 0; is < eSegs; is++) {
      eIdx.push(0, 1 + is + 1, 1 + is);
    }
    for (let ir = 1; ir < eRings; ir++) {
      const r0 = 1 + (ir - 1) * strideE;
      const r1 = 1 + ir * strideE;
      for (let is = 0; is < eSegs; is++) {
        eIdx.push(r0 + is, r0 + is + 1, r1 + is, r0 + is + 1, r1 + is + 1, r1 + is);
      }
    }
    eddyGeo.setAttribute('position', new THREE.Float32BufferAttribute(ePos, 3));
    eddyGeo.setAttribute('normal', new THREE.Float32BufferAttribute(eNor, 3));
    eddyGeo.setAttribute('aTurb', new THREE.Float32BufferAttribute(eTurb, 1));
    eddyGeo.setAttribute('aDepth', new THREE.Float32BufferAttribute(eDepth, 1));
    eddyGeo.setAttribute('aFall', new THREE.Float32BufferAttribute(eFall, 1));
    eddyGeo.setAttribute('aFlow', new THREE.Float32BufferAttribute(eFlow, 1));
    eddyGeo.setAttribute('aRiverUV', new THREE.Float32BufferAttribute(eUV, 2));
    eddyGeo.setIndex(eIdx);
  }
  const eddyMesh = new THREE.Mesh(eddyGeo, mat);
  eddyMesh.name = 'eddyPoolSurface';
  eddyMesh.position.set(LAYOUT.eddy.x - 0.06, 0.52, LAYOUT.eddy.z);
  eddyMesh.scale.set(1.02, 1.0, 0.86);
  eddyMesh.receiveShadow = true;
  eddyMesh.renderOrder = 0;
  group.add(eddyMesh);

  yield;

  // =========================================================================
  // 4. REALISTIC FRACTURED CLEAVAGE BOULDERS + WORLD-SPACE TRIPLANAR PBR (2 draw calls!)
  // =========================================================================
  // Planar-cleavage angular fractured granite rock (detail=3 welded -> crisp chiseled granite ridges with 75% fewer tris!)
  const rockBaseGeo = track(createFracturedRockGeo(0.28, 777, 3, 0.72));

  // Materials come from the look atlas (src/look/atlas/stone.ts); effects can replace them per place.
  const wetRockMat = track(triplanarMaterial('river.fallRock', textures));
  const bankRockMat = track(triplanarMaterial('river.bankRock', textures));

  const wetRocks: Array<{ pos: THREE.Vector3; rot: THREE.Euler; scl: THREE.Vector3; col: THREE.Color }> = [];
  const bankRocks: Array<{ pos: THREE.Vector3; rot: THREE.Euler; scl: THREE.Vector3; col: THREE.Color }> = [];

  for (const [rx, ry, rz, sx, sy, sz] of WET_ROCKS) {
    // Subtle micro-spray right at the waterline (restrained so wet boulders stay clean, not dot-speckled!)
    const flow = getRiverSample(rx, rz);
    if (flow.dist < flow.halfWidth) particles.addSplash(rx, waterSurface(rx, rz).y, rz, 0.36 * sx, 10, 0.45, 0, 0);
    wetRocks.push({
      pos: new THREE.Vector3(rx, ry, rz),
      rot: new THREE.Euler(rng() * 0.4, rng() * Math.PI * 2, rng() * 0.4),
      scl: new THREE.Vector3(sx, sy, sz),
      col: new THREE.Color().setHSL(0.18, 0.10, 0.64 + rng() * 0.14),
    });
  }

  // Continuous interlocking mossy limestone rock cove encircling the eddy pool (-1.65, 5.45)
  // Every rock is seated solidly INTO the riverbed & earthen bank (ZERO floating rocks above water!)
  const coveRocks = 22;
  for (let i = 0; i < coveRocks; i++) {
    const a = (i / coveRocks) * Math.PI * 2 + (rng() - 0.5) * 0.14;
    const isRiverSide = Math.cos(a) > 0.25 && Math.sin(a) > -0.35; // facing main river rapids -> grounded submerged sill
    const radX = (isRiverSide ? 0.96 : 1.06) + (rng() - 0.5) * 0.12;
    const radZ = (isRiverSide ? 0.80 : 0.88) + (rng() - 0.5) * 0.10;
    const rx = LAYOUT.eddy.x + Math.cos(a) * radX;
    const rz = LAYOUT.eddy.z + Math.sin(a) * radZ;
    const bedY = getTerrainHeight(rx, rz);
    const rivS = getRiverSample(rx, rz);
    const baseS = isRiverSide ? (0.85 + rng() * 0.34) : (1.05 + rng() * 0.40);
    // River-side rocks sit deeply anchored INTO the riverbed below waterline; bank rocks seat solidly into dirt slope!
    const ry = isRiverSide
      ? Math.min(rivS.waterY - 0.04, bedY + 0.10) + rng() * 0.05
      : Math.min(bedY + 0.02, 0.58 + rng() * 0.10);
    const syScale = isRiverSide ? (1.08 + rng() * 0.24) : (0.95 + rng() * 0.22);
    bankRocks.push({
      pos: new THREE.Vector3(rx, ry, rz),
      rot: new THREE.Euler((rng() - 0.5) * 0.28, a + rng() * 1.4, (rng() - 0.5) * 0.28),
      scl: new THREE.Vector3(baseS * 1.15, baseS * syScale, baseS * 1.05),
      col: new THREE.Color().setHSL(0.14 + rng() * 0.06, 0.12 + rng() * 0.10, 0.54 + rng() * 0.20),
    });
    // Second upper terraced limestone shelf behind the back & left cove rim (anchored firmly into slope!)
    if (!isRiverSide && i % 2 === 0) {
      const rx2 = LAYOUT.eddy.x + Math.cos(a) * (radX + 0.36);
      const rz2 = LAYOUT.eddy.z + Math.sin(a) * (radZ + 0.32);
      const ty2 = getTerrainHeight(rx2, rz2);
      const s2 = 0.92 + rng() * 0.34;
      bankRocks.push({
        pos: new THREE.Vector3(rx2, ty2 - 0.08, rz2),
        rot: new THREE.Euler((rng() - 0.5) * 0.26, a + rng() * 2.0, (rng() - 0.5) * 0.26),
        scl: new THREE.Vector3(s2 * 1.22, s2 * 0.88, s2 * 1.08),
        col: new THREE.Color().setHSL(0.14 + rng() * 0.06, 0.14 + rng() * 0.10, 0.50 + rng() * 0.22),
      });
    }
  }

  // Front river mouth mossy rocks cleanly framing both corners where river meets ceramic plate
  const rimHeroRocks: Array<[number, number, number, number]> = [
    [-2.52, 0.56, 6.75, 1.12],
    [-2.42, 0.42, 7.82, 1.24],
    [-2.12, 0.34, 8.28, 1.15],
    [0.52, 0.52, 6.85, 0.96],
    [0.72, 0.40, 7.88, 1.18],
    [0.88, 0.32, 8.25, 1.12],
  ];
  for (const [rx, ry, rz, s] of rimHeroRocks) {
    bankRocks.push({
      pos: new THREE.Vector3(rx, ry, rz),
      rot: new THREE.Euler(rng() * 0.5, rng() * Math.PI * 2, rng() * 0.5),
      scl: new THREE.Vector3(s * (0.9 + rng() * 0.3), s * (0.65 + rng() * 0.25), s * (0.9 + rng() * 0.3)),
      col: new THREE.Color().setHSL(0.18 + rng() * 0.08, 0.18 + rng() * 0.14, 0.48 + rng() * 0.24),
    });
  }

  // Organic varied smaller mossy bank stones tucked naturally along both riverbanks
  for (let i = 0; i < 96; i++) {
    const t = 0.02 + (i / 95) * 0.95;
    if (Math.abs(t - 0.50) < 0.06) continue;
    curve.getPoint(t, p);
    curve.getTangent(t, tan);
    tan.y = 0;
    tan.normalize();
    side.set(-tan.z, 0, tan.x);
    const sHere = getRiverSample(p.x, p.z);
    const dir = i % 2 === 0 ? 1 : -1;
    const offset = sHere.halfWidth * (0.94 + rng() * 0.38) * dir;
    const rx = p.x + side.x * offset;
    const rz = p.z + side.z * offset;
    if (Math.hypot(rx, rz) > 8.45) continue;
    const ty = getTerrainHeight(rx, rz);
    // Smaller, more natural varied rock sizes so banks look organic rather than lined with big round boulders!
    const sc = 0.36 + rng() * 0.56;
    bankRocks.push({
      pos: new THREE.Vector3(rx, Math.max(sHere.waterY - 0.02, ty - 0.06), rz),
      rot: new THREE.Euler(rng() * 0.8, rng() * Math.PI * 2, rng() * 0.8),
      scl: new THREE.Vector3(sc * (0.85 + rng() * 0.45), sc * (0.55 + rng() * 0.32), sc * (0.85 + rng() * 0.45)),
      col: new THREE.Color().setHSL(0.19 + rng() * 0.08, 0.18 + rng() * 0.18, 0.42 + rng() * 0.26),
    });
  }

  // Submerged wet river cobbles nestled right behind the back crystal water cross-section (visible through the glass!)
  const backCobbles: Array<[number, number, number]> = [
    [-1.16, 8.28, 0.34],
    [-1.11, 8.18, 0.42],
    [-1.06, 8.32, 0.30],
    [-1.14, 7.92, 0.38],
    [-1.03, 7.98, 0.32],
    [-1.19, 8.15, 0.28],
  ];
  for (let c = 0; c < backCobbles.length; c++) {
    const [ang, rad, sc] = backCobbles[c];
    const cx = Math.cos(ang) * rad;
    const cz = Math.sin(ang) * rad;
    const cy = getTerrainHeight(cx, cz) + 0.02;
    wetRocks.push({
      pos: new THREE.Vector3(cx, cy, cz),
      rot: new THREE.Euler(0.15 * c, c * 1.4, 0.1 * c),
      scl: new THREE.Vector3(sc * 1.25, sc * 0.52, sc * 1.05),
      col: new THREE.Color().setHSL(0.56, 0.10, 0.38 + (c % 3) * 0.08),
    });
  }

  // Natural mossy wet ledge rocks framing the outer flanks of the Upper Waterfall (separate RNG -> zero shift to existing rocks!)
  {
    const ledgeRng = mulberry32(88421);
    const flankLedgeRocks: ReadonlyArray<[number, number, number, number, number, number]> = [
      [3.92, 0.92, -4.55, 1.15, 0.92, 1.08], // Upper waterfall right grassy-bank stone shoulder
      [3.88, 0.80, -4.18, 0.92, 0.78, 0.96], // Upper waterfall right plunge shoulder rock
      [2.18, 0.92, -4.78, 0.82, 0.78, 0.88], // Upper waterfall left brink stone shoulder
    ];
    for (const [rx, ry, rz, sx, sy, sz] of flankLedgeRocks) {
      bankRocks.push({
        pos: new THREE.Vector3(rx, ry, rz),
        rot: new THREE.Euler((ledgeRng() - 0.5) * 0.3, ledgeRng() * Math.PI * 2, (ledgeRng() - 0.5) * 0.3),
        scl: new THREE.Vector3(sx, sy, sz),
        col: new THREE.Color().setHSL(0.16, 0.12, 0.52 + ledgeRng() * 0.14),
      });
    }
  }

  const wetInst = new THREE.InstancedMesh(rockBaseGeo, wetRockMat, wetRocks.length);
  wetInst.name = 'waterfallWetBoulders';
  wetInst.castShadow = true;
  wetInst.receiveShadow = true;
  wetRocks.forEach((rt, idx) => {
    dummy.position.copy(rt.pos);
    dummy.rotation.copy(rt.rot);
    dummy.scale.copy(rt.scl);
    dummy.updateMatrix();
    wetInst.setMatrixAt(idx, dummy.matrix);
    wetInst.setColorAt(idx, rt.col);
  });
  wetInst.instanceMatrix.needsUpdate = true;
  if (wetInst.instanceColor) wetInst.instanceColor.needsUpdate = true;

  const bankInst = new THREE.InstancedMesh(rockBaseGeo, bankRockMat, bankRocks.length);
  bankInst.name = 'riverbankStones';
  // Low-lying bank stones are grounded by GTAO & Contact Shadows (saves 36.8k shadow tris)
  bankInst.castShadow = false;
  bankInst.receiveShadow = true;
  bankRocks.forEach((rt, idx) => {
    dummy.position.copy(rt.pos);
    dummy.rotation.copy(rt.rot);
    dummy.scale.copy(rt.scl);
    dummy.updateMatrix();
    bankInst.setMatrixAt(idx, dummy.matrix);
    bankInst.setColorAt(idx, rt.col);
  });
  bankInst.instanceMatrix.needsUpdate = true;
  if (bankInst.instanceColor) bankInst.instanceColor.needsUpdate = true;

  group.add(wetInst, bankInst);

  return {
    root: group,
    update: (time: number) => {
      capUniforms.uTime.value = time;
      updateWaterfallSpray(time);
    },
  };
}

if (import.meta.hot) {
  // Dev (docs/plan.md 13b): a save to this file rebuilds its section in the running page
  // (dev/hotSection.ts). Other modules import only the wiring, and it runs once, at load: a change to
  // it reloads the page, found by comparing its source, as text, with the new module's. The build
  // draws only from streams it makes itself (mulberry32 with a fixed seed), so a rebuild gives the
  // layout of a fresh load.
  const loadReads = String(buildRiverAsync);
  const hot = import.meta.hot;
  // hot.data outlives the module: the new module writes its reads here before Vite calls the old one's accept.
  hot.data.loadReads = loadReads;
  // Written out in full: Vite finds a module that accepts itself by this text.
  import.meta.hot.accept((next) => {
    const same = hot.data.loadReads === loadReads;
    void import('../dev/hotSection').then((s) => s.updateSection('river', next, same, (why) => hot.invalidate(why)));
  });
}
