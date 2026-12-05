import * as THREE from 'three';
import { lambertMaterial, standardMaterial, tinted, watchTints, type Tinted } from '../look/material';
import { glowMaterial } from '../look/glow';
import { look, watchLook } from '../look/layer';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

import { RAIL_TOP_OFFSET, TRACK_DECK, TRACK_GAUGE, type TrainTrackSystem } from './trainTrack';
import { TRAIN_EVENT, TRAIN_SOUND, pushTrainEvent } from './trainSoundEvents';
import { TRAIN_BODY, TRAIN_CAR_STRIDE, TRAIN_WALKER } from './trainContact';
import { WIND_UNIFORMS } from './wind';
import { buildTrainEngineerGrandfather } from './life';
import type { ProceduralTextureSet } from './textures';
import { mergeIndexed, mergePart } from './mergeParts';
import type { TrainReload } from '../dev/reloadState';

export interface SteamTrainSystem {
  group: THREE.Group;
  update: (time: number, dt: number) => void;
  setNight: (nightE: number) => void;
}

interface TrainCarRig {
  root: THREE.Group;
  /** Arc-length offset behind the locomotive's center along upperCurve (positive = behind). */
  arcOffset: number;
  halfWheelbase: number;
  wheels: THREE.Object3D[];
  wheelRadius: number;
}

interface BrushedPBRSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

// =========================================================================
// PER-MATERIAL GEOMETRY BATCHER (Ultra-high detail at minimal draw calls!)
// =========================================================================
class MaterialBatcher {
  static redirects: Map<THREE.Material, Tinted> | null = null;
  private buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private tmpMat = new THREE.Matrix4();
  private tmpQuat = new THREE.Quaternion();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3();
  private tmpEuler = new THREE.Euler();

  add(
    srcGeo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: [number, number, number] = [0, 0, 0],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] = [1, 1, 1]
  ): void {
    const redir = MaterialBatcher.redirects?.get(mat);
    const targetMat = redir ? redir.target : mat;

    // Not clone(): that builds a default instance of the geometry's class first (see mergePart).
    const g = new THREE.BufferGeometry().copy(srcGeo);
    if (!g.index) {
      const n = g.attributes.position.count;
      const idx = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
      for (let i = 0; i < n; i++) idx[i] = i;
      g.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    if (!g.attributes.normal) g.computeVertexNormals();
    const count = g.attributes.position.count;
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv') {
        g.deleteAttribute(key);
      }
    }
    if (redir) {
      const cols = new Float32Array(count * 3);
      const r = redir.color.r, gr = redir.color.g, b = redir.color.b;
      for (let i = 0; i < count; i++) {
        const i3 = i * 3;
        cols[i3] = r;
        cols[i3 + 1] = gr;
        cols[i3 + 2] = b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      if (import.meta.hot) g.userData.tint = redir.use;
    }
    this.tmpPos.set(pos[0], pos[1], pos[2]);
    this.tmpEuler.set(rot[0], rot[1], rot[2]);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpScale.set(scale[0], scale[1], scale[2]);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    g.applyMatrix4(this.tmpMat);

    let list = this.buckets.get(targetMat);
    if (!list) {
      list = [];
      this.buckets.set(targetMat, list);
    }
    list.push(g);
  }

  flush(
    parent: THREE.Object3D,
    track: <T extends { dispose: () => void }>(obj: T) => T,
    castShadow: boolean | ((mat: THREE.Material) => boolean) = true,
    receiveShadow = true
  ): void {
    for (const [mat, geos] of this.buckets.entries()) {
      if (geos.length === 0) continue;
      const merged = mergeIndexed(geos, false);
      if (import.meta.hot && merged) watchTints(merged, geos);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      track(merged);
      const mesh = new THREE.Mesh(merged, mat);
      const isTransparent = (mat as THREE.Material).transparent;
      const shouldCast = typeof castShadow === 'function' ? castShadow(mat) : castShadow;
      mesh.castShadow = shouldCast && !isTransparent;
      mesh.receiveShadow = receiveShadow;
      parent.add(mesh);
    }
    this.buckets.clear();
  }

  /** Flushes each material bucket as a GPU InstancedMesh (count instances) so identical cars share 1 draw call per material! */
  flushInstanced(
    parent: THREE.Object3D,
    count: number,
    track: <T extends { dispose: () => void }>(obj: T) => T,
    castShadow: boolean | ((mat: THREE.Material) => boolean) = true,
    receiveShadow = true
  ): THREE.InstancedMesh[] {
    const out: THREE.InstancedMesh[] = [];
    for (const [mat, geos] of this.buckets.entries()) {
      if (geos.length === 0) continue;
      const merged = mergeIndexed(geos, false);
      if (import.meta.hot && merged) watchTints(merged, geos);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      track(merged);
      const inst = new THREE.InstancedMesh(merged, mat, count);
      const isTransparent = (mat as THREE.Material).transparent;
      const shouldCast = typeof castShadow === 'function' ? castShadow(mat) : castShadow;
      inst.castShadow = shouldCast && !isTransparent;
      inst.receiveShadow = receiveShadow;
      inst.frustumCulled = false;
      parent.add(inst);
      out.push(inst);
    }
    this.buckets.clear();
    return out;
  }
}

// =========================================================================
// HAND-BRUSHED PROCEDURAL PBR TEXTURE FORGE (Albedo + Roughness + Bump!)
// Layered bristle strokes, organic grime washes, rain streaks & edge wear!
// =========================================================================
function makeRand(seedInit: number): () => number {
  let s = seedInit >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function finalizeCanvasTex(
  canvas: HTMLCanvasElement,
  srgb: boolean,
  track: <T extends { dispose: () => void }>(obj: T) => T
): THREE.CanvasTexture {
  const tex = track(new THREE.CanvasTexture(canvas));
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 8;
  return tex;
}

/** Paints organic multi-bristle directional brush strokes across a canvas (wrappable!). */
function paintBristlePass(
  ctx: CanvasRenderingContext2D,
  size: number,
  rand: () => number,
  count: number,
  horizontal: boolean,
  rgbaFn: () => string,
  lenMin: number,
  lenMax: number,
  wMin: number,
  wMax: number
): void {
  for (let i = 0; i < count; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = lenMin + rand() * (lenMax - lenMin);
    const w = wMin + rand() * (wMax - wMin);
    const tilt = (rand() - 0.5) * 0.06;
    ctx.fillStyle = rgbaFn();
    // Draw wrapped across canvas boundary so textures tile seamlessly with zero seam!
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px + len < -10 || px - len > size + 10 || py + len < -10 || py - len > size + 10) continue;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(tilt);
        if (horizontal) ctx.fillRect(-len * 0.5, -w * 0.5, len, w);
        else ctx.fillRect(-w * 0.5, -len * 0.5, w, len);
        ctx.restore();
      }
    }
  }
}

/**
 * Paints sparse, tapered, organic painterly brush strokes here and there (wrappable!).
 * Leaves the underlying flat color calm and breathing, adding soft feathered wash bellies
 * with fine parallel dry-brush bristle hairs instead of noisy full-coverage rectangles.
 */
function paintSelectiveBrushPass(
  ctx: CanvasRenderingContext2D,
  size: number,
  rand: () => number,
  clusterCount: number,
  horizontal: boolean,
  colorFn: () => [number, number, number, number],
  lenMin: number,
  lenMax: number,
  wMin: number,
  wMax: number
): void {
  const drawTaperedStroke = (
    cx: number,
    cy: number,
    len: number,
    w: number,
    tilt: number,
    r: number,
    g: number,
    b: number,
    alpha: number,
    bristleSeeds: ReadonlyArray<{ off: number; lScale: number; wScale: number; aScale: number }>
  ) => {
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = cx + ox;
        const py = cy + oy;
        if (px + len < -16 || px - len > size + 16 || py + len < -16 || py - len > size + 16) continue;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(tilt + (horizontal ? 0 : Math.PI * 0.5));

        // 1. Soft tapered paint wash belly (zero hard rectangular ends!)
        const grad = ctx.createLinearGradient(-len * 0.5, 0, len * 0.5, 0);
        grad.addColorStop(0.0, `rgba(${r},${g},${b},0)`);
        grad.addColorStop(0.24, `rgba(${r},${g},${b},${(alpha * 0.55).toFixed(3)})`);
        grad.addColorStop(0.50, `rgba(${r},${g},${b},${(alpha * 0.72).toFixed(3)})`);
        grad.addColorStop(0.76, `rgba(${r},${g},${b},${(alpha * 0.48).toFixed(3)})`);
        grad.addColorStop(1.0, `rgba(${r},${g},${b},0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(0, 0, len * 0.5, w * 0.5, 0, 0, Math.PI * 2);
        ctx.fill();

        // 2. Delicate dry-brush bristle hairs riding inside the feathered stroke
        for (const h of bristleSeeds) {
          const hl = len * h.lScale;
          const hw = Math.max(0.7, w * h.wScale);
          const ha = alpha * h.aScale;
          const hg = ctx.createLinearGradient(-hl * 0.5, 0, hl * 0.5, 0);
          hg.addColorStop(0.0, `rgba(${r},${g},${b},0)`);
          hg.addColorStop(0.28, `rgba(${r},${g},${b},${ha.toFixed(3)})`);
          hg.addColorStop(0.72, `rgba(${r},${g},${b},${(ha * 0.85).toFixed(3)})`);
          hg.addColorStop(1.0, `rgba(${r},${g},${b},0)`);
          ctx.fillStyle = hg;
          ctx.fillRect(-hl * 0.5, h.off * w - hw * 0.5, hl, hw);
        }
        ctx.restore();
      }
    }
  };

  for (let c = 0; c < clusterCount; c++) {
    const baseX = rand() * size;
    const baseY = rand() * size;
    const strokesInCluster = 1 + (rand() < 0.45 ? 1 : 0) + (rand() < 0.20 ? 1 : 0);
    const [r, g, b, alpha] = colorFn();

    for (let s = 0; s < strokesInCluster; s++) {
      const spreadA = (rand() - 0.5) * 26;
      const spreadB = (rand() - 0.5) * 14;
      const x = (baseX + (horizontal ? spreadA : spreadB) + size) % size;
      const y = (baseY + (horizontal ? spreadB : spreadA) + size) % size;
      const len = lenMin + rand() * (lenMax - lenMin);
      const w = wMin + rand() * (wMax - wMin);
      const tilt = (rand() - 0.5) * 0.045;
      const bristleCount = 3 + Math.floor(rand() * 3);
      const bristleSeeds = Array.from({ length: bristleCount }, () => ({
        off: (rand() - 0.5) * 0.72,
        lScale: 0.62 + rand() * 0.36,
        wScale: 0.11 + rand() * 0.12,
        aScale: 0.65 + rand() * 0.55,
      }));
      drawTaperedStroke(x, y, len, w, tilt, r, g, b, alpha * (0.78 + rand() * 0.32), bristleSeeds);
    }
  }
}

/** 1. Flat-Painted Victorian Carriage Finish with Selective Hand-Brushed Character (Coach / Cab / Boxcar). */
function createBrushedWoodPBR(
  variant: 'coach' | 'boxcar',
  track: <T extends { dispose: () => void }>(obj: T) => T
): BrushedPBRSet {
  const size = 512;
  const cCan = document.createElement('canvas'); cCan.width = cCan.height = size;
  const rCan = document.createElement('canvas'); rCan.width = rCan.height = size;
  const bCan = document.createElement('canvas'); bCan.width = bCan.height = size;
  const cCtx = cCan.getContext('2d')!;
  const rCtx = rCan.getContext('2d')!;
  const bCtx = bCan.getContext('2d')!;
  const rand = makeRand(variant === 'coach' ? 41923 : 87231);

  const isCoach = variant === 'coach';
  // Calm, rich, unified flat base coat (clean painted Victorian mahogany / cedar lacquer — zero noisy barcode planks!)
  cCtx.fillStyle = isCoach ? '#925937' : '#966540';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = isCoach ? '#a8a8a8' : '#c6c6c6';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#848484';
  bCtx.fillRect(0, 0, size, size);

  // Subtle broad tonal glaze clouds here and there (warm sunlit lacquer + soft aged umber depth)
  for (let i = 0; i < 14; i++) {
    const px = rand() * size;
    const py = rand() * size;
    const rad = 58 + rand() * 96;
    const warm = rand() < 0.50;
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const cx = px + ox, cy = py + oy;
        if (cx + rad < 0 || cx - rad > size || cy + rad < 0 || cy - rad > size) continue;
        const g = cCtx.createRadialGradient(cx, cy, 4, cx, cy, rad);
        g.addColorStop(0, warm ? 'rgba(216,158,104,0.095)' : 'rgba(48,22,10,0.115)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        cCtx.fillStyle = g;
        cCtx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
      }
    }
  }

  // Whisper-quiet narrow carriage panel joints (delicate architectural relief, never loud dark stripes!)
  const plankCount = isCoach ? 16 : 14;
  const pw = size / plankCount;
  for (let i = 0; i < plankCount; i++) {
    const x = i * pw;
    // Almost imperceptible tonal breath between boards so it still reads as flat painted carriage panelling
    const delta = (rand() - 0.5) * 8;
    if (Math.abs(delta) > 1.2) {
      cCtx.fillStyle = delta > 0
        ? `rgba(225,180,132,${(delta * 0.004).toFixed(3)})`
        : `rgba(36,18,8,${(-delta * 0.005).toFixed(3)})`;
      cCtx.fillRect(x, 0, pw, size);
    }

    const seamW = 3.0;
    const sg = cCtx.createLinearGradient(x - 1, 0, x + seamW, 0);
    sg.addColorStop(0.0, 'rgba(28,14,6,0.0)');
    sg.addColorStop(0.38, isCoach ? 'rgba(30,14,6,0.17)' : 'rgba(26,12,6,0.24)');
    sg.addColorStop(0.72, 'rgba(228,184,136,0.065)');
    sg.addColorStop(1.0, 'rgba(228,184,136,0.0)');
    cCtx.fillStyle = sg;
    cCtx.fillRect(x - 1, 0, seamW + 2, size);

    const bg = bCtx.createLinearGradient(x - 1, 0, x + seamW, 0);
    bg.addColorStop(0.0, 'rgba(132,132,132,0)');
    bg.addColorStop(0.40, 'rgba(62,62,62,0.55)');
    bg.addColorStop(0.76, 'rgba(176,176,176,0.28)');
    bg.addColorStop(1.0, 'rgba(132,132,132,0)');
    bCtx.fillStyle = bg;
    bCtx.fillRect(x - 1, 0, seamW + 2, size);
  }

  // Selective painterly dry-brush strokes here & there (readable hand-brushed character on calm flat lacquer!)
  paintSelectiveBrushPass(
    cCtx, size, rand, isCoach ? 24 : 30, false,
    () => (rand() < 0.52
      ? [38 + Math.floor(rand() * 18), 18 + Math.floor(rand() * 10), 9 + Math.floor(rand() * 6), 0.15 + rand() * 0.11]
      : [232 + Math.floor(rand() * 18), 184 + Math.floor(rand() * 22), 130 + Math.floor(rand() * 22), 0.12 + rand() * 0.10]),
    76, 225, 5.5, 16.0
  );
  // Occasional soft horizontal dry-brush varnish wipes across panels for handmade character
  paintSelectiveBrushPass(
    cCtx, size, rand, isCoach ? 9 : 12, true,
    () => (rand() < 0.50
      ? [240, 198, 148, 0.085 + rand() * 0.065]
      : [42, 20, 10, 0.095 + rand() * 0.07]),
    54, 150, 4.5, 11.5
  );
  paintSelectiveBrushPass(
    rCtx, size, rand, 18, false,
    () => { const v = rand() < 0.5 ? 115 : 210; return [v, v, v, 0.12 + rand() * 0.10]; },
    65, 200, 6.0, 16.0
  );

  // Gentle vertical varnish glow up top & soft road-soot darkening right at the bottom sill
  const wash = cCtx.createLinearGradient(0, 0, 0, size);
  wash.addColorStop(0.0, 'rgba(246,216,174,0.07)');
  wash.addColorStop(0.24, 'rgba(28,16,8,0.0)');
  wash.addColorStop(0.78, 'rgba(28,16,8,0.04)');
  wash.addColorStop(1.0, 'rgba(22,12,6,0.16)');
  cCtx.fillStyle = wash;
  cCtx.fillRect(0, 0, size, size);

  return {
    map: finalizeCanvasTex(cCan, true, track),
    roughnessMap: finalizeCanvasTex(rCan, false, track),
    bumpMap: finalizeCanvasTex(bCan, false, track),
  };
}

/** 2. Calm Flat-Toned Weathered Tarred-Canvas Railway Roof with Subtle Brushes Here & There (zero tartan grid!). */
function createBrushedRoofPBR(track: <T extends { dispose: () => void }>(obj: T) => T): BrushedPBRSet {
  const size = 512;
  const cCan = document.createElement('canvas'); cCan.width = cCan.height = size;
  const rCan = document.createElement('canvas'); rCan.width = rCan.height = size;
  const bCan = document.createElement('canvas'); bCan.width = bCan.height = size;
  const cCtx = cCan.getContext('2d')!;
  const rCtx = rCan.getContext('2d')!;
  const bCtx = bCan.getContext('2d')!;
  const rand = makeRand(55219);

  // Calm flat matte weathered tar-canvas base (clean & quiet, never noisy cross-hatched plaid!)
  cCtx.fillStyle = '#75685a';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#d2d2d2';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Soft cloudy mottled soot & sun-bleached patches here and there (low contrast, natural!)
  for (let i = 0; i < 16; i++) {
    const px = rand() * size;
    const py = rand() * size;
    const rad = 52 + rand() * 110;
    const isSoot = rand() < 0.56;
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const cx = px + ox, cy = py + oy;
        if (cx + rad < 0 || cx - rad > size || cy + rad < 0 || cy - rad > size) continue;
        const g = cCtx.createRadialGradient(cx, cy, 4, cx, cy, rad);
        g.addColorStop(0, isSoot ? 'rgba(34,29,24,0.11)' : 'rgba(186,170,148,0.085)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        cCtx.fillStyle = g;
        cCtx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
      }
    }
  }

  // Selective painterly dry-brush strokes here & there along the roof arch (NO cross-hatched grid!)
  paintSelectiveBrushPass(
    cCtx, size, rand, 24, true,
    () => (rand() < 0.54
      ? [36, 30, 24, 0.10 + rand() * 0.08]
      : [198, 182, 160, 0.08 + rand() * 0.07]),
    64, 195, 5.0, 15.0
  );
  // A few subtle soot-wash drags running along the carriage length near seams
  paintSelectiveBrushPass(
    cCtx, size, rand, 10, false,
    () => [34, 28, 22, 0.07 + rand() * 0.05],
    52, 145, 4.0, 11.0
  );

  // Crisp, understated transverse standing-seam roof panel joints
  const panels = 8;
  for (let p = 0; p < panels; p++) {
    const py = (p / panels) * size;
    const sg = cCtx.createLinearGradient(0, py - 2, 0, py + 4);
    sg.addColorStop(0, 'rgba(24,20,16,0)');
    sg.addColorStop(0.38, 'rgba(28,22,18,0.28)');
    sg.addColorStop(0.72, 'rgba(206,192,172,0.12)');
    sg.addColorStop(1, 'rgba(206,192,172,0)');
    cCtx.fillStyle = sg;
    cCtx.fillRect(0, py - 2, size, 6);

    bCtx.fillStyle = 'rgba(200,200,200,0.45)';
    bCtx.fillRect(0, py, size, 2.5);
    bCtx.fillStyle = 'rgba(54,54,54,0.45)';
    bCtx.fillRect(0, py + 2.5, size, 2.0);
  }

  return {
    map: finalizeCanvasTex(cCan, true, track),
    roughnessMap: finalizeCanvasTex(rCan, false, track),
    bumpMap: finalizeCanvasTex(bCan, false, track),
  };
}

/** 3. Hammered & Brushed Cast-Iron / Painted Tender Metal PBR (oil sheen + soot + patina + rivets!). */
function createBrushedMetalPBR(
  variant: 'boiler' | 'tender' | 'brass' | 'crimson',
  track: <T extends { dispose: () => void }>(obj: T) => T
): BrushedPBRSet {
  const size = 256;
  const cCan = document.createElement('canvas'); cCan.width = cCan.height = size;
  const rCan = document.createElement('canvas'); rCan.width = rCan.height = size;
  const bCan = document.createElement('canvas'); bCan.width = bCan.height = size;
  const cCtx = cCan.getContext('2d')!;
  const rCtx = rCan.getContext('2d')!;
  const bCtx = bCan.getContext('2d')!;
  const rand = makeRand(variant === 'boiler' ? 11821 : variant === 'tender' ? 29311 : variant === 'brass' ? 77123 : 94321);

  const baseFill =
    variant === 'boiler' ? '#4a4540'
      : variant === 'tender' ? '#4f4a3d'
        : variant === 'brass' ? '#cfa252'
          : '#84261c';
  const baseRough =
    variant === 'boiler' ? '#686868'
      : variant === 'tender' ? '#9e9e9e'
        : variant === 'brass' ? '#525252'
          : '#8c8c8c';

  cCtx.fillStyle = baseFill; cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = baseRough; rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#828282'; bCtx.fillRect(0, 0, size, size);

  // Subtle hammered/oxidized patina clouds & oil sheen patches
  for (let i = 0; i < 80; i++) {
    const px = rand() * size, py = rand() * size, rad = 22 + rand() * 68;
    const warm = rand() < 0.48;
    const g = cCtx.createRadialGradient(px, py, 2, px, py, rad);
    if (variant === 'boiler') {
      g.addColorStop(0, warm ? 'rgba(112,96,78,0.16)' : 'rgba(16,15,14,0.22)');
    } else if (variant === 'tender') {
      g.addColorStop(0, warm ? 'rgba(98,74,48,0.18)' : 'rgba(26,24,20,0.20)');
    } else if (variant === 'brass') {
      g.addColorStop(0, warm ? 'rgba(246,216,138,0.20)' : 'rgba(92,66,28,0.22)');
    } else {
      g.addColorStop(0, warm ? 'rgba(165,64,46,0.18)' : 'rgba(42,14,10,0.24)');
    }
    g.addColorStop(1, 'rgba(0,0,0,0)');
    cCtx.fillStyle = g;
    cCtx.fillRect(px - rad, py - rad, rad * 2, rad * 2);

    const rg = rCtx.createRadialGradient(px, py, 2, px, py, rad);
    rg.addColorStop(0, warm ? 'rgba(55,55,55,0.26)' : 'rgba(215,215,215,0.24)');
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    rCtx.fillStyle = rg;
    rCtx.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }

  // Fine hand-rubbed directional metal / paint bristle strokes!
  const horiz = variant === 'boiler' || variant === 'brass';
  paintBristlePass(
    cCtx, size, rand, 620, horiz,
    () => (rand() < 0.5
      ? `rgba(18,16,14,${(0.05 + rand() * 0.12).toFixed(3)})`
      : `rgba(225,205,175,${(0.04 + rand() * 0.09).toFixed(3)})`),
    32, 165, 1.0, 3.6
  );
  paintBristlePass(
    rCtx, size, rand, 460, horiz,
    () => { const v = rand() < 0.5 ? 45 : 210; return `rgba(${v},${v},${v},${(0.08 + rand() * 0.16).toFixed(3)})`; },
    28, 150, 1.2, 4.2
  );
  paintBristlePass(
    bCtx, size, rand, 500, horiz,
    () => { const v = rand() < 0.5 ? 60 : 200; return `rgba(${v},${v},${v},${(0.08 + rand() * 0.14).toFixed(3)})`; },
    24, 130, 1.0, 2.8
  );

  // Subtle riveted iron plate seams on boiler & tender!
  if (variant === 'boiler' || variant === 'tender') {
    for (const yLine of [128, 384]) {
      cCtx.fillStyle = 'rgba(18,15,12,0.38)';
      cCtx.fillRect(0, yLine, size, 2.5);
      bCtx.fillStyle = '#383838';
      bCtx.fillRect(0, yLine, size, 2.5);
      for (let rx = 12; rx < size; rx += 24) {
        cCtx.fillStyle = 'rgba(210,192,168,0.22)';
        cCtx.beginPath(); cCtx.arc(rx, yLine - 6, 2.3, 0, Math.PI * 2); cCtx.fill();
        cCtx.beginPath(); cCtx.arc(rx, yLine + 8, 2.3, 0, Math.PI * 2); cCtx.fill();
        bCtx.fillStyle = '#dcdcdc';
        bCtx.beginPath(); bCtx.arc(rx, yLine - 6, 2.6, 0, Math.PI * 2); bCtx.fill();
        bCtx.beginPath(); bCtx.arc(rx, yLine + 8, 2.6, 0, Math.PI * 2); bCtx.fill();
      }
    }
  }

  return {
    map: finalizeCanvasTex(cCan, true, track),
    roughnessMap: finalizeCanvasTex(rCan, false, track),
    bumpMap: finalizeCanvasTex(bCan, false, track),
  };
}

// =========================================================================
// SMOOTH BEVELED ARCHITECTURAL GEOMETRY GENERATORS (ZERO SHARP CG EDGES!)
// =========================================================================

/** Builds a smooth parabolic arched railway roof with soft multi-segment rounded eaves! */
function createArchedRoofGeo(width: number, length: number, archRise: number, thickness: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const segs = 16;
  const shape = new THREE.Shape();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const x = -hw + t * width;
    const u = (t - 0.5) * 2;
    const y = archRise * (1 - u * u) + thickness;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = segs; i >= 0; i--) {
    const t = i / segs;
    const x = -hw + t * width;
    const u = (t - 0.5) * 2;
    const y = archRise * (1 - u * u);
    shape.lineTo(x, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: length,
    bevelEnabled: true,
    bevelThickness: 0.014,
    bevelSize: 0.011,
    bevelSegments: 3,
  });
  geo.translate(0, 0, -length * 0.5);
  // World-scale roof UVs so brushed canvas & standing-seam ribs read cleanly on top!
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) * 1.45 + 0.5, pos.getZ(i) * 0.95 + 0.5);
  }
  return geo;
}

/** Builds a softly beveled pitched gable boxcar roof extrusion with clean world-scale UVs! */
function createGableRoofGeo(width: number, length: number, ridgeRise: number, thickness: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, 0);
  shape.lineTo(0, ridgeRise);
  shape.lineTo(hw, 0);
  shape.lineTo(hw, thickness);
  shape.lineTo(0, ridgeRise + thickness);
  shape.lineTo(-hw, thickness);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: length,
    bevelEnabled: true,
    bevelThickness: 0.013,
    bevelSize: 0.010,
    bevelSegments: 3,
  });
  geo.translate(0, 0, -length * 0.5);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) * 1.55 + 0.5, pos.getZ(i) * 0.95 + 0.5);
  }
  return geo;
}

/**
 * Builds a genuine hollow wall panel with smoothly beveled arched-top window cutouts!
 * Multi-segment bevel catches warm realistic wood highlights along every window jamb & arch!
 */
function createWindowedSideWallGeo(
  length: number,
  height: number,
  thickness: number,
  windowCenters: readonly number[],
  winW: number,
  winY0: number,
  winStraightH: number,
  archR: number
): THREE.BufferGeometry {
  const hl = length * 0.5;
  const wall = new THREE.Shape();
  wall.moveTo(-hl, 0);
  wall.lineTo(hl, 0);
  wall.lineTo(hl, height);
  wall.lineTo(-hl, height);
  wall.closePath();

  const hw = winW * 0.5;
  for (const cx of windowCenters) {
    const hole = new THREE.Path();
    hole.moveTo(cx - hw, winY0);
    hole.lineTo(cx + hw, winY0);
    hole.lineTo(cx + hw, winY0 + winStraightH);
    if (archR > 0.001) {
      const arcSteps = 10;
      for (let i = 1; i < arcSteps; i++) {
        const a = (i / arcSteps) * Math.PI;
        hole.lineTo(cx + Math.cos(a) * hw, winY0 + winStraightH + Math.sin(a) * archR);
      }
    }
    hole.lineTo(cx - hw, winY0 + winStraightH);
    hole.closePath();
    wall.holes.push(hole);
  }

  const geo = new THREE.ExtrudeGeometry(wall, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: 0.007,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 10,
  });
  geo.translate(0, 0, -thickness * 0.5);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) * 1.45, pos.getY(i) * 1.45);
  }
  return geo;
}

/** Builds a curved eyebrow wooden drip-molding arch hood that crowns each Victorian arched window! */
function createWindowArchHoodGeo(winW: number, archR: number): THREE.BufferGeometry {
  const rOut = winW * 0.5 + 0.015;
  const rIn = winW * 0.5 - 0.002;
  const shape = new THREE.Shape();
  const steps = 10;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI;
    const x = Math.cos(a) * rOut;
    const y = Math.sin(a) * (archR + 0.014);
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = steps; i >= 0; i--) {
    const a = (i / steps) * Math.PI;
    shape.lineTo(Math.cos(a) * rIn, Math.sin(a) * (archR - 0.002));
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.016,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -0.008);
  return geo;
}

/**
 * Builds an authentic machined steel railway tire + inner guiding flange via LatheGeometry.
 * Oriented around the local X axis: outer beveled rim faces `+side`, inner rail flange faces `-side`.
 */
function createRailwayTireGeo(
  radius: number,
  width: number,
  flangeH: number,
  rimThick: number,
  side: 1 | -1,
  radialSegs = 28
): THREE.BufferGeometry {
  const hw = width * 0.5;
  const rIn = radius - rimThick;
  // LatheGeometry revolves (x = radius, y = axial position) around local Y; after rotateZ(-PI/2), +Y maps to +X!
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rIn, -hw),                        // inner rim back
    new THREE.Vector2(radius + flangeH * 0.72, -hw),    // flange back face
    new THREE.Vector2(radius + flangeH, -hw + 0.004),   // flange crest
    new THREE.Vector2(radius + flangeH * 0.78, -hw + 0.0085), // flange throat fillet
    new THREE.Vector2(radius + 0.001, -hw + 0.011),     // inner tread edge (coned slightly)
    new THREE.Vector2(radius - 0.001, hw - 0.003),      // outer tread edge
    new THREE.Vector2(radius - 0.004, hw),              // outer tire bevel
    new THREE.Vector2(rIn, hw),                         // outer inner-rim edge
    new THREE.Vector2(rIn, -hw),                        // close profile
  ];
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  // Rotate so lathe Y-axis becomes X-axis: side=+1 puts flange at -X (inside gauge), side=-1 puts flange at +X (inside gauge)!
  geo.rotateZ(side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5);
  return geo;
}

interface WheelAssetTriple {
  steelGeo: THREE.BufferGeometry;
  centerGeo: THREE.BufferGeometry;
  brassGeo: THREE.BufferGeometry;
}

/**
 * Builds shared museum-grade 12-spoke Baldwin-style locomotive driving wheel geometries
 * (LatheGeometry flanged steel tire + solid beveled crescent counterweight + teardrop crankpin boss + 12 tapered cast spokes!).
 */
function createDrivingWheelAssets(
  radius: number,
  side: 1 | -1,
  crankR: number,
  track: <T extends { dispose: () => void }>(obj: T) => T
): WheelAssetTriple {
  const steelList: THREE.BufferGeometry[] = [];
  const centerList: THREE.BufferGeometry[] = [];
  const brassList: THREE.BufferGeometry[] = [];

  const pushTo = (
    list: THREE.BufferGeometry[],
    src: THREE.BufferGeometry,
    pos: [number, number, number] = [0, 0, 0],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] = [1, 1, 1]
  ) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    }
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...pos),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
      new THREE.Vector3(...scale)
    );
    g.applyMatrix4(m);
    list.push(g);
  };

  // 1. Machined steel tire + inner guiding flange
  const tire = createRailwayTireGeo(radius, 0.032, 0.015, 0.016, side, 20);
  pushTo(steelList, tire);
  tire.dispose();

  // Steel crankpin projecting outward at bottom dead center (0, -crankR, 0)
  const pin = new THREE.CylinderGeometry(0.011, 0.012, 0.044, 8);
  pushTo(steelList, pin, [side * 0.018, -crankR, 0], [0, 0, Math.PI * 0.5]);
  pin.dispose();

  // 2. Cast-iron inner wheel rim ring (beveled annular ring seated cleanly inside the steel tire)
  const rimOuter = radius - 0.014;
  const rimInner = radius - 0.026;
  const rimShape = new THREE.Shape();
  rimShape.absarc(0, 0, rimOuter, 0, Math.PI * 2, false);
  const rimHole = new THREE.Path();
  rimHole.absarc(0, 0, rimInner, 0, Math.PI * 2, true);
  rimShape.holes.push(rimHole);
  const rimGeo = new THREE.ExtrudeGeometry(rimShape, {
    depth: 0.022,
    bevelEnabled: true,
    bevelThickness: 0.0025,
    bevelSize: 0.002,
    bevelSegments: 1,
    curveSegments: 16,
  });
  rimGeo.translate(0, 0, -0.011);
  rimGeo.rotateY(Math.PI * 0.5);
  pushTo(centerList, rimGeo);
  rimGeo.dispose();

  // Solid beveled crescent counterweight wedged cleanly opposite the crankpin (+Y top half)!
  const cwInner = radius * 0.56;
  const cwOuter = rimInner + 0.003;
  const cwHalfAng = Math.PI * 0.34;
  const cwShape = new THREE.Shape();
  const cwSteps = 8;
  for (let i = 0; i <= cwSteps; i++) {
    const a = Math.PI * 0.5 - cwHalfAng + (i / cwSteps) * cwHalfAng * 2;
    const px = Math.cos(a) * cwOuter;
    const py = Math.sin(a) * cwOuter;
    if (i === 0) cwShape.moveTo(px, py);
    else cwShape.lineTo(px, py);
  }
  for (let i = cwSteps; i >= 0; i--) {
    const a = Math.PI * 0.5 - cwHalfAng + (i / cwSteps) * cwHalfAng * 2;
    cwShape.lineTo(Math.cos(a) * cwInner, Math.sin(a) * cwInner);
  }
  cwShape.closePath();
  const cwGeo = new THREE.ExtrudeGeometry(cwShape, {
    depth: 0.020,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.0025,
    bevelSegments: 1,
  });
  cwGeo.translate(0, 0, -0.010);
  cwGeo.rotateY(Math.PI * 0.5);
  pushTo(centerList, cwGeo);
  cwGeo.dispose();

  // Sculpted cast-iron hub + teardrop crankpin boss (connecting center axle to -crankR!)
  const hubCyl = new THREE.CylinderGeometry(0.030, 0.033, 0.030, 10);
  pushTo(centerList, hubCyl, [0, 0, 0], [0, 0, Math.PI * 0.5]);
  hubCyl.dispose();
  const bossCyl = new THREE.CylinderGeometry(0.019, 0.022, 0.028, 10);
  pushTo(centerList, bossCyl, [side * 0.002, -crankR, 0], [0, 0, Math.PI * 0.5]);
  bossCyl.dispose();
  const webBox = new RoundedBoxGeometry(0.022, crankR, 0.034, 1, 0.005);
  pushTo(centerList, webBox, [side * 0.001, -crankR * 0.5, 0]);
  webBox.dispose();

  // 12 tapered oval-section cast spokes radiating cleanly from hub to inner rim!
  const spokeLen = rimInner - 0.022;
  const spokeGeo = new THREE.CylinderGeometry(0.0046, 0.0072, spokeLen, 6);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + Math.PI / 12;
    const midR = 0.024 + spokeLen * 0.5;
    pushTo(centerList, spokeGeo, [0, Math.cos(a) * midR, Math.sin(a) * midR], [a, 0, 0], [1.35, 1, 0.85]);
  }
  spokeGeo.dispose();

  // 3. Turned brass axle hub end-cap + hexagonal center nut!
  const capCyl = new THREE.CylinderGeometry(0.017, 0.021, 0.012, 12);
  pushTo(brassList, capCyl, [side * 0.018, 0, 0], [0, 0, Math.PI * 0.5]);
  capCyl.dispose();
  const hexNut = new THREE.CylinderGeometry(0.009, 0.009, 0.010, 6);
  pushTo(brassList, hexNut, [side * 0.025, 0, 0], [0, 0, Math.PI * 0.5]);
  hexNut.dispose();

  const mergeAll = (list: THREE.BufferGeometry[]) => {
    const m = mergeIndexed(list, false)!;
    for (const g of list) g.dispose();
    return track(m);
  };

  return {
    steelGeo: mergeAll(steelList),
    centerGeo: mergeAll(centerList),
    brassGeo: mergeAll(brassList),
  };
}

/**
 * Builds shared museum-grade dished cast-iron ribbed/spoked bogie & pilot wheels
 * (Machined LatheGeometry steel tire + inner flange + dished cast center with 8 radial ribs + proud axle boss!).
 */
function createRibbedBogieWheelAssets(
  radius: number,
  side: 1 | -1,
  spoked: boolean,
  track: <T extends { dispose: () => void }>(obj: T) => T
): { steelGeo: THREE.BufferGeometry; centerGeo: THREE.BufferGeometry } {
  const steelGeo = track(createRailwayTireGeo(radius, 0.025, 0.011, 0.012, side, 14));
  const centerList: THREE.BufferGeometry[] = [];
  const pushTo = (
    src: THREE.BufferGeometry,
    pos: [number, number, number] = [0, 0, 0],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] = [1, 1, 1]
  ) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    }
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...pos),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
      new THREE.Vector3(...scale)
    );
    g.applyMatrix4(m);
    centerList.push(g);
  };

  // Recessed cast-iron wheel center disc (skip full disc for spoked pilot wheels!)
  if (!spoked) {
    const webCyl = new THREE.CylinderGeometry(radius - 0.010, radius - 0.010, 0.012, 12);
    pushTo(webCyl, [-side * 0.001, 0, 0], [0, 0, Math.PI * 0.5]);
    webCyl.dispose();
  }
  // Proud cast center hub boss + machined outer ring step
  const hub = new THREE.CylinderGeometry(radius * 0.30, radius * 0.35, 0.024, 10);
  pushTo(hub, [side * 0.002, 0, 0], [0, 0, Math.PI * 0.5]);
  hub.dispose();
  const axleTip = new THREE.CylinderGeometry(radius * 0.16, radius * 0.16, 0.030, 6);
  pushTo(axleTip, [side * 0.004, 0, 0], [0, 0, Math.PI * 0.5]);
  axleTip.dispose();

  // 8 radial cast stiffening ribs (or open spokes on locomotive pilot wheel!)
  const ribLen = radius - 0.015;
  const rib = new THREE.CylinderGeometry(0.004, 0.0055, ribLen, 4);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const midR = 0.010 + ribLen * 0.45;
    pushTo(rib, [side * (spoked ? 0 : 0.005), Math.cos(a) * midR, Math.sin(a) * midR], [a, 0, 0], [1.2, 1, 0.85]);
  }
  rib.dispose();

  const mergedCenter = mergeIndexed(centerList, false)!;
  for (const g of centerList) g.dispose();
  return { steelGeo, centerGeo: track(mergedCenter) };
}

/** Places a railcar cleanly on the closed track spline using front & rear bogie contact points. */
function placeCarOnTrack(
  curve: THREE.CatmullRomCurve3,
  curveLen: number,
  centerU: number,
  halfWheelbase: number,
  outRoot: THREE.Group,
  pFront: THREE.Vector3,
  pRear: THREE.Vector3,
  dir: THREE.Vector3,
  right: THREE.Vector3,
  up: THREE.Vector3,
  mat: THREE.Matrix4
): void {
  const du = halfWheelbase / curveLen;
  const uF = (((centerU + du) % 1) + 1) % 1;
  const uR = (((centerU - du) % 1) + 1) % 1;
  curve.getPointAt(uF, pFront);
  curve.getPointAt(uR, pRear);

  outRoot.position.addVectors(pFront, pRear).multiplyScalar(0.5);
  outRoot.position.y += RAIL_TOP_OFFSET;

  dir.subVectors(pFront, pRear).normalize();
  right.set(dir.z, 0, -dir.x);
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  else right.normalize();
  up.crossVectors(dir, right).normalize();

  mat.makeBasis(right, up, dir);
  outRoot.quaternion.setFromRotationMatrix(mat);
}

/** Merges left+right wheel geometries onto a single axle so each spinning wheelset uses 2 draw calls instead of 5–7! */
function mergeWheelPairGeo(
  leftGeo: THREE.BufferGeometry,
  rightGeo: THREE.BufferGeometry,
  halfG: number,
  extraCentered?: THREE.BufferGeometry
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const prep = (src: THREE.BufferGeometry, tx: number, rotZ = 0) => {
    const g = mergePart(src);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    if (rotZ !== 0) g.rotateZ(rotZ);
    if (tx !== 0) g.translate(tx, 0, 0);
    parts.push(g);
  };
  prep(leftGeo, -halfG);
  prep(rightGeo, halfG);
  if (extraCentered) prep(extraCentered, 0, Math.PI * 0.5);
  const merged = mergeIndexed(parts, false)!;
  for (const g of parts) g.dispose();
  return merged;
}

/** Adds bogie truck frame/springs/brakes to `batcher` and registers its 2 spinning axle offsets for unified GPU instancing! */
function addDetailedBogieTruck(
  carIndex: number,
  batcher: MaterialBatcher,
  zPos: number,
  coilRingGeo: THREE.BufferGeometry,
  softBox: THREE.BufferGeometry,
  wheelCenterMat: THREE.Material,
  steelMat: THREE.Material,
  darkIronMat: THREE.Material,
  bogieAxleBindingsOut: Array<{ carIndex: number; zLocal: number }>
): void {
  const halfG = TRACK_GAUGE * 0.5;
  for (const dz of [-0.118, 0.118]) {
    bogieAxleBindingsOut.push({ carIndex, zLocal: zPos + dz });
  }
  // Arch-bar equalizer side-frames, hinged journal oil-boxes, stacked helical bolster coils & brake shoes!
  for (const side of [-1, 1]) {
    const sx = side * (halfG + 0.032);
    // Upper arched bar, lower tie bar & center bolster column struts
    batcher.add(softBox, darkIronMat, [sx, 0.098, zPos], [0, 0, 0], [0.022, 0.016, 0.31]);
    batcher.add(softBox, darkIronMat, [sx, 0.044, zPos], [0, 0, 0], [0.020, 0.014, 0.25]);
    for (const cz of [-0.044, 0.044]) {
      batcher.add(softBox, darkIronMat, [sx, 0.071, zPos + cz], [0, 0, 0], [0.022, 0.056, 0.015]);
    }
    // Cast-iron axle journal boxes with slightly slanted hinged oil-lid caps!
    for (const dz of [-0.118, 0.118]) {
      batcher.add(softBox, darkIronMat, [sx + side * 0.005, 0.068, zPos + dz], [0, 0, 0], [0.034, 0.046, 0.048]);
      batcher.add(softBox, wheelCenterMat, [sx + side * 0.019, 0.070, zPos + dz], [0, 0, -side * 0.16], [0.010, 0.034, 0.034]);
    }
    // True stacked helical coil bolster springs (2 columns x 4 coils!)
    for (const spZ of [-0.019, 0.019]) {
      for (let c = 0; c < 4; c++) {
        batcher.add(coilRingGeo, steelMat, [sx, 0.056 + c * 0.0095, zPos + spZ], [Math.PI * 0.5, 0, 0]);
      }
    }
    // Cast-iron curved brake shoes tucked cleanly against the inner face of both wheels!
    batcher.add(softBox, darkIronMat, [side * halfG, 0.064, zPos - 0.046], [0.22, 0, 0], [0.028, 0.044, 0.016]);
    batcher.add(softBox, darkIronMat, [side * halfG, 0.064, zPos + 0.046], [-0.22, 0, 0], [0.028, 0.044, 0.016]);
  }
  // Cross bolster transom & transverse brake hanger beams
  batcher.add(softBox, darkIronMat, [0, 0.102, zPos], [0, 0, 0], [TRACK_GAUGE + 0.072, 0.026, 0.064]);
  batcher.add(softBox, darkIronMat, [0, 0.064, zPos - 0.046], [0, 0, 0], [TRACK_GAUGE + 0.02, 0.014, 0.014]);
  batcher.add(softBox, darkIronMat, [0, 0.064, zPos + 0.046], [0, 0, 0], [TRACK_GAUGE + 0.02, 0.014, 0.014]);
}

// =========================================================================
// SCULPTED HISTORICAL RAILWAY HARDWARE GEOMETRY SUITE
// (Lathe-turned castings, extruded housings, bent TubeGeometry pipes & organic coal!)
// =========================================================================

/** Helper: LatheGeometry from [radius, y] profile points (axis = +Y). */
function latheProfile(pts: ReadonlyArray<[number, number]>, segs = 24): THREE.LatheGeometry {
  return new THREE.LatheGeometry(
    pts.map(([r, y]) => new THREE.Vector2(Math.max(0.0005, r), y)),
    segs
  );
}

/** Smooth bent pipe/handrail TubeGeometry along 3D control points. */
function makeBentTubeGeo(pts: ReadonlyArray<[number, number, number]>, radius: number, segs = 16, radialSegs = 8): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, y, z]) => new THREE.Vector3(x, y, z)), false, 'centripetal', 0.5);
  return new THREE.TubeGeometry(curve, segs, radius, radialSegs, false);
}

/** 1. Continuous Lathe-Turned Cast-Iron Baldwin Cap-Stack Smokestack (with recessed hollow soot bore!). */
function createSculptedSmokestackGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.098, -0.020], // curved boiler saddle flange
    [0.088,  0.012],
    [0.070,  0.045], // waist base
    [0.056,  0.140], // slender concave neck
    [0.058,  0.205],
    [0.074,  0.268], // bold Victorian crown flare
    [0.092,  0.305],
    [0.098,  0.318], // outer rolled lip
    [0.088,  0.328], // top rim crest
    [0.074,  0.324], // inner rim edge
    [0.052,  0.255], // hollow interior throat
    [0.048,  0.080], // deep recessed dark flue!
  ], 26);
}

/** 2. Lathe-Turned Cast-Iron Smokebox Front Plate (stepped ring + dished convex door + central boss!). */
function createSculptedSmokeboxDoorGeo(): THREE.LatheGeometry {
  const g = latheProfile([
    [0.194, 0.000], // outer riveted smokebox flange
    [0.194, 0.016],
    [0.180, 0.022], // door seat step
    [0.174, 0.036],
    [0.152, 0.062], // dished cast-iron door curve
    [0.118, 0.080],
    [0.076, 0.092],
    [0.048, 0.096], // central medallion boss seat
    [0.001, 0.098],
  ], 28);
  g.rotateX(Math.PI * 0.5); // orient axis along +Z (forward)
  return g;
}

/** 3. Lathe-Turned Fluted Brass Victorian Sand Dome (saddle skirt -> waist -> ogee cap -> finial!). */
function createSculptedSandDomeGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.098, -0.018], // curved saddle base hugging boiler
    [0.092,  0.010],
    [0.080,  0.024], // lower ogee collar
    [0.072,  0.042],
    [0.068,  0.112], // slender waist barrel
    [0.078,  0.128], // stepped cornice bead
    [0.074,  0.140],
    [0.060,  0.165], // domed cap curve
    [0.034,  0.184],
    [0.014,  0.196], // finial neck
    [0.018,  0.206], // acorn finial tip
    [0.001,  0.218],
  ], 24);
}

/** 4. Lathe-Turned Tall Molded Brass Steam Dome (classic Baldwin stepped silhouette!). */
function createSculptedSteamDomeGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.096, -0.018],
    [0.088,  0.012],
    [0.076,  0.026],
    [0.070,  0.044],
    [0.068,  0.138],
    [0.074,  0.150],
    [0.066,  0.168],
    [0.050,  0.196],
    [0.024,  0.212],
    [0.001,  0.218],
  ], 24);
}

/** 5. Lathe-Turned Cast-Brass Locomotive Bell (flared sound-bow lip + crown!). */
function createSculptedBellGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.048, 0.000], // flared rim lip
    [0.042, 0.010],
    [0.032, 0.030], // waist curve
    [0.027, 0.055],
    [0.020, 0.072], // crown shoulder
    [0.008, 0.080],
    [0.001, 0.084],
  ], 22);
}

/** 6. Lathe-Turned Ribbed Cast-Iron Steam Cylinder Lagging (with stepped bolted end flanges!). */
function createSculptedSteamCylGeo(): THREE.LatheGeometry {
  const g = latheProfile([
    [0.074, -0.128], // rear head recess
    [0.086, -0.122], // rear flange ring
    [0.088, -0.106],
    [0.082, -0.098], // main lagging barrel
    [0.084,  0.000],
    [0.082,  0.098],
    [0.088,  0.106], // front flange ring
    [0.086,  0.122],
    [0.074,  0.128], // front head seat
    [0.001,  0.128],
  ], 22);
  g.rotateX(Math.PI * 0.5);
  return g;
}

/** 7. Sculpted Victorian Oil Headlamp Housing + Parabolic Brass Reflector + Scalloped Chimney + Curved Lens! */
function addSculptedHeadlamp(
  batch: MaterialBatcher,
  ironMat: THREE.Material,
  brassMat: THREE.Material,
  lensMat: THREE.Material,
  glassMat: THREE.Material,
  cx: number,
  cy: number,
  cz: number
): void {
  // Arched Victorian lantern case body (ExtrudeGeometry — zero boxy cube!)
  const hw = 0.062, hBot = -0.062, hSpring = 0.022;
  const s = new THREE.Shape();
  s.moveTo(-hw, hBot);
  s.lineTo(hw, hBot);
  s.lineTo(hw, hSpring);
  s.absarc(0, hSpring, hw, 0, Math.PI, false);
  s.closePath();
  const caseGeo = new THREE.ExtrudeGeometry(s, {
    depth: 0.122,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 14,
  });
  caseGeo.translate(0, 0, -0.061);
  batch.add(caseGeo, ironMat, [cx, cy, cz]);
  caseGeo.dispose();

  // Arched overhanging brass visor brow above the lens!
  const browShape = new THREE.Shape();
  browShape.absarc(0, hSpring, hw + 0.011, 0, Math.PI, false);
  browShape.absarc(0, hSpring, hw - 0.002, Math.PI, 0, true);
  browShape.closePath();
  const browGeo = new THREE.ExtrudeGeometry(browShape, {
    depth: 0.036,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 14,
  });
  batch.add(browGeo, brassMat, [cx, cy, cz + 0.048]);
  browGeo.dispose();

  // Ornate Lathe-turned scalloped oil-lamp chimney ventilator atop the arched hood!
  const chimGeo = latheProfile([
    [0.034, 0.000],
    [0.022, 0.014],
    [0.018, 0.036],
    [0.036, 0.046], // flared rain cap skirt
    [0.028, 0.056],
    [0.012, 0.066],
    [0.001, 0.072],
  ], 16);
  batch.add(chimGeo, brassMat, [cx, cy + hSpring + hw - 0.004, cz - 0.004]);
  chimGeo.dispose();

  // Deep parabolic turned brass reflector bezel ring + recessed inner parabolic dish!
  const bezelGeo = latheProfile([
    [0.042, -0.026], // inner parabolic throat
    [0.052,  0.002],
    [0.058,  0.014], // outer brass bezel rim
    [0.062,  0.010],
    [0.060, -0.006],
  ], 24);
  bezelGeo.rotateX(Math.PI * 0.5);
  batch.add(bezelGeo, brassMat, [cx, cy - 0.004, cz + 0.066]);
  bezelGeo.dispose();

  // Warm glowing parabolic oil-wick core recessed inside reflector + curved convex specular glass lens!
  // (LatheGeometry profiles MUST ascend in y so outward normals face +Z after rotateX(+PI/2)!)
  const coreGeo = latheProfile([
    [0.045, -0.014],
    [0.044,  0.002],
    [0.028,  0.011],
    [0.001,  0.015],
  ], 20);
  coreGeo.rotateX(Math.PI * 0.5);
  batch.add(coreGeo, lensMat, [cx, cy - 0.004, cz + 0.062]);
  coreGeo.dispose();

  const convexGlassGeo = latheProfile([
    [0.054, 0.000],
    [0.048, 0.008],
    [0.028, 0.018],
    [0.001, 0.022],
  ], 20);
  convexGlassGeo.rotateX(Math.PI * 0.5);
  batch.add(convexGlassGeo, glassMat, [cx, cy - 0.004, cz + 0.066]);
  convexGlassGeo.dispose();

  // Twin curved wrought-iron scrolled support brackets anchoring headlamp shelf cleanly onto smokebox!
  for (const side of [-1, 1]) {
    const brGeo = makeBentTubeGeo([
      [side * 0.052, cy - 0.068, cz + 0.042],
      [side * 0.068, cy - 0.095, cz + 0.018],
      [side * 0.088, cy - 0.118, cz - 0.025],
    ], 0.007, 10, 6);
    batch.add(brGeo, ironMat);
    brGeo.dispose();
  }
}

/** 8. Sculpted AAR Janney Cast-Iron Knuckle Coupler + Draped Rubber Air-Brake Hose (ZERO plain boxes!). */
function addSculptedCoupler(
  batch: MaterialBatcher,
  ironMat: THREE.Material,
  brassMat: THREE.Material,
  zEnd: number,
  dir: 1 | -1, // +1 faces forward (+Z), -1 faces aft (-Z)
  y = 0.148
): void {
  // Cast-iron drawbar shank + beveled draft pocket collar
  const pocket = new RoundedBoxGeometry(0.064, 0.048, 0.052, 2, 0.010);
  batch.add(pocket, ironMat, [0, y, zEnd]);
  pocket.dispose();

  // Extruded asymmetric Janney knuckle coupler head (authentic hooked jaw silhouette!)
  const ks = new THREE.Shape();
  ks.moveTo(-0.018, 0.0);
  ks.lineTo(0.018, 0.0);
  ks.lineTo(0.028, 0.036);
  ks.lineTo(0.034, 0.056);
  ks.lineTo(0.016, 0.072);
  ks.lineTo(0.002, 0.064);
  ks.lineTo(0.012, 0.048);
  ks.lineTo(-0.008, 0.044);
  ks.lineTo(-0.026, 0.058);
  ks.lineTo(-0.032, 0.042);
  ks.lineTo(-0.022, 0.022);
  ks.closePath();
  const kGeo = new THREE.ExtrudeGeometry(ks, {
    depth: 0.032,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
  });
  kGeo.rotateX(Math.PI * 0.5);
  kGeo.translate(0, 0.016, 0);
  batch.add(kGeo, ironMat, [0, y, zEnd + dir * 0.018], [0, dir > 0 ? 0 : Math.PI, 0]);
  kGeo.dispose();

  // Draped catenary rubber Westinghouse air-brake hose with brass glad-hand tip!
  const hoseGeo = makeBentTubeGeo([
    [dir * 0.058, y - 0.008, zEnd + dir * 0.010],
    [dir * 0.048, y - 0.056, zEnd + dir * 0.048],
    [dir * 0.018, y - 0.068, zEnd + dir * 0.078],
  ], 0.0065, 10, 6);
  batch.add(hoseGeo, ironMat);
  hoseGeo.dispose();

  const gladGeo = latheProfile([[0.010, 0], [0.011, 0.014], [0.007, 0.020]], 8);
  batch.add(gladGeo, brassMat, [dir * 0.018, y - 0.074, zEnd + dir * 0.078], [dir * 0.45, 0, 0]);
  gladGeo.dispose();
}

/** 9. Sculpted 4-Spoked Cast-Iron Hand-Brake Wheel with Hub & Ratchet Pawl! */
function createSpokedBrakeWheelGeo(radius = 0.046): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const rim = new THREE.TorusGeometry(radius, 0.0072, 8, 20);
  rim.rotateX(Math.PI * 0.5);
  parts.push(rim);
  const hub = latheProfile([[0.013, -0.008], [0.014, 0.008], [0.008, 0.014], [0.001, 0.016]], 12);
  parts.push(hub);
  for (let i = 0; i < 4; i++) {
    const sp = new THREE.CylinderGeometry(0.0042, 0.0052, radius * 1.9, 6);
    sp.rotateZ(Math.PI * 0.5);
    sp.rotateY((i * Math.PI) / 4);
    parts.push(sp);
  }
  const norm = parts.map((p) => {
    const g = mergePart(p);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    return g;
  });
  const merged = mergeIndexed(norm, false)!;
  for (const p of parts) p.dispose();
  for (const g of norm) g.dispose();
  return merged;
}

/** 10. Lathe-Turned Victorian Clerestory Torpedo/Globe Brass Roof Ventilator! */
function createSculptedRoofVentGeo(): THREE.LatheGeometry {
  return latheProfile([
    [0.022, 0.000], // roof mounting flange
    [0.015, 0.008],
    [0.014, 0.032], // flue pipe stalk
    [0.028, 0.038], // flared storm skirt
    [0.032, 0.046], // globe louver rim
    [0.024, 0.058], // domed weather cap
    [0.010, 0.064],
    [0.005, 0.072], // finial spire
    [0.001, 0.078],
  ], 18);
}

/** 11. Miniature Cast-Iron & Brass Victorian Rear Marker Lantern (REPLACES giant floating red balls!). */
function addSculptedMarkerLantern(
  batch: MaterialBatcher,
  ironMat: THREE.Material,
  brassMat: THREE.Material,
  rubyLensMat: THREE.Material,
  x: number,
  y: number,
  z: number,
  side: 1 | -1
): void {
  // Curved wrought-iron scroll mounting bracket extending cleanly from balcony stanchion
  const brGeo = makeBentTubeGeo([
    [x - side * 0.004, y - 0.028, z + 0.020],
    [x + side * 0.006, y - 0.014, z + 0.004],
    [x + side * 0.008, y + 0.006, z - 0.008],
  ], 0.0045, 8, 6);
  batch.add(brGeo, ironMat);
  brGeo.dispose();

  const lx = x + side * 0.008;
  const lz = z - 0.010;

  // Lathe-turned stepped brass & blackened-iron lantern body (oil font + waist + stepped ventilator cap!)
  const bodyGeo = latheProfile([
    [0.015, -0.034], // base ring
    [0.022, -0.026], // oil fount bulge
    [0.018, -0.016],
    [0.019,  0.012], // lens housing drum
    [0.024,  0.018], // rain eave collar
    [0.016,  0.028], // stepped chimney vent
    [0.020,  0.036],
    [0.010,  0.044], // top cap
    [0.001,  0.048],
  ], 16);
  batch.add(bodyGeo, ironMat, [lx, y, lz]);
  bodyGeo.dispose();

  // Brass top bail ring + protective brass collar trim around lens housing
  const bailGeo = new THREE.TorusGeometry(0.011, 0.0022, 6, 12);
  batch.add(bailGeo, brassMat, [lx, y + 0.052, lz]);
  bailGeo.dispose();

  // Small beveled brass bullseye lens bezel + recessed glowing ruby-red Fresnel lens facing aft (-Z)!
  const lensBezel = latheProfile([
    [0.011, 0.000],
    [0.016, 0.008],
    [0.018, 0.005],
    [0.016, -0.004],
  ], 14);
  lensBezel.rotateX(-Math.PI * 0.5);
  batch.add(lensBezel, brassMat, [lx, y - 0.002, lz - 0.016]);
  lensBezel.dispose();

  const rubyGeo = latheProfile([
    [0.014, 0.000],
    [0.010, 0.006],
    [0.001, 0.009],
  ], 14);
  rubyGeo.rotateX(-Math.PI * 0.5);
  batch.add(rubyGeo, rubyLensMat, [lx, y - 0.002, lz - 0.018]);
  rubyGeo.dispose();
}

/** 12. Organic Fractured Anthracite Coal Heap + Irregular Sheared Coal Shards (ZERO regular Platonic dice!). */
function createOrganicCoalMoundGeo(): THREE.BufferGeometry {
  const segX = 18, segZ = 24;
  const w = 0.39, l = 0.54;
  const g = new THREE.PlaneGeometry(w, l, segX, segZ);
  g.rotateX(-Math.PI * 0.5);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const nx = x / (w * 0.5);
    const nz = z / (l * 0.5);
    const r2 = nx * nx + nz * nz;
    const mound = Math.max(0, 1.0 - r2 * 0.92);
    // Sharp multi-frequency ridged fracture displacement (looks like real jagged crushed anthracite!)
    const h1 = Math.abs(Math.sin(x * 34.7 + z * 21.3) * Math.cos(z * 29.1 - x * 17.5));
    const h2 = Math.abs(Math.sin(x * 67.3 - z * 53.9 + 1.4));
    const ridge = (1.0 - h1) * 0.028 + (1.0 - h2) * 0.014;
    const y = Math.pow(mound, 0.78) * 0.145 + ridge * Math.min(1, mound * 2.2) - 0.02;
    pos.setY(i, y);
  }
  const nonIdx = g.toNonIndexed();
  g.dispose();
  nonIdx.computeVertexNormals(); // flat fractured crystalline coal facets!
  return nonIdx;
}

function createIrregularCoalShardGeo(seed: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.034, 1);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n1 = Math.sin(x * 61.3 + y * 43.1 + seed * 7.1) * Math.cos(z * 57.9 - seed * 3.7);
    const n2 = Math.sin(y * 83.7 - z * 49.2 + seed * 11.3);
    const s = 0.72 + Math.abs(n1) * 0.52 + n2 * 0.18;
    // Asymmetric flattening + angular shear so every lump looks uniquely fractured!
    x *= s * (1.0 + 0.25 * Math.sin(seed * 5.3));
    y *= s * 0.68;
    z *= s * (1.0 + 0.25 * Math.cos(seed * 4.1));
    pos.setXYZ(i, x, y, z);
  }
  // IcosahedronGeometry is already non-indexed (flat facets need no toNonIndexed()).
  g.computeVertexNormals();
  return g;
}

/** A generator: each `yield` lets the async build repaint. */
export function* buildSteamTrain(
  scene: THREE.Scene,
  _textures: ProceduralTextureSet,
  track: <T extends { dispose: () => void }>(obj: T) => T,
  trackSys: TrainTrackSystem
): Generator<void, SteamTrainSystem, void> {
  const group = new THREE.Group();
  group.name = 'steamTrain';

  // =========================================================================
  // 1. HAND-BRUSHED PROCEDURAL PBR MATERIALS + VERTEX-COLOR DRAW-CALL CONSOLIDATION!
  //    Merges 14 distinct train materials into 4 shared vertex-colored materials (-34 draw calls!)
  // =========================================================================
  const coachWoodPBR = createBrushedWoodPBR('coach', track);
  const roofPBR = createBrushedRoofPBR(track);
  const boilerPBR = createBrushedMetalPBR('boiler', track);
  const brassPBR = createBrushedMetalPBR('brass', track);

  // Unified vertex-colored materials for batched train rendering (preserves exact hues & PBR textures!)
  const trainMetalMat = track(standardMaterial('train.metal', { map: boilerPBR.map, roughnessMap: boilerPBR.roughnessMap }));

  const trainBrightMetalMat = track(standardMaterial('train.brightMetal', { roughnessMap: brassPBR.roughnessMap }));

  // Matte/satin hand-brushed Victorian coach/cab/boxcar wood uses MeshLambertMaterial (keeps full wood grain map, zero IBL/GGX/3-tap bump overhead!)
  const trainWoodMat = track(lambertMaterial('train.wood', { map: coachWoodPBR.map }));

  const trainMatteMat = track(lambertMaterial('train.matte'));

  // Tag materials (keys into MaterialBatcher.redirects — never drawn directly!)
  const boilerIronMat = track(new THREE.MeshBasicMaterial());
  const smokeboxMat = track(new THREE.MeshBasicMaterial());
  const brassMat = track(new THREE.MeshBasicMaterial());
  const copperPipeMat = track(new THREE.MeshBasicMaterial());
  const steelRodMat = track(new THREE.MeshBasicMaterial());
  const crimsonBeamMat = track(new THREE.MeshBasicMaterial());
  const tenderMetalMat = track(new THREE.MeshBasicMaterial());
  const coalMat = track(new THREE.MeshBasicMaterial());
  const cabWoodMat = track(new THREE.MeshBasicMaterial());
  const boxcarWoodMat = track(new THREE.MeshBasicMaterial());
  const coachWoodMat = track(new THREE.MeshBasicMaterial());
  const darkTrimWoodMat = track(new THREE.MeshBasicMaterial());
  const interiorWoodMat = track(new THREE.MeshBasicMaterial());
  const seatVelvetMat = track(new THREE.MeshBasicMaterial());
  const curtainMat = track(new THREE.MeshBasicMaterial());

  const batches = {
    'train.metal': trainMetalMat,
    'train.brightMetal': trainBrightMetalMat,
    'train.wood': trainWoodMat,
    'train.matte': trainMatteMat,
  };
  MaterialBatcher.redirects = new Map<THREE.Material, Tinted>([
    [boilerIronMat,   tinted('train.boiler', batches)],
    [smokeboxMat,     tinted('train.smokebox', batches)],
    [tenderMetalMat,  tinted('train.tender', batches)],
    [crimsonBeamMat,  tinted('train.crimsonBeam', batches)],
    [brassMat,        tinted('train.brass', batches)],
    [copperPipeMat,   tinted('train.copperPipe', batches)],
    [steelRodMat,     tinted('train.steelRod', batches)],
    [cabWoodMat,      tinted('train.cabWood', batches)],
    [boxcarWoodMat,   tinted('train.boxcarWood', batches)],
    [coachWoodMat,    tinted('train.coachWood', batches)],
    [darkTrimWoodMat, tinted('train.darkTrim', batches)],
    [interiorWoodMat, tinted('train.interiorWood', batches)],
    [seatVelvetMat,   tinted('train.seatVelvet', batches)],
    [curtainMat,      tinted('train.curtain', batches)],
    [coalMat,         tinted('train.coal', batches)],
  ]);

  // Matte brushed tarred-canvas roof stays its own textured MeshLambertMaterial
  const roofCanvasMat = track(lambertMaterial('train.roof', { map: roofPBR.map }));

  const windowGlass = glowMaterial('glow.coachWindow', { transparent: true });
  const windowGlassMat = track(windowGlass.material);

  const interiorLamp = glowMaterial('glow.coachLamp');
  const interiorLampMat = track(interiorLamp.material);

  const fireboxMat = track(new THREE.MeshStandardMaterial({
    color: 0xff6a1a,
    emissive: new THREE.Color(0xff5510),
    emissiveIntensity: 1.85,
    roughness: 0.35,
  }));

  const headlampGlass = glowMaterial('glow.trainHeadlamp');
  const headlampMat = track(headlampGlass.material);

  const tailLamp = glowMaterial('glow.trainTailLamp');
  const tailLampMat = track(tailLamp.material);

  // SOFTLY BEVELED SHARED PRIMITIVES (segments=1 -> 108 tris) + crisp unitBox (12 tris) for tiny <2cm trim & interior parts!
  const softBox = track(new RoundedBoxGeometry(1, 1, 1, 1, 0.12));
  const subtleBevelBox = track(new RoundedBoxGeometry(1, 1, 1, 1, 0.055));
  const unitBox = track(new THREE.BoxGeometry(1, 1, 1));
  const unitCyl = track(new THREE.CylinderGeometry(1, 1, 1, 10));
  const unitSphere = track(new THREE.SphereGeometry(1, 10, 8));
  const bogieAxleGeo = new THREE.CylinderGeometry(0.017, 0.017, TRACK_GAUGE + 0.058, 8);
  const driveAxleGeo = new THREE.CylinderGeometry(0.024, 0.024, TRACK_GAUGE + 0.05, 8);
  const coilRingGeo = track(new THREE.TorusGeometry(0.012, 0.0034, 5, 10));

  // Only major exterior structural materials cast dynamic shadows into dynDepthRT every frame
  // (skips interior velvet/curtains/coal, glass, lamps & tiny brass/copper trim -> ~75% fewer dynShadow tris, identical look!)
  const noShadowMats = new Set<THREE.Material>([
    trainMatteMat,
    trainBrightMetalMat,
    windowGlassMat,
    interiorLampMat,
    fireboxMat,
    headlampMat,
    tailLampMat,
  ]);
  const shouldCastTrainShadow = (mat: THREE.Material): boolean => !noShadowMats.has(mat);

  const driveR = 0.125;
  const crankR = 0.045;
  const halfGauge = TRACK_GAUGE * 0.5;
  const driveRightAssets = createDrivingWheelAssets(driveR, 1, crankR, track);
  const driveLeftAssets = createDrivingWheelAssets(driveR, -1, crankR, track);
  const pilotRightAssets = createRibbedBogieWheelAssets(0.068, 1, true, track);
  const pilotLeftAssets = createRibbedBogieWheelAssets(0.068, -1, true, track);
  const bogieRightAssets = createRibbedBogieWheelAssets(0.068, 1, false, track);
  const bogieLeftAssets = createRibbedBogieWheelAssets(0.068, -1, false, track);

  // Merge multi-color wheel pair parts into ONE vertex-colored geometry per wheel type (cuts 7 wheel draw calls -> 3!)
  const mergeColoredParts = (entries: Array<{ geo: THREE.BufferGeometry; hex: number }>): THREE.BufferGeometry => {
    const parts: THREE.BufferGeometry[] = [];
    for (const e of entries) {
      const g = mergePart(e.geo);
      if (!g.attributes.normal) g.computeVertexNormals();
      const cnt = g.attributes.position.count;
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(cnt * 2), 2));
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
      const c = new THREE.Color(e.hex);
      const arr = new Float32Array(cnt * 3);
      for (let i = 0; i < cnt; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    }
    const merged = mergeIndexed(parts, false)!;
    for (const p of parts) p.dispose();
    return merged;
  };

  const drivePairTiresGeo = mergeWheelPairGeo(driveLeftAssets.steelGeo, driveRightAssets.steelGeo, halfGauge);
  const drivePairCentersGeo = mergeWheelPairGeo(driveLeftAssets.centerGeo, driveRightAssets.centerGeo, halfGauge, driveAxleGeo);
  const drivePairCapsGeo = mergeWheelPairGeo(driveLeftAssets.brassGeo, driveRightAssets.brassGeo, halfGauge);
  const drivePairUnifiedGeo = track(mergeColoredParts([
    { geo: drivePairTiresGeo, hex: 0xd0ccc4 },
    { geo: drivePairCentersGeo, hex: 0xa83226 },
    { geo: drivePairCapsGeo, hex: 0xdcb464 },
  ]));
  drivePairTiresGeo.dispose(); drivePairCentersGeo.dispose(); drivePairCapsGeo.dispose();

  const pilotPairTiresGeo = mergeWheelPairGeo(pilotLeftAssets.steelGeo, pilotRightAssets.steelGeo, halfGauge);
  const pilotPairCentersGeo = mergeWheelPairGeo(pilotLeftAssets.centerGeo, pilotRightAssets.centerGeo, halfGauge, bogieAxleGeo);
  const pilotPairUnifiedGeo = track(mergeColoredParts([
    { geo: pilotPairTiresGeo, hex: 0xd0ccc4 },
    { geo: pilotPairCentersGeo, hex: 0xa83226 },
  ]));
  pilotPairTiresGeo.dispose(); pilotPairCentersGeo.dispose();

  const bogiePairTiresGeo = mergeWheelPairGeo(bogieLeftAssets.steelGeo, bogieRightAssets.steelGeo, halfGauge);
  const bogiePairCentersGeo = mergeWheelPairGeo(bogieLeftAssets.centerGeo, bogieRightAssets.centerGeo, halfGauge, bogieAxleGeo);
  const bogiePairUnifiedGeo = track(mergeColoredParts([
    { geo: bogiePairTiresGeo, hex: 0xd0ccc4 },
    { geo: bogiePairCentersGeo, hex: 0x5c5752 },
  ]));
  bogiePairTiresGeo.dispose(); bogiePairCentersGeo.dispose();
  bogieAxleGeo.dispose();
  driveAxleGeo.dispose();

  const cars: TrainCarRig[] = [];
  const bogieAxleBindings: Array<{ carIndex: number; zLocal: number }> = [];

  yield;

  // =========================================================================
  // 2. HERO 4-6-0 STEAM LOCOMOTIVE (12-SPOKE DRIVERS, ARTICULATED VALVE GEAR, SPOKED PILOT!)
  // =========================================================================
  const locoRoot = new THREE.Group();
  locoRoot.name = 'steamLocomotive';
  const locoWheels: THREE.Object3D[] = [];
  const sideRods: THREE.Object3D[] = [];
  const mainRods: THREE.Object3D[] = [];
  const crossheads: THREE.Object3D[] = [];
  const locoBatch = new MaterialBatcher();

  // Beveled underframe chassis, crimson front buffer beam, bolted end-plates & sculpted Janney knuckle couplers!
  locoBatch.add(subtleBevelBox, smokeboxMat, [0, 0.16, 0.02], [0, 0, 0], [0.32, 0.09, 1.38]);
  locoBatch.add(softBox, crimsonBeamMat, [0, 0.155, 0.72], [0, 0, 0], [0.52, 0.092, 0.082]);
  for (const side of [-1, 1]) {
    // Forged end-caps & turned brass classification flag stanchions on front buffer beam!
    locoBatch.add(softBox, smokeboxMat, [side * 0.258, 0.155, 0.72], [0, 0, 0], [0.016, 0.096, 0.086]);
    const flagPost = latheProfile([[0.011, 0], [0.008, 0.012], [0.006, 0.082], [0.011, 0.092], [0.001, 0.104]], 10);
    locoBatch.add(flagPost, brassMat, [side * 0.225, 0.200, 0.72]);
    flagPost.dispose();
  }
  addSculptedCoupler(locoBatch, smokeboxMat, brassMat, 0.77, 1, 0.152);
  addSculptedCoupler(locoBatch, smokeboxMat, brassMat, -0.71, -1, 0.148);

  // Authentic Open-Frame Slatted Forged-Iron V-Pilot Cowcatcher (ZERO solid cone primitive!)
  {
    const apexZ = 0.995, baseZ = 0.745, topY = 0.148, botY = 0.026, halfW = 0.245;
    // Lower V-shaped forged iron rim & upper deck beam
    for (const side of [-1, 1]) {
      const botRim = makeBentTubeGeo([
        [0, botY, apexZ],
        [side * halfW * 0.52, botY + 0.002, (apexZ + baseZ) * 0.5 + 0.015],
        [side * halfW, botY + 0.004, baseZ],
      ], 0.010, 8, 6);
      locoBatch.add(botRim, smokeboxMat);
      botRim.dispose();
      const topRim = makeBentTubeGeo([
        [0, topY - 0.012, baseZ + 0.075],
        [side * halfW, topY - 0.012, baseZ],
      ], 0.010, 6, 6);
      locoBatch.add(topRim, crimsonBeamMat);
      topRim.dispose();
      // Rear vertical side brace connecting lower rim cleanly back to buffer beam
      const rearBrace = makeBentTubeGeo([
        [side * halfW, botY + 0.004, baseZ],
        [side * halfW, topY - 0.010, baseZ],
      ], 0.009, 4, 6);
      locoBatch.add(rearBrace, smokeboxMat);
      rearBrace.dispose();
    }
    // Central spine & 10 angled forged-iron slatted pilot bars converging to the V-nose!
    for (let i = -5; i <= 5; i++) {
      const f = i / 5;
      const af = Math.abs(f);
      const bx = f * halfW * 0.96;
      const bz = apexZ - af * (apexZ - baseZ);
      const tx = f * halfW * 0.92;
      const tz = (baseZ + 0.075) - af * 0.075;
      const bar = makeBentTubeGeo([
        [bx, botY + 0.004, bz],
        [(bx + tx) * 0.5, (botY + topY) * 0.5, (bz + tz) * 0.5],
        [tx, topY - 0.010, tz],
      ], i === 0 ? 0.011 : 0.0068, 6, 6);
      locoBatch.add(bar, boilerIronMat);
      bar.dispose();
    }
  }

  // Twin beveled running boards, brass handrails, smooth bent copper piping & Lathe-turned steam cylinders!
  const sculptedSteamCylGeo = createSculptedSteamCylGeo();
  const cylHeadBoltGeo = latheProfile([[0.068, 0], [0.064, 0.010], [0.048, 0.016], [0.018, 0.020], [0.001, 0.022]], 18);
  cylHeadBoltGeo.rotateX(Math.PI * 0.5);

  for (const side of [-1, 1]) {
    locoBatch.add(softBox, smokeboxMat, [side * 0.225, 0.29, 0.18], [0, 0, 0], [0.080, 0.024, 0.92]);
    // Brass handrail with curved drop ends & turned stanchion collars (NO floating spheres!)
    const hRailGeo = makeBentTubeGeo([
      [side * 0.215, 0.48, -0.24],
      [side * 0.215, 0.48,  0.18],
      [side * 0.215, 0.48,  0.60],
      [side * 0.195, 0.44,  0.65],
    ], 0.0075, 16, 8);
    locoBatch.add(hRailGeo, brassMat);
    hRailGeo.dispose();
    for (const hz of [-0.18, 0.08, 0.34, 0.56]) {
      const stGeo = latheProfile([[0.012, 0], [0.007, 0.012], [0.006, 0.036], [0.012, 0.044], [0.010, 0.052]], 10);
      stGeo.rotateZ(-side * Math.PI * 0.5);
      locoBatch.add(stGeo, brassMat, [side * 0.172, 0.48, hz]);
      stGeo.dispose();
    }

    // Smoothly bent hammered copper feedwater pipe + brass boiler check-valve clackbox (ZERO intersecting sticks!)
    const feedPipe = makeBentTubeGeo([
      [side * 0.205, 0.335, -0.25],
      [side * 0.205, 0.335,  0.22],
      [side * 0.208, 0.352,  0.34],
      [side * 0.192, 0.398,  0.37],
      [side * 0.172, 0.408,  0.37],
    ], 0.0095, 16, 8);
    locoBatch.add(feedPipe, copperPipeMat);
    feedPipe.dispose();
    // Turned brass boiler check-valve clackbox where feedwater enters the boiler!
    const clackGeo = latheProfile([[0.018, 0], [0.022, 0.012], [0.015, 0.028], [0.020, 0.036], [0.001, 0.044]], 12);
    clackGeo.rotateZ(-side * Math.PI * 0.5);
    locoBatch.add(clackGeo, brassMat, [side * 0.174, 0.408, 0.37]);
    clackGeo.dispose();

    // Secondary copper air-brake equalizer line running cleanly underneath the running board
    const airPipe = makeBentTubeGeo([
      [side * 0.200, 0.312, -0.24],
      [side * 0.200, 0.312,  0.36],
      [side * 0.195, 0.270,  0.42],
    ], 0.0065, 12, 6);
    locoBatch.add(airPipe, copperPipeMat);
    airPipe.dispose();

    // Smoothly curved copper sand pipe sweeping out of the sand dome skirt down toward the front driver!
    const sandPipe = makeBentTubeGeo([
      [side * 0.072, 0.575, 0.14],
      [side * 0.158, 0.520, 0.14],
      [side * 0.198, 0.395, 0.15],
      [side * 0.188, 0.275, 0.19],
      [side * 0.175, 0.195, 0.23],
    ], 0.0058, 14, 6);
    locoBatch.add(sandPipe, copperPipeMat);
    sandPipe.dispose();

    // Sculpted Lathe-turned ribbed steam cylinder + dished brass head + arched cast valve chest + drain cocks!
    locoBatch.add(sculptedSteamCylGeo, smokeboxMat, [side * 0.23, 0.145, 0.52]);
    locoBatch.add(cylHeadBoltGeo, brassMat, [side * 0.23, 0.145, 0.646]);
    locoBatch.add(cylHeadBoltGeo, brassMat, [side * 0.23, 0.145, 0.394], [Math.PI, 0, 0]);
    // Arched beveled cast-iron valve chest atop the cylinder + brass drain cocks underneath!
    const vcGeo = createArchedRoofGeo(0.098, 0.20, 0.024, 0.056);
    locoBatch.add(vcGeo, smokeboxMat, [side * 0.22, 0.188, 0.52]);
    vcGeo.dispose();
    for (const dcz of [0.46, 0.58]) {
      locoBatch.add(unitCyl, brassMat, [side * 0.23, 0.056, dcz], [0, 0, 0], [0.006, 0.024, 0.006]);
    }
  }
  sculptedSteamCylGeo.dispose();
  cylHeadBoltGeo.dispose();

  // Sculpted Lathe-Turned Two-Stage Westinghouse Air-Brake Compressor Pump on left boiler side!
  const pumpGeo = latheProfile([
    [0.030, -0.080],
    [0.036, -0.072],
    [0.036, -0.016], // lower air cylinder
    [0.024, -0.008], // center neck
    [0.024,  0.010],
    [0.038,  0.018], // upper steam cylinder with cooling ribs
    [0.038,  0.068],
    [0.032,  0.078],
    [0.016,  0.088],
    [0.001,  0.092],
  ], 16);
  locoBatch.add(pumpGeo, smokeboxMat, [-0.218, 0.415, -0.02]);
  pumpGeo.dispose();
  locoBatch.add(unitCyl, brassMat, [-0.218, 0.415, -0.02], [0, 0, 0], [0.040, 0.014, 0.040]);

  // 3 pairs of TRUE 12-SPOKE Baldwin driving wheels GPU-instanced (1 single draw call total instead of 9!)
  const driveZ = [0.22, -0.04, -0.30];
  const midDriveZ = -0.04;
  const driveWheelsInst = new THREE.InstancedMesh(drivePairUnifiedGeo, trainBrightMetalMat, driveZ.length);
  driveWheelsInst.castShadow = true;
  driveWheelsInst.frustumCulled = false;
  locoRoot.add(driveWheelsInst);

  for (const dz of driveZ) {
    // Cast-iron curved brake shoes + hanger brackets hugging the rear edge of all 6 driving wheels!
    for (const side of [-1, 1]) {
      const bx = side * (TRACK_GAUGE * 0.5);
      locoBatch.add(unitBox, smokeboxMat, [bx, driveR - 0.015, dz - 0.125], [0.15, 0, 0], [0.030, 0.072, 0.018]);
      locoBatch.add(unitCyl, smokeboxMat, [bx, driveR + 0.042, dz - 0.122], [0, 0, 0], [0.007, 0.088, 0.007]);
    }
  }

  // Detailed Front Pilot Truck (1 single unified draw call instead of 5!)
  {
    const pilotZ = 0.56;
    const pAx = new THREE.Group();
    pAx.position.set(0, 0.068, pilotZ);

    const pw = new THREE.Mesh(pilotPairUnifiedGeo, trainBrightMetalMat);
    pw.castShadow = false;
    pAx.add(pw);

    locoRoot.add(pAx);
    locoWheels.push(pAx);

    // Pilot truck equalizer side frames & journal boxes
    for (const side of [-1, 1]) {
      const sx = side * (TRACK_GAUGE * 0.5 + 0.028);
      locoBatch.add(softBox, smokeboxMat, [sx, 0.076, pilotZ], [0, 0, 0], [0.024, 0.036, 0.14]);
      locoBatch.add(softBox, smokeboxMat, [sx + side * 0.008, 0.068, pilotZ], [0, 0, 0], [0.028, 0.042, 0.044]);
    }
  }

  // Sculpted I-Beam Coupling Side Rods, Main Rods & Crossheads (left+right pre-merged -> 6 draw calls instead of 16!)
  const mainRodLen = 0.37; // center crankpin (-0.04) -> reciprocating crosshead (+0.33)!
  {
    const sRodGrp = new THREE.Group();
    const srb = new MaterialBatcher();
    const mRodGrp = new THREE.Group();
    const mrb = new MaterialBatcher();
    const xHeadGrp = new THREE.Group();
    const xcb = new MaterialBatcher();

    for (const side of [-1, 1] as const) {
      const sideX = side * (TRACK_GAUGE * 0.5 + 0.024);
      const rodX = sideX + side * 0.018;

      srb.add(unitBox, steelRodMat, [sideX, 0, 0], [0, 0, 0], [0.011, 0.014, 0.54]);
      srb.add(unitBox, steelRodMat, [sideX,  0.009, 0], [0, 0, 0], [0.016, 0.007, 0.56]);
      srb.add(unitBox, steelRodMat, [sideX, -0.009, 0], [0, 0, 0], [0.016, 0.007, 0.56]);
      for (const rz of [-0.26, 0.0, 0.26]) {
        srb.add(unitCyl, steelRodMat, [sideX, 0, rz], [0, 0, Math.PI * 0.5], [0.021, 0.022, 0.021]);
        srb.add(unitCyl, brassMat, [sideX + side * 0.005, 0, rz], [0, 0, Math.PI * 0.5], [0.013, 0.024, 0.013]);
        srb.add(unitCyl, brassMat, [sideX, 0.023, rz], [0, 0, 0], [0.006, 0.012, 0.006]);
      }

      mrb.add(unitBox, steelRodMat, [rodX, 0, mainRodLen * 0.5], [0, 0, 0], [0.011, 0.015, mainRodLen - 0.02]);
      mrb.add(unitBox, steelRodMat, [rodX,  0.0095, mainRodLen * 0.5], [0, 0, 0], [0.016, 0.0075, mainRodLen]);
      mrb.add(unitBox, steelRodMat, [rodX, -0.0095, mainRodLen * 0.5], [0, 0, 0], [0.016, 0.0075, mainRodLen]);
      mrb.add(unitCyl, steelRodMat, [rodX, 0, 0], [0, 0, Math.PI * 0.5], [0.023, 0.024, 0.023]);
      mrb.add(unitCyl, brassMat, [rodX + side * 0.006, 0, 0], [0, 0, Math.PI * 0.5], [0.014, 0.025, 0.014]);
      mrb.add(unitCyl, brassMat, [rodX, 0, mainRodLen], [0, 0, Math.PI * 0.5], [0.015, 0.022, 0.015]);

      xcb.add(unitBox, steelRodMat, [rodX, 0, 0], [0, 0, 0], [0.024, 0.046, 0.056]);
      xcb.add(unitCyl, brassMat, [rodX, 0, 0], [0, 0, Math.PI * 0.5], [0.011, 0.032, 0.011]);
      xcb.add(unitCyl, steelRodMat, [rodX, 0, 0.095], [Math.PI * 0.5, 0, 0], [0.009, 0.17, 0.009]);

      locoBatch.add(unitBox, steelRodMat, [rodX, driveR + 0.024, 0.34], [0, 0, 0], [0.016, 0.010, 0.22]);
      locoBatch.add(unitBox, steelRodMat, [rodX, driveR - 0.024, 0.34], [0, 0, 0], [0.016, 0.010, 0.22]);
      locoBatch.add(unitBox, smokeboxMat, [rodX - side * 0.010, driveR + 0.02, 0.23], [0, 0, 0], [0.032, 0.11, 0.024]);
      locoBatch.add(unitCyl, steelRodMat, [side * 0.215, 0.22, 0.34], [Math.PI * 0.5, 0, 0], [0.006, 0.20, 0.006]);
    }

    srb.flush(sRodGrp, track, false);
    sRodGrp.position.set(0, driveR - crankR, midDriveZ);
    locoRoot.add(sRodGrp);
    sideRods.push(sRodGrp);

    mrb.flush(mRodGrp, track, false);
    mRodGrp.position.set(0, driveR - crankR, midDriveZ);
    locoRoot.add(mRodGrp);
    mainRods.push(mRodGrp);

    xcb.flush(xHeadGrp, track, false);
    xHeadGrp.position.set(0, driveR, midDriveZ + mainRodLen);
    locoRoot.add(xHeadGrp);
    crossheads.push(xHeadGrp);
  }

  // Hammered brushed metallic boiler + riveted smokebox + Lathe-turned smokebox door with locking dogs, hinges & dart handles!
  const boilerGeo = track(new THREE.CylinderGeometry(0.185, 0.185, 0.86, 28));
  locoBatch.add(boilerGeo, boilerIronMat, [0, 0.40, 0.16], [Math.PI * 0.5, 0, 0]);
  const smokeboxGeo = track(new THREE.CylinderGeometry(0.193, 0.193, 0.28, 28));
  locoBatch.add(smokeboxGeo, smokeboxMat, [0, 0.40, 0.54], [Math.PI * 0.5, 0, 0]);

  const sculptedDoorGeo = createSculptedSmokeboxDoorGeo();
  locoBatch.add(sculptedDoorGeo, smokeboxMat, [0, 0.40, 0.672]);
  sculptedDoorGeo.dispose();

  // 12 radial forged iron locking dogs around the smokebox door perimeter + twin side door hinges!
  for (let d = 0; d < 12; d++) {
    const a = (d / 12) * Math.PI * 2;
    locoBatch.add(
      unitBox,
      boilerIronMat,
      [Math.cos(a) * 0.172, 0.40 + Math.sin(a) * 0.172, 0.706],
      [0, 0, a],
      [0.024, 0.011, 0.018]
    );
  }
  for (const hy of [0.33, 0.47]) {
    locoBatch.add(softBox, boilerIronMat, [0.165, hy, 0.704], [0, 0, 0], [0.056, 0.018, 0.020]);
  }
  // Turned brass embossed front numberplate medallion + crossed forged steel smokebox locking dart handles!
  const medGeo = latheProfile([[0.048, 0], [0.052, 0.008], [0.045, 0.015], [0.036, 0.018], [0.001, 0.020]], 20);
  medGeo.rotateX(Math.PI * 0.5);
  locoBatch.add(medGeo, brassMat, [0, 0.40, 0.768]);
  medGeo.dispose();
  locoBatch.add(unitCyl, steelRodMat, [0, 0.40, 0.790], [0, 0, 0.42], [0.006, 0.11, 0.006]);
  locoBatch.add(unitCyl, steelRodMat, [0, 0.40, 0.795], [0, 0, -0.78], [0.005, 0.085, 0.005]);

  const bandGeo = track(new THREE.TorusGeometry(0.189, 0.011, 8, 28));
  for (const bz of [-0.14, 0.04, 0.24, 0.41]) {
    locoBatch.add(bandGeo, brassMat, [0, 0.40, bz]);
  }

  // Continuous Lathe-Turned Cast-Iron Baldwin Cap-Stack Smokestack (with recessed dark soot bore & rolled brass crown!)
  const sculptedStackGeo = createSculptedSmokestackGeo();
  locoBatch.add(sculptedStackGeo, smokeboxMat, [0, 0.562, 0.54]);
  sculptedStackGeo.dispose();
  const stackRimGeo = track(new THREE.TorusGeometry(0.088, 0.012, 10, 26));
  locoBatch.add(stackRimGeo, brassMat, [0, 0.882, 0.54], [Math.PI * 0.5, 0, 0]);

  const stackTipAnchor = new THREE.Object3D();
  stackTipAnchor.position.set(0, 0.895, 0.54);
  locoRoot.add(stackTipAnchor);

  const cylSteamAnchor = new THREE.Object3D();
  cylSteamAnchor.position.set(-0.26, 0.16, 0.50);
  locoRoot.add(cylSteamAnchor);

  // 3 DISTINCT Historical Boiler-Top Castings:
  // (a) Turned Cast-Brass Locomotive Bell suspended inside a curved wrought-iron harp yoke!
  {
    const bellZ = 0.335;
    const bellY = 0.585;
    const harpGeo = makeBentTubeGeo([
      [-0.062, bellY - 0.012, bellZ],
      [-0.056, bellY + 0.055, bellZ],
      [-0.048, bellY + 0.095, bellZ],
      [ 0.048, bellY + 0.095, bellZ],
      [ 0.056, bellY + 0.055, bellZ],
      [ 0.062, bellY - 0.012, bellZ],
    ], 0.0068, 16, 6);
    locoBatch.add(harpGeo, smokeboxMat);
    harpGeo.dispose();
    const bellGeo = createSculptedBellGeo();
    locoBatch.add(bellGeo, brassMat, [0, bellY + 0.012, bellZ], [0.06, 0, 0]);
    bellGeo.dispose();
    // Bell clapper ball + top yoke crossbar
    locoBatch.add(unitSphere, brassMat, [0, bellY + 0.012, bellZ], [0, 0, 0], [0.011, 0.011, 0.011]);
    locoBatch.add(unitCyl, smokeboxMat, [0, bellY + 0.096, bellZ], [0, 0, Math.PI * 0.5], [0.008, 0.11, 0.008]);
  }
  // (b) Lathe-Turned Fluted Victorian Brass Sand Dome!
  const sandDomeGeo = createSculptedSandDomeGeo();
  locoBatch.add(sandDomeGeo, brassMat, [0, 0.568, 0.14]);
  sandDomeGeo.dispose();

  // (c) Lathe-Turned Tall Molded Brass Steam Dome + Twin Pop-Safety Valves + Multi-Chime Brass Steam Whistle!
  const steamDomeGeo = createSculptedSteamDomeGeo();
  locoBatch.add(steamDomeGeo, brassMat, [0, 0.568, -0.07]);
  steamDomeGeo.dispose();
  const whistleGeo = latheProfile([[0.006, 0], [0.014, 0.012], [0.015, 0.072], [0.011, 0.088], [0.001, 0.098]], 12);
  locoBatch.add(whistleGeo, brassMat, [0.062, 0.615, -0.145]);
  whistleGeo.dispose();
  const safetyGeo = latheProfile([[0.010, 0], [0.014, 0.016], [0.009, 0.044], [0.015, 0.056], [0.001, 0.064]], 10);
  locoBatch.add(safetyGeo, brassMat, [-0.052, 0.620, -0.135]);
  safetyGeo.dispose();

  // Sculpted Arched Victorian Oil Headlamp Housing + Parabolic Brass Reflector + Scalloped Chimney + Convex Lens!
  addSculptedHeadlamp(locoBatch, smokeboxMat, brassMat, headlampMat, windowGlassMat, 0, 0.602, 0.678);
  let head = look('light.trainHeadlamp');
  const headlampLight = new THREE.PointLight(head.color, head.intensity, head.distance, 2.0);
  // Lit at night and in a tunnel, whichever is brighter.
  const setHeadlamp = () => {
    headlampLight.intensity = Math.max(head.intensity + nightLevel * head.night, tunnelDarkness * head.tunnel);
  };
  if (import.meta.hot) {
    watchLook(
      () => look('light.trainHeadlamp'),
      (h) => {
        head = h;
        headlampLight.color.set(h.color);
        headlampLight.distance = h.distance;
        setHeadlamp();
      },
    );
  }
  headlampLight.position.set(0, 0.58, 0.98);
  locoRoot.add(headlampLight);

  // === SOFTLY BEVELED HOLLOW VICTORIAN ENGINEER'S CAB WITH ARCHED EYEBROW MOLDINGS ===
  const cabLen = 0.54;
  const cabW = 0.51;
  const cabBaseY = 0.21;
  const cabWallH = 0.52;
  const cabZ = -0.45;
  const cabSideWallGeo = createWindowedSideWallGeo(cabLen, cabWallH, 0.032, [-0.11, 0.12], 0.155, 0.20, 0.18, 0.045);
  const cabArchHoodGeo = createWindowArchHoodGeo(0.155, 0.045);

  for (const side of [-1, 1]) {
    locoBatch.add(cabSideWallGeo, cabWoodMat, [side * (cabW * 0.5 - 0.016), cabBaseY, cabZ], [0, Math.PI * 0.5, 0]);
    // Softly beveled mahogany belt rail & upper cornice trim
    locoBatch.add(softBox, darkTrimWoodMat, [side * (cabW * 0.5 + 0.005), cabBaseY + 0.195, cabZ], [0, 0, 0], [0.020, 0.024, cabLen + 0.014]);
    locoBatch.add(softBox, darkTrimWoodMat, [side * (cabW * 0.5 + 0.004), cabBaseY + cabWallH - 0.022, cabZ], [0, 0, 0], [0.018, 0.030, cabLen + 0.014]);
    for (const wz of [-0.11, 0.12]) {
      // Slide open the engineer's rear side window on the camera-facing (+X) side so the old man leans comfortably by the sill!
      if (!(side === 1 && wz < 0)) {
        locoBatch.add(subtleBevelBox, windowGlassMat, [side * (cabW * 0.5 - 0.016), cabBaseY + 0.31, cabZ + wz], [0, 0, 0], [0.008, 0.21, 0.15]);
        locoBatch.add(softBox, darkTrimWoodMat, [side * (cabW * 0.5 - 0.004), cabBaseY + 0.30, cabZ + wz], [0, 0, 0], [0.015, 0.013, 0.155]);
      }
      // Curved arched wooden eyebrow molding over each cab window!
      locoBatch.add(cabArchHoodGeo, darkTrimWoodMat, [side * (cabW * 0.5 + 0.004), cabBaseY + 0.38, cabZ + wz], [0, Math.PI * 0.5, 0]);
    }
    // Beveled brass builder plaque + gold pinstripe!
    locoBatch.add(softBox, brassMat, [side * (cabW * 0.5 + 0.006), cabBaseY + 0.105, cabZ], [0, 0, 0], [0.012, 0.056, 0.130]);
    locoBatch.add(unitCyl, brassMat, [side * (cabW * 0.5 + 0.024), cabBaseY + 0.24, cabZ - cabLen * 0.5 + 0.01], [0, 0, 0], [0.008, 0.35, 0.008]);
    locoBatch.add(softBox, smokeboxMat, [side * (cabW * 0.5 - 0.01), cabBaseY - 0.06, cabZ - cabLen * 0.5 + 0.05], [0, 0, 0], [0.026, 0.11, 0.08]);
  }
  cabSideWallGeo.dispose();
  cabArchHoodGeo.dispose();

  const cabFrontGeo = createWindowedSideWallGeo(cabW - 0.04, cabWallH, 0.032, [-0.145, 0.145], 0.088, 0.27, 0.05, 0.044);
  locoBatch.add(cabFrontGeo, cabWoodMat, [0, cabBaseY, cabZ + cabLen * 0.5 - 0.016]);
  cabFrontGeo.dispose();
  for (const side of [-1, 1]) {
    locoBatch.add(subtleBevelBox, windowGlassMat, [side * 0.145, cabBaseY + 0.32, cabZ + cabLen * 0.5 - 0.016], [0, 0, 0], [0.085, 0.095, 0.008]);
  }

  // Real Recessed Cab Interior (floor, backhead, live firebox, brass gauges, notched throttle quadrant & seats!)
  locoBatch.add(subtleBevelBox, interiorWoodMat, [0, cabBaseY + 0.015, cabZ], [0, 0, 0], [cabW - 0.04, 0.028, cabLen - 0.02]);
  locoBatch.add(unitCyl, smokeboxMat, [0, 0.40, cabZ + 0.16], [Math.PI * 0.5, 0, 0], [0.16, 0.14, 0.16]);
  locoBatch.add(softBox, fireboxMat, [0, 0.31, cabZ + 0.085], [0, 0, 0], [0.12, 0.11, 0.026]);
  locoBatch.add(unitCyl, brassMat, [0, 0.50, cabZ + 0.085], [Math.PI * 0.5, 0, 0], [0.032, 0.018, 0.032]);
  // Shiny brass steam regulator/throttle lever + T-grip positioned directly inside the old man's gripping hand!
  locoBatch.add(unitCyl, brassMat, [0.074, 0.415, cabZ - 0.005], [-0.36, 0, 0], [0.0085, 0.18, 0.0085]);
  locoBatch.add(unitCyl, brassMat, [0.074, 0.478, cabZ - 0.037], [0, 0, Math.PI * 0.5], [0.0095, 0.056, 0.0095]);
  locoBatch.add(unitCyl, smokeboxMat, [0.074, 0.355, cabZ + 0.020], [0, 0, Math.PI * 0.5], [0.036, 0.012, 0.036]);
  for (const side of [-1, 1]) {
    locoBatch.add(softBox, darkTrimWoodMat, [side * 0.16, cabBaseY + 0.075, cabZ - 0.13], [0, 0, 0], [0.12, 0.11, 0.18]);
  }
  locoBatch.add(unitSphere, interiorLampMat, [0, cabBaseY + cabWallH - 0.02, cabZ - 0.04], [0, 0, 0], [0.032, 0.026, 0.032]);

  // Add the beloved Grandfather Engineer seated at the controls, centered in the open +X cab window!
  const engineerRig = buildTrainEngineerGrandfather(_textures, track);
  const engBaseY = 0.214;
  engineerRig.group.position.set(0.144, engBaseY, cabZ - 0.142);
  engineerRig.group.rotation.y = 0.10;
  engineerRig.group.scale.setScalar(0.72);
  engineerRig.headGroup.rotation.set(0.04, 0.30, 0.02);
  locoRoot.add(engineerRig.group);

  // Smoothly Beveled Brushed-Canvas Barrel-Vault Overhanging Cab Roof + Rolled Gutter Eaves + Soft Hatch!
  const cabRoofGeo = createArchedRoofGeo(cabW + 0.12, cabLen + 0.18, 0.082, 0.026);
  locoBatch.add(cabRoofGeo, roofCanvasMat, [0, cabBaseY + cabWallH - 0.005, cabZ - 0.02]);
  cabRoofGeo.dispose();
  for (const side of [-1, 1]) {
    // Rolled half-round rain gutter tube along cab roof eaves!
    locoBatch.add(unitCyl, darkTrimWoodMat, [side * (cabW * 0.5 + 0.062), cabBaseY + cabWallH + 0.006, cabZ - 0.02], [Math.PI * 0.5, 0, 0], [0.012, cabLen + 0.18, 0.012]);
  }
  // Sculpted arched-roof louvered sliding ventilator cupola on cab roof with brass slide rails (NO flat box!)
  const cabHatchRoof = createArchedRoofGeo(0.22, 0.24, 0.028, 0.014);
  locoBatch.add(cabHatchRoof, darkTrimWoodMat, [0, cabBaseY + cabWallH + 0.118, cabZ - 0.02]);
  cabHatchRoof.dispose();
  locoBatch.add(subtleBevelBox, cabWoodMat, [0, cabBaseY + cabWallH + 0.106, cabZ - 0.02], [0, 0, 0], [0.175, 0.028, 0.19]);
  for (const side of [-1, 1]) {
    locoBatch.add(unitCyl, brassMat, [side * 0.105, cabBaseY + cabWallH + 0.098, cabZ - 0.02], [Math.PI * 0.5, 0, 0], [0.005, 0.30, 0.005]);
  }

  locoBatch.flush(locoRoot, track, shouldCastTrainShadow);
  group.add(locoRoot);
  cars.push({
    root: locoRoot,
    arcOffset: 0.0,
    halfWheelbase: 0.48,
    wheels: locoWheels,
    wheelRadius: driveR,
  });

  // A repaint point for the async build (one ~59 ms task before, measured 2026-12-04).
  yield;

  // =========================================================================
  // 3. WEATHERED BRUSHED-IRON COAL TENDER (BEVELED COPING + MULTI-CHUNK COAL!)
  // =========================================================================
  {
    const tendRoot = new THREE.Group();
    tendRoot.name = 'steamTrainTender';
    const tWheels: THREE.Object3D[] = [];
    const tBatch = new MaterialBatcher();

    const tW = 0.46, tL = 0.82;
    tBatch.add(subtleBevelBox, smokeboxMat, [0, 0.15, 0], [0, 0, 0], [0.46, 0.068, 0.90]);
    tBatch.add(softBox, crimsonBeamMat, [0, 0.15, -0.455], [0, 0, 0], [0.48, 0.068, 0.028]);
    addSculptedCoupler(tBatch, smokeboxMat, brassMat, 0.465, 1, 0.148);
    addSculptedCoupler(tBatch, smokeboxMat, brassMat, -0.465, -1, 0.148);

    tBatch.add(subtleBevelBox, tenderMetalMat, [0, 0.24, -0.02], [0, 0, 0], [tW, 0.14, tL]);
    for (const side of [-1, 1]) {
      tBatch.add(subtleBevelBox, tenderMetalMat, [side * (tW * 0.5 - 0.018), 0.38, -0.02], [0, 0, 0], [0.038, 0.21, tL]);
      // Soft rolled tubular flared coping lip (eliminates sharp knife edge!)
      tBatch.add(softBox, tenderMetalMat, [side * (tW * 0.5 + 0.010), 0.495, -0.02], [0, 0, -side * 0.35], [0.048, 0.034, tL + 0.04]);
      tBatch.add(unitCyl, smokeboxMat, [side * (tW * 0.5 + 0.028), 0.506, -0.02], [Math.PI * 0.5, 0, 0], [0.011, tL + 0.05, 0.011]);
      for (const rz of [-0.36, -0.14, 0.08, 0.30]) {
        tBatch.add(softBox, smokeboxMat, [side * (tW * 0.5 + 0.005), 0.34, rz], [0, 0, 0], [0.014, 0.31, 0.020]);
      }
      tBatch.add(softBox, brassMat, [side * (tW * 0.5 + 0.005), 0.33, -0.02], [0, 0, 0], [0.007, 0.016, tL - 0.06]);
      // Curved bent brass grab-iron at front & rear corners of tender
      const tGrab = makeBentTubeGeo([
        [side * (tW * 0.5 + 0.002), 0.22, 0.38],
        [side * (tW * 0.5 + 0.024), 0.24, 0.39],
        [side * (tW * 0.5 + 0.024), 0.45, 0.39],
        [side * (tW * 0.5 + 0.002), 0.47, 0.38],
      ], 0.006, 10, 6);
      tBatch.add(tGrab, brassMat);
      tGrab.dispose();
    }
    tBatch.add(subtleBevelBox, tenderMetalMat, [0, 0.38, -0.415], [0, 0, 0], [tW, 0.21, 0.038]);
    tBatch.add(softBox, tenderMetalMat, [0, 0.495, -0.43], [0.35, 0, 0], [tW + 0.05, 0.034, 0.048]);
    tBatch.add(subtleBevelBox, tenderMetalMat, [0, 0.46, -0.31], [0, 0, 0], [tW - 0.06, 0.03, 0.20]);
    // Lathe-turned cast-iron water tank filler hatch dome with hinged lid & curved brass handle!
    const hatchGeo = latheProfile([[0.078, 0], [0.074, 0.018], [0.068, 0.022], [0.072, 0.038], [0.056, 0.048], [0.001, 0.052]], 18);
    tBatch.add(hatchGeo, smokeboxMat, [0, 0.472, -0.32]);
    hatchGeo.dispose();
    const hHandle = makeBentTubeGeo([
      [-0.036, 0.520, -0.32],
      [-0.026, 0.544, -0.32],
      [ 0.026, 0.544, -0.32],
      [ 0.036, 0.520, -0.32],
    ], 0.005, 8, 6);
    tBatch.add(hHandle, brassMat);
    hHandle.dispose();

    for (const lx of [0.10, 0.18]) {
      tBatch.add(unitCyl, smokeboxMat, [lx, 0.34, -0.445], [0, 0, 0], [0.007, 0.34, 0.007]);
    }
    for (let r = 0; r < 5; r++) {
      tBatch.add(unitCyl, smokeboxMat, [0.14, 0.20 + r * 0.068, -0.445], [0, 0, Math.PI * 0.5], [0.006, 0.085, 0.006]);
    }

    // Organic Fractured Anthracite Coal Mound + 4 Unique Sheared Irregular Coal Shard Archetypes (ZERO regular dice!)
    const coalMoundGeo = createOrganicCoalMoundGeo();
    tBatch.add(coalMoundGeo, coalMat, [0, 0.445, 0.08]);
    coalMoundGeo.dispose();
    const shardGeos = [0, 1, 2, 3].map((sd) => createIrregularCoalShardGeo(sd + 1.7));
    for (let k = 0; k < 48; k++) {
      const h1 = Math.sin(k * 12.9898 + 4.14) * 43758.5453;
      const h2 = Math.sin(k * 78.233 + 1.91) * 43758.5453;
      const h3 = Math.sin(k * 37.719 + 9.23) * 43758.5453;
      const r1 = h1 - Math.floor(h1);
      const r2 = h2 - Math.floor(h2);
      const r3 = h3 - Math.floor(h3);
      const lx = (r1 - 0.5) * 0.33;
      const lz = 0.08 + (r2 - 0.5) * 0.46;
      const nx = lx / 0.195, nz = (lz - 0.08) / 0.27;
      const dome = Math.max(0, 1 - (nx * nx + nz * nz) * 0.82);
      const ly = 0.455 + Math.pow(dome, 0.8) * 0.115 + (r3 - 0.5) * 0.022;
      const sc = 0.62 + r3 * 0.72;
      tBatch.add(
        shardGeos[k % shardGeos.length],
        coalMat,
        [lx, ly, lz],
        [r1 * 6.28, r2 * 6.28, r3 * 6.28],
        [sc, sc * (0.75 + r1 * 0.35), sc]
      );
    }
    for (const sg of shardGeos) sg.dispose();

    const tendCarIdx = cars.length;
    addDetailedBogieTruck(
      tendCarIdx, tBatch, 0.24,
      coilRingGeo, unitBox,
      boilerIronMat, steelRodMat, smokeboxMat, bogieAxleBindings
    );
    addDetailedBogieTruck(
      tendCarIdx, tBatch, -0.24,
      coilRingGeo, unitBox,
      boilerIronMat, steelRodMat, smokeboxMat, bogieAxleBindings
    );

    tBatch.flush(tendRoot, track, shouldCastTrainShadow);
    group.add(tendRoot);
    cars.push({
      root: tendRoot,
      arcOffset: 1.24,
      halfWheelbase: 0.28,
      wheels: tWheels,
      wheelRadius: 0.068,
    });
  }

  // =========================================================================
  // 4. WEATHERED HAND-BRUSHED WOODEN FREIGHT BOXCAR (BEVELED BODY + ROOF RIBS!)
  // =========================================================================
  {
    const boxRoot = new THREE.Group();
    boxRoot.name = 'steamTrainBoxcar';
    const bWheels: THREE.Object3D[] = [];
    const bBatch = new MaterialBatcher();

    const bW = 0.50, bH = 0.47, bL = 1.08;
    bBatch.add(subtleBevelBox, smokeboxMat, [0, 0.15, 0], [0, 0, 0], [bW - 0.02, 0.065, bL + 0.08]);
    // Underframe Westinghouse air-brake reservoir tank + queen-post truss rods & central turnbuckles!
    bBatch.add(unitCyl, smokeboxMat, [-0.09, 0.098, 0.02], [Math.PI * 0.5, 0, 0], [0.032, 0.24, 0.032]);
    for (const side of [-1, 1]) {
      bBatch.add(unitCyl, smokeboxMat, [side * 0.16, 0.095, 0], [Math.PI * 0.5, 0, 0], [0.007, 0.62, 0.007]);
      bBatch.add(unitCyl, brassMat, [side * 0.16, 0.095, 0], [Math.PI * 0.5, 0, 0], [0.012, 0.052, 0.012]); // turnbuckle!
      for (const qz of [-0.16, 0.16]) {
        bBatch.add(softBox, smokeboxMat, [side * 0.16, 0.12, qz], [0, 0, 0], [0.016, 0.055, 0.016]);
      }
    }
    addSculptedCoupler(bBatch, smokeboxMat, brassMat, 0.575, 1, 0.148);
    addSculptedCoupler(bBatch, smokeboxMat, brassMat, -0.575, -1, 0.148);

    // Softly beveled boxcar wooden body (zero razor-sharp box corners!)
    const bodyGeo = new RoundedBoxGeometry(bW, bH, bL, 2, 0.018);
    const bPos = bodyGeo.attributes.position;
    const bUv = bodyGeo.attributes.uv;
    for (let i = 0; i < bPos.count; i++) {
      bUv.setXY(i, (bPos.getZ(i) + bPos.getX(i)) * 1.45, bPos.getY(i) * 1.45);
    }
    bBatch.add(bodyGeo, boxcarWoodMat, [0, 0.415, 0]);
    bodyGeo.dispose();

    const rollerWheelGeo = latheProfile([[0.016, -0.005], [0.012, -0.002], [0.012, 0.002], [0.016, 0.005], [0.001, 0.005]], 14);
    rollerWheelGeo.rotateZ(Math.PI * 0.5);

    for (const side of [-1, 1]) {
      bBatch.add(softBox, darkTrimWoodMat, [side * (bW * 0.5 + 0.006), 0.195, 0], [0, 0, 0], [0.020, 0.036, bL + 0.01]);
      bBatch.add(softBox, darkTrimWoodMat, [side * (bW * 0.5 + 0.006), 0.635, 0], [0, 0, 0], [0.020, 0.032, bL + 0.01]);
      for (const rz of [-0.525, -0.34, -0.19, 0.19, 0.34, 0.525]) {
        bBatch.add(softBox, darkTrimWoodMat, [side * (bW * 0.5 + 0.007), 0.415, rz], [0, 0, 0], [0.018, bH, 0.028]);
      }
      // Sliding door with softly beveled stiles, flanged overhead iron hanger rollers & forged latch crank!
      const doorX = side * (bW * 0.5 + 0.016);
      bBatch.add(subtleBevelBox, cabWoodMat, [doorX, 0.41, 0], [0, 0, 0], [0.024, 0.41, 0.35]);
      bBatch.add(softBox, darkTrimWoodMat, [doorX + side * 0.009, 0.605, 0], [0, 0, 0], [0.012, 0.024, 0.35]);
      bBatch.add(softBox, darkTrimWoodMat, [doorX + side * 0.009, 0.215, 0], [0, 0, 0], [0.012, 0.024, 0.35]);
      bBatch.add(softBox, darkTrimWoodMat, [doorX + side * 0.009, 0.41, 0], [0, 0, 0], [0.012, 0.022, 0.35]);
      for (const dz of [-0.165, 0.165]) {
        bBatch.add(softBox, darkTrimWoodMat, [doorX + side * 0.009, 0.41, dz], [0, 0, 0], [0.012, 0.41, 0.024]);
      }
      // Overhead steel hanger track + twin flanged pulley rollers + forged hanger straps!
      bBatch.add(softBox, smokeboxMat, [doorX + side * 0.004, 0.628, 0.10], [0, 0, 0], [0.016, 0.014, 0.64]);
      bBatch.add(softBox, smokeboxMat, [doorX + side * 0.004, 0.195, 0.10], [0, 0, 0], [0.016, 0.014, 0.64]);
      for (const hz of [-0.12, 0.12]) {
        bBatch.add(rollerWheelGeo, steelRodMat, [doorX + side * 0.010, 0.638, hz]);
        bBatch.add(softBox, smokeboxMat, [doorX + side * 0.014, 0.608, hz], [0, 0, 0], [0.008, 0.068, 0.022]);
      }
      // Forged wrought-iron curved door-handle lever & locking hasp (replaces raw grey box!)
      const latchGeo = makeBentTubeGeo([
        [doorX + side * 0.010, 0.365, 0.132],
        [doorX + side * 0.026, 0.358, 0.132],
        [doorX + side * 0.028, 0.312, 0.132],
        [doorX + side * 0.012, 0.305, 0.132],
      ], 0.0055, 8, 6);
      bBatch.add(latchGeo, steelRodMat);
      latchGeo.dispose();
      bBatch.add(softBox, smokeboxMat, [doorX + side * 0.014, 0.335, 0.168], [0, 0, 0], [0.010, 0.044, 0.014]);

      for (const lz of [-0.47, -0.39]) {
        bBatch.add(unitCyl, smokeboxMat, [side * (bW * 0.5 + 0.022), 0.42, lz], [0, 0, 0], [0.006, 0.46, 0.006]);
      }
      for (let r = 0; r < 6; r++) {
        bBatch.add(unitCyl, smokeboxMat, [side * (bW * 0.5 + 0.022), 0.22 + r * 0.080, -0.43], [Math.PI * 0.5, 0, 0], [0.005, 0.088, 0.005]);
      }
      // Bent forged-iron U-shaped sill stirrup step beneath ladder (replaces flat block!)
      const stirrup = makeBentTubeGeo([
        [side * (bW * 0.5 + 0.012), 0.152, -0.468],
        [side * (bW * 0.5 + 0.018), 0.082, -0.462],
        [side * (bW * 0.5 + 0.018), 0.082, -0.398],
        [side * (bW * 0.5 + 0.012), 0.152, -0.392],
      ], 0.0055, 10, 6);
      bBatch.add(stirrup, smokeboxMat);
      stirrup.dispose();
    }
    rollerWheelGeo.dispose();

    // Softly beveled brushed-canvas gable roof + transverse standing-seam ribs + wooden roofwalk!
    const gableGeo = createGableRoofGeo(bW + 0.09, bL + 0.08, 0.070, 0.022);
    bBatch.add(gableGeo, roofCanvasMat, [0, 0.645, 0]);
    gableGeo.dispose();

    // Raised 3-plank wooden roofwalk on cross-cleats
    for (let c = -4; c <= 4; c++) {
      bBatch.add(unitBox, darkTrimWoodMat, [0, 0.730, c * 0.125], [0, 0, 0], [0.165, 0.015, 0.020]);
    }
    for (const px of [-0.048, 0, 0.048]) {
      bBatch.add(unitBox, cabWoodMat, [px, 0.744, 0], [0, 0, 0], [0.040, 0.014, bL + 0.12]);
    }
    bBatch.add(unitCyl, smokeboxMat, [0.12, 0.52, 0.565], [0, 0, 0], [0.009, 0.66, 0.009]);
    const bwGeo = createSpokedBrakeWheelGeo(0.052);
    bBatch.add(bwGeo, smokeboxMat, [0.12, 0.85, 0.565]);
    bwGeo.dispose();

    const boxCarIdx = cars.length;
    addDetailedBogieTruck(
      boxCarIdx, bBatch, 0.34,
      coilRingGeo, unitBox,
      boilerIronMat, steelRodMat, smokeboxMat, bogieAxleBindings
    );
    addDetailedBogieTruck(
      boxCarIdx, bBatch, -0.34,
      coilRingGeo, unitBox,
      boilerIronMat, steelRodMat, smokeboxMat, bogieAxleBindings
    );

    bBatch.flush(boxRoot, track, shouldCastTrainShadow);
    group.add(boxRoot);
    cars.push({
      root: boxRoot,
      arcOffset: 2.38,
      halfWheelbase: 0.36,
      wheels: bWheels,
      wheelRadius: 0.068,
    });
  }

  // =========================================================================
  // 5. THREE ULTRA-DETAILED VICTORIAN CLERESTORY PASSENGER COACHES
  //    (Softly Beveled Hollow Arched Walls, Eyebrow Drip-Hoods, Pleated Curtains,
  //     Brushed Canvas Curved Roofs + Rolled Gutters, Velvet Seats & Brass Trim!)
  // =========================================================================
  const coachBodyL = 0.96;
  const coachBodyW = 0.50;
  const coachBaseY = 0.185;
  const coachWallH = 0.455;
  const winCenters = [-0.365, -0.219, -0.073, 0.073, 0.219, 0.365];

  const coachSideWallGeo = track(
    createWindowedSideWallGeo(coachBodyL, coachWallH, 0.028, winCenters, 0.104, 0.175, 0.145, 0.034)
  );
  const coachEndWallGeo = track(
    createWindowedSideWallGeo(coachBodyW - 0.03, coachWallH, 0.028, [0], 0.155, 0.02, 0.31, 0.032)
  );
  const coachArchHoodGeo = track(createWindowArchHoodGeo(0.104, 0.034));
  const coachLowerRoofGeo = track(createArchedRoofGeo(coachBodyW + 0.10, coachBodyL + 0.25, 0.070, 0.024));
  const clerestoryCapGeo = track(createArchedRoofGeo(0.32, coachBodyL + 0.06, 0.042, 0.018));
  const coachBrakeWheelGeo = track(createSpokedBrakeWheelGeo(0.045));
  const coachRoofVentGeo = track(createSculptedRoofVentGeo());
  const scrollRingGeo = track(new THREE.TorusGeometry(0.018, 0.0035, 5, 10));

  const coachOffsets = [3.64, 4.92, 6.20];
  // Build ONE shared Victorian Clerestory Passenger Coach mesh batch and GPU-instance it across all 3 coaches!
  // (Cuts ~24 main-pass draw calls + ~12 dynamic shadow draw calls + 3x less coach geometry VRAM!)
  const sharedCoachBatch = new MaterialBatcher();
  {
    const cBatch = sharedCoachBatch;

    // 5a. Underframe Sills + Westinghouse Air-Brake Tank + Battery Box + Queen-Post Truss Rods + Sculpted Couplers!
    cBatch.add(unitBox, smokeboxMat, [0, 0.152, 0], [0, 0, 0], [coachBodyW - 0.03, 0.058, coachBodyL + 0.24]);
    cBatch.add(unitCyl, smokeboxMat, [-0.11, 0.095, 0.04], [Math.PI * 0.5, 0, 0], [0.036, 0.26, 0.036]);
    cBatch.add(unitBox, smokeboxMat, [0.12, 0.095, -0.04], [0, 0, 0], [0.09, 0.068, 0.20]);
    for (const side of [-1, 1]) {
      cBatch.add(unitCyl, smokeboxMat, [side * 0.19, 0.092, 0], [Math.PI * 0.5, 0, 0], [0.006, 0.72, 0.006]);
      cBatch.add(unitCyl, brassMat, [side * 0.19, 0.092, 0], [Math.PI * 0.5, 0, 0], [0.011, 0.048, 0.011]);
      for (const qz of [-0.18, 0.18]) {
        cBatch.add(unitBox, smokeboxMat, [side * 0.19, 0.118, qz], [0, 0, 0], [0.014, 0.052, 0.014]);
      }
    }
    addSculptedCoupler(cBatch, smokeboxMat, brassMat, 0.605, 1, 0.148);
    addSculptedCoupler(cBatch, smokeboxMat, brassMat, -0.605, -1, 0.148);

    // 5b. Hollow Extruded Coach Side Walls + Curved Eyebrow Drip-Hoods + Soft Moldings + Curtains!
    for (const side of [-1, 1]) {
      const wx = side * (coachBodyW * 0.5 - 0.014);
      cBatch.add(coachSideWallGeo, coachWoodMat, [wx, coachBaseY, 0], [0, Math.PI * 0.5, 0]);
      cBatch.add(unitBox, windowGlassMat, [wx, coachBaseY + 0.27, 0], [0, 0, 0], [0.007, 0.21, coachBodyL - 0.08]);

      cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.005), coachBaseY + 0.018, 0], [0, 0, 0], [0.020, 0.028, coachBodyL + 0.012]);
      cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.006), coachBaseY + 0.172, 0], [0, 0, 0], [0.022, 0.022, coachBodyL + 0.012]);
      cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.005), coachBaseY + coachWallH - 0.024, 0], [0, 0, 0], [0.020, 0.032, coachBodyL + 0.012]);
      cBatch.add(unitBox, brassMat, [side * (coachBodyW * 0.5 + 0.005), coachBaseY + 0.405, 0], [0, 0, 0], [0.007, 0.011, coachBodyL - 0.04]);
      cBatch.add(unitBox, brassMat, [side * (coachBodyW * 0.5 + 0.005), coachBaseY + 0.145, 0], [0, 0, 0], [0.007, 0.009, coachBodyL - 0.04]);
      for (const ez of [-coachBodyL * 0.5 + 0.01, coachBodyL * 0.5 - 0.01]) {
        cBatch.add(unitCyl, darkTrimWoodMat, [side * (coachBodyW * 0.5 - 0.002), coachBaseY + coachWallH * 0.5, ez], [0, 0, 0], [0.018, coachWallH, 0.018]);
      }

      for (const wz of winCenters) {
        cBatch.add(coachArchHoodGeo, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.004), coachBaseY + 0.320, wz], [0, Math.PI * 0.5, 0]);
        cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.004), coachBaseY + 0.305, wz], [0, 0, 0], [0.016, 0.011, 0.108]);
        cBatch.add(unitBox, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.009), coachBaseY + 0.175, wz], [0, 0, 0], [0.026, 0.015, 0.120]);
        for (const cSide of [-1, 1]) {
          cBatch.add(
            unitBox,
            curtainMat,
            [side * (coachBodyW * 0.5 - 0.032), coachBaseY + 0.285, wz + cSide * 0.038],
            [cSide * 0.12, 0, 0],
            [0.014, 0.135, 0.024]
          );
        }
      }
    }

    // 5c. End Bulkhead Walls with Recessed Panelled Entry Doors + Glass + Brass Knobs!
    for (const endS of [-1, 1]) {
      const ez = endS * (coachBodyL * 0.5 - 0.014);
      cBatch.add(coachEndWallGeo, coachWoodMat, [0, coachBaseY, ez]);
      cBatch.add(unitBox, darkTrimWoodMat, [0, coachBaseY + 0.10, ez - endS * 0.012], [0, 0, 0], [0.15, 0.17, 0.020]);
      cBatch.add(unitBox, windowGlassMat, [0, coachBaseY + 0.27, ez - endS * 0.012], [0, 0, 0], [0.12, 0.15, 0.008]);
      cBatch.add(unitSphere, brassMat, [0.052, coachBaseY + 0.18, ez + endS * 0.004], [0, 0, 0], [0.011, 0.011, 0.011]);
    }

    // 5d. REAL RECESSED COACH INTERIOR (Oak Floor + Velvet Seats + 3 Brass Globe Lamps!)
    cBatch.add(unitBox, interiorWoodMat, [0, coachBaseY + 0.014, 0], [0, 0, 0], [coachBodyW - 0.05, 0.022, coachBodyL - 0.04]);
    for (let row = 0; row < 5; row++) {
      const sz = -0.34 + row * 0.17;
      for (const side of [-1, 1]) {
        const sx = side * 0.145;
        cBatch.add(unitBox, seatVelvetMat, [sx, coachBaseY + 0.095, sz], [0, 0, 0], [0.145, 0.044, 0.098]);
        cBatch.add(unitBox, seatVelvetMat, [sx, coachBaseY + 0.175, sz - 0.036], [0, 0, 0], [0.145, 0.138, 0.032]);
        cBatch.add(unitBox, darkTrimWoodMat, [side * 0.072, coachBaseY + 0.125, sz], [0, 0, 0], [0.015, 0.052, 0.098]);
      }
    }
    for (const lz of [-0.28, 0.0, 0.28]) {
      cBatch.add(unitCyl, brassMat, [0, coachBaseY + coachWallH - 0.02, lz], [0, 0, 0], [0.008, 0.055, 0.008]);
      cBatch.add(unitSphere, interiorLampMat, [0, coachBaseY + coachWallH - 0.052, lz], [0, 0, 0], [0.036, 0.032, 0.036]);
    }

    // 5e. Open End Vestibule Platforms + Brass Grab-Irons + Wrought-Iron Railings + 3-Step Stairs!
    for (const endS of [-1, 1]) {
      const deckZ = endS * (coachBodyL * 0.5 + 0.065);
      cBatch.add(unitBox, darkTrimWoodMat, [0, coachBaseY + 0.006, deckZ], [0, 0, 0], [coachBodyW - 0.02, 0.026, 0.135]);
      for (const side of [-1, 1]) {
        cBatch.add(unitCyl, smokeboxMat, [side * 0.215, coachBaseY + 0.225, endS * (coachBodyL * 0.5 + 0.105)], [0, 0, 0], [0.010, 0.45, 0.010]);
        cBatch.add(unitCyl, brassMat, [side * (coachBodyW * 0.5 + 0.012), coachBaseY + 0.18, endS * (coachBodyL * 0.5 + 0.015)], [0, 0, 0], [0.007, 0.30, 0.007]);
        for (let st = 0; st < 3; st++) {
          cBatch.add(
            unitBox,
            darkTrimWoodMat,
            [side * (0.215 + st * 0.010), coachBaseY - 0.032 - st * 0.034, deckZ],
            [0, 0, 0],
            [0.054, 0.014, 0.112]
          );
        }
        for (const dz of [-0.052, 0.052]) {
          cBatch.add(unitBox, smokeboxMat, [side * 0.225, coachBaseY - 0.065, deckZ + dz], [0, 0, 0], [0.068, 0.095, 0.010]);
        }
      }
      const railZ = endS * (coachBodyL * 0.5 + 0.118);
      for (const side of [-1, 1]) {
        cBatch.add(unitCyl, brassMat, [side * 0.145, coachBaseY + 0.175, railZ], [0, 0, Math.PI * 0.5], [0.008, 0.148, 0.008]);
        cBatch.add(unitCyl, smokeboxMat, [side * 0.145, coachBaseY + 0.088, railZ], [0, 0, Math.PI * 0.5], [0.006, 0.145, 0.006]);
        for (const bx of [0.085, 0.135, 0.185]) {
          cBatch.add(unitCyl, smokeboxMat, [side * bx, coachBaseY + 0.092, railZ], [0, 0, 0], [0.0055, 0.165, 0.0055]);
        }
        for (const rx of [0.110, 0.160]) {
          cBatch.add(scrollRingGeo, smokeboxMat, [side * rx, coachBaseY + 0.142, railZ]);
        }
      }
      if (endS === -1) {
        cBatch.add(unitCyl, smokeboxMat, [-0.14, coachBaseY + 0.14, railZ + 0.012], [0, 0, 0], [0.008, 0.24, 0.008]);
        cBatch.add(coachBrakeWheelGeo, smokeboxMat, [-0.14, coachBaseY + 0.26, railZ + 0.012]);
      }
    }

    // 5f. Softly Beveled Brushed-Canvas Curved Clerestory Roof + Rolled Gutter Eaves + Lathe Brass Ventilators!
    cBatch.add(coachLowerRoofGeo, roofCanvasMat, [0, coachBaseY + coachWallH - 0.012, 0]);
    for (const side of [-1, 1]) {
      cBatch.add(unitCyl, darkTrimWoodMat, [side * (coachBodyW * 0.5 + 0.052), coachBaseY + coachWallH + 0.002, 0], [Math.PI * 0.5, 0, 0], [0.011, coachBodyL + 0.25, 0.011]);
    }
    cBatch.add(unitBox, darkTrimWoodMat, [0, coachBaseY + coachWallH + 0.082, 0], [0, 0, 0], [0.255, 0.068, coachBodyL - 0.02]);
    for (const side of [-1, 1]) {
      for (const wz of winCenters) {
        cBatch.add(unitBox, interiorLampMat, [side * 0.130, coachBaseY + coachWallH + 0.088, wz], [0, 0, 0], [0.009, 0.032, 0.095]);
      }
    }
    cBatch.add(clerestoryCapGeo, roofCanvasMat, [0, coachBaseY + coachWallH + 0.112, 0]);
    for (const vz of [-0.28, 0.28]) {
      cBatch.add(coachRoofVentGeo, brassMat, [0, coachBaseY + coachWallH + 0.156, vz]);
    }

    // Shared bogie frames/springs/brake-shoes baked once into the instanced coach body!
    const dummyBindings: Array<{ carIndex: number; zLocal: number }> = [];
    addDetailedBogieTruck(-1, cBatch, 0.35, coilRingGeo, unitBox, boilerIronMat, steelRodMat, smokeboxMat, dummyBindings);
    addDetailedBogieTruck(-1, cBatch, -0.35, coilRingGeo, unitBox, boilerIronMat, steelRodMat, smokeboxMat, dummyBindings);
  }

  const coachInstGroup = new THREE.Group();
  coachInstGroup.name = 'steamTrainCoachesInstanced';
  const coachBodyInsts = sharedCoachBatch.flushInstanced(coachInstGroup, coachOffsets.length, track, shouldCastTrainShadow);
  group.add(coachInstGroup);

  const coachCarIndices: number[] = [];
  for (let cIdx = 0; cIdx < coachOffsets.length; cIdx++) {
    const cRoot = new THREE.Group();
    cRoot.name = `steamTrainCoach_${cIdx + 1}`;
    const thisCarIdx = cars.length;
    coachCarIndices.push(thisCarIdx);

    // Register all 4 spinning bogie axles for this coach into the unified 20-axle InstancedMesh!
    for (const bz of [0.35, -0.35]) {
      for (const dz of [-0.118, 0.118]) {
        bogieAxleBindings.push({ carIndex: thisCarIdx, zLocal: bz + dz });
      }
    }

    // Miniature Victorian Cast-Iron & Brass Rear Marker Lanterns on the final tail coach only!
    if (cIdx === coachOffsets.length - 1) {
      const tailBatch = new MaterialBatcher();
      for (const side of [-1, 1] as const) {
        addSculptedMarkerLantern(
          tailBatch,
          smokeboxMat,
          brassMat,
          tailLampMat,
          side * 0.218,
          coachBaseY + 0.275,
          -(coachBodyL * 0.5 + 0.122),
          side
        );
      }
      tailBatch.flush(cRoot, track, false);
    }

    group.add(cRoot);
    cars.push({
      root: cRoot,
      arcOffset: coachOffsets[cIdx],
      halfWheelbase: 0.37,
      wheels: [],
      wheelRadius: 0.068,
    });
  }

  // Clear global material redirects now that all train car batches have been flushed
  MaterialBatcher.redirects = null;

  // Unified GPU InstancedMesh for ALL 20 spinning bogie wheelsets across Tender, Boxcar & 3 Coaches (1 draw call total!)
  const bogieWheelsInst = new THREE.InstancedMesh(bogiePairUnifiedGeo, trainBrightMetalMat, bogieAxleBindings.length);
  bogieWheelsInst.name = 'steamTrainBogieWheels';
  bogieWheelsInst.castShadow = false;
  bogieWheelsInst.frustumCulled = false;
  group.add(bogieWheelsInst);

  scene.add(group);

  // =========================================================================
  // 6. PLACE TRAIN AT EXACT HERO CAPTURE POSE (t = 0)
  // =========================================================================
  const pF = new THREE.Vector3();
  const pR = new THREE.Vector3();
  const vDir = new THREE.Vector3();
  const vRight = new THREE.Vector3();
  const vUp = new THREE.Vector3();
  const mBasis = new THREE.Matrix4();
  const mWheelSpin = new THREE.Matrix4();
  const mWheelLocal = new THREE.Matrix4();
  const mWheelWorld = new THREE.Matrix4();

  const updateCarTransforms = (leadU: number, distTraveled: number) => {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const uCar = (((leadU - c.arcOffset / trackSys.trackLength) % 1) + 1) % 1;
      placeCarOnTrack(
        trackSys.trackCurve,
        trackSys.trackLength,
        uCar,
        c.halfWheelbase,
        c.root,
        pF,
        pR,
        vDir,
        vRight,
        vUp,
        mBasis
      );
      c.root.updateMatrix();
      if (c.wheels.length > 0) {
        const ang = distTraveled / c.wheelRadius;
        for (let w = 0; w < c.wheels.length; w++) {
          c.wheels[w].rotation.x = ang;
        }
      }
    }
    // Sync GPU-instanced 3-coach bodies directly from their car transforms (zero allocations!)
    for (let ci = 0; ci < coachCarIndices.length; ci++) {
      const mat = cars[coachCarIndices[ci]].root.matrix;
      for (let m = 0; m < coachBodyInsts.length; m++) {
        coachBodyInsts[m].setMatrixAt(ci, mat);
      }
    }
    for (let m = 0; m < coachBodyInsts.length; m++) {
      coachBodyInsts[m].instanceMatrix.needsUpdate = true;
    }

    // Sync ALL 20 spinning bogie wheelsets in 1 single InstancedMesh (zero allocations!)
    mWheelSpin.makeRotationX(distTraveled / 0.068);
    for (let b = 0; b < bogieAxleBindings.length; b++) {
      const bind = bogieAxleBindings[b];
      mWheelLocal.copy(mWheelSpin);
      mWheelLocal.setPosition(0, 0.068, bind.zLocal);
      mWheelWorld.multiplyMatrices(cars[bind.carIndex].root.matrix, mWheelLocal);
      bogieWheelsInst.setMatrixAt(b, mWheelWorld);
    }
    bogieWheelsInst.instanceMatrix.needsUpdate = true;

    // Sync 3 GPU-instanced locomotive driving wheelsets in 1 single InstancedMesh (zero allocations!)
    const crank = distTraveled / driveR;
    mWheelSpin.makeRotationX(crank);
    for (let d = 0; d < driveZ.length; d++) {
      mWheelLocal.copy(mWheelSpin);
      mWheelLocal.setPosition(0, driveR, driveZ[d]);
      driveWheelsInst.setMatrixAt(d, mWheelLocal);
    }
    driveWheelsInst.instanceMatrix.needsUpdate = true;

    // Exact coupled wheel + slider-crank valve-gear kinematics!
    const pinY = driveR - crankR * Math.cos(crank);
    const pinZ = midDriveZ - crankR * Math.sin(crank);
    const dy = driveR - pinY;
    const crossZ = pinZ + Math.sqrt(Math.max(0.001, mainRodLen * mainRodLen - dy * dy));
    // Pitch angle of main rod extending along +Z from (pinY, pinZ) to (driveR, crossZ)
    const rodPitch = -Math.atan2(dy, crossZ - pinZ);

    for (let s = 0; s < sideRods.length; s++) {
      sideRods[s].position.y = pinY;
      sideRods[s].position.z = pinZ;
      mainRods[s].position.y = pinY;
      mainRods[s].position.z = pinZ;
      mainRods[s].rotation.x = rodPitch;
      crossheads[s].position.z = crossZ;
    }
  };

  // Optional ?trainOffset=0..1 URL parameter lets inspection views jump the train anywhere along the grand loop
  let startUOffset = 0;
  if (typeof window !== 'undefined') {
    const rawOff = new URLSearchParams(window.location.search).get('trainOffset');
    if (rawOff !== null) {
      const parsed = Number(rawOff);
      if (Number.isFinite(parsed)) startUOffset = parsed;
    }
  }
  const initialU = (((trackSys.heroLocomotiveU + startUOffset) % 1) + 1) % 1;
  updateCarTransforms(initialU, startUOffset * trackSys.trackLength);
  group.updateMatrixWorld(true);

  // Each car's solid body in its own frame (x across, y up from the rail top, z along the track),
  // from its opaque meshes; the coaches' bodies are the shared instanced batch.
  const carBodies = cars.map((c, i) => {
    const body = new THREE.Box3();
    const part = new THREE.Box3();
    const toCar = c.root.matrixWorld.clone().invert();
    const rel = new THREE.Matrix4();
    const add = (m: THREE.Mesh, local: THREE.Matrix4) => {
      const mat = Array.isArray(m.material) ? m.material[0] : m.material;
      if (mat.transparent) return;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      body.union(part.copy(m.geometry.boundingBox!).applyMatrix4(local));
    };
    c.root.traverse((o) => {
      if (o instanceof THREE.Mesh) add(o, rel.multiplyMatrices(toCar, o.matrixWorld));
    });
    if (coachCarIndices.includes(i)) for (const m of coachBodyInsts) add(m, m.matrix);
    return body;
  });
  TRAIN_BODY.count = Math.min(cars.length, TRAIN_BODY.car.length / TRAIN_CAR_STRIDE);

  // =========================================================================
  // 7. DYNAMIC VOLUMETRIC BILLOWING STEAM PLUME + CYLINDER STEAM WISPS
  // =========================================================================
  const STACK_PUFFS = 38;
  const CYL_PUFFS = 10;
  const TOTAL_PUFFS = STACK_PUFFS + CYL_PUFFS;

  const baseQuad = track(new THREE.PlaneGeometry(1, 1));
  const steamGeo = track(new THREE.InstancedBufferGeometry());
  steamGeo.index = baseQuad.index;
  steamGeo.attributes.position = baseQuad.attributes.position;
  steamGeo.attributes.uv = baseQuad.attributes.uv;
  steamGeo.instanceCount = TOTAL_PUFFS;

  const aPosAge = new Float32Array(TOTAL_PUFFS * 4);
  const aParam = new Float32Array(TOTAL_PUFFS * 4);
  const posAgeAttr = new THREE.InstancedBufferAttribute(aPosAge, 4);
  posAgeAttr.setUsage(THREE.DynamicDrawUsage);
  const paramAttr = new THREE.InstancedBufferAttribute(aParam, 4);
  paramAttr.setUsage(THREE.DynamicDrawUsage);
  steamGeo.setAttribute('aPosAge', posAgeAttr);
  steamGeo.setAttribute('aParam', paramAttr);
  steamGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 3.5, 0), 14.0);

  interface PuffState {
    isCyl: boolean;
    age: number;
    life: number;
    seed: number;
    x: number; y: number; z: number;
    vx: number; vy: number; vz: number;
    baseR: number;
    maxOp: number;
  }

  const stackWorld = new THREE.Vector3();
  const cylWorld = new THREE.Vector3();
  stackTipAnchor.getWorldPosition(stackWorld);
  cylSteamAnchor.getWorldPosition(cylWorld);

  const puffStates: PuffState[] = [];
  const det = (n: number) => {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  };

  const initialStackU = (((initialU + 0.54 / trackSys.trackLength) % 1) + 1) % 1;
  const startInTunnel = trackSys.isInsideTunnelU(initialStackU);

  for (let i = 0; i < TOTAL_PUFFS; i++) {
    const isCyl = i >= STACK_PUFFS;
    const localIdx = isCyl ? i - STACK_PUFFS : i;
    const count = isCyl ? CYL_PUFFS : STACK_PUFFS;
    const age = (localIdx + det(i * 3.1) * 0.45) / count;
    const life = isCyl ? (1.4 + det(i * 7.3) * 0.6) : (3.4 + det(i * 5.7) * 1.1);
    const seed = det(i * 11.9) * 100.0;
    const origin = isCyl ? cylWorld : stackWorld;

    const riseH = isCyl ? 0.56 : 2.02;
    const driftX = isCyl ? -0.32 : 1.46;
    const driftZ = isCyl ? 0.10 : -0.78;

    const curlX = Math.sin(age * 7.8 + seed) * 0.14 * Math.pow(age, 0.7);
    const curlZ = Math.cos(age * 6.4 + seed * 1.3) * 0.14 * Math.pow(age, 0.7);

    const x = origin.x + driftX * Math.pow(age, 1.15) + curlX;
    const y = origin.y + riseH * Math.pow(age, 0.84);
    const z = origin.z + driftZ * Math.pow(age, 1.15) + curlZ;

    puffStates.push({
      isCyl,
      age,
      life,
      seed,
      x, y, z,
      vx: driftX / life + (det(i * 13.7) - 0.5) * 0.16,
      vy: riseH / life + (det(i * 17.1) - 0.5) * 0.12,
      vz: driftZ / life + (det(i * 23.3) - 0.5) * 0.16,
      baseR: isCyl ? (0.14 + det(i * 19.3) * 0.08) : (0.16 + det(i * 29.1) * 0.10),
      maxOp: startInTunnel ? 0.0 : (isCyl ? 0.17 : (i % 3 === 0 ? 0.36 : 0.24)),
    });
  }

  const syncPuffBuffers = () => {
    for (let i = 0; i < TOTAL_PUFFS; i++) {
      const p = puffStates[i];
      const a = p.age;
      const rad = p.baseR * (0.48 + Math.pow(a, 0.72) * 2.55);
      const fadeIn = Math.min(1, a / 0.10);
      const fadeOut = Math.pow(Math.max(0, 1.0 - Math.max(0, (a - 0.18) / 0.82)), 1.55);
      const op = p.maxOp * fadeIn * fadeOut;

      const i4 = i * 4;
      aPosAge[i4] = p.x;
      aPosAge[i4 + 1] = p.y;
      aPosAge[i4 + 2] = p.z;
      aPosAge[i4 + 3] = a;
      aParam[i4] = rad;
      aParam[i4 + 1] = op;
      aParam[i4 + 2] = p.seed;
      aParam[i4 + 3] = p.seed + a * 1.4;
    }
    posAgeAttr.needsUpdate = true;
    paramAttr.needsUpdate = true;
  };
  syncPuffBuffers();

  const steamUniforms = {
    uSunDir: { value: new THREE.Vector3(16.4, 15.4, -2.4).normalize() },
    uNight: { value: 0.0 },
    uTime: { value: 0.0 },
    uWindDir: WIND_UNIFORMS.uWindDir,
  };

  const steamMat = track(new THREE.ShaderMaterial({
    uniforms: steamUniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aPosAge;
      attribute vec4 aParam;

      varying vec2 vUv;
      varying float vAge;
      varying float vAlpha;
      varying float vSeed;
      varying vec3 vRight;
      varying vec3 vUp;

      void main() {
        vec3 center = aPosAge.xyz;
        float rad = aParam.x;
        float rot = aParam.w;

        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float cr = cos(rot), sr = sin(rot);
        vec3 rDir = camRight * cr + camUp * sr;
        vec3 uDir = -camRight * sr + camUp * cr;

        vec3 worldPos = center + rDir * (position.x * rad * 2.0) + uDir * (position.y * rad * 2.0);

        vUv = uv * 2.0 - 1.0;
        vAge = aPosAge.w;
        vAlpha = aParam.y;
        vSeed = aParam.z;
        vRight = rDir;
        vUp = uDir;

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uNight;
      uniform float uTime;

      varying vec2 vUv;
      varying float vAge;
      varying float vAlpha;
      varying float vSeed;
      varying vec3 vRight;
      varying vec3 vUp;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 3; i++) {
          v += a * vnoise(p);
          p = p * 2.05 + vec2(17.1, 31.4);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        float r2 = dot(vUv, vUv);
        if (r2 > 1.0) discard;

        vec2 p = vUv * 2.7 + vec2(vSeed * 0.37, vAge * 1.8 - uTime * 0.14);
        float turb = fbm(p) - 0.48;
        float radial = 1.0 - smoothstep(0.10, 0.96, sqrt(r2) + turb * 0.56);
        float alpha = radial * radial * vAlpha;
        if (alpha < 0.004) discard;

        float nz = sqrt(max(0.0, 1.0 - r2));
        vec3 nWorld = normalize(vRight * vUv.x + vUp * vUv.y + vec3(0.0, 0.35, 0.25) * nz);
        float ndl = dot(nWorld, uSunDir) * 0.5 + 0.5;

        vec3 dayShadow = vec3(0.32, 0.34, 0.37);
        vec3 dayLit    = vec3(0.82, 0.80, 0.76);
        vec3 nightCol  = vec3(0.14, 0.18, 0.26);
        vec3 col = mix(dayShadow, dayLit, smoothstep(0.18, 0.85, ndl));
        col = mix(col, nightCol, uNight * 0.78);

        gl_FragColor = vec4(col, alpha);
      }
    `,
  }));

  const steamMesh = new THREE.Mesh(steamGeo, steamMat);
  steamMesh.name = 'steamTrainPlume';
  steamMesh.frustumCulled = false;
  steamMesh.renderOrder = 7;
  scene.add(steamMesh);

  // =========================================================================
  // 8. LIVE ANIMATION LOOP (Unified Grand Loop: Viaduct -> Horseshoe -> Mountain Tunnel -> River Trestle -> Forest Climb!)
  // =========================================================================
  let currentU = initialU;
  let distTraveled = startUOffset * trackSys.trackLength;
  let nightLevel = 0;
  let tunnelDarkness = trackSys.isInsideTunnelU(currentU) ? 1 : 0;
  const CRUISE_SPEED_MPS = 1.45;

  // Driving. The train cruises, and stops for a walker close in front on the track: two short
  // peeps, brakes (with a hiss) to rest ~2 m short of them, two peeps again every 3 s while they
  // stay close. Once they step off or walk on ahead (out of its zone) it waits, peeps once and
  // pulls away slowly. 1 unit is ~3.2 m.
  const STOP_GAP = 0.62;
  // It reacts to a walker inside its zone: the room it needs to stop from its speed at the service
  // rate, plus CLOSE (~3 m) beyond the stop point. At rest the zone is ~5 m; at cruise ~20 m.
  // Leaving it needs ZONE_SLACK more, so the edge does not flicker.
  const SERVICE_DECEL = 0.22;
  const CLOSE = 0.9;
  const ZONE_SLACK = 0.3;
  // The look ahead along the line covers the zone at cruise.
  const SIGHT = 7.0;
  const MAX_DECEL = 0.6;
  const DEPART_ACCEL = 0.09;
  // Brake and regulator come on and off at this rate (units/s³), so no change of pull is a jolt.
  const JERK = 0.4;
  const PEEP_EVERY = 3.0;
  const PEEP_SPACING = 0.3;
  const DEPART_WAIT = 1.5;
  // The walker is on the track when the loco would strike them (its half width and their radius,
  // a little to spare); someone at the foot of the deck beside it does not hold the train.
  // Leaving needs a little more.
  const locoBody = carBodies[0];
  const onTrackHalf = (locoBody.max.x - locoBody.min.x) * 0.5 + TRAIN_WALKER.radius + 0.04;
  const offTrackHalf = onTrackHalf + 0.05;
  let speed = CRUISE_SPEED_MPS;
  let accel = 0;
  let driveClock = 0;
  let seen = false;
  let held = false;
  let braking = false;
  let nextPeepAt = 0;
  let clearSince = -1;
  let departPeeped = false;
  // Probe hook (scratch/train/stop_probe.mjs): the drive state, when each peep and brake sounded
  // on the drive clock, and the car bodies and line table the walker and driver use.
  const drive = {
    speed: 0, gap: Infinity, seen: false, held: false, clock: 0, sNose: 0, chuffs: 0, clacks: 0,
    peeps: [] as number[], brakes: [] as number[], body: TRAIN_BODY, line: null as unknown,
  };
  group.userData.drive = drive;
  const peep = (count: number) => {
    for (let k = 0; k < count; k++) {
      pushTrainEvent(TRAIN_EVENT.peep, -k * PEEP_SPACING, stackWorld.x, stackWorld.y, stackWorld.z, 0);
      if (drive.peeps.length < 256) drive.peeps.push(driveClock + k * PEEP_SPACING);
    }
  };
  // The line as a table for the driver's look ahead: rail-top points every ~5 cm of arc.
  const sightN = Math.ceil(trackSys.trackLength / 0.05);
  const sightStep = trackSys.trackLength / sightN;
  const sightX = new Float32Array(sightN);
  const sightY = new Float32Array(sightN);
  const sightZ = new Float32Array(sightN);
  {
    const p = new THREE.Vector3();
    for (let i = 0; i < sightN; i++) {
      trackSys.trackCurve.getPointAt(i / sightN, p);
      sightX[i] = p.x;
      sightY[i] = p.y + RAIL_TOP_OFFSET;
      sightZ[i] = p.z;
    }
  }
  drive.line = { x: sightX, y: sightY, z: sightZ, step: sightStep, length: trackSys.trackLength };
  /** Arc distance from the loco's buffer beam (at arc sNose) to the walker's body, if they stand
   *  on the track within sight ahead; Infinity otherwise. */
  const walkerGapAhead = (sNose: number, halfWidth: number): number => {
    const w = TRAIN_WALKER;
    if (!w.active) return Infinity;
    let best = halfWidth * halfWidth;
    let bestS = NaN;
    const i1 = Math.ceil((sNose + SIGHT) / sightStep);
    for (let i = Math.floor((sNose - w.radius) / sightStep); i <= i1; i++) {
      const k = ((i % sightN) + sightN) % sightN;
      if (Math.abs(w.y - sightY[k]) > 0.35) continue;
      const dx = w.x - sightX[k], dz = w.z - sightZ[k];
      const d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; bestS = i * sightStep; }
    }
    return Number.isNaN(bestS) ? Infinity : Math.max(0, bestS - sNose - w.radius);
  };

  // Sound: slow, hypnotic Ghibli steam-breathing cadence (~2.7 plush breaths/s at cruise) and wide
  // rail-joint spacing (~28 m / 8.5 units, one soft carriage sway per car) so it NEVER ticks!
  const railCount = Math.max(3, Math.round(trackSys.trackLength / 8.5));
  const railLen = trackSys.trackLength / railCount;
  const BEAT = Math.PI * 1.35;
  let lastBeat = Math.floor(distTraveled / driveR / BEAT);
  let lastHalfBeat = Math.floor(distTraveled / driveR / BEAT - 0.5);
  // Arc position of the lead car's centre, unwrapped so joint indices only ever count up.
  const arcBase = trackSys.heroLocomotiveU * trackSys.trackLength;
  const lastJoint = new Float64Array(cars.length * 2);
  for (let i = 0; i < cars.length; i++) {
    for (let k = 0; k < 2; k++) {
      lastJoint[i * 2 + k] = Math.floor((arcBase + distTraveled - cars[i].arcOffset + (k === 0 ? 1 : -1) * cars[i].halfWheelbase) / railLen);
    }
  }
  const jointPos = new THREE.Vector3();
  // Whistle: one blow as the engine comes up to the tunnel mouth, ~3 s (4.4 units) short of it.
  // The train runs with u increasing, so it enters by the rear portal.
  const whistleArc = trackSys.tunnelRearPortal.u * trackSys.trackLength - 4.4;
  let lastWhistleLap = Math.floor((arcBase + distTraveled - whistleArc) / trackSys.trackLength);
  // Squeal: horizontal curve radius along the loop. Flanges start to bind below ~3.2 units (~10 m)
  // and are pressed hardest at the horseshoe's ~2.2 (~7 m).
  const CURVE_BINS = 512;
  const curveTight = new Float32Array(CURVE_BINS);
  {
    const ta = new THREE.Vector3();
    const tb = new THREE.Vector3();
    const du = 0.6 / trackSys.trackLength;
    for (let i = 0; i < CURVE_BINS; i++) {
      const u = i / CURVE_BINS;
      trackSys.trackCurve.getTangentAt((u - du + 1) % 1, ta);
      trackSys.trackCurve.getTangentAt((u + du) % 1, tb);
      const cos = (ta.x * tb.x + ta.z * tb.z) / (Math.hypot(ta.x, ta.z) * Math.hypot(tb.x, tb.z));
      const ang = Math.acos(Math.min(1, cos));
      const radius = ang > 1e-6 ? 1.2 / ang : 1e9;
      curveTight[i] = Math.max(0, Math.min(1, (3.2 - radius) / 1.0));
    }
  }
  let tunnelSound = trackSys.isInsideTunnelU((((currentU + 0.54 / trackSys.trackLength) % 1) + 1) % 1) ? 1 : 0;

  if (import.meta.hot) {
    // Dev: a full reload puts the train back where it ran, at its speed (src/dev/reloadState.ts).
    const reload: TrainReload = {
      read: () => ({
        dist: distTraveled, speed, accel, seen, held, braking, departPeeped,
        clearFor: clearSince < 0 ? -1 : driveClock - clearSince,
        peepIn: nextPeepAt - driveClock,
      }),
      write: (d) => {
        ({ speed, accel, seen, held, braking, departPeeped } = d);
        distTraveled = d.dist;
        clearSince = d.clearFor < 0 ? -1 : driveClock - d.clearFor;
        nextPeepAt = driveClock + d.peepIn;
        currentU = ((((arcBase + distTraveled) / trackSys.trackLength) % 1) + 1) % 1;
        // The sound counters start from the new place, so the jump plays no burst of chuffs,
        // clacks or a whistle.
        lastBeat = Math.floor(distTraveled / driveR / BEAT);
        lastHalfBeat = Math.floor(distTraveled / driveR / BEAT - 0.5);
        for (let i = 0; i < cars.length; i++) {
          for (let k = 0; k < 2; k++) {
            lastJoint[i * 2 + k] = Math.floor((arcBase + distTraveled - cars[i].arcOffset + (k === 0 ? 1 : -1) * cars[i].halfWheelbase) / railLen);
          }
        }
        lastWhistleLap = Math.floor((arcBase + distTraveled - whistleArc) / trackSys.trackLength);
        const stackU = (((currentU + 0.54 / trackSys.trackLength) % 1) + 1) % 1;
        tunnelDarkness = trackSys.isInsideTunnelU(stackU) || trackSys.isInsideTunnelU(currentU) ? 1 : 0;
        tunnelSound = trackSys.isInsideTunnelU(stackU) ? 1 : 0;
        setHeadlamp();
        const fromStack = stackWorld.clone();
        const fromCyl = cylWorld.clone();
        updateCarTransforms(currentU, distTraveled);
        locoRoot.updateMatrixWorld(false);
        stackTipAnchor.updateMatrixWorld(false);
        cylSteamAnchor.updateMatrixWorld(false);
        stackTipAnchor.getWorldPosition(stackWorld);
        cylSteamAnchor.getWorldPosition(cylWorld);
        // Smoke in the air moves with the engine, so no plume hangs where the train started.
        fromStack.subVectors(stackWorld, fromStack);
        fromCyl.subVectors(cylWorld, fromCyl);
        for (const p of puffStates) {
          const by = p.isCyl ? fromCyl : fromStack;
          p.x += by.x;
          p.y += by.y;
          p.z += by.z;
        }
        syncPuffBuffers();
      },
    };
    group.userData.reload = reload;
  }

  return {
    group,
    setNight: (nightE: number) => {
      nightLevel = nightE;
      windowGlass.setNight(nightE);
      interiorLamp.setNight(nightE);
      headlampGlass.setNight(nightE);
      tailLamp.setNight(nightE);
      setHeadlamp();
      steamUniforms.uNight.value = nightE;
    },
    update: (time: number, dt: number) => {
      const clampedDt = Math.min(dt, 0.05);
      driveClock += clampedDt;
      const sNose = arcBase + distTraveled + locoBody.max.z;
      const gap = walkerGapAhead(sNose, seen ? offTrackHalf : onTrackHalf);
      drive.sNose = sNose;
      const wasSeen = seen;
      const zone = STOP_GAP + CLOSE + (speed * speed) / (2 * SERVICE_DECEL) + (seen ? ZONE_SLACK : 0);
      seen = gap < zone;
      let want = 0;
      if (seen) {
        if (!wasSeen || driveClock >= nextPeepAt) {
          peep(2);
          nextPeepAt = driveClock + PEEP_EVERY;
        }
        held = true;
        clearSince = -1;
        departPeeped = false;
        // The deceleration that comes to rest exactly at the stop point, from the speed now.
        const room = gap - STOP_GAP;
        if (speed > 0) want = room > 1e-3 ? -Math.min(MAX_DECEL, (speed * speed) / (2 * room)) : -MAX_DECEL;
        if (want < -0.02 && !braking) {
          braking = true;
          pushTrainEvent(TRAIN_EVENT.brake, 0, stackWorld.x, stackWorld.y, stackWorld.z, 0);
          if (drive.brakes.length < 64) drive.brakes.push(driveClock);
        }
      } else if (held) {
        // Clear: wait (holding the speed it has), one peep, then away slowly back to cruise.
        braking = false;
        if (clearSince < 0) clearSince = driveClock;
        if (driveClock - clearSince >= DEPART_WAIT) {
          if (!departPeeped) {
            peep(1);
            departPeeped = true;
          }
          // Eases off over the last ~0.25 units/s so it settles into cruise without a jolt.
          want = DEPART_ACCEL * Math.min(1, (CRUISE_SPEED_MPS - speed) / 0.25 + 0.05);
          if (speed >= CRUISE_SPEED_MPS) held = false;
        }
      }
      // Someone stepping in closer than a service stop gets the emergency brake, applied fast.
      const jerkStep = (want <= -MAX_DECEL ? 5 * JERK : JERK) * clampedDt;
      accel = want < accel ? Math.max(want, accel - jerkStep) : Math.min(want, accel + jerkStep);
      speed = Math.min(CRUISE_SPEED_MPS, Math.max(0, speed + accel * clampedDt));
      if (speed === 0 && accel < 0) accel = 0;
      TRAIN_BODY.speed = speed;
      TRAIN_SOUND.roll = speed / CRUISE_SPEED_MPS;
      drive.speed = speed;
      drive.gap = gap;
      drive.seen = seen;
      drive.held = held;
      drive.clock = driveClock;
      const stepDist = speed * clampedDt;
      // An event `over` units of travel past its point happened that long ago in this step.
      const agoOf = (over: number) => (speed > 1e-4 ? Math.min(clampedDt, over / speed) : 0);
      distTraveled += stepDist;
      currentU = (currentU + stepDist / trackSys.trackLength) % 1;

      const stackU = (((currentU + 0.54 / trackSys.trackLength) % 1) + 1) % 1;
      const inTunnel = trackSys.isInsideTunnelU(stackU) || trackSys.isInsideTunnelU(currentU);
      const targetDark = inTunnel ? 1 : 0;
      tunnelDarkness += (targetDark - tunnelDarkness) * Math.min(1, clampedDt * 8.0);
      setHeadlamp();

      updateCarTransforms(currentU, distTraveled);
      locoRoot.updateMatrixWorld(false);
      stackTipAnchor.updateMatrixWorld(false);
      cylSteamAnchor.updateMatrixWorld(false);
      stackTipAnchor.getWorldPosition(stackWorld);
      cylSteamAnchor.getWorldPosition(cylWorld);

      TRAIN_SOUND.stackX = stackWorld.x;
      TRAIN_SOUND.stackY = stackWorld.y;
      TRAIN_SOUND.stackZ = stackWorld.z;
      const stackIn = trackSys.isInsideTunnelU(stackU) ? 1 : 0;
      tunnelSound += (stackIn - tunnelSound) * Math.min(1, clampedDt * 3.0);
      TRAIN_SOUND.tunnel = tunnelSound;
      const beat = Math.floor(distTraveled / driveR / BEAT);
      if (beat !== lastBeat) {
        pushTrainEvent(TRAIN_EVENT.chuff, agoOf(distTraveled - beat * BEAT * driveR), stackWorld.x, stackWorld.y, stackWorld.z, ((beat % 4) + 4) % 4);
        drive.chuffs++;
        lastBeat = beat;
      }
      // The rods knock twice a turn, at the half beats between the exhausts (after odd beats).
      const halfBeat = Math.floor(distTraveled / driveR / BEAT - 0.5);
      if (halfBeat !== lastHalfBeat) {
        if ((halfBeat & 1) === 1) pushTrainEvent(TRAIN_EVENT.clank, agoOf(distTraveled - (halfBeat + 0.5) * BEAT * driveR), stackWorld.x, stackWorld.y, stackWorld.z, 0);
        lastHalfBeat = halfBeat;
      }
      const whistleLap = Math.floor((arcBase + distTraveled - whistleArc) / trackSys.trackLength);
      if (whistleLap !== lastWhistleLap) {
        pushTrainEvent(TRAIN_EVENT.whistle, 0, stackWorld.x, stackWorld.y, stackWorld.z, 0);
        lastWhistleLap = whistleLap;
      }
      TRAIN_SOUND.squeal = 0;
      TRAIN_SOUND.carCount = Math.min(cars.length, TRAIN_SOUND.carDeck.length);
      for (let i = 0; i < cars.length; i++) {
        // One soft, muffled carriage sway per car (instead of 2 axles rattling separately -> minimal percussion!)
        {
          const sAxle = arcBase + distTraveled - cars[i].arcOffset;
          const j = Math.floor(sAxle / railLen);
          if (j !== lastJoint[i * 2]) {
            lastJoint[i * 2] = j;
            const uJ = (((j % railCount) + railCount) % railCount) / railCount;
            trackSys.trackCurve.getPointAt(uJ, jointPos);
            drive.clacks++;
            pushTrainEvent(TRAIN_EVENT.clack, agoOf(sAxle - j * railLen), jointPos.x, jointPos.y + RAIL_TOP_OFFSET, jointPos.z, trackSys.deckAtU(uJ));
          }
        }
        if (i < TRAIN_BODY.count) {
          // The car's body box in the world: centre, heading, and its height range widened by any grade.
          const m = cars[i].root.matrix.elements;
          const b = carBodies[i];
          const o = i * TRAIN_CAR_STRIDE;
          const lx = (b.min.x + b.max.x) * 0.5, ly = (b.min.y + b.max.y) * 0.5, lz = (b.min.z + b.max.z) * 0.5;
          const fh = Math.hypot(m[8], m[10]) || 1;
          const halfLen = (b.max.z - b.min.z) * 0.5;
          const halfH = (b.max.y - b.min.y) * 0.5 + halfLen * Math.abs(m[9]);
          const cy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
          TRAIN_BODY.car[o] = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
          TRAIN_BODY.car[o + 1] = m[2] * lx + m[6] * ly + m[10] * lz + m[14];
          TRAIN_BODY.car[o + 2] = m[8] / fh;
          TRAIN_BODY.car[o + 3] = m[10] / fh;
          TRAIN_BODY.car[o + 4] = halfLen;
          TRAIN_BODY.car[o + 5] = (b.max.x - b.min.x) * 0.5;
          TRAIN_BODY.car[o + 6] = cy - halfH;
          TRAIN_BODY.car[o + 7] = cy + halfH;
        }
        if (i < TRAIN_SOUND.carCount) {
          const cm = cars[i].root.matrix.elements;
          TRAIN_SOUND.carPos[i * 3] = cm[12];
          TRAIN_SOUND.carPos[i * 3 + 1] = cm[13];
          TRAIN_SOUND.carPos[i * 3 + 2] = cm[14];
          const uCar = ((((arcBase + distTraveled - cars[i].arcOffset) / trackSys.trackLength) % 1) + 1) % 1;
          TRAIN_SOUND.carDeck[i] = trackSys.deckAtU(uCar);
        }
        // The car pressed hardest into a curve squeals (judged at its leading axle, heard from its centre).
        const sLead = arcBase + distTraveled - cars[i].arcOffset + cars[i].halfWheelbase;
        const uLead = (((sLead / trackSys.trackLength) % 1) + 1) % 1;
        const tight = curveTight[Math.floor(uLead * CURVE_BINS) % CURVE_BINS];
        if (tight > TRAIN_SOUND.squeal && trackSys.deckAtU(uLead) !== TRACK_DECK.tunnel) {
          TRAIN_SOUND.squeal = tight;
          const m = cars[i].root.matrix.elements;
          TRAIN_SOUND.squealX = m[12];
          TRAIN_SOUND.squealY = m[13];
          TRAIN_SOUND.squealZ = m[14];
        }
      }

      fireboxMat.emissiveIntensity = (1.85 + nightLevel * 1.6) * (0.92 + 0.08 * Math.sin(time * 9.3) + 0.05 * Math.cos(time * 14.7));

      // Live locomotive engineer animation: subtle cab chug bounce, scanning rails ahead & smiling out the open window!
      const chugCadence = distTraveled / driveR;
      engineerRig.group.position.y = engBaseY + Math.sin(chugCadence * 2.0) * 0.0028;
      engineerRig.group.rotation.z = Math.sin(time * 1.6) * 0.018;
      // Gently alternates between watching the rails straight ahead (+0.08) and glancing out the open window (+0.42)!
      const glanceWave = 0.5 + 0.5 * Math.sin(time * 0.55 - 0.6);
      engineerRig.headGroup.rotation.y = 0.06 + Math.pow(glanceWave, 2.2) * 0.42;
      engineerRig.headGroup.rotation.x = 0.04 + Math.sin(time * 1.15) * 0.045;
      engineerRig.headGroup.rotation.z = Math.sin(time * 0.85) * 0.035;
      engineerRig.pipeEmberMat.emissiveIntensity = (1.35 + nightLevel * 1.8) * (0.88 + 0.12 * Math.sin(time * 3.1));

      steamUniforms.uTime.value = time;
      const windX = 0.42 + WIND_UNIFORMS.uWindDir.value.x * 0.18;
      const windZ = -0.34 + WIND_UNIFORMS.uWindDir.value.y * 0.18;

      for (let i = 0; i < TOTAL_PUFFS; i++) {
        const p = puffStates[i];
        p.age += clampedDt / p.life;
        if (p.age >= 1.0) {
          p.age -= 1.0;
          const orig = p.isCyl ? cylWorld : stackWorld;
          p.x = orig.x + (Math.sin(time * 7.1 + p.seed) * 0.025);
          p.y = orig.y;
          p.z = orig.z + (Math.cos(time * 6.3 + p.seed) * 0.025);
          // Suppress fresh stack puffs while the smokestack is inside the mountain tunnel so smoke never pokes through solid rock!
          p.maxOp = inTunnel ? 0.0 : (p.isCyl ? 0.17 : (i % 3 === 0 ? 0.36 : 0.24));
          p.vx = (p.isCyl ? -0.18 : windX) + Math.sin(p.seed * 3.1 + time) * 0.09;
          p.vy = (inTunnel ? 0.08 : (p.isCyl ? 0.44 : 0.72)) + Math.cos(p.seed * 2.7) * 0.08;
          p.vz = (p.isCyl ? 0.08 : windZ) + Math.cos(p.seed * 4.3 + time) * 0.09;
        } else {
          const drag = Math.max(0.35, 1.0 - p.age * 0.55);
          p.x += (p.vx + Math.sin(time * 1.4 + p.seed + p.age * 5.0) * 0.08) * clampedDt;
          p.y += p.vy * drag * clampedDt;
          p.z += (p.vz + Math.cos(time * 1.2 + p.seed + p.age * 4.5) * 0.08) * clampedDt;
        }
      }
      syncPuffBuffers();
    },
  };
}
