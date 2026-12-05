import * as THREE from 'three';

// Shape outline for the object picker, dev only. Its own small WebGL renderer on its own canvas
// over the game: no change to the game's scene, materials, passes or frame. Each frame:
//  1. the selected / hovered meshes render flat into a mask (red = selected, green = hovered), with
//     the game camera, ignoring depth, so the whole shape shows even behind bushes;
//  2. a full-screen pass turns the mask into an outline, a soft glow and a light breathing fill;
//  3. painted patches (the brush) render on the painted object itself, in 3D: the object's depth
//     first, then a shader that colours each fragment within a dab's radius of its world position.
//     The paint wraps the surface and hides behind the object's own parts (not behind other objects:
//     this layer has no depth of the game).
// Geometry is shared with the game by attribute (a wrapper geometry, so disposing it here never
// touches the game's buffers).

export interface OutlineSource {
  mesh: THREE.Mesh;
  instanceId?: number;
  target: THREE.Object3D;
  /** One part of a merged mesh: its index range (start, count). Only that part is outlined. */
  part?: { start: number; count: number };
}

export interface PaintSource {
  mesh: THREE.Mesh;
  instanceId?: number;
  dabs: { point: THREE.Vector3; radius: number }[];
  /** Fill opacity (live painting a little stronger). */
  alpha: number;
}

export interface OutlineLayer {
  readonly canvas: HTMLCanvasElement;
  set(kind: 'select' | 'hover', src: OutlineSource | OutlineSource[] | null): void;
  /** Painted patches drawn on their objects. */
  setPaint(list: PaintSource[]): void;
  /** Renders at w×h device pixels; false when nothing is drawn. */
  render(w: number, h: number, timeS: number): boolean;
}

const MAX_PROXIES = 600;

interface Proxy {
  object: THREE.Mesh;
  update: () => void;
  dispose: () => void;
}

// Fresh BufferAttribute wrappers sharing the game's TypedArrays (zero copy), so disposing a hover
// proxy never deletes the GPU buffers of a paint entry on the same mesh.
function wrapAttr(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  if ('isInterleavedBufferAttribute' in a && a.isInterleavedBufferAttribute) return a.clone();
  return new THREE.BufferAttribute((a as THREE.BufferAttribute).array, a.itemSize, a.normalized);
}

function wrapGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const w = new THREE.BufferGeometry();
  if (g.index) w.setIndex(wrapAttr(g.index));
  w.setAttribute('position', wrapAttr(g.attributes.position));
  return w;
}

function proxiesFor(src: OutlineSource, mat: THREE.Material): Proxy[] {
  const out: Proxy[] = [];
  const add = (mesh: THREE.Mesh, instanceId?: number, part?: OutlineSource['part']) => {
    if (out.length >= MAX_PROXIES) return;
    const geo = wrapGeometry(mesh.geometry);
    if (part) geo.setDrawRange(part.start, part.count);
    const inst = mesh as THREE.InstancedMesh;
    let object: THREE.Mesh;
    let update: () => void;
    if (inst.isInstancedMesh && instanceId === undefined) {
      // A whole instanced mesh (a widened selection): share its instance matrices.
      const p = new THREE.InstancedMesh(geo, mat, inst.count);
      p.instanceMatrix = inst.instanceMatrix;
      object = p;
      update = () => {
        p.count = inst.count;
        p.matrixWorld.copy(mesh.matrixWorld);
      };
    } else {
      object = new THREE.Mesh(geo, mat);
      const im = new THREE.Matrix4();
      update = () => {
        object.matrixWorld.copy(mesh.matrixWorld);
        if (instanceId !== undefined && inst.isInstancedMesh) {
          inst.getMatrixAt(instanceId, im);
          object.matrixWorld.multiply(im);
        }
      };
    }
    object.matrixAutoUpdate = false;
    object.matrixWorldAutoUpdate = false;
    object.frustumCulled = false;
    out.push({ object, update, dispose: () => geo.dispose() });
  };
  if (src.target === src.mesh) add(src.mesh, src.instanceId, src.part);
  else
    src.target.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh) add(o as THREE.Mesh);
    });
  return out;
}

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const FRAG = /* glsl */ `
uniform sampler2D tMask;
uniform vec2 uTexel;
uniform float uWidth;
uniform float uTime;
uniform vec3 uSelect;
uniform vec3 uHover;
varying vec2 vUv;

void main() {
  vec2 m = texture2D(tMask, vUv).rg;
  vec2 near = m;   // dilated by the outline width
  vec2 far = m;    // dilated further: the glow
  for (int i = 0; i < 16; i++) {
    float a = float(i) * 0.39269908;
    vec2 d = vec2(cos(a), sin(a)) * uTexel;
    near = max(near, texture2D(tMask, vUv + d * uWidth).rg);
    near = max(near, texture2D(tMask, vUv + d * uWidth * 0.5).rg);
    far = max(far, texture2D(tMask, vUv + d * uWidth * 3.0).rg);
    far = max(far, texture2D(tMask, vUv + d * uWidth * 2.0).rg);
  }
  vec2 edge = clamp(near - m, 0.0, 1.0);
  vec2 glow = clamp(far - near, 0.0, 1.0);
  float pulse = 0.5 + 0.5 * sin(uTime * 3.2);

  // Premultiplied colour, selection under hover.
  vec4 c = vec4(0.0);
  float aSel = max(edge.r, max(glow.r * 0.28, m.r * (0.10 + 0.10 * pulse)));
  c = vec4(uSelect * aSel, aSel);
  float aHov = max(edge.g * 0.95, max(glow.g * 0.2, m.g * 0.12));
  c = vec4(uHover * aHov, aHov) + c * (1.0 - aHov);
  gl_FragColor = c;
}`;

// Paint on the object: union of dab spheres as a signed distance (inside < 0), a fill and a darker
// rim at the patch's edge, antialiased with the distance's screen derivative. Dabs come from a float
// texture (xyz, radius), one texel each.
const PAINT_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const DEPTH_FRAG = /* glsl */ `void main() {}`;

const PAINT_FRAG = /* glsl */ `
uniform sampler2D tDabs;
uniform int uCount;
uniform vec3 uColor;
uniform float uAlpha;
varying vec3 vWorld;
void main() {
  float sdf = 1e9;
  float rad = 1.0;
  for (int i = 0; i < uCount; i++) {
    vec4 d = texelFetch(tDabs, ivec2(i, 0), 0);
    float s = distance(vWorld, d.xyz) - d.w;
    if (s < sdf) { sdf = s; rad = d.w; }
  }
  float aa = max(fwidth(sdf), 1e-5);
  float inside = 1.0 - smoothstep(-aa, aa, sdf);
  if (inside <= 0.0) discard;
  float rimW = max(rad * 0.1, aa * 1.5);
  float rim = smoothstep(-rimW - aa, -rimW + aa, sdf);
  vec3 col = mix(uColor, uColor * 0.35, rim);
  float a = inside * mix(uAlpha, 0.85, rim);
  gl_FragColor = vec4(col * a, a);
}`;

interface PaintEntry {
  src: PaintSource;
  depth: THREE.Mesh;
  paint: THREE.Mesh;
  update: () => void;
  dispose: () => void;
}

const MAX_DABS = 4096;

function paintEntry(src: PaintSource, depthMat: THREE.Material): PaintEntry {
  const geo = wrapGeometry(src.mesh.geometry);
  const data = new Float32Array(MAX_DABS * 4);
  const tex = new THREE.DataTexture(data, MAX_DABS, 1, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  const mat = new THREE.ShaderMaterial({
    vertexShader: PAINT_VERT,
    fragmentShader: PAINT_FRAG,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    side: THREE.FrontSide,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { tDabs: { value: tex }, uCount: { value: 0 }, uColor: { value: new THREE.Color('#ff9f43') }, uAlpha: { value: 0.5 } },
  });
  const depth = new THREE.Mesh(geo, depthMat);
  const paint = new THREE.Mesh(geo, mat);
  depth.renderOrder = 0;
  paint.renderOrder = 1;
  const inst = src.mesh as THREE.InstancedMesh;
  const im = new THREE.Matrix4();
  for (const o of [depth, paint]) {
    o.matrixAutoUpdate = false;
    o.matrixWorldAutoUpdate = false;
    o.frustumCulled = false;
  }
  const entry: PaintEntry = {
    src,
    depth,
    paint,
    update: () => {
      const s = entry.src;
      depth.matrixWorld.copy(s.mesh.matrixWorld);
      if (s.instanceId !== undefined && inst.isInstancedMesh) {
        inst.getMatrixAt(s.instanceId, im);
        depth.matrixWorld.multiply(im);
      }
      paint.matrixWorld.copy(depth.matrixWorld);
      const n = Math.min(s.dabs.length, MAX_DABS);
      for (let i = 0; i < n; i++) {
        const d = s.dabs[i];
        data[i * 4] = d.point.x;
        data[i * 4 + 1] = d.point.y;
        data[i * 4 + 2] = d.point.z;
        data[i * 4 + 3] = d.radius;
      }
      tex.needsUpdate = true;
      mat.uniforms.uCount.value = n;
      mat.uniforms.uAlpha.value = s.alpha;
    },
    dispose: () => {
      geo.dispose();
      tex.dispose();
      mat.dispose();
    },
  };
  return entry;
}

export function createOutlineLayer(camera: THREE.PerspectiveCamera): OutlineLayer | null {
  const canvas = document.createElement('canvas');
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, premultipliedAlpha: true });
  } catch {
    return null; // the picker falls back to a box
  }
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = true;

  const maskMat = (r: number, g: number) =>
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(r, g, 0),
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    });
  const mats = { select: maskMat(1, 0), hover: maskMat(0, 1) };
  const maskScene = new THREE.Scene();
  maskScene.matrixWorldAutoUpdate = false;
  const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });

  const quadMat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    uniforms: {
      tMask: { value: target.texture },
      uTexel: { value: new THREE.Vector2() },
      uWidth: { value: 2.5 },
      uTime: { value: 0 },
      uSelect: { value: new THREE.Color('#ff9f43') },
      uHover: { value: new THREE.Color('#ffe08a') },
    },
  });
  const quadScene = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), quadMat);
  quad.frustumCulled = false;
  quadScene.add(quad);
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const current: Record<'select' | 'hover', { srcs: OutlineSource[]; proxies: Proxy[] }> = {
    select: { srcs: [], proxies: [] },
    hover: { srcs: [], proxies: [] },
  };
  const sameSrc = (a: OutlineSource, b: OutlineSource) =>
    a.mesh === b.mesh && a.instanceId === b.instanceId && a.target === b.target && a.part === b.part;
  const sameList = (a: OutlineSource[], b: OutlineSource[]) => a.length === b.length && a.every((s, i) => sameSrc(s, b[i]));

  // Paint: entries kept per (mesh, instance) and updated in place while painting.
  // Depth pre-pass uses the exact same vertex math as PAINT_VERT and nudges depth slightly back
  // (polygonOffset) so the paint pass never z-fights on the front surface while hidden parts of
  // the same object stay occluded.
  const paintScene = new THREE.Scene();
  paintScene.matrixWorldAutoUpdate = false;
  const depthMat = new THREE.ShaderMaterial({
    vertexShader: PAINT_VERT,
    fragmentShader: DEPTH_FRAG,
    colorWrite: false,
    depthTest: true,
    depthWrite: true,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  let paints: PaintEntry[] = [];

  return {
    canvas,
    setPaint(list) {
      const keep: PaintEntry[] = [];
      for (const src of list) {
        const i = paints.findIndex((p) => p.src.mesh === src.mesh && p.src.instanceId === src.instanceId && !keep.includes(p));
        if (i >= 0) {
          paints[i].src = src;
          keep.push(paints[i]);
        } else {
          const e = paintEntry(src, depthMat);
          paintScene.add(e.depth, e.paint);
          keep.push(e);
        }
      }
      for (const p of paints)
        if (!keep.includes(p)) {
          paintScene.remove(p.depth, p.paint);
          p.dispose();
        }
      paints = keep;
    },
    set(kind, src) {
      const slot = current[kind];
      const srcs = src === null ? [] : Array.isArray(src) ? src : [src];
      if (sameList(slot.srcs, srcs)) return;
      for (const p of slot.proxies) {
        maskScene.remove(p.object);
        p.dispose();
      }
      slot.srcs = srcs;
      slot.proxies = srcs.flatMap((s) => proxiesFor(s, mats[kind]));
      for (const p of slot.proxies) maskScene.add(p.object);
    },
    render(w, h, timeS) {
      const outlined = current.select.proxies.length > 0 || current.hover.proxies.length > 0;
      const painted = paints.some((p) => p.src.dabs.length > 0);
      if (!outlined && !painted) return false;
      if (canvas.width !== w || canvas.height !== h) renderer.setSize(w, h, false);
      if (target.width !== w || target.height !== h) target.setSize(w, h);
      camera.updateMatrixWorld();
      if (outlined) {
        for (const slot of Object.values(current)) for (const p of slot.proxies) p.update();
        renderer.setRenderTarget(target);
        renderer.render(maskScene, camera);
        renderer.setRenderTarget(null);
        // Outline width in device pixels: ~2.5 CSS px at any size.
        quadMat.uniforms.uTexel.value.set(1 / w, 1 / h);
        quadMat.uniforms.uWidth.value = 2.5 * Math.max(1, w / window.innerWidth);
        quadMat.uniforms.uTime.value = timeS;
        renderer.render(quadScene, quadCam);
      }
      if (painted) {
        for (const p of paints) p.update();
        renderer.setRenderTarget(null);
        renderer.autoClear = !outlined;
        renderer.state.buffers.depth.setMask(true);
        if (outlined) renderer.clearDepth();
        renderer.render(paintScene, camera);
        renderer.autoClear = true;
      }
      return true;
    },
  };
}
