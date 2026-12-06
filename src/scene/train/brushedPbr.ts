// MaterialBatcher & procedural brushed wood/roof/metal PBR texture generators for the steam train.
import * as THREE from 'three';
import { watchTints, type Tinted } from '../../look/material';
import { mergeIndexed } from '../mergeParts';

export interface BrushedPBRSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

// =========================================================================
// PER-MATERIAL GEOMETRY BATCHER (Ultra-high detail at minimal draw calls!)
// =========================================================================
export class MaterialBatcher {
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
export function makeRand(seedInit: number): () => number {
  let s = seedInit >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function finalizeCanvasTex(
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
export function paintBristlePass(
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
export function paintSelectiveBrushPass(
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
export function createBrushedWoodPBR(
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
export function createBrushedRoofPBR(track: <T extends { dispose: () => void }>(obj: T) => T): BrushedPBRSet {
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
export function createBrushedMetalPBR(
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

