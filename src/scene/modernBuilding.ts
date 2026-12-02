import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LAYOUT } from './layout';
import { fbm2D, mulberry32, smoothstep } from './noise';
import { getTerrainHeight } from './terrain';
import { type WaterMaterial } from './water';
import type { ParticleField } from './particles';
import type { ProceduralTextureSet } from './textures';
import { createCrossedLeafGeo } from './architecture';
import { buildCastleBotanicalIvy } from './botanicalIvy';
import { applyTriplanarPBR, createFracturedRockGeo } from './triplanarPBR';
import { buildHouseRaven, type RavenPerch } from './raven';

export interface ModernBuildingHandle {
  group: THREE.Group;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

/** Converts a scalar heightfield (0..1) into a crisp tangent-space RGB normal map via wrapped Sobel filter. */
function heightToNormalCanvas(heights: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const at = (x: number, y: number) => heights[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = at(x - 1, y - 1), tc = at(x, y - 1), tr = at(x + 1, y - 1);
      const ml = at(x - 1, y),                        mr = at(x + 1, y);
      const bl = at(x - 1, y + 1), bc = at(x, y + 1), br = at(x + 1, y + 1);
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const dz = 1.0;
      const inv = 1.0 / Math.hypot(dx, dy, dz);
      const idx = (y * size + x) * 4;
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
 * Generates silky-smooth fair-faced architectural cast concrete PBR maps matched to reference_modern.jpg:
 *   - Albedo: pale warm alabaster/limestone architectural concrete (#d8d4cb .. #e6e2da) with soft silky
 *     mineral clouding, whisper-faint formwork panel seams & delicate subtle tie-rod dimples (ZERO harsh grit!)
 *   - NormalMap: gentle low-amplitude tangent-space relief so concrete reads smooth, architectural & clean.
 *   - RoughnessMap: soft satin-matte architectural cast finish (0.72..0.82).
 */
function createBoardConcreteTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = 512;
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);

  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rCtx = rghCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const heights = new Float32Array(size * size);

  // Broad architectural cast-in-place panel courses (4 large smooth panels, NOT busy wood planks!)
  const panelCount = 4;
  const panelH = size / panelCount;

  for (let y = 0; y < size; y++) {
    const panelIdx = Math.floor(y / panelH);
    const localY = (y % panelH) / panelH;
    const seamDist = Math.min(localY, 1 - localY);
    const hSeam = 1.0 - smoothstep(0.0, 0.012, seamDist);
    const panelHash = (((Math.sin(panelIdx * 12.9898 + 4.1) * 43758.5453) % 1) + 1) % 1;
    const panelShift = (panelIdx % 2) * 0.5;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const au = u * Math.PI * 2;
      const av = v * Math.PI * 2;
      const cu = Math.cos(au), su = Math.sin(au);
      const cv = Math.cos(av), sv = Math.sin(av);

      // Soft silky troweled architectural concrete clouding (low contrast, painterly mineral blend)
      const macro = fbm2D(cu * 1.2 + cv * 0.6 + 3.1, su * 1.2 + sv * 0.6 - 1.9, 3, 41);
      const mid = fbm2D(cu * 3.2 - sv * 1.6 + 7.2, su * 3.2 + cv * 1.6 + 2.4, 3, 73);
      const fine = fbm2D(cu * 11.0 + cv * 5.0, su * 11.0 + sv * 5.0, 2, 109);
      const rainWash = fbm2D(cu * 5.5 + 1.3, sv * 0.9 + 5.7, 2, 137);

      // Whisper-subtle vertical panel joint
      const buttPhase = ((u * 2.0 + panelShift) % 1.0 + 1.0) % 1.0;
      const vSeam = 1.0 - smoothstep(0.0, 0.006, Math.min(buttPhase, 1.0 - buttPhase));

      // Delicate subtle architectural tie-rod dimples (small & understated)
      const tieU = (((u * 2.0 + (panelIdx % 2) * 0.5 + 0.25) % 1.0) + 1.0) % 1.0 - 0.5;
      const tieV = localY - 0.5;
      const tieR = Math.hypot(tieU * 2.0, tieV * 0.95);
      const tieHole = 1.0 - smoothstep(0.010, 0.024, tieR);

      const seamMask = Math.max(hSeam, vSeam * 0.65);
      // Smooth architectural fair-faced warm-grey concrete (#c9c4bb .. #dbd6ce) with rich velvety midtones!
      let shade = 0.77 + (macro - 0.5) * 0.12 + (mid - 0.5) * 0.05 + (fine - 0.5) * 0.025;
      shade += (panelHash - 0.5) * 0.024;
      shade -= (rainWash - 0.5) * 0.036;
      shade -= seamMask * 0.055;
      shade -= tieHole * 0.10;

      const warmShift = (macro - 0.5) * 0.025;
      const r = Math.max(0, Math.min(255, Math.round(shade * (244 + warmShift * 26))));
      const g = Math.max(0, Math.min(255, Math.round(shade * (238 + warmShift * 14))));
      const b = Math.max(0, Math.min(255, Math.round(shade * (226 - warmShift * 16))));

      const hVal = 0.56 + (mid - 0.5) * 0.06 + (fine - 0.5) * 0.04 - seamMask * 0.16 - tieHole * 0.22;
      heights[y * size + x] = Math.max(0, Math.min(1, hVal));

      const rough = Math.max(
        0,
        Math.min(255, Math.round((0.74 + (macro - 0.5) * 0.08 + (fine - 0.5) * 0.05 + seamMask * 0.08) * 255))
      );

      const idx = (y * size + x) * 4;
      cImg.data[idx] = r;
      cImg.data[idx + 1] = g;
      cImg.data[idx + 2] = b;
      cImg.data[idx + 3] = 255;

      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normCanvas = heightToNormalCanvas(heights, size, 1.35);

  const prep = (canvas: HTMLCanvasElement, srgb: boolean) => {
    const tex = track(new THREE.CanvasTexture(canvas));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 8;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: prep(colCanvas, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rghCanvas, false),
  };
}

/**
 * Mask for rain streaks. u runs along a wall (tiles every 1.25 units); v runs DOWN from the top edge
 * of a cast piece (0.7 units per tile), so each run is painted whole: a crisp core that wanders,
 * narrows and ends in a rounded tip. At walking distance a noise band reads as a blurred curtain;
 * a painted run reads as a stain.
 *   R = the runs, G = wide wash columns, B = fine dirt grain (1.2 mm texels).
 * It is a mipped texture, not shader lines, because thin repeated lines crawl when the walker moves.
 */
function createWeatherStreakTexture(track: <T extends { dispose: () => void }>(obj: T) => T): THREE.DataTexture {
  const W = 1024;
  const H = 512;
  const hash = (i: number, j: number, seed: number) => {
    let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  // Value noise on a lattice of `px` x `py` cells that wraps, so the texture tiles.
  const vnoise = (x: number, y: number, px: number, py: number, seed: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const x0 = ((xi % px) + px) % px, x1 = (x0 + 1) % px;
    const y0 = ((yi % py) + py) % py, y1 = (y0 + 1) % py;
    const a = hash(x0, y0, seed), b = hash(x1, y0, seed);
    const c = hash(x0, y1, seed), d = hash(x1, y1, seed);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };

  // --- R: paint each run from the edge (row 0) down ---
  const runs = new Float32Array(W * H);
  const rng = mulberry32(9127);
  const maxLen = H * 0.86; // every run ends before the tile repeats
  const paintRun = (x0: number, len: number, halfW: number, amp: number, id: number) => {
    for (let y = 0; y < len; y++) {
      const t = y / len;
      const xc = x0 + (vnoise(y / 46, id * 0.37, 64, 64, 17) - 0.5) * 16 * t;
      const w = Math.max(0.7, halfW * (1 - 0.72 * Math.pow(t, 1.3)));
      // Strong under the edge, thinner on the way, a crisp rounded tip; it breaks up along the way.
      const a =
        amp * (0.38 + 0.62 * (1 - t)) * (1 - smoothstep(0.93, 1.0, t)) * (0.7 + 0.3 * vnoise(y / 7, id * 0.61, 128, 64, 29));
      const reach = Math.ceil(w * 2.2);
      for (let dx = -reach; dx <= reach; dx++) {
        const x = (((Math.round(xc) + dx) % W) + W) % W;
        const q = (Math.round(xc) + dx - xc) / w;
        const val = a * Math.exp(-q * q * 1.6);
        const idx = y * W + x;
        runs[idx] = 1 - (1 - runs[idx]) * (1 - val);
      }
    }
  };
  for (let n = 0; n < 62; n++) {
    // Mostly short, narrow runs; a few long ones. Runs come in loose groups, with clean wall between.
    const len = (0.08 + 0.92 * Math.pow(rng(), 2.6)) * maxLen;
    const halfW = 0.9 + Math.pow(rng(), 2.6) * 6.5;
    const x0 = (Math.floor(rng() * 9) / 9 + (rng() - 0.5) * 0.085) * W;
    paintRun(x0, len, halfW, 0.30 + 0.60 * rng(), n);
  }
  for (let n = 0; n < 14; n++) {
    paintRun(rng() * W, (0.55 + 0.45 * rng()) * maxLen, 16 + rng() * 22, 0.16 + 0.14 * rng(), 200 + n);
  }

  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const wash = vnoise(u * 5, v * 2, 5, 2, 71) * 0.6 + vnoise(u * 20, v * 2, 20, 2, 83) * 0.4;
      const grain =
        vnoise(u * 128, v * 64, 128, 64, 97) * 0.34 +
        vnoise(u * 256, v * 128, 256, 128, 101) * 0.36 +
        vnoise(u * 512, v * 256, 512, 256, 113) * 0.30;
      const idx = (y * W + x) * 4;
      data[idx] = Math.round(Math.min(1, runs[y * W + x]) * 255);
      data[idx + 1] = Math.round(wash * 255);
      data[idx + 2] = Math.round(grain * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = track(new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType));
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ages a concrete material: the building has stood through some decades of weather.
 * Every stain has a cause and none is green:
 *   - rain runs hang from the top edge of each cast piece (`aAge.x`, set in the merge step),
 *   - soil splash spatters up from the ground (`aAge.y` = height above the terrain),
 *   - tall faces (`aAge.z` = height of the piece) also carry wide, faint washes,
 *   - `aAge.w` is a random offset per piece, so two edges never show the same runs,
 *   - dust settles on flat tops, and the pale body has faded unevenly,
 *   - some tie-rod holes weep a short rust stain.
 * Faces that rain runs do not reach have their own causes:
 *   - the pour joints of a tall face leak: short dark runs below a joint, and pale lime bloom in places,
 *   - grime gathers at the foot of a tall piece that stands on a slab (`aAge.z - aAge.x` = height above its base),
 *   - puddles on flat tops dry to a darker patch with a tide line, and grit collects there.
 * Cost per fragment: 5 texture fetches and two octaves of 3D value noise.
 * `streakAmt` / `splashAmt` scale the two main stains (0 = none, 1 = full).
 */
function applyConcreteWeathering(
  mat: THREE.MeshStandardMaterial,
  streakTex: THREE.DataTexture,
  streakAmt: number,
  splashAmt: number
): void {
  mat.userData.weathered = true;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uAgeTex = { value: streakTex };
    shader.uniforms.uAgeAmt = { value: new THREE.Vector2(streakAmt, splashAmt) };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aAge;
        varying vec4 vAge;
        varying vec3 vAgePos;
        varying vec3 vAgeNrm;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAge = aAge;
        vAgePos = position;
        vAgeNrm = normal;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uAgeTex;
        uniform vec2 uAgeAmt;
        varying vec4 vAge;
        varying vec3 vAgePos;
        varying vec3 vAgeNrm;
        float ageHash(vec3 p) {
          p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float ageNoise3(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(ageHash(i), ageHash(i + vec3(1.0, 0.0, 0.0)), f.x),
                mix(ageHash(i + vec3(0.0, 1.0, 0.0)), ageHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
            mix(mix(ageHash(i + vec3(0.0, 0.0, 1.0)), ageHash(i + vec3(1.0, 0.0, 1.0)), f.x),
                mix(ageHash(i + vec3(0.0, 1.0, 1.0)), ageHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
            f.z);
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        {
          vec3 ageN = normalize(vAgeNrm);
          vec3 ageA = abs(ageN);
          float wall = 1.0 - smoothstep(0.30, 0.70, ageA.y);
          float top = smoothstep(0.55, 0.90, ageN.y);
          // Broad patchiness in true 3D: no projection seam on the curved slabs.
          float blotch = ageNoise3(vAgePos * 1.15) * 0.65 + ageNoise3(vAgePos * 3.4 + 7.3) * 0.35;

          // Streak mask: u along the wall, v down from the piece's top edge. Blended between the
          // two wall axes for curved faces.
          float drip = vAge.x;
          vec2 bw = ageA.xz * ageA.xz;
          bw /= max(bw.x + bw.y, 1e-4);
          float sv = drip * 1.4286;
          // One tile would repeat every 1.25 units and on every edge. Two layers at unrelated scales,
          // each shown only where the other layer's wash column is strong, never line up again; and
          // each cast piece (vAge.w) starts at its own place in the tile. The 0.30-0.50 gate shows a
          // layer on 79 % of the wall, so the clean stretches are short.
          float po = vAge.w;
          // A flat top has no drip distance: there the first fetch reads the mask in the ground plane
          // (same texel size on both axes), so tops get real grain at no extra fetch.
          float topSel = step(0.70, ageN.y);
          vec2 bwS = mix(bw, vec2(1.0, 0.0), topSel);
          vec3 sa = texture2D(uAgeTex, vec2(vAgePos.z * 0.8 + po, mix(sv, vAgePos.x * 1.6, topSel))).rgb * bwS.x
                  + texture2D(uAgeTex, vec2(vAgePos.x * 0.8 + po + 0.37, sv)).rgb * bwS.y;
          vec3 sb = texture2D(uAgeTex, vec2(vAgePos.z * 0.57 - po * 1.7 + 0.61, sv * 0.83)).rgb * bw.x
                  + texture2D(uAgeTex, vec2(vAgePos.x * 0.57 - po * 1.7 + 0.13, sv * 0.83)).rgb * bw.y;
          float runA = sa.r * smoothstep(0.30, 0.50, sb.g) * (1.0 - smoothstep(0.60, 0.70, drip));
          float runB = sb.r * smoothstep(0.30, 0.50, sa.g) * (1.0 - smoothstep(0.74, 0.84, drip));
          vec3 st = vec3(max(runA, runB), clamp((sa.g + sb.g) * 0.7 - 0.2, 0.0, 1.0), sa.b);
          // The grain erodes every stain edge into specks; on the faces between wall and top it is flat.
          float grain = mix(0.5, smoothstep(0.32, 0.68, st.b), max(wall, topSel));

          // Some stretches of wall stay clean.
          float run = st.r * (0.40 + 0.80 * blotch);
          // Dirt band under each top edge; its depth changes along the wall, and the runs leave it.
          float lip = (1.0 - smoothstep(0.0, 0.015 + 0.085 * st.g * st.g, drip)) * (0.45 + 0.55 * st.g);
          // Wide, faint washes run most of the way down a tall face only.
          float wash = smoothstep(0.42, 0.74, st.g) * (1.0 - smoothstep(0.1, 1.9, drip))
                     * (0.35 + 0.65 * blotch) * smoothstep(0.45, 1.1, vAge.z);
          // Pour joints of a tall face leak. The mask restarts at each joint (v = distance below it),
          // each joint row starts at its own place and leaks at its own strength.
          // textureGrad with the gradients of the unbroken coordinate: fract() would give a mip seam.
          float tall = smoothstep(0.45, 1.1, vAge.z);
          float jRun = 0.0;
          float lime = 0.0;
          #ifdef USE_MAP
          {
            float jq = (1.0 - vMapUv.y) * 4.0;
            float dj = fract(jq) * 0.368;
            float jRow = floor(jq);
            vec2 jCont = vec2(vMapUv.x * 0.94, jq * 0.5257);
            vec3 sj = textureGrad(uAgeTex, vec2(jCont.x + jRow * 0.618 + po, dj * 1.4286), dFdx(jCont), dFdy(jCont)).rgb;
            float jWet = 0.45 + 0.55 * fract(sin(jRow * 91.7 + po * 37.0) * 43758.5453);
            jRun = sj.r * jWet * tall * smoothstep(0.004, 0.012, dj) * (1.0 - smoothstep(0.24, 0.34, dj))
                 * (0.40 + 0.80 * blotch);
            // Where the wash column is strong the leak carries lime: the run dries pale, not dark.
            lime = jRun * smoothstep(0.56, 0.70, sj.g);
            jRun -= lime;
          }
          #endif
          float streakRaw = run * 0.90 + lip * 0.60 + wash * 0.40 + jRun * 1.10;
          float streak = wall * smoothstep(0.05, 0.75, streakRaw * (0.35 + 1.3 * grain));
          lime = wall * smoothstep(0.05, 0.60, lime * (0.35 + 1.3 * grain));

          // Grime at the foot of a tall piece that stands on a slab: dust and splash-back gather in the
          // corner. Near the ground the soil splash below does this, so the foot band stays out of it.
          float footRaw = (1.0 - clamp((vAge.z - vAge.x) / (0.03 + 0.07 * blotch), 0.0, 1.0))
                        * tall * smoothstep(0.16, 0.30, vAge.y);
          float foot = wall * smoothstep(0.18, 0.80, footRaw * (0.40 + 1.2 * grain) + footRaw * footRaw * 0.35);

          // Rain throws soil up the first 20-70 cm of wall: dense at the ground line, specks above.
          float splashRaw = 1.0 - clamp(vAge.y / (0.07 + 0.16 * blotch), 0.0, 1.0);
          float splash = smoothstep(0.18, 0.80, splashRaw * (0.40 + 1.2 * grain) + splashRaw * splashRaw * 0.35);
          splash *= mix(0.5, 1.0, wall);
          float pool = top * smoothstep(0.42, 0.75, blotch);
          // Puddles on a flat top dry to a darker patch with a broken tide line; grit collects in specks.
          float tide = (1.0 - smoothstep(0.0, 0.028, abs(blotch - 0.54))) * (0.35 + 0.95 * grain);
          pool += top * (smoothstep(0.50, 0.58, blotch) * 0.70 + tide * 1.30 + smoothstep(0.62, 0.80, st.b) * 0.80);

          vec3 body = diffuseColor.rgb * mix(vec3(1.0), vec3(0.84, 0.81, 0.76), smoothstep(0.25, 0.80, blotch));
          // Soot from the rain is near neutral; the soil at the base is browner and lighter.
          body = mix(body, body * vec3(0.40, 0.375, 0.34), clamp((streak + foot * 0.90) * uAgeAmt.x + pool * 0.35, 0.0, 1.0));
          // Lime bloom is the concrete's own tone, lighter; the cap keeps it under white.
          body = mix(body, min(body * 1.20 + 0.02, vec3(0.90)), lime * 0.55 * uAgeAmt.x);
          body = mix(body, body * vec3(0.52, 0.46, 0.38), clamp(splash * uAgeAmt.y, 0.0, 1.0));

          #ifdef USE_MAP
          // Rust weep under a tie-rod hole. The hole grid is the one painted in createBoardConcreteTextures;
          // floor() of the unwrapped UV gives each hole on the building its own length and strength.
          vec2 tq = vec2(vMapUv.x * 2.0, (1.0 - vMapUv.y) * 4.0);
          float panel = floor(tq.y);
          float tx = tq.x + mod(panel, 2.0) * 0.5 + 0.25;
          float du = (fract(tx) - 0.5) * 0.735;       // scene units across the hole
          float dv = (fract(tq.y) - 0.5) * 0.368;     // scene units below the hole
          float hh = fract(sin(dot(vec2(floor(tx), panel), vec2(127.1, 311.7))) * 43758.5453);
          float weepLen = 0.035 + 0.11 * fract(hh * 7.31);
          float t = clamp(dv / weepLen, 0.0, 1.0);
          float halfW = mix(0.0075, 0.002, t);
          float aa = max(fwidth(vMapUv.x) * 1.47, 1e-5);
          float weep = (1.0 - smoothstep(halfW - aa, halfW + aa, abs(du))) * min(1.0, 2.0 * halfW / aa);
          weep *= smoothstep(-0.004, 0.006, dv) * (1.0 - t) * step(0.42, hh) * wall;
          body = mix(body, body * vec3(0.74, 0.52, 0.36), weep * (0.35 + 0.45 * hh));
          #endif

          diffuseColor.rgb = body;
        }`
      );
  };
  mat.customProgramCacheKey = () => 'concrete_weathered_v7';
}

/**
 * Generates crisp architectural warm honey-oak plank flooring (albedo + normalMap + roughnessMap)
 * with staggered butt joints, cathedral grain lines, and subtle satin oil finish variation.
 */
function createWarmOakInteriorTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = 512;
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);

  const rghCanvas = document.createElement('canvas');
  rghCanvas.width = size;
  rghCanvas.height = size;
  const rCtx = rghCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const heights = new Float32Array(size * size);

  const planks = 12;
  const pW = size / planks;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Periodic coordinates along Y so wood grain tiles 100% seamlessly with zero horizontal repeat seam
    const vyA = Math.sin(v * Math.PI * 2) * 0.95;
    const vyB = Math.cos(v * Math.PI * 2) * 0.95;
    for (let x = 0; x < size; x++) {
      const pIdx = Math.floor(x / pW);
      const localX = (x % pW) / pW;
      const pSeed = (((Math.sin(pIdx * 19.3 + 2.7) * 43758.5453) % 1) + 1) % 1;
      const rawBoard = v * 2.0 + pSeed * 1.7;
      const buttV = ((rawBoard % 1.0) + 1.0) % 1.0;
      // Crisp hairline micro-bevel plank joints (flat sanded hardwood, NOT deep embossed bricks!)
      const seamX = 1.0 - smoothstep(0.0, 0.018, Math.min(localX, 1 - localX));
      const seamY = 1.0 - smoothstep(0.0, 0.0055, Math.min(buttV, 1 - buttV));
      const seam = Math.max(seamX, seamY * 0.85);

      // Modulo 2 board slot so plank tone wraps seamlessly across the v=0/1 tile boundary
      const boardSlot = ((Math.floor(rawBoard) % 2) + 2) % 2;
      const boardId = pIdx * 7 + boardSlot;
      const bTone = (((Math.sin(boardId * 41.7 + 1.3) * 43758.5453) % 1) + 1) % 1;
      // Realistic cathedral wood grain rings stretched smoothly along Y (seamless periodic sampling)
      const gBase = fbm2D(localX * 4.8 + boardId * 3.1 + vyA * 0.55, vyB * 1.35 + boardId * 1.7, 3, 211);
      const rings = Math.sin((localX * 8.5 + gBase * 5.8) * Math.PI) * 0.5 + 0.5;
      const fiber = fbm2D(x * 0.28 + boardId, vyA * 3.6 + vyB * 3.6 + boardId * 2.1, 2, 317);

      const tone = 0.74 + (bTone - 0.5) * 0.14 + (rings - 0.5) * 0.12 + (fiber - 0.5) * 0.06 - seam * 0.26;
      const idx = (y * size + x) * 4;
      cImg.data[idx] = Math.max(0, Math.min(255, Math.round(tone * 246)));
      cImg.data[idx + 1] = Math.max(0, Math.min(255, Math.round(tone * 188)));
      cImg.data[idx + 2] = Math.max(0, Math.min(255, Math.round(tone * 106)));
      cImg.data[idx + 3] = 255;

      // Flat sanded oak planks with only subtle fine wood pore micro-relief and crisp hairline seam recess
      heights[y * size + x] = Math.max(
        0,
        Math.min(1, 0.62 + (rings - 0.5) * 0.022 + (fiber - 0.5) * 0.018 - seam * 0.16)
      );

      // Natural satin-matte oiled European oak roughness directly in [0.74..0.94] (material uses roughness: 1.0)
      const rgh = Math.max(0, Math.min(255, Math.round((0.78 + (rings - 0.5) * 0.07 + seam * 0.14) * 255)));
      rImg.data[idx] = rgh;
      rImg.data[idx + 1] = rgh;
      rImg.data[idx + 2] = rgh;
      rImg.data[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normCanvas = heightToNormalCanvas(heights, size, 0.95);

  const prep = (c: HTMLCanvasElement, srgb: boolean) => {
    const tex = track(new THREE.CanvasTexture(c));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1.8, 1.8);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 8;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: prep(colCanvas, true),
    normalMap: prep(normCanvas, false),
    roughnessMap: prep(rghCanvas, false),
  };
}

/**
 * Generates warm architectural hand-troweled limewash plaster albedo + soft tactile normal map
 * with gentle indirect ceiling-cove glow so interior walls read like real plastered masonry up close.
 */
function createInteriorWallTextures(
  track: <T extends { dispose: () => void }>(obj: T) => T
): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const heights = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    // v = 1 at top ceiling cove, 0 at floor baseboard
    const v = 1.0 - y / (S - 1);
    const coveGlow = 0.80 + 0.20 * Math.pow(v, 1.25) - (1.0 - smoothstep(0.0, 0.11, v)) * 0.11;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      // Soft hand-troweled limewash clouds + fine mineral plaster micro-grain
      const broad = fbm2D(x * 0.016 + 1.4, y * 0.016 + 3.2, 3, 503);
      const trowel = fbm2D(x * 0.045 + broad * 1.4, y * 0.032 - broad * 0.9, 3, 619);
      const grain = fbm2D(x * 0.16 + 4.1, y * 0.16 + 2.7, 2, 743);
      // Gentle architectural wall-wash scallop from recessed ceiling downlights
      const wash = 0.95 + 0.06 * Math.cos((u * 3.0) * Math.PI * 2) * Math.pow(v, 1.5);
      const t = coveGlow * wash + (broad - 0.5) * 0.065 + (trowel - 0.5) * 0.048 + (grain - 0.5) * 0.025;
      const idx = (y * S + x) * 4;
      // Soft, warm creamy linen / sunlit travertine limewash (never harsh yellow/orange!)
      img.data[idx] = Math.max(0, Math.min(255, Math.round(t * 248)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(t * 235)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(t * 214)));
      img.data[idx + 3] = 255;

      heights[y * S + x] = 0.5 + (broad - 0.5) * 0.22 + (trowel - 0.5) * 0.34 + (grain - 0.5) * 0.26;
    }
  }
  ctx.putImageData(img, 0, 0);
  const map = track(new THREE.CanvasTexture(c));
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normCanvas = heightToNormalCanvas(heights, S, 1.65);
  const normalMap = track(new THREE.CanvasTexture(normCanvas));
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.ClampToEdgeWrapping;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

function mergeStaticGroupByMaterial(
  root: THREE.Object3D,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  exclude: Set<THREE.Object3D>
): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const agePt = new THREE.Vector3();
  const buckets = new Map<
    string,
    { mat: THREE.Material; castShadow: boolean; receiveShadow: boolean; meshes: THREE.Mesh[] }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextId = 1;

  const walk = (obj: THREE.Object3D) => {
    if (exclude.has(obj)) return;
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
      const mat = Array.isArray(obj.material) ? null : obj.material;
      const geo = obj.geometry;
      if (mat && geo && geo.attributes.position) {
        let mid = matIds.get(mat);
        if (mid === undefined) {
          mid = nextId++;
          matIds.set(mat, mid);
        }
        const key = `${mid}_${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}_${geo.attributes.uv ? 1 : 0}_${obj.renderOrder}`;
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

  // Every weathered mesh, for the support ray below.
  const weatheredMeshes: THREE.Mesh[] = [];
  for (const b of buckets.values()) if (b.mat.userData.weathered === true) weatheredMeshes.push(...b.meshes);
  const supportRay = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);

  for (const b of buckets.values()) {
    const weathered = b.mat.userData.weathered === true;
    // A weathered material reads `aAge` on every vertex, so a lone mesh takes the same path.
    if (b.meshes.length < 2 && !weathered) continue;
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
      if (weathered) {
        // x = distance below the top of this cast piece (rain runs start at that edge),
        // y = height above the terrain (soil splash), z = visible height of the piece,
        // w = a fixed random offset for this piece (golden-ratio sequence).
        // Pieces are in root space here, +Y up.
        const pos = g.attributes.position;
        g.computeBoundingBox();
        const topY = g.boundingBox!.max.y;
        // A tall piece often starts inside the slab it stands on (a column in the plinth). One ray down
        // its middle finds the top of that slab; the visible height and the foot are measured from there.
        let baseY = g.boundingBox!.min.y;
        if (topY - baseY > 0.45) {
          g.boundingBox!.getCenter(agePt).applyMatrix4(root.matrixWorld);
          supportRay.set(agePt, down);
          supportRay.far = (topY - baseY) * 0.5 + 0.02;
          const hit = supportRay.intersectObjects(weatheredMeshes.filter((o) => o !== m), false)[0];
          if (hit) baseY = Math.max(baseY, root.worldToLocal(hit.point).y);
        }
        const pieceH = topY - baseY;
        const pieceRnd = (geos.length * 0.6180339887) % 1;
        const age = new Float32Array(pos.count * 4);
        for (let i = 0; i < pos.count; i++) {
          age[i * 4] = topY - pos.getY(i);
          age[i * 4 + 2] = pieceH;
          age[i * 4 + 3] = pieceRnd;
          // Well above any ground under the building: skip the terrain sample.
          if (pos.getY(i) > 1.2) {
            age[i * 4 + 1] = 2;
          } else {
            agePt.fromBufferAttribute(pos, i).applyMatrix4(root.matrixWorld);
            age[i * 4 + 1] = agePt.y - getTerrainHeight(agePt.x, agePt.z);
          }
        }
        g.setAttribute('aAge', new THREE.BufferAttribute(age, 4));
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
    mergedMesh.renderOrder = b.meshes[0].renderOrder;
    root.add(mergedMesh);
    for (const m of b.meshes) m.parent?.remove(m);
  }
}

/**
 * Builds the 3-level cantilevered architectural modern green-roof residence for `?scene=modern`.
 * Clean minimalist architectural interiors (NO furniture blocks), crisp architectural doors (pivot entry door +
 * multi-track sliding patio doors with brushed hardware), board-formed concrete normal/roughness PBR,
 * parapet metal coping flashings, architectural oak slat feature walls, interior floating core stairs,
 * and sculpted 3D veined botanical ivy drapes.
 */
export function buildModernBuilding(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  _water: WaterMaterial,
  _particles: ParticleField
): ModernBuildingHandle {
  const group = new THREE.Group();
  group.name = 'modernBuilding';

  const mbX = LAYOUT.modernBuilding.x;
  const mbZ = LAYOUT.modernBuilding.z;
  const baseY = getTerrainHeight(mbX, mbZ) + 0.08;
  group.position.set(mbX, baseY, mbZ);
  group.rotation.y = LAYOUT.modernBuilding.rotY;

  // =========================================================================
  // 1. HIGH-DETAIL PROCEDURAL ARCHITECTURAL PBR MATERIALS
  // =========================================================================
  const concTex = createBoardConcreteTextures(track);
  const concreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xd0cbc2,
      map: concTex.map,
      normalMap: concTex.normalMap,
      normalScale: new THREE.Vector2(0.30, 0.30),
      roughnessMap: concTex.roughnessMap,
      roughness: 0.90,
      metalness: 0.02,
      envMapIntensity: 0.46,
    })
  );

  // Softly shaded architectural concrete for lower foundation piers, diagonal struts & culvert arch
  const darkConcreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xa29c92,
      map: concTex.map,
      normalMap: concTex.normalMap,
      normalScale: new THREE.Vector2(0.36, 0.36),
      roughnessMap: concTex.roughnessMap,
      roughness: 0.92,
      metalness: 0.02,
      envMapIntensity: 0.38,
    })
  );

  // The house is decades old. The shaded piers and struts sit in the wet, so they take more of both stains.
  const streakTex = createWeatherStreakTexture(track);
  applyConcreteWeathering(concreteMat, streakTex, 0.62, 0.60);
  applyConcreteWeathering(darkConcreteMat, streakTex, 0.60, 0.75);

  // Dark anodized architectural aluminum/steel fascia, door tracks, mullions & parapet coping flashings
  const steelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x222524,
      roughness: 0.34,
      metalness: 0.72,
      envMapIntensity: 0.85,
    })
  );

  // Warm brushed-brass / satin-champagne architectural door pulls & entry hardware
  const brassHardwareMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xcab082,
      roughness: 0.28,
      metalness: 0.86,
      envMapIntensity: 1.1,
    })
  );

  // Rich oiled walnut timber for the recessed main pivot front door & acoustic vertical slat feature walls
  const oakTex = createWarmOakInteriorTextures(track);
  const walnutDoorMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x8f5b34,
      map: oakTex.map,
      normalMap: oakTex.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: oakTex.roughnessMap,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.32,
    })
  );

  // Dark soil substrate inside each green roof parapet tray
  const roofSoilMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x2c2318,
      roughness: 0.96,
      metalness: 0.0,
    })
  );

  // Natural flat matte-satin oiled European oak plank flooring (zero wet-plastic sheen or bumpy brick depth!)
  const interiorWoodMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xebd3b0,
      map: oakTex.map,
      normalMap: oakTex.normalMap,
      normalScale: new THREE.Vector2(0.18, 0.18),
      roughnessMap: oakTex.roughnessMap,
      roughness: 1.0,
      emissive: new THREE.Color(0xd8b88c),
      emissiveMap: oakTex.map,
      emissiveIntensity: 0.34,
      metalness: 0.0,
      envMapIntensity: 0.22,
    })
  );

  // Soft, warm creamy linen / sunlit limewash plaster walls with tactile normal relief (zero harsh yellow/orange!)
  const wallTex = createInteriorWallTextures(track);
  const interiorWallMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xf7eee0,
      map: wallTex.map,
      normalMap: wallTex.normalMap,
      normalScale: new THREE.Vector2(0.24, 0.24),
      emissive: new THREE.Color(0xf3dfc2),
      emissiveMap: wallTex.map,
      emissiveIntensity: 0.42,
      roughness: 0.88,
      metalness: 0.02,
    })
  );

  // Matte deep charcoal-taupe acoustic felt backing for luxury wood-slat feature walls
  const acousticFeltMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x262421,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.14,
    })
  );

  // Shaded architectural studio ground-floor interior (cool-warm limestone gallery plaster)
  const lowerInteriorMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x7a736a,
      map: wallTex.map,
      normalMap: wallTex.normalMap,
      normalScale: new THREE.Vector2(0.20, 0.20),
      emissive: new THREE.Color(0xb8aa96),
      emissiveMap: wallTex.map,
      emissiveIntensity: 0.12,
      roughness: 0.86,
      metalness: 0.03,
    })
  );

  // Recessed warm-white 2900K architectural ceiling downlight discs & linear cove LED strips
  const downlightMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xfff6e8,
      emissive: new THREE.Color(0xffe2be),
      emissiveIntensity: 1.55,
      roughness: 0.24,
    })
  );

  // Architectural tinted reflective glazing (clear view into clean minimalist interiors + crisp sky reflection!)
  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x18262e,
      roughness: 0.08,
      metalness: 0.08,
      transparent: true,
      opacity: 0.22,
      reflectivity: 0.88,
      envMapIntensity: 1.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // Smoked architectural laminated glass balcony balustrades (refined satin reflection — zero harsh point-light glare orbs!)
  const balconyGlassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x3b4d56,
      roughness: 0.18,
      metalness: 0.08,
      transparent: true,
      opacity: 0.28,
      reflectivity: 0.72,
      envMapIntensity: 1.15,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // Helper: place an axis-aligned box with physical world-scale UVs (zero stretching on concrete/wood!)
  const addBox = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    mat: THREE.Material,
    castShadow = true,
    receiveShadow = true,
    uvScale = 0.68
  ): THREE.Mesh => {
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    const d = Math.abs(z1 - z0);
    const geo = track(new THREE.BoxGeometry(w, h, d));
    const uvAttr = geo.attributes.uv;
    const normAttr = geo.attributes.normal;
    const posAttr = geo.attributes.position;
    const cx = (x0 + x1) * 0.5;
    const cy = (y0 + y1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    for (let i = 0; i < posAttr.count; i++) {
      const nx = Math.abs(normAttr.getX(i));
      const ny = Math.abs(normAttr.getY(i));
      const px = posAttr.getX(i) + cx;
      const py = posAttr.getY(i) + cy;
      const pz = posAttr.getZ(i) + cz;
      if (ny > 0.5) {
        uvAttr.setXY(i, px * uvScale, pz * uvScale);
      } else if (nx > 0.5) {
        uvAttr.setXY(i, pz * uvScale, py * uvScale);
      } else {
        uvAttr.setXY(i, px * uvScale, py * uvScale);
      }
    }
    uvAttr.needsUpdate = true;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
    return mesh;
  };

  // Helper: luxury acoustic walnut slat feature wall backed by recessed charcoal felt & slim shadow trim (facing +Z)
  const addAcousticSlatsZ = (x0: number, x1: number, y0: number, y1: number, zFace: number, count: number) => {
    // Deep matte charcoal acoustic felt backing panel cleanly off the plaster wall (+0.003m, zero z-fighting!)
    addBox(x0, y0, zFace, x1, y1, zFace + 0.009, acousticFeltMat, false, true);
    // Slim top & bottom anodized shadow-reveal trim rails framing the feature wall
    addBox(x0, y0, zFace + 0.011, x1, y0 + 0.012, zFace + 0.024, steelMat, false, true);
    addBox(x0, y1 - 0.012, zFace + 0.011, x1, y1, zFace + 0.024, steelMat, false, true);
    const innerY0 = y0 + 0.014;
    const innerY1 = y1 - 0.014;
    const step = (x1 - x0) / count;
    const halfW = Math.min(0.015, step * 0.29);
    for (let i = 0; i < count; i++) {
      const sx = x0 + (i + 0.5) * step;
      addBox(sx - halfW, innerY0, zFace + 0.011, sx + halfW, innerY1, zFace + 0.031, walnutDoorMat, false, true);
    }
  };

  // Helper: luxury acoustic walnut slat feature wall backed by charcoal felt (facing +X)
  const addAcousticSlatsX = (z0: number, z1: number, y0: number, y1: number, xFace: number, count: number) => {
    addBox(xFace, y0, z0, xFace + 0.009, y1, z1, acousticFeltMat, false, true);
    addBox(xFace + 0.011, y0, z0, xFace + 0.024, y0 + 0.012, z1, steelMat, false, true);
    addBox(xFace + 0.011, y1 - 0.012, z0, xFace + 0.024, y1, z1, steelMat, false, true);
    const innerY0 = y0 + 0.014;
    const innerY1 = y1 - 0.014;
    const step = (z1 - z0) / count;
    const halfW = Math.min(0.015, step * 0.29);
    for (let i = 0; i < count; i++) {
      const sz = z0 + (i + 0.5) * step;
      addBox(xFace + 0.011, innerY0, sz - halfW, xFace + 0.031, innerY1, sz + halfW, walnutDoorMat, false, true);
    }
  };

  /**
   * Builds an interior wall along Z (`z0..z1`) with a REAL walk-through open passageway framed by crisp dark
   * anodized steel jambs & header (NO door slab, NO fake backing — true 3D pass-through, ZERO coplanar overlaps!).
   */
  const addWallWithOpenDoorFrameZ = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    wallMat: THREE.Material,
    doorXCenter: number,
    doorW: number,
    doorH: number,
    opts: { dirZ?: 1 | -1; floorY?: number; skipFrame?: boolean } = {}
  ) => {
    const dirZ = opts.dirZ ?? 1;
    const jW = 0.026;
    const hw = doorW * 0.5;
    const dx0 = doorXCenter - hw;
    const dx1 = doorXCenter + hw;
    const dBot = opts.floorY ?? y0;
    const dTop = dBot + doorH;
    // Wall split cleanly into Left, Right, Bottom sill (if dBot > y0), and Top lintel around the open passageway
    if (dx0 - jW - 0.002 > x0 + 0.005) {
      addBox(x0, y0, z0, dx0 - jW - 0.002, y1, z1, wallMat, false, true);
    }
    if (x1 > dx1 + jW + 0.007) {
      addBox(dx1 + jW + 0.002, y0, z0, x1, y1, z1, wallMat, false, true);
    }
    if (dBot > y0 + 0.005) {
      addBox(dx0 - jW, y0, z0, dx1 + jW, dBot - 0.002, z1, wallMat, false, true);
    }
    if (y1 > dTop + jW + 0.005) {
      addBox(dx0 - jW, dTop + jW + 0.002, z0, dx1 + jW, y1, z1, wallMat, false, true);
    }
    if (!opts.skipFrame) {
      const fz0 = dirZ === -1 ? z0 - 0.004 : z0 + 0.002;
      const fz1 = dirZ === 1 ? z1 + 0.004 : z1 - 0.002;
      addBox(dx0 - jW, dBot, fz0, dx0, dTop, fz1, steelMat, false, true);
      addBox(dx1, dBot, fz0, dx1 + jW, dTop, fz1, steelMat, false, true);
      addBox(dx0 - jW, dTop + 0.002, fz0, dx1 + jW, dTop + jW, fz1, steelMat, false, true);
    }
  };

  /**
   * Builds an interior/structural wall along X (`x0..x1`) with a REAL walk-through open passageway framed by crisp
   * dark anodized steel jambs & header (NO door slab, NO fake backing — true 3D pass-through, ZERO coplanar overlaps!).
   */
  const addWallWithOpenDoorFrameX = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    wallMat: THREE.Material,
    doorZCenter: number,
    doorW: number,
    doorH: number,
    opts: { dirX?: 1 | -1; floorY?: number; skipFrame?: boolean; frameX0?: number; frameX1?: number } = {}
  ) => {
    const dirX = opts.dirX ?? 1;
    const jW = 0.026;
    const hw = doorW * 0.5;
    const dz0 = doorZCenter - hw;
    const dz1 = doorZCenter + hw;
    const dBot = opts.floorY ?? y0;
    const dTop = dBot + doorH;
    if (dz0 - jW - 0.002 > z0 + 0.005) {
      addBox(x0, y0, z0, x1, y1, dz0 - jW - 0.002, wallMat, false, true);
    }
    if (z1 > dz1 + jW + 0.007) {
      addBox(x0, y0, dz1 + jW + 0.002, x1, y1, z1, wallMat, false, true);
    }
    if (dBot > y0 + 0.005) {
      addBox(x0, y0, dz0 - jW, x1, dBot - 0.002, dz1 + jW, wallMat, false, true);
    }
    if (y1 > dTop + jW + 0.005) {
      addBox(x0, dTop + jW + 0.002, dz0 - jW, x1, y1, dz1 + jW, wallMat, false, true);
    }
    if (!opts.skipFrame) {
      const fx0 = opts.frameX0 ?? (dirX === -1 ? x0 - 0.004 : x0 + 0.002);
      const fx1 = opts.frameX1 ?? (dirX === 1 ? x1 + 0.004 : x1 - 0.002);
      addBox(fx0, dBot, dz0 - jW, fx1, dTop, dz0, steelMat, false, true);
      addBox(fx0, dBot, dz1, fx1, dTop, dz1 + jW, steelMat, false, true);
      addBox(fx0, dTop + 0.002, dz0 - jW, fx1, dTop + jW, dz1 + jW, steelMat, false, true);
    }
  };

  // =========================================================================
  // 1b. SCULPTURAL ORGANIC-MODERNIST GEOMETRY HELPERS (SMOOTH CURVES & BEVELS!)
  // =========================================================================
  type Pt2 = [number, number];

  /** Generates a smooth 2D polygon for a rectangle with independent corner radii [rTL(x0,z0), rTR(x1,z0), rBR(x1,z1), rBL(x0,z1)]. */
  const makeRoundedRectPts = (
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radii: [number, number, number, number],
    segsPerCorner = 10
  ): Pt2[] => {
    const maxR = Math.min((x1 - x0) * 0.48, (z1 - z0) * 0.48);
    const [rTL, rTR, rBR, rBL] = radii.map(r => Math.max(0.005, Math.min(r, maxR)));
    const pts: Pt2[] = [];
    const addArc = (cx: number, cz: number, r: number, a0: number, a1: number) => {
      for (let i = 0; i <= segsPerCorner; i++) {
        const a = a0 + (a1 - a0) * (i / segsPerCorner);
        pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
      }
    };
    // Clockwise in (x, z) -> CCW in Shape(x, z) after ExtrudeGeometry rotateX(+PI/2)
    addArc(x0 + rTL, z0 + rTL, rTL, Math.PI, Math.PI * 1.5);
    addArc(x1 - rTR, z0 + rTR, rTR, Math.PI * 1.5, Math.PI * 2.0);
    addArc(x1 - rBR, z1 - rBR, rBR, 0, Math.PI * 0.5);
    addArc(x0 + rBL, z1 - rBL, rBL, Math.PI * 0.5, Math.PI);
    return pts;
  };

  const applyWorldMeterUVs = (geo: THREE.BufferGeometry, uvScale = 0.68) => {
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    const uv = geo.attributes.uv;
    if (!uv) return;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      const nx = Math.abs(norm.getX(i));
      const ny = Math.abs(norm.getY(i));
      if (ny > 0.55) {
        uv.setXY(i, px * uvScale, pz * uvScale);
      } else if (nx > 0.70) {
        uv.setXY(i, pz * uvScale, py * uvScale);
      } else {
        uv.setXY(i, (px + pz * 0.65) * uvScale, py * uvScale);
      }
    }
    uv.needsUpdate = true;
  };

  const pointInPoly2D = (px: number, pz: number, poly: Pt2[]): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i];
      const [xj, zj] = poly[j];
      if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };

  /**
   * Extrudes a smooth 2D organic contour `outerPts` (optional `holePts`) across EXACT `[yBot, yTop]`
   * with silky multi-segment beveled bullnose architectural edges and physical world-meter UVs!
   */
  const addOrganicSlab = (
    outerPts: Pt2[],
    yBot: number,
    yTop: number,
    mat: THREE.Material,
    opts: {
      holePts?: Pt2[];
      bevelSize?: number;
      bevelThick?: number;
      bevelSegments?: number;
      castShadow?: boolean;
      receiveShadow?: boolean;
      uvScale?: number;
    } = {}
  ): THREE.Mesh => {
    const hTotal = Math.max(0.012, yTop - yBot);
    const bevelT = Math.min(opts.bevelThick ?? 0.018, hTotal * 0.36);
    const bevelS = opts.bevelSize ?? bevelT * 0.9;
    const depth = Math.max(0.004, hTotal - bevelT * 2);
    const shape = new THREE.Shape();
    outerPts.forEach(([x, z], idx) => (idx === 0 ? shape.moveTo(x, z) : shape.lineTo(x, z)));
    shape.closePath();
    if (opts.holePts && opts.holePts.length >= 3) {
      const hole = new THREE.Path();
      // Opposite winding for hole
      for (let i = opts.holePts.length - 1; i >= 0; i--) {
        const [x, z] = opts.holePts[i];
        if (i === opts.holePts.length - 1) hole.moveTo(x, z);
        else hole.lineTo(x, z);
      }
      hole.closePath();
      shape.holes.push(hole);
    }
    const geo = track(
      new THREE.ExtrudeGeometry(shape, {
        depth,
        bevelEnabled: bevelT > 0.001,
        bevelSize: bevelS,
        bevelThickness: bevelT,
        bevelSegments: opts.bevelSegments ?? 3,
        curveSegments: 12,
      })
    );
    geo.rotateX(Math.PI * 0.5);
    geo.translate(0, yTop - bevelT, 0);
    applyWorldMeterUVs(geo, opts.uvScale ?? 0.68);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = opts.castShadow ?? true;
    mesh.receiveShadow = opts.receiveShadow ?? true;
    group.add(mesh);
    return mesh;
  };

  /**
   * Builds a sweeping curved ribbon mesh (e.g. curved architectural glass, continuous curved track, or curved balustrade pane)
   * following an open 2D polyline `pts` across `[yBot, yTop]` with exact thickness `halfT * 2`.
   */
  const addCurvedRibbon = (
    pts: Pt2[],
    yBot: number,
    yTop: number,
    halfT: number,
    mat: THREE.Material,
    opts: { castShadow?: boolean; receiveShadow?: boolean; renderOrder?: number } = {}
  ): THREE.Mesh => {
    const leftPts: Pt2[] = [];
    const rightPts: Pt2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(pts.length - 1, i + 1)];
      let tx = pNext[0] - pPrev[0];
      let tz = pNext[1] - pPrev[1];
      const len = Math.hypot(tx, tz) || 1;
      tx /= len;
      tz /= len;
      const nx = -tz;
      const nz = tx;
      leftPts.push([pts[i][0] + nx * halfT, pts[i][1] + nz * halfT]);
      rightPts.push([pts[i][0] - nx * halfT, pts[i][1] - nz * halfT]);
    }
    const ring: Pt2[] = [...leftPts, ...rightPts.reverse()];
    const m = addOrganicSlab(ring, yBot, yTop, mat, {
      bevelSize: 0,
      bevelThick: 0,
      castShadow: opts.castShadow ?? false,
      receiveShadow: opts.receiveShadow ?? false,
    });
    if (opts.renderOrder !== undefined) m.renderOrder = opts.renderOrder;
    return m;
  };

  /**
   * Builds a smooth curved panoramic glass curtain wall arc (`cx, cz, radius, ang0..ang1`) with bent sill/head tracks,
   * curved glass ribbon, and slim cylindrical anodized vertical mullions!
   */
  const addCurvedGlassArc = (
    cx: number,
    cz: number,
    radius: number,
    ang0: number,
    ang1: number,
    y0: number,
    y1: number,
    mullions: number
  ) => {
    const segs = 16;
    // Tracks meet straight sill/head tracks seamlessly (4mm clear -> zero notch, zero coplanar overlap);
    // curved glass pane clears the straight wall's end mullions (18mm clear).
    const padTrackA = 0.004 / Math.max(0.25, radius);
    const padGlassA = 0.018 / Math.max(0.25, radius);
    const trackPts: Pt2[] = [];
    const glassPts: Pt2[] = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const aT = ang0 + padTrackA + (ang1 - ang0 - padTrackA * 2) * t;
      trackPts.push([cx + Math.cos(aT) * radius, cz + Math.sin(aT) * radius]);
      const aG = ang0 + padGlassA + (ang1 - ang0 - padGlassA * 2) * t;
      glassPts.push([cx + Math.cos(aG) * radius, cz + Math.sin(aG) * radius]);
    }
    addCurvedRibbon(trackPts, y0, y0 + 0.038, 0.036, steelMat, { castShadow: true, receiveShadow: true });
    addCurvedRibbon(trackPts, y1 - 0.042, y1, 0.036, steelMat, { castShadow: true, receiveShadow: true });
    addCurvedRibbon(glassPts, y0 + 0.042, y1 - 0.046, 0.006, glassMat, { renderOrder: 3 });
    const hMul = y1 - y0 - 0.088;
    const yMid = (y0 + 0.042 + y1 - 0.046) * 0.5;
    // Skip endpoint mullions (i=0 & i=mullions) because adjacent straight curtain walls already provide end posts!
    for (let i = 1; i < mullions; i++) {
      const a = ang0 + (ang1 - ang0) * (i / mullions);
      const mx = cx + Math.cos(a) * radius;
      const mz = cz + Math.sin(a) * radius;
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.016, 0.016, hMul, 10)), steelMat);
      post.position.set(mx, yMid, mz);
      post.castShadow = true;
      group.add(post);
    }
  };

  /**
   * Builds a continuous curved smoked-glass balcony balustrade following ANY smooth 2D polyline `pts`,
   * with a continuous bent tubular dark-steel handrail, continuous bent floor shoe, and slim round stanchions!
   */
  const addCurvedGlassBalustrade = (pts: Pt2[], baseYLocal: number, railH = 0.36, postCount = 6) => {
    // Continuous curved laminated smoked-glass sheet
    addCurvedRibbon(pts, baseYLocal + 0.022, baseYLocal + railH - 0.028, 0.005, balconyGlassMat, { renderOrder: 4 });
    // Continuous bent tubular top handrail & floor shoe (ZERO miter joints or corner boxes!)
    const topPts = pts.map(([x, z]) => new THREE.Vector3(x, baseYLocal + railH - 0.012, z));
    const botPts = pts.map(([x, z]) => new THREE.Vector3(x, baseYLocal + 0.014, z));
    const topCurve = new THREE.CatmullRomCurve3(topPts, false, 'centripetal', 0.25);
    const botCurve = new THREE.CatmullRomCurve3(botPts, false, 'centripetal', 0.25);
    const topTube = new THREE.Mesh(track(new THREE.TubeGeometry(topCurve, Math.max(24, pts.length * 2), 0.012, 8, false)), steelMat);
    topTube.castShadow = true;
    group.add(topTube);
    const botTube = new THREE.Mesh(track(new THREE.TubeGeometry(botCurve, Math.max(24, pts.length * 2), 0.010, 8, false)), steelMat);
    group.add(botTube);
    // Slim cylindrical anodized stanchions evenly spaced along the curve
    for (let i = 0; i <= postCount; i++) {
      const p = topCurve.getPoint(i / postCount);
      const post = new THREE.Mesh(track(new THREE.CylinderGeometry(0.0085, 0.0085, railH - 0.024, 8)), steelMat);
      post.position.set(p.x, baseYLocal + railH * 0.5, p.z);
      post.castShadow = true;
      group.add(post);
    }
  };

  /**
   * Sculptural curved oiled-walnut vertical architectural brise-soleil louver fins along a 2D curve!
   */
  const addCurvedTimberLouvers = (pts: Pt2[], y0: number, y1: number, count: number, finW = 0.024, finD = 0.072) => {
    const curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)));
    const h = y1 - y0;
    const cy = (y0 + y1) * 0.5;
    for (let i = 0; i <= count; i++) {
      const u = i / count;
      const p = curve.getPoint(u);
      const tang = curve.getTangent(u);
      const ang = Math.atan2(tang.x, tang.z);
      const fin = new THREE.Mesh(track(new THREE.BoxGeometry(finD, h, finW)), walnutDoorMat);
      fin.position.set(p.x, cy, p.z);
      fin.rotation.y = ang;
      fin.castShadow = true;
      fin.receiveShadow = true;
      group.add(fin);
    }
  };

  // Helper: organic curved green-roof parapet tray (ONE continuous beveled concrete ring — zero boxy corner seams!)
  interface GreenRoofBed {
    x0: number;
    x1: number;
    z0: number;
    z1: number;
    poly: Pt2[];
    y: number;
    density: number;
  }
  const greenBeds: GreenRoofBed[] = [];

  const addOrganicGreenRoof = (
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    radii: [number, number, number, number],
    slabBotY: number,
    copingTopY: number,
    lipT = 0.14,
    density = 1.0
  ) => {
    const soilY = copingTopY - 0.095;
    const outerPts = makeRoundedRectPts(x0, z0, x1, z1, radii, 10);
    const innerRadii: [number, number, number, number] = [
      Math.max(0.04, radii[0] - lipT),
      Math.max(0.04, radii[1] - lipT),
      Math.max(0.04, radii[2] - lipT),
      Math.max(0.04, radii[3] - lipT),
    ];
    const holePts = makeRoundedRectPts(x0 + lipT, z0 + lipT, x1 - lipT, z1 - lipT, innerRadii, 10);
    // ONE continuous seamless beveled concrete parapet ring from slabBotY all the way to copingTopY (ZERO horizontal seam!)
    addOrganicSlab(outerPts, slabBotY, copingTopY, concreteMat, {
      holePts,
      bevelSize: 0.018,
      bevelThick: 0.020,
    });
    // Interior waterproof roof deck slab cleanly nested INSIDE the parapet ring (zero coplanar contact!)
    const deckInset = lipT + 0.020;
    const deckRadii: [number, number, number, number] = [
      Math.max(0.03, radii[0] - deckInset),
      Math.max(0.03, radii[1] - deckInset),
      Math.max(0.03, radii[2] - deckInset),
      Math.max(0.03, radii[3] - deckInset),
    ];
    const deckPts = makeRoundedRectPts(x0 + deckInset, z0 + deckInset, x1 - deckInset, z1 - deckInset, deckRadii, 10);
    addOrganicSlab(deckPts, slabBotY + 0.004, soilY - 0.008, concreteMat, {
      bevelSize: 0.0,
      bevelThick: 0.0,
    });
    // Recessed dark soil bed cleanly seated above the roof deck slab
    const soilInset = lipT + 0.022;
    const soilRadii: [number, number, number, number] = [
      Math.max(0.03, radii[0] - soilInset),
      Math.max(0.03, radii[1] - soilInset),
      Math.max(0.03, radii[2] - soilInset),
      Math.max(0.03, radii[3] - soilInset),
    ];
    const soilPts = makeRoundedRectPts(x0 + soilInset, z0 + soilInset, x1 - soilInset, z1 - soilInset, soilRadii, 10);
    addOrganicSlab(soilPts, soilY - 0.004, soilY + 0.025, roofSoilMat, {
      bevelSize: 0.0,
      bevelThick: 0.0,
      castShadow: false,
      receiveShadow: true,
    });
    const tuftInset = lipT + 0.065;
    const tuftRadii: [number, number, number, number] = [
      Math.max(0.02, radii[0] - tuftInset),
      Math.max(0.02, radii[1] - tuftInset),
      Math.max(0.02, radii[2] - tuftInset),
      Math.max(0.02, radii[3] - tuftInset),
    ];
    greenBeds.push({
      x0: x0 + tuftInset,
      x1: x1 - tuftInset,
      z0: z0 + tuftInset,
      z1: z1 - tuftInset,
      poly: makeRoundedRectPts(x0 + tuftInset, z0 + tuftInset, x1 - tuftInset, z1 - tuftInset, tuftRadii, 8),
      y: soilY + 0.026,
      density,
    });
  };

  /**
   * Architectural multi-track sliding glass door + curtain wall assembly along Z = const.
   * When `slidingDoorBay` is set, renders an operable double-track offset sliding patio door leaf
   * with crisp perimeter sash stiles, recessed floor threshold track, and brushed-brass vertical pull handles!
   */
  const addSlidingCurtainWallZ = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z: number,
    bays: number,
    opts: { mullionW?: number; doorBay?: number; doorSlide?: number } = {}
  ) => {
    const mW = opts.mullionW ?? 0.032;
    // Double-track dark aluminum head & recessed sill threshold
    addBox(x0, y0, z - 0.044, x1, y0 + 0.038, z + 0.044, steelMat);
    addBox(x0, y1 - 0.042, z - 0.044, x1, y1, z + 0.044, steelMat);
    // Fixed vertical mullions (clean 2mm vertical inset from head/sill tracks -> ZERO coplanar faces!)
    for (let i = 0; i <= bays; i++) {
      const mx = x0 + ((x1 - x0) * i) / bays;
      addBox(mx - mW * 0.5, y0 + 0.040, z - 0.030, mx + mW * 0.5, y1 - 0.044, z + 0.030, steelMat);
    }
    // Operable offset sliding glass patio door leaf on the outer track!
    const bayW = (x1 - x0) / bays;
    if (opts.doorBay !== undefined) {
      const slide = opts.doorSlide ?? 0.0;
      const dx0 = x0 + opts.doorBay * bayW + slide;
      const dx1 = dx0 + bayW;
      const dz = z + 0.026; // distinct outer track -> zero coplanar overlap!
      const sW = 0.026;
      // 4-sided aluminum sliding door sash frame (rails inset 2mm in Z & 2mm in X/Y -> ZERO coplanar overlap!)
      addBox(dx0, y0 + 0.040, dz - 0.015, dx0 + sW, y1 - 0.044, dz + 0.015, steelMat);
      addBox(dx1 - sW, y0 + 0.040, dz - 0.015, dx1, y1 - 0.044, dz + 0.015, steelMat);
      addBox(dx0 + sW + 0.002, y0 + 0.042, dz - 0.012, dx1 - sW - 0.002, y0 + 0.072, dz + 0.012, steelMat);
      addBox(dx0 + sW + 0.002, y1 - 0.074, dz - 0.012, dx1 - sW - 0.002, y1 - 0.046, dz + 0.012, steelMat);
      // Slim vertical brushed-brass architectural pull handles on BOTH exterior & interior sides of sliding door!
      const hMidY = y0 + (y1 - y0) * 0.44;
      const hX = dx0 + sW + 0.024;
      addBox(hX - 0.008, hMidY - 0.14, dz + 0.026, hX + 0.008, hMidY + 0.14, dz + 0.040, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY - 0.11, dz + 0.014, hX + 0.005, hMidY - 0.095, dz + 0.024, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY + 0.095, dz + 0.014, hX + 0.005, hMidY + 0.11, dz + 0.024, brassHardwareMat, false, false);
      addBox(hX - 0.008, hMidY - 0.14, dz - 0.040, hX + 0.008, hMidY + 0.14, dz - 0.026, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY - 0.11, dz - 0.024, hX + 0.005, hMidY - 0.095, dz - 0.014, brassHardwareMat, false, false);
      addBox(hX - 0.005, hMidY + 0.095, dz - 0.024, hX + 0.005, hMidY + 0.11, dz - 0.014, brassHardwareMat, false, false);
      // Door glass pane
      const dg = addBox(dx0 + sW + 0.002, y0 + 0.074, dz - 0.004, dx1 - sW - 0.002, y1 - 0.076, dz + 0.004, glassMat, false, false);
      dg.renderOrder = 3;
    }
    // Fixed glass sheet on inner track
    const gMesh = addBox(x0 + 0.02, y0 + 0.042, z - 0.016, x1 - 0.02, y1 - 0.046, z - 0.004, glassMat, false, false);
    gMesh.renderOrder = 3;
  };

  const addSlidingCurtainWallX = (
    z0: number,
    z1: number,
    y0: number,
    y1: number,
    x: number,
    bays: number,
    opts: { mullionW?: number; doorBay?: number; doorSlide?: number } = {}
  ) => {
    const mW = opts.mullionW ?? 0.032;
    const slide = opts.doorSlide ?? 0.0;
    const isFlushDoor = opts.doorBay !== undefined && Math.abs(slide) < 0.001;
    addBox(x - 0.044, y0, z0, x + 0.044, y0 + 0.038, z1, steelMat);
    addBox(x - 0.044, y1 - 0.042, z0, x + 0.044, y1, z1, steelMat);
    for (let i = 0; i <= bays; i++) {
      // For a clean flush sliding door, omit the redundant fixed intermediate mullion at the door's inner edge
      // so the door's own meeting stile serves as the single crisp divider (no double black columns!).
      if (isFlushDoor && i > 0 && i < bays && (i === opts.doorBay || i === opts.doorBay! + 1)) continue;
      const mz = z0 + ((z1 - z0) * i) / bays;
      addBox(x - 0.030, y0 + 0.040, mz - mW * 0.5, x + 0.030, y1 - 0.044, mz + mW * 0.5, steelMat);
    }
    const bayW = (z1 - z0) / bays;
    if (opts.doorBay !== undefined) {
      const bayZ0 = z0 + opts.doorBay * bayW;
      const bayZ1 = bayZ0 + bayW;
      const dz0 = isFlushDoor ? (opts.doorBay === 0 ? bayZ0 + mW * 0.5 + 0.002 : bayZ0 - 0.012) : bayZ0 + slide;
      const dz1 = isFlushDoor ? (opts.doorBay === bays - 1 ? bayZ1 - mW * 0.5 - 0.002 : bayZ1 + 0.012) : bayZ1 + slide;
      const dx = x - 0.026;
      const sW = isFlushDoor ? 0.022 : 0.026;
      const halfD = isFlushDoor ? 0.012 : 0.015;
      addBox(dx - halfD, y0 + 0.040, dz0, dx + halfD, y1 - 0.044, dz0 + sW, steelMat);
      addBox(dx - halfD, y0 + 0.040, dz1 - sW, dx + halfD, y1 - 0.044, dz1, steelMat);
      addBox(dx - 0.010, y0 + 0.042, dz0 + sW + 0.002, dx + 0.010, y0 + 0.070, dz1 - sW - 0.002, steelMat);
      addBox(dx - 0.010, y1 - 0.072, dz0 + sW + 0.002, dx + 0.010, y1 - 0.046, dz1 - sW - 0.002, steelMat);
      // Slim vertical brushed-brass pull bars on BOTH exterior & interior sides cleanly clear of standoffs
      const hMidY = y0 + (y1 - y0) * 0.44;
      const hZ = dz1 - sW - 0.024;
      addBox(dx - 0.040, hMidY - 0.14, hZ - 0.008, dx - 0.026, hMidY + 0.14, hZ + 0.008, brassHardwareMat, false, false);
      addBox(dx - 0.024, hMidY - 0.11, hZ - 0.005, dx - 0.014, hMidY - 0.095, hZ + 0.005, brassHardwareMat, false, false);
      addBox(dx - 0.024, hMidY + 0.095, hZ - 0.005, dx - 0.014, hMidY + 0.11, hZ + 0.005, brassHardwareMat, false, false);
      addBox(dx + 0.026, hMidY - 0.14, hZ - 0.008, dx + 0.040, hMidY + 0.14, hZ + 0.008, brassHardwareMat, false, false);
      addBox(dx + 0.014, hMidY - 0.11, hZ - 0.005, dx + 0.024, hMidY - 0.095, hZ + 0.005, brassHardwareMat, false, false);
      addBox(dx + 0.014, hMidY + 0.095, hZ - 0.005, dx + 0.024, hMidY + 0.11, hZ + 0.005, brassHardwareMat, false, false);
      const dg = addBox(dx - 0.004, y0 + 0.072, dz0 + sW + 0.002, dx + 0.004, y1 - 0.074, dz1 - sW - 0.002, glassMat, false, false);
      dg.renderOrder = 3;
      if (isFlushDoor) {
        // Inner fixed glass spans only the non-door bay(s), tucking cleanly behind the door meeting stile!
        for (let b = 0; b < bays; b++) {
          if (b === opts.doorBay) continue;
          const gz0 = b === 0 ? z0 + mW * 0.5 + 0.002 : z0 + b * bayW - 0.008;
          const gz1 = b === bays - 1 ? z1 - mW * 0.5 - 0.002 : z0 + (b + 1) * bayW + 0.008;
          const gBay = addBox(x + 0.004, y0 + 0.042, gz0, x + 0.016, y1 - 0.046, gz1, glassMat, false, false);
          gBay.renderOrder = 3;
        }
        return;
      }
    }
    const gMesh = addBox(x + 0.004, y0 + 0.042, z0 + 0.02, x + 0.016, y1 - 0.046, z1 - 0.02, glassMat, false, false);
    gMesh.renderOrder = 3;
  };


  // =========================================================================
  // 2. LOWER-LEFT GROUND COURTYARD PAVILION + SCULPTED CURVED PODIUM & ROUND COLUMN
  // =========================================================================
  // Recessed curved hillside foundation plinth
  addOrganicSlab(
    makeRoundedRectPts(-1.98, -1.48, 0.26, 0.88, [0.34, 0.06, 0.06, 0.46], 10),
    -0.85,
    0.156,
    darkConcreteMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  // Sweeping curved & beveled ground-floor concrete podium slab (ends cleanly at x=0.314 before entry landing at 0.320!)
  addOrganicSlab(
    makeRoundedRectPts(-2.14, -1.66, 0.314, 1.02, [0.40, 0.06, 0.06, 0.54], 12),
    0.16,
    0.34,
    concreteMat,
    { bevelSize: 0.020, bevelThick: 0.020 }
  );
  // Sculptural tapered cylindrical fair-faced concrete structural corner column (replaces clunky square pier!)
  {
    const colBase = new THREE.Mesh(track(new THREE.CylinderGeometry(0.18, 0.21, 0.90, 20)), darkConcreteMat);
    colBase.position.set(-1.82, -0.30, 0.72);
    colBase.castShadow = true;
    colBase.receiveShadow = true;
    group.add(colBase);
    const colShaft = new THREE.Mesh(track(new THREE.CylinderGeometry(0.145, 0.175, 1.032, 22)), concreteMat);
    colShaft.position.set(-1.82, 0.859, 0.72);
    colShaft.castShadow = true;
    colShaft.receiveShadow = true;
    group.add(colShaft);
  }
  // Rear concrete shear walls (curved west cheek + solid hillside retaining wall)
  addOrganicSlab(
    makeRoundedRectPts(-2.02, -1.60, -1.72, -1.32, [0.14, 0.04, 0.04, 0.04], 6),
    0.342,
    1.376,
    concreteMat,
    { bevelSize: 0.010, bevelThick: 0.010 }
  );
  addBox(-1.716, 0.342, -1.58, 0.312, 1.376, -1.36, darkConcreteMat);
  // Clean minimalist lower-floor architectural gallery space shaped to follow the curved panoramic prow!
  addOrganicSlab(
    makeRoundedRectPts(-1.78, -1.35, 0.28, 0.73, [0.06, 0.04, 0.04, 0.44], 10),
    0.345,
    0.372,
    lowerInteriorMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: true }
  );
  addBox(-1.70, 0.376, -1.35, 0.28, 1.318, -1.26, lowerInteriorMat, false, true);
  // Recessed curved studio ceiling
  addOrganicSlab(
    makeRoundedRectPts(-1.76, -1.24, 0.22, 0.72, [0.06, 0.04, 0.04, 0.44], 10),
    1.322,
    1.366,
    lowerInteriorMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: false }
  );
  // Sweeping curved panoramic ground glazing + operable courtyard sliding glass door (+Z face)!
  addSlidingCurtainWallX(-1.314, 0.28, 0.342, 1.376, -1.86, 2, { mullionW: 0.032 });
  addCurvedGlassArc(-1.34, 0.28, 0.52, Math.PI * 0.5, Math.PI, 0.342, 1.376, 3);
  addSlidingCurtainWallZ(-1.34, 0.28, 0.342, 1.376, 0.80, 2, { mullionW: 0.032, doorBay: 0, doorSlide: 0.14 });

  const waterExcl = new Set<THREE.Object3D>();

  // =========================================================================
  // 3. SWEEPING ORGANIC LEVEL-2 CANTILEVERED RIBBON (CURVED PANORAMIC PROW + BRISE-SOLEIL + GREEN ROOF)
  // =========================================================================
  // Sweeping sculpted beveled concrete floor ribbon with generous 0.68m curved front-left prow!
  addOrganicSlab(
    makeRoundedRectPts(-2.38, -1.96, 0.618, 1.24, [0.46, 0.06, 0.06, 0.68], 12),
    1.38,
    1.56,
    concreteMat,
    { bevelSize: 0.022, bevelThick: 0.022 }
  );
  // Exterior architectural fair-faced concrete rear shear wall (ends cleanly at west-rear curve tangent x = -1.916) + right cheek wall
  addOrganicSlab(
    makeRoundedRectPts(-1.916, -1.96, 0.618, -1.804, [0.04, 0.04, 0.04, 0.04], 6),
    1.564,
    2.474,
    concreteMat,
    { bevelSize: 0.010, bevelThick: 0.010 }
  );
  addBox(0.444, 1.564, -1.800, 0.618, 2.474, -0.264, darkConcreteMat);
  // Sculptural curved oiled-walnut brise-soleil louver screen concentric with the floor/roof arc (-1.92, -1.50),
  // cleanly spanning from the concrete shear wall tangent (-1.92, -1.88) to the west balustrade start (-2.30, -1.50)!
  {
    const l2LouverPts: Pt2[] = [];
    const aStart = Math.PI * 1.03;
    const aEnd = Math.PI * 1.45;
    for (let i = 0; i <= 10; i++) {
      const a = aStart + (aEnd - aStart) * (i / 10);
      l2LouverPts.push([-1.92 + Math.cos(a) * 0.38, -1.50 + Math.sin(a) * 0.38]);
    }
    addCurvedTimberLouvers(l2LouverPts, 1.566, 2.472, 9, 0.024, 0.056);
  }
  // Clean open minimalist warm oak interior floor & ceiling curved concentrically inside BOTH west-rear & front-left glass arcs!
  addOrganicSlab(
    makeRoundedRectPts(-2.030, -1.794, 0.436, 0.850, [0.29, 0.04, 0.04, 0.51], 10),
    1.564,
    1.592,
    interiorWoodMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: true }
  );
  addBox(-1.740, 1.596, -1.794, 0.314, 2.416, -1.66, interiorWallMat, false, true);
  addWallWithOpenDoorFrameX(0.320, 1.596, -1.656, 0.436, 2.416, 0.72, interiorWallMat, 0.28, 0.50, 0.75, {
    dirX: -1,
  });
  addOrganicSlab(
    makeRoundedRectPts(-2.030, -1.794, 0.436, 0.850, [0.29, 0.04, 0.04, 0.51], 10),
    2.420,
    2.468,
    interiorWallMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: false }
  );
  // Architectural felt-backed vertical acoustic walnut slat feature wall + shadow-gap baseboards
  addAcousticSlatsZ(-1.66, -0.58, 1.628, 2.410, -1.655, 18);
  // Dark anodized shadow-gap skirting baseboards cleanly grounding the plaster walls to the oak floor
  addBox(-1.72, 1.595, -1.656, 0.312, 1.623, -1.646, steelMat, false, true);
  addBox(0.308, 1.595, -1.642, 0.318, 1.623, -0.02, steelMat, false, true);
  // Warm architectural recessed ceiling downlights + linear cove wash bar
  for (const [lx, lz] of [[-1.55, -0.95], [-0.55, -0.95], [-1.55, 0.16], [-0.55, 0.16]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.052, 0.052, 0.018, 10)), downlightMat);
    dl.position.set(lx, 2.410, lz);
    group.add(dl);
  }
  addBox(-1.70, 2.404, -1.63, 0.26, 2.416, -1.58, downlightMat, false, false);

  // Balanced panoramic glazing: seamless rear curve behind louvers, clean flush 2-panel balcony sliding door
  // on the west terrace, single slim apex mullion on the curved prow (aligned over the ground column),
  // and clean 2-bay fixed panoramic glazing along the front planter (zero duplicate door stiles!).
  addCurvedGlassArc(-1.74, -1.50, 0.30, Math.PI, Math.PI * 1.5, 1.562, 2.476, 1);
  addSlidingCurtainWallX(-1.50, 0.32, 1.562, 2.476, -2.04, 2, { mullionW: 0.026, doorBay: 1, doorSlide: 0 });
  addCurvedGlassArc(-1.46, 0.32, 0.58, Math.PI * 0.5, Math.PI, 1.562, 2.476, 2);
  addSlidingCurtainWallZ(-1.46, 0.34, 1.562, 2.476, 0.90, 2, { mullionW: 0.026 });

  // Continuous curved smoked-glass balcony balustrade seamlessly meeting the west louver screen at (-2.30, -1.50)!
  {
    const l2RailPts: Pt2[] = [
      [-2.30, -1.50],
      [-2.30, -0.45],
      [-2.30, 0.56],
    ];
    for (let i = 1; i <= 10; i++) {
      const a = Math.PI - (Math.PI * 0.5) * (i / 10);
      l2RailPts.push([-1.68 + Math.cos(a) * 0.62, 0.56 + Math.sin(a) * 0.62]);
    }
    l2RailPts.push([-1.44, 1.18]);
    addCurvedGlassBalustrade(l2RailPts, 1.562, 0.36, 5);
  }
  // Sculpted rounded-edge concrete planter trough flowing along front-right terrace edge
  addOrganicSlab(
    makeRoundedRectPts(-1.38, 0.96, 0.26, 1.21, [0.10, 0.10, 0.10, 0.10], 8),
    1.566,
    1.76,
    concreteMat,
    { bevelSize: 0.014, bevelThick: 0.014 }
  );
  addOrganicSlab(
    makeRoundedRectPts(-1.31, 1.00, 0.19, 1.17, [0.06, 0.06, 0.06, 0.06], 6),
    1.70,
    1.78,
    roofSoilMat,
    { bevelSize: 0, bevelThick: 0, castShadow: false, receiveShadow: true }
  );
  // Sweeping curved dark anodized shadow-fascia ribbon concentric with (-1.92, -1.50) below Level-2 green-roof parapet
  addOrganicSlab(
    makeRoundedRectPts(-2.40, -1.98, 0.62, 1.26, [0.48, 0.06, 0.06, 0.70], 12),
    2.48,
    2.58,
    steelMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  // One-piece curved beveled Level-2 green-roof parapet ribbon concentric with floor & fascia!
  addOrganicGreenRoof(-2.38, -1.96, 0.60, 1.24, [0.46, 0.06, 0.06, 0.68], 2.584, 2.84, 0.15, 1.15);

  // =========================================================================
  // 4. CENTRAL RECESSED ENTRY CORE + SCULPTED CURVED REAR CONCRETE CORE + REAL 3D STAIR HALL
  // =========================================================================
  // Monolithic ground-to-penthouse architectural concrete stair/service core with generous 0.48m curved rear-right drum!
  addBox(0.320, -0.85, -1.96, 0.618, 1.376, -0.886, darkConcreteMat);
  addOrganicSlab(
    makeRoundedRectPts(0.624, -1.96, 1.62, -0.886, [0.04, 0.48, 0.04, 0.04], 10),
    -0.85,
    1.556,
    darkConcreteMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  addBox(1.284, -0.85, -0.880, 1.62, 1.556, -0.264, darkConcreteMat);
  // Upper curved concrete core shaft rising cleanly from Level-2 up to the Penthouse plinth (y = 1.560..2.838)
  addOrganicSlab(
    makeRoundedRectPts(0.624, -1.96, 1.62, -0.264, [0.04, 0.48, 0.04, 0.04], 10),
    1.560,
    2.838,
    darkConcreteMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  // Hollow dark anodized front core facade + roof cap + REAL 3D INTERIOR CONNECTING HALLWAY (Level-2 <-> Right Wing!)
  addBox(0.624, 1.482, 0.880, 0.936, 2.636, 0.98, steelMat);
  addBox(0.624, 2.482, -0.258, 0.936, 2.636, 0.876, steelMat);
  addBox(0.624, 1.482, -0.258, 0.954, 1.558, 0.876, concreteMat);
  // Real 3D illuminated connecting oak hallway & split-level steps linking Level 2 (1.592) up to Right Wing (1.772)!
  addBox(0.442, 1.564, -0.252, 0.954, 1.592, 0.786, interiorWoodMat, false, true);
  addBox(0.740, 1.596, 0.140, 0.844, 1.682, 0.720, interiorWoodMat, false, true);
  addBox(0.848, 1.596, 0.140, 0.954, 1.772, 0.720, interiorWoodMat, false, true);
  addBox(0.442, 1.596, -0.252, 0.954, 2.416, -0.180, interiorWallMat, false, true);
  addBox(0.442, 1.596, 0.790, 0.954, 2.416, 0.874, interiorWallMat, false, true);
  addBox(0.442, 2.420, -0.252, 0.954, 2.476, 0.874, interiorWallMat, false, false);
  {
    const hallLamp = new THREE.Mesh(track(new THREE.CylinderGeometry(0.045, 0.045, 0.016, 10)), downlightMat);
    hallLamp.position.set(0.70, 2.412, 0.34);
    group.add(hallLamp);
    for (let st = 0; st < 4; st++) {
      const ty = 1.72 + st * 0.17;
      const sx = 0.50 + st * 0.10;
      addBox(sx, ty, -0.174, sx + 0.092, ty + 0.032, 0.04, walnutDoorMat);
    }
  }
  // Entry concrete threshold landing slab (softly rounded front corners!) + +X cheek wall
  addOrganicSlab(
    makeRoundedRectPts(0.320, -0.882, 1.28, 1.22, [0.04, 0.04, 0.16, 0.16], 8),
    0.166,
    0.30,
    concreteMat,
    { bevelSize: 0.014, bevelThick: 0.014 }
  );
  addBox(1.204, 0.304, -0.880, 1.28, 1.556, 0.880, darkConcreteMat);
  // Soft warm alabaster recessed entry foyer walls & ceiling (with REAL walk-through open doorway frame to studio!)
  addBox(0.326, 0.304, -0.878, 1.196, 1.394, -0.72, interiorWallMat, false, true);
  addWallWithOpenDoorFrameX(0.326, 0.304, -0.716, 0.376, 1.394, 0.88, interiorWallMat, -0.18, 0.42, 0.84, {
    dirX: -1,
    floorY: 0.375,
  });
  addBox(1.124, 0.304, -0.716, 1.196, 1.394, 0.88, interiorWallMat, false, true);
  addBox(0.340, 1.400, -0.82, 1.196, 1.472, 0.790, interiorWallMat, false, false);
  // Sleek cantilevered interior timber staircase treads visible inside central foyer core!
  for (let st = 0; st < 6; st++) {
    const ty = 0.46 + st * 0.18;
    const tz = -0.68 + st * 0.14;
    addBox(0.45, ty, tz, 0.86, ty + 0.036, tz + 0.11, walnutDoorMat);
  }
  // GRAND ARCHITECTURAL SLATTED-WALNUT PIVOT MAIN ENTRY DOOR + FULL-HEIGHT GLAZED SIDELIGHT!
  {
    const doorZ = 0.84;
    addBox(0.38, 0.304, doorZ - 0.045, 0.43, 1.386, doorZ + 0.045, steelMat);
    addBox(1.07, 0.304, doorZ - 0.045, 1.12, 1.386, doorZ + 0.045, steelMat);
    addBox(0.38, 1.392, doorZ - 0.045, 1.12, 1.442, doorZ + 0.045, steelMat);
    addBox(0.84, 0.326, doorZ - 0.036, 0.88, 1.386, doorZ + 0.036, steelMat);
    addBox(0.434, 0.304, doorZ - 0.04, 1.066, 0.322, doorZ + 0.04, steelMat);
    addBox(0.435, 0.326, doorZ - 0.022, 0.835, 1.384, doorZ + 0.016, walnutDoorMat);
    for (let sl = 0; sl < 5; sl++) {
      const slX = 0.47 + sl * 0.072;
      addBox(slX, 0.332, doorZ + 0.019, slX + 0.052, 1.378, doorZ + 0.031, walnutDoorMat);
    }
    addBox(0.765, 0.56, doorZ + 0.048, 0.785, 1.12, doorZ + 0.066, brassHardwareMat, false, false);
    addBox(0.769, 0.62, doorZ + 0.033, 0.781, 0.642, doorZ + 0.046, brassHardwareMat, false, false);
    addBox(0.769, 1.04, doorZ + 0.033, 0.781, 1.062, doorZ + 0.046, brassHardwareMat, false, false);
    const sideGlass = addBox(0.884, 0.326, doorZ - 0.005, 1.066, 1.384, doorZ + 0.005, glassMat, false, false);
    sideGlass.renderOrder = 3;
    const entryLamp = new THREE.Mesh(track(new THREE.CylinderGeometry(0.045, 0.045, 0.02, 10)), downlightMat);
    entryLamp.position.set(0.74, 1.39, 0.98);
    group.add(entryLamp);
    addBox(1.13, 0.966, 0.86, 1.175, 1.12, 0.91, steelMat);
    addBox(1.135, 0.94, 0.865, 1.17, 0.962, 0.905, downlightMat, false, false);
  }

  // Single sculpted pill-rounded floating concrete entry step leading into the scattered limestone stepping stones!
  group.updateMatrixWorld(true);
  const stepPositions: Array<{ sx: number; sy: number; sz: number; sw: number }> = [];
  {
    const sx = 0.72;
    const sz = 1.38;
    const sw = 0.98;
    const wp = new THREE.Vector3(sx, 0, sz).applyMatrix4(group.matrixWorld);
    const groundLocalY = getTerrainHeight(wp.x, wp.z) - baseY;
    const sy = Math.max(groundLocalY + 0.085, 0.16);
    stepPositions.push({ sx, sy, sz, sw });
    addOrganicSlab(
      makeRoundedRectPts(sx - sw * 0.5, sz - 0.135, sx + sw * 0.5, sz + 0.135, [0.12, 0.12, 0.12, 0.12], 8),
      sy - 0.075,
      sy,
      concreteMat,
      { bevelSize: 0.014, bevelThick: 0.014 }
    );
    addOrganicSlab(
      makeRoundedRectPts(sx - sw * 0.42, sz - 0.09, sx + sw * 0.42, sz + 0.06, [0.06, 0.06, 0.06, 0.06], 6),
      sy - 0.22,
      sy - 0.079,
      darkConcreteMat,
      { bevelSize: 0.008, bevelThick: 0.008 }
    );
    addBox(sx - sw * 0.34, sy - 0.092, sz + 0.065, sx + sw * 0.34, sy - 0.079, sz + 0.090, downlightMat, false, false);
  }

  // =========================================================================
  // 5. SWEEPING CURVED RIGHT-WING SKY TERRACE + CALATRAVA SCULPTURAL CONCRETE ARCH-PIER!
  // =========================================================================
  // Sculptural parabolic twin-ribbed concrete arch-pier curving organically out of the stream bank into the soffit!
  {
    const pierShape = new THREE.Shape();
    // Side-elevation curve in (u = outward along cantilever, v = vertical height)
    pierShape.moveTo(0.0, -0.78);
    pierShape.lineTo(0.56, -0.78);
    // Sweeping parabolic front-haunch rising organically to cradle the overhanging terrace soffit
    pierShape.bezierCurveTo(0.72, 0.10, 0.98, 1.08, 1.38, 1.55);
    pierShape.lineTo(1.38, 1.62);
    pierShape.lineTo(0.24, 1.62);
    // Concave interior architectural arch curve sweeping gracefully down to the hillside footing
    pierShape.bezierCurveTo(0.28, 0.96, 0.12, 0.12, 0.0, -0.78);
    pierShape.closePath();

    // Sculpted organic elliptical architectural light-well void piercing the concrete pier web!
    const voidHole = new THREE.Path();
    const vCx = 0.54;
    const vCy = 0.62;
    for (let i = 0; i <= 20; i++) {
      const a = -(i / 20) * Math.PI * 2;
      const vx = vCx + Math.cos(a) * 0.14 + Math.sin(a) * 0.06;
      const vy = vCy + Math.sin(a) * 0.44;
      if (i === 0) voidHole.moveTo(vx, vy);
      else voidHole.lineTo(vx, vy);
    }
    voidHole.closePath();
    pierShape.holes.push(voidHole);

    const pierGeo = track(
      new THREE.ExtrudeGeometry(pierShape, {
        depth: 0.44,
        curveSegments: 24,
        bevelEnabled: true,
        bevelSize: 0.026,
        bevelThickness: 0.026,
        bevelSegments: 3,
      })
    );
    pierGeo.translate(0, 0, -0.22);
    applyWorldMeterUVs(pierGeo, 0.68);
    const pierMesh = new THREE.Mesh(pierGeo, darkConcreteMat);
    pierMesh.position.set(1.04, 0.0, 1.50);
    pierMesh.rotation.y = -0.34;
    pierMesh.castShadow = true;
    pierMesh.receiveShadow = true;
    group.add(pierMesh);
  }

  // Sweeping curved & beveled Right-Wing sky terrace floor slab cantilevering gracefully over the garden brook!
  addOrganicSlab(
    makeRoundedRectPts(0.96, -0.22, 2.58, 2.74, [0.06, 0.18, 0.64, 0.42], 12),
    1.56,
    1.74,
    concreteMat,
    { bevelSize: 0.022, bevelThick: 0.022 }
  );
  // Right-Wing left structural wall & interior lining cut cleanly for a TRUE 3D walk-through passageway to the central hall!
  addWallWithOpenDoorFrameX(0.96, 1.744, -0.18, 1.18, 2.634, 2.02, concreteMat, 0.42, 0.50, 0.752, {
    dirX: 1,
    floorY: 1.744,
    skipFrame: true,
  });
  addBox(1.184, 1.744, -0.22, 2.50, 2.634, -0.04, darkConcreteMat);
  // Clean open minimalist warm-oak Right-Wing lounge interior + oak pass-through threshold into central stair hall!
  addBox(0.962, 1.746, 0.146, 1.180, 1.772, 0.694, interiorWoodMat, false, true);
  addBox(1.186, 1.744, -0.034, 2.390, 1.772, 1.970, interiorWoodMat, false, true);
  addWallWithOpenDoorFrameX(1.186, 1.776, 0.084, 1.26, 2.576, 1.964, interiorWallMat, 0.42, 0.50, 0.72, {
    dirX: 1,
    frameX0: 0.962,
    frameX1: 1.264,
  });
  addBox(1.186, 1.776, -0.034, 2.390, 2.576, 0.080, interiorWallMat, false, true);
  addBox(1.186, 2.580, -0.034, 2.390, 2.628, 1.970, interiorWallMat, false, false);
  // Luxury charcoal-felt-backed vertical acoustic walnut slat wall + shadow-gap baseboards (pure empty room!)
  addAcousticSlatsZ(1.36, 2.34, 1.808, 2.566, 0.085, 18);
  // Recessed dark-anodized architectural shadow-gap skirting baseboards (split cleanly around open stairwell portal [0.17..0.67]!)
  addBox(1.264, 1.775, 0.084, 2.386, 1.803, 0.094, steelMat, false, true);
  addBox(1.264, 1.775, 0.70, 1.274, 1.803, 1.958, steelMat, false, true);
  for (const [lx, lz] of [[1.62, 1.05], [2.14, 1.05]]) {
    const dl = new THREE.Mesh(track(new THREE.CylinderGeometry(0.050, 0.050, 0.018, 10)), downlightMat);
    dl.position.set(lx, 2.570, lz);
    group.add(dl);
  }
  // Operable multi-track sliding glass balcony doors on front (+Z) & river-side (+X) + flush corner mullion sealing light-leak!
  addSlidingCurtainWallZ(1.186, 2.390, 1.742, 2.636, 2.02, 2, { mullionW: 0.028, doorBay: 0, doorSlide: 0.14 });
  addSlidingCurtainWallX(-0.034, 1.970, 1.742, 2.636, 2.44, 2, { mullionW: 0.028 });
  addBox(2.392, 1.742, 1.972, 2.464, 2.636, 2.044, steelMat);
  // Continuous curved smoked-glass balcony balustrade following the sweeping Right-Wing cantilevered prow!
  {
    const rwPts: Pt2[] = [[1.04, 2.06]];
    for (let i = 0; i <= 8; i++) {
      const a = Math.PI - (Math.PI * 0.5) * (i / 8);
      rwPts.push([1.42 + Math.cos(a) * 0.38, 2.30 + Math.sin(a) * 0.38]);
    }
    rwPts.push([1.74, 2.68]);
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * 0.5 - (Math.PI * 0.5) * (i / 10);
      rwPts.push([1.92 + Math.cos(a) * 0.58, 2.10 + Math.sin(a) * 0.58]);
    }
    rwPts.push([2.50, 2.02]);
    addCurvedGlassBalustrade(rwPts, 1.742, 0.34, 7);
  }
  // Sweeping curved dark-anodized shadow fascia + one-piece curved beveled Right-Wing green-roof parapet!
  addOrganicSlab(
    makeRoundedRectPts(0.94, -0.26, 2.66, 2.56, [0.06, 0.20, 0.66, 0.42], 12),
    2.64,
    2.748,
    steelMat,
    { bevelSize: 0.012, bevelThick: 0.012 }
  );
  addOrganicGreenRoof(0.96, -0.24, 2.60, 2.46, [0.06, 0.18, 0.62, 0.38], 2.752, 2.98, 0.14, 1.1);

  // =========================================================================
  // 6. SCULPTURAL ELLIPTICAL-ROUNDED PENTHOUSE PAVILION + CURVED BRISE-SOLEIL + CLOUD GREEN ROOF
  // =========================================================================
  // Smoothly curved dark anodized plinth base bearing 100% squarely on Level-2 + curved concrete core!
  addOrganicSlab(
    makeRoundedRectPts(-0.08, -1.96, 1.64, -0.36, [0.34, 0.44, 0.18, 0.34], 10),
    2.842,
    2.865,
    steelMat,
    { bevelSize: 0.006, bevelThick: 0.006 }
  );
  // Exterior structural rear & left dark steel walls (rear-right curved flush with concrete drum core below!)
  addBox(-0.05, 2.869, -1.96, 1.236, 3.436, -1.880, steelMat);
  addBox(-0.05, 2.869, -1.876, 0.680, 3.436, -1.562, steelMat);
  addOrganicSlab(
    makeRoundedRectPts(1.240, -1.96, 1.62, -1.562, [0.02, 0.36, 0.02, 0.02], 10),
    2.869,
    3.436,
    steelMat,
    { bevelSize: 0.006, bevelThick: 0.006 }
  );
  addBox(-0.05, 2.869, -1.556, 0.340, 3.436, -0.40, steelMat);
  // Rhythmic curved oiled-walnut vertical brise-soleil louvers wrapping the west flank of the penthouse!
  {
    const pentLouverPts: Pt2[] = [
      [-0.08, -1.78],
      [-0.10, -1.16],
      [-0.08, -0.44],
    ];
    addCurvedTimberLouvers(pentLouverPts, 2.872, 3.432, 11, 0.022, 0.056);
  }
  // Real 3D illuminated penthouse stair-core landing visible through the open rear doorway frame!
  addBox(0.684, 2.872, -1.874, 1.236, 2.898, -1.556, interiorWoodMat, false, true);
  addBox(0.684, 2.902, -1.874, 1.236, 3.376, -1.810, interiorWallMat, false, true);
  addBox(0.684, 2.902, -1.806, 0.740, 3.376, -1.556, interiorWallMat, false, true);
  addBox(1.180, 2.902, -1.806, 1.236, 3.376, -1.556, interiorWallMat, false, true);
  addBox(0.684, 3.380, -1.874, 1.236, 3.428, -1.556, interiorWallMat, false, false);
  {
    const pentStairLamp = new THREE.Mesh(track(new THREE.CylinderGeometry(0.036, 0.036, 0.014, 10)), downlightMat);
    pentStairLamp.position.set(0.96, 3.370, -1.70);
    group.add(pentStairLamp);
  }
  // Warm oak penthouse floor strictly inside curtain walls & above plinth (ZERO coplanar overlap!)
  addBox(0.346, 2.872, -1.552, 1.530, 2.898, -0.490, interiorWoodMat, false, true);
  // Interior soft alabaster plaster walls & ceiling with TRUE walk-through open doorway frame to stair landing!
  addWallWithOpenDoorFrameZ(0.346, 2.902, -1.552, 1.530, 3.376, -1.44, interiorWallMat, 0.96, 0.38, 0.42, {
    dirZ: 1,
  });
  addBox(0.346, 2.902, -1.436, 0.430, 3.376, -0.490, interiorWallMat, false, true);
  addBox(0.346, 3.380, -1.552, 1.530, 3.428, -0.490, interiorWallMat, false, false);
  // Penthouse acoustic felt-backed walnut slat wall + shadow-gap baseboards + flush front-east corner mullion!
  addAcousticSlatsX(-1.32, -0.64, 2.926, 3.368, 0.434, 12);
  addBox(0.434, 2.901, -1.432, 0.444, 2.924, -0.496, steelMat, false, true);
  addBox(0.446, 2.901, -1.436, 0.74, 2.924, -1.426, steelMat, false, true);
  addBox(1.18, 2.901, -1.436, 1.524, 2.924, -1.426, steelMat, false, true);
  // Operable sliding glass terrace doors — flush anodized corner post at (1.58, -0.44)
  addSlidingCurtainWallZ(0.346, 1.530, 2.869, 3.436, -0.44, 3, { mullionW: 0.032, doorBay: 1, doorSlide: -0.14 });
  addSlidingCurtainWallX(-1.552, -0.490, 2.869, 3.436, 1.58, 2, { mullionW: 0.032 });
  addBox(1.548, 2.869, -0.472, 1.604, 3.436, -0.416, steelMat);
  // Sweeping elliptical-rounded sculptural green-roof cloud canopy crowning the penthouse!
  addOrganicGreenRoof(-0.32, -2.18, 1.90, -0.14, [0.58, 0.58, 0.58, 0.58], 3.442, 3.72, 0.15, 1.25);

  // =========================================================================
  // 7. FINE VELVETY GREEN ROOF MEADOWS + 3D SCULPTED VEINED BOTANICAL IVY DRAPES!
  // =========================================================================
  const rng = mulberry32(44091);
  const foliageGeo = track(createCrossedLeafGeo(0.115));
  const foliageMat = track(
    new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: textures.leafCluster,
      alphaTest: 0.30,
      alphaToCoverage: true,
      side: THREE.FrontSide,
    })
  );

  const tuftMatrices: THREE.Matrix4[] = [];
  const tuftColors: THREE.Color[] = [];
  const dummy = new THREE.Object3D();

  // Dense fine low-pile sedum, moss & meadow herbs strictly bounded inside every curved organic green-roof parapet!
  for (const bed of greenBeds) {
    const area = (bed.x1 - bed.x0) * (bed.z1 - bed.z0);
    const count = Math.round(area * 195 * bed.density);
    for (let i = 0; i < count; i++) {
      const gx = bed.x0 + rng() * (bed.x1 - bed.x0);
      const gz = bed.z0 + rng() * (bed.z1 - bed.z0);
      if (!pointInPoly2D(gx, gz, bed.poly)) continue;
      const edgeDist = Math.min(gx - bed.x0, bed.x1 - gx, gz - bed.z0, bed.z1 - gz);
      const isAccent = rng() < 0.10;
      const sc = isAccent ? 0.95 + rng() * 0.65 : 0.52 + rng() * 0.45;
      const yOff = isAccent ? 0.052 : 0.020 + Math.min(0.026, edgeDist * 0.05);
      dummy.position.set(gx, bed.y + yOff, gz);
      dummy.rotation.set((rng() - 0.5) * 0.32, rng() * Math.PI * 2, (rng() - 0.5) * 0.32);
      dummy.scale.set(sc * 1.15, sc * (isAccent ? 1.08 : 0.54), sc * 1.15);
      dummy.updateMatrix();
      tuftMatrices.push(dummy.matrix.clone());

      // Natural architectural sedum green-roof palette (#57642c olive-sage + subtle herbal highlights)
      const h = 0.20 + rng() * 0.058;
      const s = 0.34 + rng() * 0.18;
      const l = (isAccent ? 0.24 : 0.185) + rng() * 0.11;
      tuftColors.push(new THREE.Color().setHSL(h, s, l));
    }
  }
  // Small moss/grass tufts tucked organically along the sides of the floating concrete garden steps
  for (const st of stepPositions) {
    for (const side of [-1, 1]) {
      dummy.position.set(st.sx + side * (st.sw * 0.52 + rng() * 0.08), st.sy - 0.05, st.sz + (rng() - 0.5) * 0.10);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      const sc = 0.56 + rng() * 0.38;
      dummy.scale.set(sc, sc * 0.68, sc);
      dummy.updateMatrix();
      tuftMatrices.push(dummy.matrix.clone());
      tuftColors.push(new THREE.Color().setHSL(0.22 + rng() * 0.04, 0.42, 0.20 + rng() * 0.07));
    }
  }

  const greenRoofInst = new THREE.InstancedMesh(foliageGeo, foliageMat, tuftMatrices.length);
  greenRoofInst.name = 'modernGreenRoofFoliage';
  greenRoofInst.castShadow = true;
  greenRoofInst.receiveShadow = true;
  for (let i = 0; i < tuftMatrices.length; i++) {
    greenRoofInst.setMatrixAt(i, tuftMatrices[i]);
    greenRoofInst.setColorAt(i, tuftColors[i]);
  }
  greenRoofInst.instanceMatrix.needsUpdate = true;
  if (greenRoofInst.instanceColor) greenRoofInst.instanceColor.needsUpdate = true;
  group.add(greenRoofInst);

  // REAL 3D sculpted veined botanical ivy cascades spilling over the concrete parapets & planter box!
  const modernIvy = buildCastleBotanicalIvy(
    [
      // Curtain A: Lush cascade draping over Level-2 front-right green roof parapet
      { x0: -0.08, yTop: 2.86, yBot: 1.84, z0: 1.22, nx: 0, nz: 1, spreadX: 1.48, spreadZ: 0.06, stems: 14, spillTop: true },
      // Curtain B: Lush cascade spilling out of the Level-2 concrete planter box onto lower glazing
      { x0: -0.66, yTop: 1.80, yBot: 1.06, z0: 1.20, nx: 0, nz: 1, spreadX: 1.48, spreadZ: 0.05, stems: 12, spillTop: true },
      // Curtain C: Trailing vines spilling over the inner cheek wall of the Right Wing green roof
      { x0: 0.94, yTop: 2.98, yBot: 2.22, z0: 0.85, nx: -1, nz: 0, spreadX: 0.05, spreadZ: 1.35, stems: 10, spillTop: true },
    ],
    track,
    55201
  );
  modernIvy.name = 'modernBuildingBotanicalIvy';
  group.add(modernIvy);
  waterExcl.add(modernIvy);

  // =========================================================================
  // 8. DIRECTIONAL DOWNWARD ARCHITECTURAL SPOTLIGHTS (SOFT WARM POOLS, ZERO GLASS GLARE ORBS!)
  // =========================================================================
  const addArchDownSpot = (
    px: number,
    py: number,
    pz: number,
    tx: number,
    ty: number,
    tz: number,
    color: number,
    baseInt: number,
    dist: number,
    angle: number
  ): THREE.SpotLight => {
    const sp = new THREE.SpotLight(color, baseInt, dist, angle, 0.94, 1.7);
    sp.position.set(px, py, pz);
    sp.target.position.set(tx, ty, tz);
    group.add(sp);
    group.add(sp.target);
    return sp;
  };

  // Level-2 recessed ceiling wash aimed softly down onto the oak lounge & wrap-around terrace (2900K soft warm white!)
  const livingLight = addArchDownSpot(-0.98, 2.38, -0.25, -0.98, 1.52, 0.25, 0xffe4c4, 0.32, 4.6, 1.12);
  // Right-wing ceiling wash aimed down onto oak floor & balcony deck (never blasting sideways into balustrade glass!)
  const rightWingLight = addArchDownSpot(1.80, 2.54, 1.10, 1.80, 1.70, 1.72, 0xffe6c8, 0.30, 4.2, 1.05);
  // Entry soffit architectural downlight aimed gently down across the walnut pivot door & single concrete step
  const foyerLight = addArchDownSpot(0.76, 1.38, 1.06, 0.76, 0.05, 1.65, 0xffe0bc, 0.24, 4.2, 0.96);

  scene.add(group);
  group.updateMatrixWorld(true);
  mergeStaticGroupByMaterial(group, track, waterExcl);

  // =========================================================================
  // 8a. ARTICULATED 3D RAVEN WALKING LEDGES & SOARING ACROSS THE ISLAND
  // =========================================================================
  const ravenPerches: RavenPerch[] = [
    // 0: Level-2 front-left green-roof concrete coping (sunlit walkable strip clear of ivy!)
    { start: [-1.62, 2.84, 1.165], end: [-0.94, 2.84, 1.165], initT: 0.44, yaw: 0.22, outward: [-0.20, 0.98], name: 'L2_front_coping' },
    // 1: Right-Wing cantilevered green-roof front coping overlooking the river & stone bridge
    { start: [1.38, 2.98, 2.39], end: [1.94, 2.98, 2.39], initT: 0.50, yaw: -0.25, outward: [0.28, 0.96], name: 'RW_roof_coping' },
    // 2: Penthouse highest crown green-roof front coping surveying the entire island
    { start: [0.34, 3.72, -0.215], end: [1.24, 3.72, -0.215], initT: 0.45, yaw: 0.16, outward: [0.15, 0.99], name: 'Penthouse_coping' },
    // 3: Level-2 west green-roof concrete coping (long walkable west parapet overlooking the pines!)
    { start: [-2.305, 2.84, -1.25], end: [-2.305, 2.84, 0.42], initT: 0.55, yaw: -Math.PI * 0.48, outward: [-0.98, 0.18], name: 'L2_west_coping' },
    // 4: Level-2 west curved balcony steel handrail (playful little hops along the rail!)
    { start: [-2.30, 1.922, -0.92], end: [-2.30, 1.922, 0.25], initT: 0.56, yaw: -Math.PI * 0.46, outward: [-0.98, 0.20], isRail: true, name: 'L2_west_rail' },
  ];
  const houseRaven = buildHouseRaven(group, ravenPerches, track, 7331);

  // =========================================================================
  // 8b. SCULPTED NATURAL STEPPING STONES & MOSS PEBBLES LEADING TO STONE BRIDGE
  // =========================================================================
  {
    const stoneWalkMat = applyTriplanarPBR(
      track(
        new THREE.MeshStandardMaterial({
          color: 0xa8a193,
          roughness: 0.88,
          metalness: 0.02,
          envMapIntensity: 0.34,
        })
      ),
      {
        procMode: 'rock',
        scale: 2.2,
        bumpStrength: 0.88,
        pbrNormalScale: 0.90,
        pbrGain: 1.08,
        topMoss: 0.16,
        mossSlope: 0.72,
        microGrain: 0.34,
        groundBlend: 0.56,
        groundBlendHeight: 0.05,
        pbrSet: textures.pbr.naturalStone,
      }
    );

    const makeFlagstoneGeo = (rx: number, rz: number, seed: number): THREE.BufferGeometry => {
      const pts: THREE.Vector2[] = [];
      const verts = 9;
      for (let k = 0; k < verts; k++) {
        const a = (k / verts) * Math.PI * 2;
        const wob = 0.86 + Math.sin(a * 3.0 + seed) * 0.10 + Math.cos(a * 2.0 - seed * 1.7) * 0.08;
        pts.push(new THREE.Vector2(Math.cos(a) * rx * wob, Math.sin(a) * rz * wob));
      }
      const sh = new THREE.Shape(pts);
      const geo = new THREE.ExtrudeGeometry(sh, {
        depth: 0.12,
        curveSegments: 6,
        bevelEnabled: true,
        bevelSize: 0.024,
        bevelThickness: 0.018,
        bevelSegments: 2,
      });
      geo.rotateX(Math.PI * 0.5);
      geo.translate(0, 0.036, 0); // top sits cleanly ~3.6cm above local terrain, 10cm embedded into soil!
      return geo;
    };

    const walkGroup = new THREE.Group();
    walkGroup.name = 'modernBridgeSteppingStones';

    // 9 organically scattered flat-topped limestone stepping stones with clean mossy grass joints,
    // flowing straight from the single concrete entry step (-1.68, -0.06) to the stone arch bridge mouth (-0.10, +1.96)!
    const steppingSpecs: Array<[number, number, number, number, number]> = [
      // [worldX, worldZ, rx, rz, yaw]
      [-1.50, 0.06, 0.24, 0.17,  0.48],
      [-1.24, 0.24, 0.21, 0.16, -0.18],
      [-1.08, 0.48, 0.23, 0.17,  0.34],
      [-0.86, 0.72, 0.20, 0.15, -0.28],
      [-0.68, 0.98, 0.23, 0.16,  0.22],
      [-0.54, 1.24, 0.21, 0.15, -0.24],
      [-0.42, 1.50, 0.22, 0.16,  0.14],
      [-0.24, 1.74, 0.22, 0.16, -0.20],
      [-0.08, 1.98, 0.21, 0.15,  0.16],
    ];
    steppingSpecs.forEach(([sx, sz, rx, rz, yaw], idx) => {
      const fGeo = track(makeFlagstoneGeo(rx, rz, 14.3 + idx * 5.7));
      const fMesh = new THREE.Mesh(fGeo, stoneWalkMat);
      const gy = getTerrainHeight(sx, sz);
      // Match local terrain slope gently so stones nestle naturally without floating corners!
      const gx = (getTerrainHeight(sx + 0.15, sz) - getTerrainHeight(sx - 0.15, sz)) / 0.30;
      const gz = (getTerrainHeight(sx, sz + 0.15) - getTerrainHeight(sx, sz - 0.15)) / 0.30;
      fMesh.position.set(sx, gy, sz);
      fMesh.rotation.order = 'YXZ';
      fMesh.rotation.set(Math.atan(gz) * 0.72, yaw, -Math.atan(gx) * 0.72);
      fMesh.castShadow = true;
      fMesh.receiveShadow = true;
      walkGroup.add(fMesh);
    });

    // 10 small natural mossy accent stones tucked organically along the stepping-stone path edges
    const pebbleSpecs: Array<[number, number, number, number, number]> = [
      [-1.72, 0.28, 0.13, 0.07, 0.11],
      [-1.26, -0.02, 0.14, 0.08, 0.12],
      [-1.42, 0.48, 0.14, 0.08, 0.12],
      [-0.90, 0.36, 0.12, 0.07, 0.10],
      [-1.14, 0.78, 0.14, 0.08, 0.12],
      [-0.58, 0.76, 0.13, 0.07, 0.11],
      [-0.86, 1.24, 0.15, 0.09, 0.13],
      [-0.32, 1.18, 0.12, 0.07, 0.11],
      [-0.64, 1.58, 0.14, 0.08, 0.12],
      [-0.12, 1.50, 0.13, 0.07, 0.11],
    ];
    pebbleSpecs.forEach(([px, pz, sx, sy, sz], idx) => {
      const pGeo = track(createFracturedRockGeo(1.0, 4420 + idx * 29, 3, 0.56));
      const pMesh = new THREE.Mesh(pGeo, stoneWalkMat);
      const gy = getTerrainHeight(px, pz);
      pMesh.position.set(px, gy + sy * 0.18, pz);
      pMesh.scale.set(sx, sy, sz);
      pMesh.rotation.set(0.08 * (idx % 3 - 1), idx * 1.4, 0.06 * ((idx + 1) % 3 - 1));
      pMesh.castShadow = true;
      pMesh.receiveShadow = true;
      walkGroup.add(pMesh);
    });

    scene.add(walkGroup);
    walkGroup.updateMatrixWorld(true);
    mergeStaticGroupByMaterial(walkGroup, track, waterExcl);
  }

  let nightAmt = 0;

  return {
    group,
    setNight: (nightE: number) => {
      nightAmt = nightE;
      interiorWoodMat.emissiveIntensity = 0.36 + nightE * 0.44;
      interiorWallMat.emissiveIntensity = 0.44 + nightE * 0.44;
      lowerInteriorMat.emissiveIntensity = 0.12 + nightE * 0.38;
      downlightMat.emissiveIntensity = 1.55 + nightE * 1.35;
      livingLight.intensity = 0.32 + nightE * 2.05;
      livingLight.distance = 4.6 + nightE * 2.4;
      rightWingLight.intensity = 0.30 + nightE * 1.75;
      rightWingLight.distance = 4.2 + nightE * 2.0;
      foyerLight.intensity = 0.24 + nightE * 1.65;
      foyerLight.distance = 4.2 + nightE * 2.2;
    },
    update: (time: number, dt: number) => {
      const breathe = 1.0 + Math.sin(time * 1.6) * 0.012;
      livingLight.intensity = (0.32 + nightAmt * 2.05) * breathe;
      rightWingLight.intensity = (0.30 + nightAmt * 1.75) * breathe;
      houseRaven.update(time, dt);
    },
  };
}
