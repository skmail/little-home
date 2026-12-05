import * as THREE from 'three';

// Shape outline for the object picker, dev only. Its own small WebGL renderer on its own canvas
// over the game: no change to the game's scene, materials, passes or frame. Each frame:
//  1. the selected / hovered meshes render flat into a mask (red = selected, green = hovered), with
//     the game camera, ignoring depth, so the whole shape shows even behind bushes;
//  2. a full-screen pass turns the mask into an outline, a soft glow and a light breathing fill.
// Geometry is shared with the game by attribute (a wrapper geometry, so disposing it here never
// touches the game's buffers).

export interface OutlineSource {
  mesh: THREE.Mesh;
  instanceId?: number;
  target: THREE.Object3D;
}

export interface OutlineLayer {
  readonly canvas: HTMLCanvasElement;
  set(kind: 'select' | 'hover', src: OutlineSource | null): void;
  /** Renders at w×h device pixels; false when nothing is outlined. */
  render(w: number, h: number, timeS: number): boolean;
}

const MAX_PROXIES = 600;

interface Proxy {
  object: THREE.Mesh;
  update: () => void;
  dispose: () => void;
}

function wrapGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const w = new THREE.BufferGeometry();
  if (g.index) w.setIndex(g.index);
  w.setAttribute('position', g.attributes.position);
  return w;
}

function proxiesFor(src: OutlineSource, mat: THREE.Material): Proxy[] {
  const out: Proxy[] = [];
  const add = (mesh: THREE.Mesh, instanceId?: number) => {
    if (out.length >= MAX_PROXIES) return;
    const geo = wrapGeometry(mesh.geometry);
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
  if (src.target === src.mesh) add(src.mesh, src.instanceId);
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

  const current: Record<'select' | 'hover', { src: OutlineSource | null; proxies: Proxy[] }> = {
    select: { src: null, proxies: [] },
    hover: { src: null, proxies: [] },
  };
  const sameSrc = (a: OutlineSource | null, b: OutlineSource | null) =>
    a === b || (!!a && !!b && a.mesh === b.mesh && a.instanceId === b.instanceId && a.target === b.target);

  return {
    canvas,
    set(kind, src) {
      const slot = current[kind];
      if (sameSrc(slot.src, src)) return;
      for (const p of slot.proxies) {
        maskScene.remove(p.object);
        p.dispose();
      }
      slot.src = src;
      slot.proxies = src ? proxiesFor(src, mats[kind]) : [];
      for (const p of slot.proxies) maskScene.add(p.object);
    },
    render(w, h, timeS) {
      if (!current.select.proxies.length && !current.hover.proxies.length) return false;
      if (canvas.width !== w || canvas.height !== h) renderer.setSize(w, h, false);
      if (target.width !== w || target.height !== h) target.setSize(w, h);
      for (const slot of Object.values(current)) for (const p of slot.proxies) p.update();
      camera.updateMatrixWorld();
      renderer.setRenderTarget(target);
      renderer.render(maskScene, camera);
      renderer.setRenderTarget(null);
      // Outline width in device pixels: ~2.5 CSS px at any size.
      quadMat.uniforms.uTexel.value.set(1 / w, 1 / h);
      quadMat.uniforms.uWidth.value = 2.5 * Math.max(1, w / window.innerWidth);
      quadMat.uniforms.uTime.value = timeS;
      renderer.render(quadScene, quadCam);
      return true;
    },
  };
}
