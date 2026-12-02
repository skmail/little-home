import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LAYOUT } from './layout';
import { fbm2D, mulberry32, smoothstep } from './noise';
import { getTerrainHeight } from './terrain';
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';
import type { ProceduralTextureSet } from './textures';
import { createBotanicalIvyLeafMaterial, createBotanicalIvySprigGeo } from './botanicalIvy';

export interface RocketTowerHandle {
  group: THREE.Group;
  chimneyTopWorld: THREE.Vector3;
  rocketRadiusAtY: (y: number) => number;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

export const ROCKET_TOTAL_HEIGHT = 5.95;

/**
 * Exact continuous retro-ogive fuselage radius profile shared by the Lathe hull,
 * nose collar, windows, hatch doors, viewing balcony, spiral staircase, fins, and ivy.
 * Calibrated to match the stocky, classic rounded retro-rocket silhouette of reference_modern.jpg.
 */
export function rocketRadiusAtY(y: number): number {
  const h = ROCKET_TOTAL_HEIGHT;
  const t = Math.max(0, Math.min(1, y / h));
  if (t < 0.082) {
    // Recessed corrugated rusty thruster engine skirt
    const u = t / 0.082;
    return 0.78 + u * 0.14;
  }
  if (t < 0.12) {
    const u = (t - 0.082) / 0.038;
    return 0.92 + smoothstep(0, 1, u) * 0.10;
  }
  const u = (t - 0.12) / 0.88; // 0..1
  if (u < 0.34) {
    const k = u / 0.34;
    return 1.02 + Math.sin(k * Math.PI * 0.5) * 0.13; // full vintage belly R_max = 1.15
  }
  // Smooth C1-continuous classic rounded retro bullet ogive to dome tip
  const k = (u - 0.34) / 0.66;
  const ogive = Math.pow(Math.max(0, 1 - Math.pow(k, 1.92)), 0.56);
  return Math.max(0.008, 1.15 * ogive);
}

/** Converts a scalar heightfield into a tangent-space RGB normal map (wrapped horizontally for cylinders). */
function cylHeightToNormalCanvas(heights: Float32Array, W: number, H: number, strength: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  const at = (x: number, y: number) => heights[Math.max(0, Math.min(H - 1, y)) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const tl = at(x - 1, y - 1), tc = at(x, y - 1), tr = at(x + 1, y - 1);
      const ml = at(x - 1, y),                        mr = at(x + 1, y);
      const bl = at(x - 1, y + 1), bc = at(x, y + 1), br = at(x + 1, y + 1);
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const dz = 1.0;
      const inv = 1.0 / Math.hypot(dx, dy, dz);
      const idx = (y * W + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round((-dx * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round((dy * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round((dz * inv * 0.5 + 0.5) * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Smooth 5-stop desaturated earthy weathering ramp for natural painted-metal -> dusty-grey -> smoky-rust blending.
 * Calibrated specifically for warm sunlit shading so rust stays rich smoky chestnut-umber (never saturated orange!).
 */
function sampleWeatheringRamp(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  // [stop, R, G, B]
  const stops: Array<[number, number, number, number]> = [
    [0.00, 178, 177, 171], // weathered chalky dove-white / cool bone paint
    [0.24, 142, 141, 134], // softly aged warm-grey primer & mineral dust
    [0.50, 114,  84,  64], // muted dusty taupe-ochre transition patina
    [0.76,  84,  49,  32], // rich earthy smoky chestnut / burnt-umber rust
    [1.00,  46,  27,  18], // deep velvety iron-oxide shadow umber
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (c <= b[0]) {
      const f = (c - a[0]) / Math.max(1e-5, b[0] - a[0]);
      const sf = f * f * (3 - 2 * f);
      return [
        a[1] + (b[1] - a[1]) * sf,
        a[2] + (b[2] - a[2]) * sf,
        a[3] + (b[3] - a[3]) * sf,
      ];
    }
  }
  return [46, 27, 18];
}

/**
 * Generates painterly, finely-mottled 768x768 wrap-seamless retro rocket fuselage PBR maps
 * (albedo + subtle Sobel normalMap + roughnessMap + metalnessMap):
 *   - Weathered chalky dove-white/grey painted plates with fine multi-frequency stippled patina,
 *     organic vertical charcoal/slate rain-grime streaks, and earthy smoky-umber rust washes
 *   - Oxidized satin-pewter nose cone above v = 0.842 with soft smoky-rust blush at tip & collar seam
 *   - Subtle vertical plate seams & gentle micro-relief so cylindrical studio shading looks tactile & handcrafted
 */
function createRocketHullTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
} {
  const W = 768;
  const H = 768;
  const makeC = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    return { c, ctx, img: ctx.createImageData(W, H) };
  };
  const col = makeC();
  const rgh = makeC();
  const mtl = makeC();
  const heights = new Float32Array(W * H);

  const ringVs = [0.18, 0.42, 0.65, 0.842];
  const strakeCount = 8;

  for (let py = 0; py < H; py++) {
    const v = 1.0 - py / (H - 1); // v=1 top nose tip, v=0 base
    const isNoseCone = smoothstep(0.826, 0.858, v);

    let minRingD = 1.0;
    let ringDrip = 0.0;
    for (const rv of ringVs) {
      const d = Math.abs(v - rv);
      if (d < minRingD) minRingD = d;
      if (v < rv && rv - v < 0.11) {
        ringDrip = Math.max(ringDrip, Math.pow(1.0 - (rv - v) / 0.11, 2.0));
      }
    }
    const hSeam = 1.0 - smoothstep(0.0, 0.0028, minRingD);

    for (let px = 0; px < W; px++) {
      const u = px / W;
      const ang = u * Math.PI * 2;
      const cx = Math.cos(ang);
      const cz = Math.sin(ang);

      // Multi-frequency domain-warped mottling + vertical rain streaks + fine mineral stipple
      const warpX = fbm2D(cx * 2.4 + 1.1, cz * 2.4 + v * 3.8, 3, 179) * 0.36;
      const warpY = fbm2D(cx * 2.4 - 2.7, cz * 2.4 + v * 3.8 + 4.3, 3, 223) * 0.32;
      const nCloud = fbm2D(cx * 3.1 + warpX + 3.7, cz * 3.1 + v * 5.2 + warpY, 4, 307);
      const nMottle = fbm2D(cx * 8.4 - 1.9 + warpX * 0.6, cz * 8.4 + v * 12.5 + 2.4, 4, 521);
      const nStreak = fbm2D(cx * 11.5 + 4.2, cz * 11.5 + v * 2.4 - 1.1, 3, 733);
      const nStipple = fbm2D(cx * 22.0 + 1.2, cz * 22.0 + v * 28.0, 3, 919);

      // Subtle vertical plate panel seams (whisper-soft irregular patina — never uniform corduroy stripes!)
      const strakePhase = (u * strakeCount) % 1.0;
      const vDist = Math.min(strakePhase, 1.0 - strakePhase);
      const vSeam = (1.0 - smoothstep(0.0, 0.0055, vDist)) * (1.0 - isNoseCone * 0.85);
      const vSeamGrime =
        (1.0 - smoothstep(0.0, 0.032, vDist)) *
        smoothstep(0.38, 0.82, nMottle * 0.6 + nStreak * 0.4) *
        (1.0 - isNoseCone * 0.78);
      const rivetPhaseU = Math.abs(((u * strakeCount * 8) % 1) - 0.5);
      const rivetDistV = Math.abs(minRingD - 0.009);
      const rivet = (1.0 - smoothstep(0.06, 0.16, rivetPhaseU)) * (1.0 - smoothstep(0.001, 0.0032, rivetDistV));

      // Finely-mottled weathering field w in [0..1]:
      //  - Rich deep umber rust & grime pooling around lower thruster skirt (v < 0.28)
      //  - Feathery irregular rust flecks feathering below nose collar (v ~ 0.75..0.86)
      //  - Organic dappled warm rust patches interwoven across mid-fuselage & along stair/ring seams!
      const lowerWash = Math.pow(1.0 - smoothstep(0.03, 0.30, v), 1.30) * (0.68 + nMottle * 0.48);
      const collarWash =
        Math.exp(-Math.pow((v - 0.822) / 0.060, 2)) *
        smoothstep(0.28, 0.76, nStreak * 0.45 + nMottle * 0.55) *
        0.78;
      const seamWash = ringDrip * smoothstep(0.32, 0.76, nStreak * 0.45 + nMottle * 0.55) * 0.50;
      const midFlecks =
        Math.pow(smoothstep(0.36, 0.82, nCloud * 0.44 + nMottle * 0.38 + nStipple * 0.18), 1.42) *
        0.82 *
        (1.0 - isNoseCone * 0.78);
      const weatherT = Math.max(
        0,
        Math.min(1, lowerWash + collarWash + seamWash + midFlecks + (nStipple - 0.5) * 0.16)
      );

      let [pR, pG, pB] = sampleWeatheringRamp(weatherT);

      // Authentic dappled charcoal-slate weathering & soft mineral staining across pale painted zones
      const rainGrime =
        (smoothstep(0.44, 0.84, nMottle * 0.62 + nStreak * 0.38) * 0.30 +
          vSeamGrime * 0.13 +
          Math.exp(-Math.pow((v - 0.78) / 0.085, 2)) * smoothstep(0.46, 0.82, nMottle * 0.5 + nStreak * 0.5) * 0.24) *
        (1.0 - smoothstep(0.42, 0.78, weatherT));
      const gAmt = Math.min(0.48, rainGrime);
      pR = pR * (1 - gAmt) + 78 * gAmt;
      pG = pG * (1 - gAmt) + 81 * gAmt;
      pB = pB * (1 - gAmt) + 81 * gAmt;

      // Subtle mottled olive-moss damp staining along sheltered lower & mid crevices
      const mossHint =
        smoothstep(0.56, 0.86, nCloud * 0.50 + nMottle * 0.50) *
        (1.0 - isNoseCone) *
        (1.0 - smoothstep(0.45, 0.82, weatherT)) *
        0.26;
      pR = pR * (1 - mossHint) + 74 * mossHint;
      pG = pG * (1 - mossHint) + 90 * mossHint;
      pB = pB * (1 - mossHint) + 56 * mossHint;

      // Fine dusty stipple brightness micro-variation so surface never looks airbrushed or plastic!
      const microTone = 0.89 + nStipple * 0.22;
      pR *= microTone;
      pG *= microTone;
      pB *= microTone;

      // Oxidized warm satin-pewter nose cone (#9c9a96 .. #747677) with subtle tip patina & feathery collar rust!
      const noseCollarRust =
        Math.exp(-Math.pow((v - 0.842) / 0.050, 2)) * smoothstep(0.26, 0.74, nStreak * 0.45 + nMottle * 0.55) * 0.70;
      const noseTipRust =
        smoothstep(0.910, 0.995, v) * smoothstep(0.30, 0.74, nMottle * 0.65 + nCloud * 0.35) * 0.56;
      const noseRust = Math.min(0.78, noseCollarRust + noseTipRust);
      const [nrR, nrG, nrB] = sampleWeatheringRamp(0.56 + noseRust * 0.36);
      const nBase = 0.83 + (nCloud - 0.5) * 0.24 + (nMottle - 0.5) * 0.16 + (nStipple - 0.5) * 0.12;
      const nR = 156 * nBase * (1 - noseRust) + nrR * noseRust;
      const nG = 154 * nBase * (1 - noseRust) + nrG * noseRust;
      const nB = 151 * nBase * (1 - noseRust) + nrB * noseRust;

      let r = pR * (1 - isNoseCone) + nR * isNoseCone;
      let g = pG * (1 - isNoseCone) + nG * isNoseCone;
      let b = pB * (1 - isNoseCone) + nB * isNoseCone;

      // Soft recessed plate seams (gentle horizontal rings, whisper-subtle vertical seams)
      const seamShade = Math.max(hSeam * 0.24, vSeam * 0.11);
      r *= 1.0 - seamShade;
      g *= 1.0 - seamShade;
      b *= 1.0 - seamShade;

      // Subtle tactile heightfield for Sobel normalMap (flaked paint edges + micro-grain + soft panel lines)
      const hVal =
        0.54 +
        (1.0 - smoothstep(0.30, 0.66, weatherT)) * 0.07 +
        (nStipple - 0.5) * 0.08 +
        smoothstep(0.45, 0.85, weatherT) * (nMottle - 0.5) * 0.11 -
        Math.max(hSeam * 0.22, vSeam * 0.10) +
        rivet * 0.14;
      heights[py * W + px] = Math.max(0, Math.min(1, hVal));

      // Roughness: nose cone warm satin pewter (0.50), painted hull matte chalky metal (0.78), rust velvety matte (0.93)
      const rustRoughAmt = smoothstep(0.32, 0.78, weatherT);
      const roughV =
        (0.78 * (1 - isNoseCone) + 0.50 * isNoseCone) * (1 - rustRoughAmt) +
        0.93 * rustRoughAmt +
        (nStipple - 0.5) * 0.07;
      // Metalness: nose cone aged oxidized pewter (0.34), painted hull subtle satin (0.09), rust oxide (0.03)
      const metalV = (0.09 * (1 - isNoseCone) + 0.34 * isNoseCone) * (1 - rustRoughAmt) + 0.03 * rustRoughAmt;

      const idx = (py * W + px) * 4;
      col.img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      col.img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      col.img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      col.img.data[idx + 3] = 255;

      const rByte = Math.max(0, Math.min(255, Math.round(roughV * 255)));
      rgh.img.data[idx] = rByte;
      rgh.img.data[idx + 1] = rByte;
      rgh.img.data[idx + 2] = rByte;
      rgh.img.data[idx + 3] = 255;

      const mByte = Math.max(0, Math.min(255, Math.round(metalV * 255)));
      mtl.img.data[idx] = mByte;
      mtl.img.data[idx + 1] = mByte;
      mtl.img.data[idx + 2] = mByte;
      mtl.img.data[idx + 3] = 255;
    }
  }

  col.ctx.putImageData(col.img, 0, 0);
  rgh.ctx.putImageData(rgh.img, 0, 0);
  mtl.ctx.putImageData(mtl.img, 0, 0);
  const normCanvas = cylHeightToNormalCanvas(heights, W, H, 1.55);

  const prep = (c: HTMLCanvasElement, srgb: boolean) => {
    const t = track(new THREE.CanvasTexture(c));
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };

  return {
    map: prep(col.c, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rgh.c, false),
    metalnessMap: prep(mtl.c, false),
  };
}

/**
 * Generates realistic weathered painted-and-rusted metal textures (albedo + Sobel normalMap)
 * for rocket tail fins: mottled chalky bone-grey center faces blending organically into
 * smoky chestnut-umber rust along the outer leading edges & ground-contact foot!
 */
function createWeatheredFinTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const S = 384;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const heights = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    // Canvas y=0 corresponds to UV v=1 (top fin shoulder) because CanvasTexture.flipY = true!
    const v = 1.0 - y / (S - 1);
    for (let x = 0; x < S; x++) {
      const u = x / (S - 1); // 0 = inner hull root, 1 = outer fin leading edge!
      const n1 = fbm2D(u * 3.8 + 2.1, v * 4.4 + 1.3, 4, 419);
      const n2 = fbm2D(u * 11.5 + 3.7, v * 12.5 - 1.1, 3, 613);
      const n3 = fbm2D(u * 24.0 + 0.7, v * 24.0 + 5.2, 2, 829);

      // Center & upper fin face stay mottled weathered chalky-grey paint;
      // outer edge (u -> 1) and lower foot (v -> 0) blend organically into smoky chestnut-umber rust!
      const footRust = Math.pow(1.0 - smoothstep(0.06, 0.44, v), 1.25) * 0.76;
      const edgeRust = Math.pow(smoothstep(0.56, 0.98, u), 1.30) * 0.62;
      const patchRust = Math.pow(smoothstep(0.44, 0.84, n1 * 0.55 + n2 * 0.45), 1.45) * 0.48;
      const wField = Math.max(0, Math.min(1, footRust + edgeRust + patchRust + (n3 - 0.5) * 0.14));

      let [r, g, b] = sampleWeatheringRamp(wField);
      // Subtle cool-charcoal mineral grime mottling in the painted upper-center areas
      const grime = smoothstep(0.45, 0.80, n2) * (1.0 - smoothstep(0.35, 0.72, wField)) * 0.24;
      r = (r * (1 - grime) + 74 * grime) * (0.91 + n3 * 0.18);
      g = (g * (1 - grime) + 78 * grime) * (0.91 + n3 * 0.18);
      b = (b * (1 - grime) + 79 * grime) * (0.91 + n3 * 0.18);

      const idx = (y * S + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      img.data[idx + 3] = 255;

      heights[y * S + x] = Math.max(0, Math.min(1, 0.52 + (1 - wField) * 0.08 + (n2 - 0.5) * 0.11));
    }
  }
  ctx.putImageData(img, 0, 0);
  const normC = cylHeightToNormalCanvas(heights, S, S, 1.4);

  const map = track(new THREE.CanvasTexture(c));
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = track(new THREE.CanvasTexture(normC));
  normalMap.wrapS = normalMap.wrapT = THREE.ClampToEdgeWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

/**
 * Procedural warm cozy cabin window glass texture with realistic amber interior depth gradient
 * (luminous golden hearth core, rich amber-brown corners so window mullions pop cleanly in daylight!).
 */
function createRocketWindowGlowTexture(
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    const v = 1.0 - y / (S - 1); // 0 bottom .. 1 top
    for (let x = 0; x < S; x++) {
      const u = x / (S - 1);
      const dx = (u - 0.5) * 2.0;
      const dy = (v - 0.44) * 2.0;
      const rad = Math.hypot(dx * 0.88, dy);
      const core = Math.exp(-rad * rad * 1.65);
      // Warm amber hearth core fading smoothly into deep cozy honey-brown corners (matches REF 185,131,70)
      const warm = 0.36 + 0.64 * core + (fbm2D(u * 5.0, v * 5.0, 2, 811) - 0.5) * 0.07;
      const idx = (y * S + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.round((0.52 + warm * 0.48) * 255)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round((0.28 + warm * 0.56) * 255)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round((0.08 + core * 0.44) * 255)));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = track(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function mergeStaticRocketMeshes(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude?: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const buckets = new Map<
    string,
    { mat: THREE.Material; castShadow: boolean; receiveShadow: boolean; meshes: THREE.Mesh[] }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude?.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextId++;
          matIds.set(mat, mid);
        }
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${geo.attributes.uv ? 1 : 0}`;
        let b = buckets.get(key);
        if (!b) {
          b = { mat, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, meshes: [] };
          buckets.set(key, b);
        }
        b.meshes.push(obj);
      }
      return;
    }
    for (const c of obj.children) walk(c);
  };
  walk(root);

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    for (const m of b.meshes) {
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      relMat.multiplyMatrices(invRoot, m.matrixWorld);
      g.applyMatrix4(relMat);
      if (!g.attributes.normal) g.computeVertexNormals();
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          g.deleteAttribute(attrName);
        }
      }
      geos.push(g);
    }
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    track(merged);
    const mergedMesh = new THREE.Mesh(merged, b.mat);
    mergedMesh.castShadow = b.castShadow;
    mergedMesh.receiveShadow = b.receiveShadow;
    root.add(mergedMesh);
    for (const m of b.meshes) m.parent?.remove(m);
  }
}

/**
 * Builds the weathered retro-sci-fi rocket tower converted into a cozy hillside home (`?scene=modern`).
 */
export function buildRocketTower(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T
): RocketTowerHandle {
  const group = new THREE.Group();
  group.name = 'rocketTower';

  const rx = LAYOUT.rocket.x;
  const rz = LAYOUT.rocket.z;
  const baseY = LAYOUT.rocket.baseY;
  group.position.set(rx, baseY, rz);
  group.rotation.order = 'ZYX';
  group.rotation.z = -0.036;
  group.rotation.y = LAYOUT.rocket.rotY;

  // =========================================================================
  // 1. PROCEDURAL WEATHERED METAL, RUST & INTERIOR GLOW PBR MATERIALS
  // =========================================================================
  const hullTex = createRocketHullTextures(track);
  const hullMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: hullTex.map,
      normalMap: hullTex.normalMap,
      normalScale: new THREE.Vector2(0.42, 0.42),
      roughnessMap: hullTex.roughnessMap,
      roughness: 1.0,
      metalnessMap: hullTex.metalnessMap,
      metalness: 1.0,
      envMapIntensity: 0.56,
    })
  );

  const finTex = createWeatheredFinTextures(track);
  const rustFinMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: finTex.map,
      normalMap: finTex.normalMap,
      normalScale: new THREE.Vector2(0.38, 0.38),
      roughness: 0.84,
      metalness: 0.14,
      envMapIntensity: 0.48,
    })
  );

  // Warm aged charcoal-bronze iron for spiral stairs, delicate handrails, window mullions & balcony struts
  const weatheredSteelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x62584e,
      roughness: 0.62,
      metalness: 0.44,
      envMapIntensity: 0.54,
    })
  );

  // Smoky desaturated rusted sheet-iron for balcony decking, thruster skirt, exhaust stack & rain canopy visor
  const deckRustMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x7a543c,
      map: finTex.map,
      normalMap: finTex.normalMap,
      normalScale: new THREE.Vector2(0.38, 0.38),
      roughness: 0.86,
      metalness: 0.22,
      envMapIntensity: 0.44,
    })
  );

  // Softly weathered mottled slate-grey steel for airlock hatch doors
  const hatchSteelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x80837f,
      normalMap: finTex.normalMap,
      normalScale: new THREE.Vector2(0.30, 0.30),
      roughness: 0.76,
      metalness: 0.30,
      envMapIntensity: 0.48,
    })
  );

  // Warm cozy amber-honey cabin window glass (matches REF 185,131,70 with crisp dark mullions!)
  const winGlowTex = createRocketWindowGlowTexture(track);
  const windowGlowMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffd696,
      map: winGlowTex,
      emissive: new THREE.Color(0xee9638),
      emissiveMap: winGlowTex,
      emissiveIntensity: 1.12,
      roughness: 0.24,
      metalness: 0.05,
    })
  );

  // Warm-balanced fractured charcoal-olive granite crag boulders
  const cragRockMat = applyTriplanarPBR(
    track(
      new THREE.MeshStandardMaterial({
        color: 0x848982,
        roughness: 0.88,
        metalness: 0.03,
        envMapIntensity: 0.38,
      })
    ),
    {
      procMode: 'rock',
      scale: 2.25,
      bumpStrength: 1.08,
      pbrNormalScale: 1.08,
      pbrGain: 1.14,
      topMoss: 0.22,
      mossSlope: 0.70,
      microGrain: 0.42,
      groundBlend: 0.46,
      groundBlendHeight: 0.12,
      pbrSet: textures.pbr.naturalStone,
    }
  );

  // =========================================================================
  // 2. RETRO OGIVE FUSELAGE + SUBTLE NOSE COLLAR + RIBBED THRUSTER BELL
  // =========================================================================
  const profilePts: THREE.Vector2[] = [];
  const profileSteps = 48;
  profilePts.push(new THREE.Vector2(0.01, -0.04));
  profilePts.push(new THREE.Vector2(0.76, -0.04));
  for (let i = 0; i <= profileSteps; i++) {
    const y = (i / profileSteps) * ROCKET_TOTAL_HEIGHT;
    profilePts.push(new THREE.Vector2(rocketRadiusAtY(y), y));
  }
  const hullGeo = track(new THREE.LatheGeometry(profilePts, 44));
  {
    const pos = hullGeo.attributes.position;
    const uv = hullGeo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      uv.setY(i, Math.max(0, Math.min(1, pos.getY(i) / ROCKET_TOTAL_HEIGHT)));
    }
    uv.needsUpdate = true;
  }
  const hullMesh = new THREE.Mesh(hullGeo, hullMat);
  hullMesh.name = 'rocketFuselage';
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  group.add(hullMesh);

  // Whisper-thin weathered seam collar at the nose-cone transition (blends seamlessly into the painterly patina!)
  const noseCollarY = ROCKET_TOTAL_HEIGHT * 0.842;
  const noseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(noseCollarY) + 0.001, 0.008, 6, 40)),
    deckRustMat
  );
  noseCollar.rotation.x = Math.PI / 2;
  noseCollar.position.y = noseCollarY;
  group.add(noseCollar);

  // Subtle lower engine collar flange ring at y = 0.56
  const baseCollar = new THREE.Mesh(
    track(new THREE.TorusGeometry(rocketRadiusAtY(0.56) + 0.003, 0.016, 6, 40)),
    deckRustMat
  );
  baseCollar.rotation.x = Math.PI / 2;
  baseCollar.position.y = 0.56;
  group.add(baseCollar);

  // Ribbed rusty thruster engine nozzle skirt at base (y = -0.06..0.54)
  const ribCount = 20;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / ribCount) * Math.PI * 2;
    const rMid = 0.86;
    const rib = new THREE.Mesh(track(new THREE.BoxGeometry(0.052, 0.58, 0.095)), deckRustMat);
    rib.position.set(Math.sin(a) * rMid, 0.24, Math.cos(a) * rMid);
    rib.rotation.y = a;
    rib.rotation.x = -0.14;
    rib.castShadow = true;
    rib.receiveShadow = true;
    group.add(rib);
  }

  // =========================================================================
  // 3. THREE SCULPTED RETRO TAIL FINS (PAINTED + RUSTED) + STOVE EXHAUST STACK
  // =========================================================================
  // Fuller, gracefully curved retro rocket fin with smooth dorsal spine blending into hull
  const finShape = new THREE.Shape();
  finShape.moveTo(0.86, 2.38);
  finShape.bezierCurveTo(1.22, 2.02, 1.56, 1.48, 1.66, 0.58);
  finShape.lineTo(1.66, -0.46);
  finShape.lineTo(1.26, -0.46);
  finShape.quadraticCurveTo(1.20, 0.24, 0.88, 0.54);
  finShape.lineTo(0.72, 0.54);
  finShape.closePath();

  const finGeo = track(
    new THREE.ExtrudeGeometry(finShape, {
      depth: 0.16,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: 0.036,
      bevelThickness: 0.044,
    })
  );
  finGeo.translate(0, 0, -0.08);
  // Normalize fin UVs to exact [0..1] domain (u: inner root -> outer leading edge, v: ground foot -> top shoulder)
  {
    const fPos = finGeo.attributes.position;
    const fUv = finGeo.attributes.uv;
    for (let i = 0; i < fPos.count; i++) {
      const u = Math.max(0, Math.min(1, (fPos.getX(i) - 0.72) / 0.96));
      const v = Math.max(0, Math.min(1, (fPos.getY(i) + 0.46) / 2.84));
      fUv.setXY(i, u, v);
    }
    fUv.needsUpdate = true;
  }

  // Front-left (-2.76), Front-right (-1.06), Rear-right (+1.04) matching crop_rocket.png
  const finAngles = [-2.76, -1.06, 1.04];
  for (const ang of finAngles) {
    const fin = new THREE.Mesh(finGeo, rustFinMat);
    fin.rotation.y = ang;
    fin.castShadow = true;
    fin.receiveShadow = true;
    group.add(fin);

    // Subtle weathered steel stabilizing rib collar on each fin
    const ribBar = new THREE.Mesh(track(new THREE.BoxGeometry(0.46, 0.046, 0.24)), weatheredSteelMat);
    ribBar.position.set(Math.cos(ang) * 1.15, 0.62, -Math.sin(ang) * 1.15);
    ribBar.rotation.y = ang;
    group.add(ribBar);
  }

  // Cylindrical rusty cast-iron stove exhaust chimney standing right at foot of the front-right fin!
  const frontRightAng = finAngles[1];
  const stackR = 1.72;
  const stackX = Math.cos(frontRightAng) * stackR;
  const stackZ = -Math.sin(frontRightAng) * stackR;
  const stackBaseY = -0.62;
  const stackH = 0.88;
  const stackMesh = new THREE.Mesh(track(new THREE.CylinderGeometry(0.102, 0.122, stackH, 14)), deckRustMat);
  stackMesh.position.set(stackX, stackBaseY + stackH * 0.5, stackZ);
  stackMesh.castShadow = true;
  stackMesh.receiveShadow = true;
  group.add(stackMesh);
  const stackRim = new THREE.Mesh(track(new THREE.TorusGeometry(0.112, 0.020, 6, 14)), weatheredSteelMat);
  stackRim.rotation.x = Math.PI / 2;
  stackRim.position.set(stackX, stackBaseY + stackH, stackZ);
  group.add(stackRim);
  const stackThroat = new THREE.Mesh(track(new THREE.CylinderGeometry(0.086, 0.086, 0.05, 10)), weatheredSteelMat);
  stackThroat.position.set(stackX, stackBaseY + stackH - 0.02, stackZ);
  group.add(stackThroat);

  // =========================================================================
  // 4. RECESSED WARM-AMBER CABIN WINDOWS & RIVETED STEEL HATCH DOORS
  // =========================================================================
  const mountOnHull = (y: number, theta: number, extraOut = 0.0): THREE.Group => {
    const r = rocketRadiusAtY(y) + extraOut;
    const dr = (rocketRadiusAtY(y + 0.05) - rocketRadiusAtY(y - 0.05)) / 0.10;
    const slopePitch = Math.atan2(-dr, 1.0);
    const g = new THREE.Group();
    g.position.set(Math.sin(theta) * r, y, Math.cos(theta) * r);
    g.rotation.order = 'YXZ';
    g.rotation.y = theta;
    g.rotation.x = -slopePitch;
    group.add(g);
    return g;
  };

  const addRocketWindow = (y: number, theta: number, w: number, h: number) => {
    const wg = mountOnHull(y, theta, -0.025);
    const frameD = 0.16;
    const border = 0.038;
    const topBar = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2, border, frameD)), weatheredSteelMat);
    topBar.position.set(0, h * 0.5 + border * 0.5, 0.02);
    const botBar = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2.4, border * 1.15, frameD + 0.045)), weatheredSteelMat);
    botBar.position.set(0, -h * 0.5 - border * 0.5, 0.042);
    const leftBar = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), weatheredSteelMat);
    leftBar.position.set(-w * 0.5 - border * 0.5, 0, 0.02);
    const rightBar = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), weatheredSteelMat);
    rightBar.position.set(w * 0.5 + border * 0.5, 0, 0.02);
    // Crisp weathered-steel 2x2 cross mullions
    const vMul = new THREE.Mesh(track(new THREE.BoxGeometry(0.022, h, 0.028)), weatheredSteelMat);
    vMul.position.set(0, 0, 0.068);
    const hMul = new THREE.Mesh(track(new THREE.BoxGeometry(w, 0.022, 0.028)), weatheredSteelMat);
    hMul.position.set(0, 0, 0.068);
    // Warm amber depth-graded cabin window glass
    const pane = new THREE.Mesh(track(new THREE.BoxGeometry(w, h, 0.026)), windowGlowMat);
    pane.position.set(0, 0, 0.036);
    wg.add(topBar, botBar, leftBar, rightBar, vMul, hMul, pane);
  };

  // Upper & Middle glowing cabin windows matching crop_rocket.png positions
  addRocketWindow(4.44, -0.05, 0.34, 0.34);
  addRocketWindow(3.52, -0.16, 0.38, 0.38);

  const addHatchDoor = (
    y: number,
    theta: number,
    w: number,
    h: number,
    opts: { transomGlow?: boolean; portholeGlow?: boolean; awning?: boolean; roundedTop?: boolean } = {}
  ) => {
    const dg = mountOnHull(y, theta, -0.025);
    const border = 0.042;
    const frameD = 0.16;
    const fTop = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2, border, frameD)), weatheredSteelMat);
    fTop.position.set(0, h * 0.5 + border * 0.5, 0.02);
    const fBot = new THREE.Mesh(track(new THREE.BoxGeometry(w + border * 2.2, border, frameD + 0.035)), weatheredSteelMat);
    fBot.position.set(0, -h * 0.5 - border * 0.5, 0.032);
    const fL = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), weatheredSteelMat);
    fL.position.set(-w * 0.5 - border * 0.5, 0, 0.02);
    const fR = new THREE.Mesh(track(new THREE.BoxGeometry(border, h, frameD)), weatheredSteelMat);
    fR.position.set(w * 0.5 + border * 0.5, 0, 0.02);
    const leaf = new THREE.Mesh(track(new THREE.BoxGeometry(w, h, 0.048)), hatchSteelMat);
    leaf.position.set(0, 0, 0.03);
    leaf.castShadow = true;
    const handle = new THREE.Mesh(track(new THREE.BoxGeometry(0.026, 0.12, 0.036)), weatheredSteelMat);
    handle.position.set(w * 0.32, -0.04, 0.072);
    dg.add(fTop, fBot, fL, fR, leaf, handle);

    if (opts.transomGlow) {
      const tw = w * 0.42, th = h * 0.16;
      const tFrame = new THREE.Mesh(track(new THREE.BoxGeometry(tw + 0.036, th + 0.036, 0.028)), weatheredSteelMat);
      tFrame.position.set(0, h * 0.24, 0.054);
      const tPane = new THREE.Mesh(track(new THREE.BoxGeometry(tw, th, 0.022)), windowGlowMat);
      tPane.position.set(0, h * 0.24, 0.066);
      dg.add(tFrame, tPane);
    }
    if (opts.portholeGlow) {
      const ring = new THREE.Mesh(track(new THREE.TorusGeometry(0.072, 0.016, 6, 14)), weatheredSteelMat);
      ring.position.set(0, h * 0.18, 0.064);
      const disc = new THREE.Mesh(track(new THREE.CircleGeometry(0.064, 12)), windowGlowMat);
      disc.position.set(0, h * 0.18, 0.063);
      dg.add(ring, disc);
    }
    if (opts.awning) {
      // Sleek, thin weathered-rust metal rain visor canopy projecting cleanly over the upper hatch door
      const awn = new THREE.Mesh(track(new THREE.BoxGeometry(0.50, 0.028, 0.40)), deckRustMat);
      awn.position.set(0, h * 0.56, 0.22);
      awn.rotation.x = 0.22;
      awn.castShadow = true;
      dg.add(awn);
      for (const bx of [-0.19, 0.19]) {
        const br = new THREE.Mesh(track(new THREE.BoxGeometry(0.018, 0.018, 0.30)), weatheredSteelMat);
        br.position.set(bx, h * 0.45, 0.14);
        br.rotation.x = -0.44;
        dg.add(br);
      }
    }
  };

  // Lower front entry hatch door (glowing transom)
  addHatchDoor(1.44, -0.18, 0.46, 0.76, { transomGlow: true });
  // Mid-right weathered pale-steel hatch door opening onto spiral stair landing
  addHatchDoor(2.40, 0.45, 0.46, 0.68);
  // Upper-right hatch door with round glowing porthole & sloped rain visor
  addHatchDoor(4.32, 0.88, 0.36, 0.62, { portholeGlow: true, awning: true });

  // =========================================================================
  // 5. UPPER-LEFT CANTILEVERED VIEWING BALCONY (TIGHTER TO HULL, SLIM SINGLE BRACE & FINE WIRE RAILS!)
  // =========================================================================
  {
    const balcY = 4.02;
    const balcAng = -1.46;
    const bg = new THREE.Group();
    bg.position.set(0, balcY, 0);
    bg.rotation.y = balcAng;

    const rHull = rocketRadiusAtY(balcY);
    const deckInner = rHull - 0.10;
    const deckOuter = rHull + 0.68; // tighter authentic overhang matching crop_rocket.png!
    const deckLen = deckOuter - deckInner;
    const deckW = 0.90;

    // Weathered timber/rusted-iron deck slab with slim steel rim channel
    const deck = new THREE.Mesh(track(new THREE.BoxGeometry(deckW, 0.062, deckLen)), deckRustMat);
    deck.position.set(0, 0, deckInner + deckLen * 0.5);
    deck.castShadow = true;
    deck.receiveShadow = true;
    bg.add(deck);

    // Clean angled diagonal steel knee-brace struts anchored into hull
    for (const sx of [-0.28, 0.28]) {
      const topP = new THREE.Vector3(sx, -0.02, deckOuter - 0.12);
      const botP = new THREE.Vector3(sx, -0.58, rHull + 0.05);
      const dir = new THREE.Vector3().subVectors(topP, botP);
      const brace = new THREE.Mesh(track(new THREE.BoxGeometry(0.036, dir.length(), 0.036)), weatheredSteelMat);
      brace.position.copy(botP).addScaledVector(dir, 0.5);
      brace.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      brace.castShadow = true;
      bg.add(brace);
    }

    // Fine delicate tubular iron railing posts & horizontal wires around 3 exposed edges
    const railH = 0.32;
    const postPts: Array<[number, number]> = [
      [-deckW * 0.47, deckInner + 0.12],
      [-deckW * 0.47, deckOuter - 0.04],
      [0, deckOuter - 0.04],
      [deckW * 0.47, deckOuter - 0.04],
      [deckW * 0.47, deckInner + 0.12],
    ];
    for (let i = 0; i < postPts.length; i++) {
      const [px, pz] = postPts[i];
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.010, 0.010, railH, 5)), weatheredSteelMat);
      post.position.set(px, railH * 0.5 + 0.025, pz);
      bg.add(post);
      if (i < postPts.length - 1) {
        const [nx, nz] = postPts[i + 1];
        const segLen = Math.hypot(nx - px, nz - pz);
        const segAng = Math.atan2(nx - px, nz - pz);
        for (const rh of [railH, railH * 0.50]) {
          const rail = new THREE.Mesh(track(new THREE.BoxGeometry(0.012, 0.012, segLen)), weatheredSteelMat);
          rail.position.set((px + nx) * 0.5, rh + 0.025, (pz + nz) * 0.5);
          rail.rotation.y = segAng;
          bg.add(rail);
        }
      }
    }
    // Small rusted exhaust vent cylinder on outer-left corner of viewing deck
    const vent = new THREE.Mesh(track(new THREE.CylinderGeometry(0.064, 0.070, 0.24, 10)), weatheredSteelMat);
    vent.position.set(-deckW * 0.26, 0.15, deckOuter - 0.16);
    vent.castShadow = true;
    bg.add(vent);

    // Slim hull-hugging steel access ladder behind the balcony
    const ladderPtsL: THREE.Vector3[] = [];
    const ladderPtsR: THREE.Vector3[] = [];
    for (let rung = 0; rung < 6; rung++) {
      const ly = 0.12 + rung * 0.13;
      const lr = rocketRadiusAtY(balcY + ly) + 0.045;
      const bar = new THREE.Mesh(track(new THREE.BoxGeometry(0.20, 0.016, 0.016)), weatheredSteelMat);
      bar.position.set(-0.20, ly, lr);
      bg.add(bar);
      ladderPtsL.push(new THREE.Vector3(-0.30, ly, lr));
      ladderPtsR.push(new THREE.Vector3(-0.10, ly, lr));
    }
    for (const pts of [ladderPtsL, ladderPtsR]) {
      const lCurve = new THREE.CatmullRomCurve3(pts);
      bg.add(new THREE.Mesh(track(new THREE.TubeGeometry(lCurve, 12, 0.010, 5, false)), weatheredSteelMat));
    }

    group.add(bg);
  }

  // =========================================================================
  // 6. CONTINUOUS MONOTONIC 3D HELICAL SPIRAL STAIRCASE WITH CURVED LANDINGS
  // =========================================================================
  {
    const railH = 0.255;

    // Smoothly flared tread width: snug on left/rear flank (0.20m), generously sculptural on right flank (0.48m)
    const treadWidthAt = (th: number) => {
      const rightness = Math.max(0, Math.sin(th));
      return 0.20 + 0.28 * Math.pow(rightness, 0.72);
    };

    // Helper: builds a smooth curved arc balcony deck hugging the hull from thStart..thEnd at height yDeck
    const buildArcLanding = (
      yDeck: number,
      thStart: number,
      thEnd: number,
      segs: number,
      addFrontRail: boolean
    ) => {
      const rIn = rocketRadiusAtY(yDeck) - 0.04;
      const railPts: THREE.Vector3[] = [];
      const deckMidPts: THREE.Vector3[] = [];
      for (let i = 0; i <= segs; i++) {
        const f = i / segs;
        const th = thStart + (thEnd - thStart) * f;
        const tw = treadWidthAt(th);
        const rOut = rocketRadiusAtY(yDeck) + 0.012 + tw;
        const rMid = (rIn + rOut) * 0.5;
        const arcLen = Math.abs(thEnd - thStart) / segs * rOut + 0.04;
        if (i < segs) {
          const thM = thStart + (thEnd - thStart) * ((i + 0.5) / segs);
          const twM = treadWidthAt(thM);
          const rOutM = rocketRadiusAtY(yDeck) + 0.012 + twM;
          const rMidM = (rIn + rOutM) * 0.5;
          const slab = new THREE.Mesh(
            track(new THREE.BoxGeometry(arcLen, 0.046, rOutM - rIn)),
            deckRustMat
          );
          slab.position.set(Math.sin(thM) * rMidM, yDeck, Math.cos(thM) * rMidM);
          slab.rotation.y = thM;
          slab.castShadow = true;
          slab.receiveShadow = true;
          group.add(slab);
        }
        // Angled knee braces underneath the landing deck
        if (i === 1 || i === Math.floor(segs / 2) || i === segs - 1) {
          const brace = new THREE.Mesh(track(new THREE.BoxGeometry(0.036, 0.34, 0.036)), weatheredSteelMat);
          brace.position.set(Math.sin(th) * (rMid - 0.02), yDeck - 0.16, Math.cos(th) * (rMid - 0.02));
          brace.rotation.order = 'YXZ';
          brace.rotation.y = th;
          brace.rotation.x = 0.62;
          group.add(brace);
        }
        if (addFrontRail) {
          railPts.push(new THREE.Vector3(Math.sin(th) * rOut, yDeck + railH, Math.cos(th) * rOut));
          deckMidPts.push(new THREE.Vector3(Math.sin(th) * rOut, yDeck + railH * 0.5, Math.cos(th) * rOut));
          if (i % 2 === 0 || i === segs) {
            const post = new THREE.Mesh(
              track(new THREE.CylinderGeometry(0.0068, 0.0068, railH + 0.02, 5)),
              weatheredSteelMat
            );
            post.position.set(Math.sin(th) * rOut, yDeck + railH * 0.5, Math.cos(th) * rOut);
            group.add(post);
          }
        }
      }
      if (addFrontRail && railPts.length >= 2) {
        // Anchor the door-side start of the landing railing cleanly back into the hull wall
        const thA = thStart;
        const twA = treadWidthAt(thA);
        const rInA = rocketRadiusAtY(yDeck) - 0.02;
        const rOutA = rocketRadiusAtY(yDeck) + 0.012 + twA;
        const returnLen = rOutA - rInA;
        const rMidA = (rInA + rOutA) * 0.5;
        for (const rh of [railH, railH * 0.5]) {
          const retBar = new THREE.Mesh(track(new THREE.BoxGeometry(0.016, 0.016, returnLen)), weatheredSteelMat);
          retBar.position.set(Math.sin(thA) * rMidA, yDeck + rh, Math.cos(thA) * rMidA);
          retBar.rotation.y = thA;
          group.add(retBar);
        }
        group.add(
          new THREE.Mesh(
            track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(railPts), 24, 0.010, 6, false)),
            weatheredSteelMat
          )
        );
        group.add(
          new THREE.Mesh(
            track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(deckMidPts), 20, 0.0065, 5, false)),
            weatheredSteelMat
          )
        );
      }
    };

    // 1) Mid-right curved landing deck outside mid-right hatch door (y = 2.02, theta = 0.16..0.76)
    //    Left edge cleanly frames the door; right edge (theta = 0.76) feeds directly into step 0!
    buildArcLanding(2.02, 0.16, 0.76, 6, false);

    // 2) Pure monotonic 3D helical staircase (ZERO reversals, ZERO overlapping steps, ZERO flat front ring!):
    //    - s = 0.00: theta = +0.76, y = 2.02 (flush with right edge of mid-right landing!)
    //    - s = 0.14: theta = +1.78, y = 2.42 (lower-right curved flight rising gracefully around right flank)
    //    - s = 0.25..0.54: rear wrap behind rocket (y = 2.54 -> 2.58, subtle rear catwalk)
    //    - s = 0.56..1.00: crisp diagonal climb across front belly (y = 2.58 -> 2.95 below middle window ->
    //      3.18 cleanly above mid-right door -> 3.60 sweeping wide around upper-right flank ->
    //      4.00 arriving FLUSH at theta = +1.74 onto the curved upper-right awning door landing!)
    const totalSteps = 84;
    const thStart = 0.76;
    const thEnd = Math.PI * 2 + 1.74; // strictly monotonic +7.263 rad (+416°) — NEVER reverses!
    const outerRailPts: THREE.Vector3[] = [];
    const midRailPts: THREE.Vector3[] = [];
    const stringerPts: THREE.Vector3[] = [];

    const stairTheta = (s: number) => thStart + s * (thEnd - thStart);

    const stairY = (s: number) => {
      // Strictly non-decreasing monotonic elevation profile:
      //   s = 0.00 (theta=+0.76): 2.02
      //   s = 0.22 (theta=+2.36): 2.34  (lower-right climb)
      //   s = 0.54 (theta=-1.60): 2.38  (clean rear passage behind hull)
      //   s = 0.74 (theta=-0.16): 2.84  (steep diagonal across front, 0.49m CLEAR below middle window!)
      //   s = 0.82 (theta=+0.45): 3.14  (0.40m CLEAR above mid-right door top frame!)
      //   s = 1.00 (theta=+1.74): 4.00  (arrives FLUSH onto curved upper landing!)
      if (s <= 0.22) {
        const u = s / 0.22;
        return 2.02 + 0.32 * (0.65 * u + 0.35 * smoothstep(0, 1, u));
      }
      if (s <= 0.54) {
        const u = (s - 0.22) / 0.32;
        return 2.34 + 0.04 * u;
      }
      const u = (s - 0.54) / 0.46;
      // Smooth continuous diagonal slope from left flank across front belly & up around right flank to y=4.00!
      return 2.38 + 1.62 * (0.36 * u + 0.64 * Math.pow(u, 1.85));
    };

    for (let i = 0; i <= totalSteps; i++) {
      const s = i / totalSteps;
      const th = stairTheta(s);
      const sy = stairY(s);
      const tw = treadWidthAt(th);
      const rIn = rocketRadiusAtY(sy) + 0.008;
      const rMid = rIn + tw * 0.5;
      const rOut = rIn + tw;

      outerRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy + railH, Math.cos(th) * rOut));
      midRailPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy + railH * 0.5, Math.cos(th) * rOut));
      stringerPts.push(new THREE.Vector3(Math.sin(th) * rOut, sy - 0.016, Math.cos(th) * rOut));

      if (i < totalSteps) {
        const tread = new THREE.Mesh(track(new THREE.BoxGeometry(0.148, 0.024, tw)), deckRustMat);
        tread.position.set(Math.sin(th) * rMid, sy, Math.cos(th) * rMid);
        tread.rotation.y = th;
        tread.castShadow = true;
        tread.receiveShadow = true;
        group.add(tread);

        if (i % 3 === 0 || i === totalSteps - 1) {
          const post = new THREE.Mesh(
            track(new THREE.CylinderGeometry(0.0068, 0.0068, railH + 0.02, 5)),
            weatheredSteelMat
          );
          post.position.set(Math.sin(th) * rOut, sy + railH * 0.5, Math.cos(th) * rOut);
          group.add(post);
        }
        if (i % 5 === 0) {
          const brk = new THREE.Mesh(track(new THREE.BoxGeometry(0.020, 0.020, tw * 0.85)), weatheredSteelMat);
          brk.position.set(Math.sin(th) * (rIn + tw * 0.40), sy - 0.028, Math.cos(th) * (rIn + tw * 0.40));
          brk.rotation.y = th;
          group.add(brk);
        }
      }
    }

    const railCurve = new THREE.CatmullRomCurve3(outerRailPts);
    const railTube = new THREE.Mesh(track(new THREE.TubeGeometry(railCurve, 96, 0.010, 6, false)), weatheredSteelMat);
    railTube.castShadow = true;
    group.add(railTube);

    const midRailTube = new THREE.Mesh(
      track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(midRailPts), 84, 0.0065, 5, false)),
      weatheredSteelMat
    );
    group.add(midRailTube);

    const strCurve = new THREE.CatmullRomCurve3(stringerPts);
    const strTube = new THREE.Mesh(track(new THREE.TubeGeometry(strCurve, 96, 0.018, 6, false)), weatheredSteelMat);
    strTube.castShadow = true;
    group.add(strTube);

    // 3) Upper-right curved arc landing deck wrapping cleanly from the awning door (theta = 0.64)
    //    around to meet the top stair tread flush at theta = 1.74, y = 4.00, with continuous guardrail!
    buildArcLanding(4.00, 0.64, 1.74, 10, true);
  }

  // =========================================================================
  // 7. MULTI-SCALE ANGULAR CRAG BOULDERS & WORN CURVED FLAGSTONE ENTRY STEPS
  // =========================================================================
  scene.add(group);
  group.updateMatrixWorld(true);

  const cragGroup = new THREE.Group();
  cragGroup.name = 'rocketCragAndSteps';
  const rng = mulberry32(77319);

  // Tightly clustered multi-scale jagged granite crag boulders hugging the rocket base & fins
  const boulderSpecs: Array<[number, number, number, number, number, number]> = [
    // Prominent rocky bluff flanking left side of rocket base & left fin
    [5.18,  0.32, 0.68, 0.96, 0.62, 0.16],
    [5.40, -0.52, 0.72, 1.08, 0.68, 0.14],
    [4.88,  0.96, 0.48, 0.56, 0.46, 0.14],
    [5.42,  1.22, 0.34, 0.34, 0.32, 0.10],
    // Crag outcrops on front-right & right flank (under smoke drift!)
    [7.52,  0.92, 0.72, 0.86, 0.64, 0.14],
    [7.24,  1.66, 0.54, 0.62, 0.52, 0.12],
    [7.78,  0.08, 0.74, 0.94, 0.64, 0.12],
    [7.88,  1.45, 0.46, 0.52, 0.44, 0.10],
    [6.94, -1.16, 0.78, 0.96, 0.70, 0.12],
    [5.86, -1.24, 0.66, 0.84, 0.62, 0.14],
    // Smaller tumbled crag stones tucking fins & stairs seamlessly into mossy turf
    [6.15,  1.48, 0.30, 0.28, 0.28, 0.08],
    [7.46,  2.16, 0.36, 0.34, 0.34, 0.08],
    [6.82,  2.05, 0.28, 0.24, 0.26, 0.08],
    [5.28,  1.68, 0.30, 0.26, 0.28, 0.08],
  ];
  boulderSpecs.forEach(([bx, bz, sx, sy, sz, sink], i) => {
    const bGeo = track(createFracturedRockGeo(1.0, 9100 + i * 37, 3, 0.64));
    const bMesh = new THREE.Mesh(bGeo, cragRockMat);
    const by = getTerrainHeight(bx, bz) - sink;
    bMesh.position.set(bx, by + sy * 0.34, bz);
    bMesh.scale.set(sx, sy, sz);
    bMesh.rotation.set((rng() - 0.5) * 0.32, rng() * Math.PI * 2, (rng() - 0.5) * 0.32);
    bMesh.castShadow = true;
    bMesh.receiveShadow = true;
    cragGroup.add(bMesh);
  });

  // 8 weathered mossy fieldstone steps curving organically down from rocket engine base to meadow path!
  const stepMat = applyTriplanarPBR(
    track(
      new THREE.MeshStandardMaterial({
        color: 0xa69d8b,
        roughness: 0.91,
        metalness: 0.02,
        envMapIntensity: 0.32,
      })
    ),
    {
      procMode: 'rock',
      scale: 2.0,
      bumpStrength: 0.92,
      pbrNormalScale: 0.94,
      pbrGain: 1.08,
      topMoss: 0.22,
      mossSlope: 0.68,
      microGrain: 0.34,
      groundBlend: 0.58,
      groundBlendHeight: 0.06,
      pbrSet: textures.pbr.naturalStone,
    }
  );
  const stepCount = 8;
  for (let s = 0; s < stepCount; s++) {
    const f = s / (stepCount - 1);
    const sx = 6.22 - f * 0.64 + Math.sin(f * Math.PI) * 0.14;
    const sz = 1.04 + f * 1.72;
    const sy = getTerrainHeight(sx, sz) + 0.025;
    const sw = 0.86 + f * 0.20 + (rng() - 0.5) * 0.08;
    const stGeo = track(new THREE.BoxGeometry(sw, 0.095, 0.22));
    const stMesh = new THREE.Mesh(stGeo, stepMat);
    stMesh.position.set(sx, sy, sz);
    stMesh.rotation.set((rng() - 0.5) * 0.04, -0.34 + f * 0.18 + (rng() - 0.5) * 0.06, (rng() - 0.5) * 0.04);
    stMesh.castShadow = true;
    stMesh.receiveShadow = true;
    cragGroup.add(stMesh);
  }
  scene.add(cragGroup);

  // =========================================================================
  // 8. REAL 3D SCULPTED VEINED BOTANICAL IVY OVERGROWTH (2 draw calls: stems + 3-lobed veined sprigs!)
  // =========================================================================
  {
    const ivyRng = mulberry32(61423);
    const stemMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x3b3324,
        roughness: 0.92,
        metalness: 0.0,
      })
    );
    const ivySprigGeo = track(createBotanicalIvySprigGeo());
    const ivyLeafMat = createBotanicalIvyLeafMaterial(track);

    const ivyMats: THREE.Matrix4[] = [];
    const ivyCols: THREE.Color[] = [];
    const stemGeos: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const outN = new THREE.Vector3();
    const tmpQ = new THREE.Quaternion();
    const jitE = new THREE.Euler();
    const jitQ = new THREE.Quaternion();

    // Keep glowing window panes & hatch doors cleanly unobstructed by ivy!
    const nearWindow = (y: number, th: number): boolean => {
      const wrapD = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
      if (Math.abs(y - 4.42) < 0.28 && wrapD(th, -0.05) < 0.36) return true; // upper glowing window
      if (Math.abs(y - 3.48) < 0.30 && wrapD(th, -0.15) < 0.34) return true; // mid glowing window
      if (Math.abs(y - 1.44) < 0.46 && wrapD(th, -0.18) < 0.30) return true; // lower front door
      if (Math.abs(y - 4.32) < 0.42 && wrapD(th, 0.88) < 0.38) return true;  // upper-right awning door!
      if (Math.abs(y - 2.40) < 0.42 && wrapD(th, 0.45) < 0.34) return true;  // mid-right hatch door!
      return false;
    };

    interface IvyZone {
      yTop: number;
      yBot: number;
      thMin: number;
      thMax: number;
      stems: number;
      hanging?: boolean;
      outOffset?: number;
      sprigsPerStep?: number;
    }

    // Five natural English ivy overgrowth curtains tuned tightly to crop_rocket.png:
    const zones: IvyZone[] = [
      // Zone A: Delicate thin ivy runner climbing along the far-left edge of the nose cone
      { yTop: 5.56, yBot: 4.66, thMin: -1.32, thMax: -0.78, stems: 3, sprigsPerStep: 2 },
      // Zone B: Lush emerald cascade draping between upper window & upper-right door down over spiral stairs
      { yTop: 4.24, yBot: 2.94, thMin: 0.14, thMax: 0.72, stems: 10, sprigsPerStep: 3 },
      // Zone C: Restrained left-flank tendrils creeping down below the viewing balcony onto the left fin
      { yTop: 3.62, yBot: 1.40, thMin: -1.26, thMax: -0.58, stems: 6, sprigsPerStep: 2 },
      // Zone D: Dense hanging ivy curtain spilling below mid-right landing behind the front-right fin
      { yTop: 2.04, yBot: 0.50, thMin: 0.24, thMax: 0.90, stems: 9, hanging: true, outOffset: 0.08, sprigsPerStep: 3 },
      // Zone E: Rear-flank climbing vines for 360° visual richness
      { yTop: 4.35, yBot: 1.55, thMin: 2.10, thMax: 3.40, stems: 5, sprigsPerStep: 2 },
    ];

    for (const z of zones) {
      for (let s = 0; s < z.stems; s++) {
        const frac = z.stems === 1 ? 0.5 : s / (z.stems - 1);
        const thBase = z.thMin + (z.thMax - z.thMin) * frac + (ivyRng() - 0.5) * 0.08;
        const y0 = z.yTop - ivyRng() * 0.18;
        const y1 = z.yBot + ivyRng() * 0.28;
        const pts: THREE.Vector3[] = [];
        const segs = 13;
        const swayPhase = ivyRng() * Math.PI * 2;
        const perStep = z.sprigsPerStep ?? 3;

        for (let k = 0; k <= segs; k++) {
          const t = k / segs;
          const y = y0 + (y1 - y0) * t;
          const th = thBase + Math.sin(t * 5.0 + swayPhase) * 0.10;
          const rHull = rocketRadiusAtY(y);
          const rOut = z.hanging
            ? rHull + (z.outOffset ?? 0.05) + Math.sin(t * Math.PI) * 0.12
            : rHull + 0.024 + (ivyRng() - 0.5) * 0.012;
          pts.push(new THREE.Vector3(Math.sin(th) * rOut, y, Math.cos(th) * rOut));

          if (!nearWindow(y, th)) {
            for (let c = 0; c < perStep; c++) {
              const jTh = th + (ivyRng() - 0.5) * 0.11;
              const jY = y + (ivyRng() - 0.5) * 0.09;
              const jR = rOut + 0.015 + ivyRng() * 0.038;
              outN.set(Math.sin(jTh), 0.12, Math.cos(jTh)).normalize();
              tmpQ.setFromUnitVectors(zAxis, outN);
              jitE.set((ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 0.65, (ivyRng() - 0.5) * 1.1);
              jitQ.setFromEuler(jitE);
              tmpQ.multiply(jitQ);

              dummy.position.set(Math.sin(jTh) * jR, jY, Math.cos(jTh) * jR);
              dummy.quaternion.copy(tmpQ);
              const sc = (0.95 + ivyRng() * 0.58) * (1.0 - t * 0.18);
              dummy.scale.set(sc, sc * (0.95 + ivyRng() * 0.25), sc);
              dummy.updateMatrix();
              ivyMats.push(dummy.matrix.clone());
              // Restrained dark English-ivy forest-olive tones matching crop_rocket.png
              ivyCols.push(
                new THREE.Color().setHSL(
                  0.235 + ivyRng() * 0.042,
                  0.42 + ivyRng() * 0.14,
                  0.15 + (1 - t) * 0.08 + ivyRng() * 0.05
                )
              );
            }
          }
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        stemGeos.push(new THREE.TubeGeometry(curve, 14, 0.012, 4, false));
      }
    }

    if (stemGeos.length > 0) {
      const mergedStems = mergeGeometries(stemGeos, false);
      for (const g of stemGeos) g.dispose();
      if (mergedStems) {
        track(mergedStems);
        const stemMesh = new THREE.Mesh(mergedStems, stemMat);
        stemMesh.name = 'rocketIvyStems';
        group.add(stemMesh);
      }
    }

    const ivyInst = new THREE.InstancedMesh(ivySprigGeo, ivyLeafMat, ivyMats.length);
    ivyInst.name = 'rocketIvySculptedLeaves';
    ivyInst.castShadow = false;
    ivyInst.receiveShadow = true;
    for (let i = 0; i < ivyMats.length; i++) {
      ivyInst.setMatrixAt(i, ivyMats[i]);
      ivyInst.setColorAt(i, ivyCols[i]);
    }
    ivyInst.instanceMatrix.needsUpdate = true;
    if (ivyInst.instanceColor) ivyInst.instanceColor.needsUpdate = true;
    group.add(ivyInst);
  }

  // =========================================================================
  // 9. WARM MODERN GARDEN PATH BOLLARD LIGHTS
  // =========================================================================
  const bollardLampMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffe4aa,
      emissive: new THREE.Color(0xffb44a),
      emissiveIntensity: 2.2,
      roughness: 0.22,
    })
  );
  const bollardBodyMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x453528,
      roughness: 0.72,
      metalness: 0.35,
    })
  );
  const bollardSpots: Array<[number, number]> = [
    [4.65, 2.38],
    [5.35, 3.68],
    [7.25, 4.92],
    [-0.52, 2.15],
  ];
  const bollardLights: THREE.PointLight[] = [];
  const bollardGroup = new THREE.Group();
  bollardGroup.name = 'modernPathBollards';
  for (let i = 0; i < bollardSpots.length; i++) {
    const [bx, bz] = bollardSpots[i];
    const by = getTerrainHeight(bx, bz);
    const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.040, 0.046, 0.34, 8)), bollardBodyMat);
    post.position.set(bx, by + 0.14, bz);
    post.castShadow = true;
    bollardGroup.add(post);
    const glow = new THREE.Mesh(track(new THREE.CylinderGeometry(0.042, 0.042, 0.092, 8)), bollardLampMat);
    glow.position.set(bx, by + 0.33, bz);
    bollardGroup.add(glow);
    const cap = new THREE.Mesh(track(new THREE.CylinderGeometry(0.050, 0.050, 0.026, 8)), bollardBodyMat);
    cap.position.set(bx, by + 0.39, bz);
    bollardGroup.add(cap);
    if (i === 0 || i === 1) {
      const pt = new THREE.PointLight(0xffa642, 0.22, 2.2, 2.0);
      pt.position.set(bx, by + 0.42, bz);
      bollardGroup.add(pt);
      bollardLights.push(pt);
    }
  }
  scene.add(bollardGroup);
  mergeStaticRocketMeshes(bollardGroup, track);

  const chimneyTopWorld = new THREE.Vector3(stackX, stackBaseY + stackH + 0.06, stackZ).applyMatrix4(
    group.matrixWorld
  );

  // Night-only warm cabin spillover light (kept at 0.0 in daylight so it never splashes fake orange glare onto the metal hull!)
  const rocketCabinLight = new THREE.PointLight(0xff9c3e, 0.0, 3.6, 2.0);
  rocketCabinLight.position.set(0.0, 2.6, 1.45);
  group.add(rocketCabinLight);

  mergeStaticRocketMeshes(group, track);
  mergeStaticRocketMeshes(cragGroup, track);

  let nightAmt = 0;

  return {
    group,
    chimneyTopWorld,
    rocketRadiusAtY,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      windowGlowMat.emissiveIntensity = 1.12 + nightE * 3.1;
      bollardLampMat.emissiveIntensity = 2.2 + nightE * 3.8;
      rocketCabinLight.intensity = nightE * 3.4;
      rocketCabinLight.distance = 3.6 + nightE * 3.2;
      for (const bl of bollardLights) {
        bl.intensity = 0.22 + nightE * 2.4;
        bl.distance = 2.2 + nightE * 2.2;
      }
    },
    update: (time: number, _dt: number) => {
      const flicker = 1.0 + Math.sin(time * 2.4) * 0.03 + Math.cos(time * 4.1) * 0.015;
      rocketCabinLight.intensity = nightAmt * 3.4 * flicker;
    },
  };
}
