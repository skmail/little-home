import * as THREE from 'three';
import { lookIdsOf } from './lookIds';
import { createOutlineLayer } from './outline';

// Object picker for the Claude bridge, dev only. Pick mode: hovering outlines the object under the
// cursor, a click (not a drag, so the camera still orbits) selects it. The highlight follows the
// object's shape (src/dev/outline.ts, its own WebGL canvas over the scene; a box if WebGL fails)
// with a 2D pin and label on top. Only on screen: the screenshot is the scene alone. No scene,
// material or pass change.
//  - An InstancedMesh hit selects the one instance (one tree, one flower).
//  - A merged mesh (e.g. bridge_merged) is one object: the outline is the whole merge; the pin marks
//    the exact point clicked.
//  - up() widens the selection to the nearest named parent.

export interface Pick {
  mesh: THREE.Mesh;
  instanceId?: number;
  point: THREE.Vector3;
  normal?: THREE.Vector3;
  distance: number;
  // The selected object: the mesh itself, or a named ancestor after up().
  target: THREE.Object3D;
}

export interface Picker {
  readonly selection: Pick | null;
  isPicking(): boolean;
  start(onDone: (pick: Pick | null) => void): void;
  cancel(): void;
  clear(): void;
  canGoUp(): boolean;
  up(): void;
  setVisible(on: boolean): void;
  label(): string;
  describe(): string;
}

const CLICK_SLOP_PX = 5;
const HOVER = '#ffd27a';
const SELECT = '#ff9f43';

const fmt = (v: THREE.Vector3, d = 3) => `${v.x.toFixed(d)}, ${v.y.toFixed(d)}, ${v.z.toFixed(d)}`;

function isShown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

function namedAncestor(o: THREE.Object3D, root: THREE.Object3D): THREE.Object3D | null {
  for (let p = o.parent; p && p !== root; p = p.parent) if (p.name) return p;
  return null;
}

function displayName(o: THREE.Object3D): string {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.name) return p === o ? p.name : `${p.name} › ${o.type}`;
  return o.type;
}

// 8 corners of the selection's box, world space: oriented for a mesh or one instance, axis-aligned
// for a parent group.
function boxCorners(pick: Pick): THREE.Vector3[] {
  const { mesh, target, instanceId } = pick;
  let box: THREE.Box3;
  const m = new THREE.Matrix4();
  if (target === mesh) {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box = mesh.geometry.boundingBox!;
    m.copy(mesh.matrixWorld);
    if (instanceId !== undefined && (mesh as THREE.InstancedMesh).isInstancedMesh) {
      const im = new THREE.Matrix4();
      (mesh as THREE.InstancedMesh).getMatrixAt(instanceId, im);
      m.multiply(im);
    }
  } else {
    box = new THREE.Box3().setFromObject(target);
  }
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < 8; i++) {
    out.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(m));
  }
  return out;
}

const EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

export function createPicker(camera: THREE.PerspectiveCamera, root: THREE.Object3D, canvas: HTMLCanvasElement): Picker {
  const overlay = document.createElement('canvas');
  overlay.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9999';
  document.body.appendChild(overlay);
  const octx = overlay.getContext('2d')!;
  const outline = createOutlineLayer(camera);
  if (outline) {
    outline.canvas.style.cssText = 'position:fixed;pointer-events:none;z-index:9998;display:none';
    document.body.appendChild(outline.canvas);
  }

  const banner = document.createElement('div');
  banner.style.cssText = [
    'position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:10002;display:none',
    'padding:8px 16px;border-radius:999px;background:rgba(255,255,255,.88);backdrop-filter:blur(12px)',
    'font:13px/1.3 ui-sans-serif,system-ui,-apple-system,sans-serif;color:#2e2822',
    'box-shadow:0 8px 30px rgba(40,30,20,.25);pointer-events:none;white-space:nowrap',
  ].join(';');
  banner.innerHTML = '🎯 Click the object you mean · drag to move the camera · <b>Esc</b> cancel';
  document.body.appendChild(banner);

  const ray = new THREE.Raycaster();
  ray.camera = camera;
  let picking = false;
  let visible = false;
  let selection: Pick | null = null;
  let hover: Pick | null = null;
  let mouse: { x: number; y: number } | null = null;
  let mouseDirty = false;
  let down: { x: number; y: number } | null = null;
  let onDone: ((p: Pick | null) => void) | null = null;
  let raf = 0;

  function pickAt(clientX: number, clientY: number): Pick | null {
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    camera.updateMatrixWorld();
    ray.setFromCamera(ndc, camera);
    // A solid, shown mesh only: particles, lines and sprites are not what a report points at.
    const hit = ray.intersectObject(root, true).find((h) => (h.object as THREE.Mesh).isMesh && isShown(h.object));
    if (!hit) return null;
    const mesh = hit.object as THREE.Mesh;
    const normal = hit.face ? hit.face.normal.clone().transformDirection(mesh.matrixWorld) : undefined;
    return { mesh, instanceId: hit.instanceId, point: hit.point.clone(), normal, distance: hit.distance, target: mesh };
  }

  function draw(ctx: CanvasRenderingContext2D, pick: Pick, x0: number, y0: number, w: number, h: number, px: number, color: string, dashed: boolean): void {
    const toScreen = (v: THREE.Vector3) => {
      const p = v.clone().project(camera);
      return { x: x0 + ((p.x + 1) / 2) * w, y: y0 + ((1 - p.y) / 2) * h, ok: p.z > -1 && p.z < 1 };
    };
    const pts = boxCorners(pick).map(toScreen);
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.setLineDash(dashed ? [6 * px, 4 * px] : []);
    // The box only when the shape outline is unavailable.
    for (const [pass, style, width] of outline ? [] : ([
      [0, 'rgba(0,0,0,.45)', 3.5],
      [1, color, 1.75],
    ] as const)) {
      ctx.strokeStyle = style;
      ctx.lineWidth = width * px;
      ctx.beginPath();
      for (const [a, b] of EDGES) {
        if (!pts[a].ok || !pts[b].ok) continue;
        ctx.moveTo(pts[a].x, pts[a].y);
        ctx.lineTo(pts[b].x, pts[b].y);
      }
      ctx.stroke();
      void pass;
    }
    ctx.setLineDash([]);
    // Pin on the exact point clicked.
    const pin = toScreen(pick.point);
    if (pin.ok) {
      ctx.fillStyle = color;
      ctx.strokeStyle = 'rgba(0,0,0,.6)';
      ctx.lineWidth = 2 * px;
      ctx.beginPath();
      ctx.arc(pin.x, pin.y, 5 * px, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Label above the box.
      const text = labelOf(pick);
      const top = Math.min(...pts.filter((p) => p.ok).map((p) => p.y), pin.y);
      ctx.font = `600 ${12 * px}px ui-sans-serif,system-ui,-apple-system,sans-serif`;
      const tw = ctx.measureText(text).width;
      const lx = Math.max(x0 + 4 * px, Math.min(pin.x - tw / 2 - 8 * px, x0 + w - tw - 20 * px));
      const ly = Math.max(y0 + 4 * px, top - 30 * px);
      ctx.fillStyle = 'rgba(30,24,18,.82)';
      ctx.beginPath();
      ctx.roundRect(lx, ly, tw + 16 * px, 22 * px, 11 * px);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(text, lx + 8 * px, ly + 15.5 * px);
    }
    ctx.restore();
  }

  function labelOf(p: Pick): string {
    const name = displayName(p.target);
    return p.target === p.mesh && p.instanceId !== undefined ? `${name} #${p.instanceId}` : name;
  }

  function frame(): void {
    raf = 0;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(window.innerWidth * dpr);
    const H = Math.round(window.innerHeight * dpr);
    if (overlay.width !== W || overlay.height !== H) {
      overlay.width = W;
      overlay.height = H;
    }
    octx.clearRect(0, 0, W, H);
    if (picking && mouse && mouseDirty) {
      hover = pickAt(mouse.x, mouse.y);
      mouseDirty = false;
    }
    const r = canvas.getBoundingClientRect();
    const args = [r.left * dpr, r.top * dpr, r.width * dpr, r.height * dpr, dpr] as const;
    if (outline) {
      outline.set('select', visible ? selection : null);
      outline.set('hover', picking ? hover : null);
      const s = outline.canvas.style;
      Object.assign(s, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      const drawn = outline.render(Math.round(r.width * dpr), Math.round(r.height * dpr), performance.now() / 1000);
      s.display = drawn ? 'block' : 'none';
    }
    if (visible && selection && !(picking && hover)) draw(octx, selection, ...args, SELECT, false);
    if (picking && hover) draw(octx, hover, ...args, HOVER, true);
    canvas.style.cursor = picking ? 'crosshair' : '';
    if (picking || (visible && selection)) raf = requestAnimationFrame(frame);
  }
  const kick = () => {
    if (!raf) raf = requestAnimationFrame(frame);
  };

  window.addEventListener('pointermove', (e) => {
    if (!picking) return;
    mouse = { x: e.clientX, y: e.clientY };
    mouseDirty = true;
  });
  canvas.addEventListener('pointerdown', (e) => {
    if (picking) down = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!picking || !down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > CLICK_SLOP_PX) return; // a drag moved the camera
    const pick = pickAt(e.clientX, e.clientY);
    if (pick) finish(pick);
  });

  function finish(pick: Pick | null): void {
    picking = false;
    hover = null;
    banner.style.display = 'none';
    if (pick) selection = pick;
    const cb = onDone;
    onDone = null;
    kick();
    cb?.(pick);
  }

  return {
    get selection() {
      return selection;
    },
    isPicking: () => picking,
    start(cb) {
      if (document.pointerLockElement) document.exitPointerLock();
      picking = true;
      onDone = cb;
      mouseDirty = true;
      banner.style.display = 'block';
      kick();
    },
    cancel: () => finish(null),
    clear() {
      selection = null;
      kick();
    },
    canGoUp: () => !!selection && !!namedAncestor(selection.target, root),
    up() {
      const parent = selection && namedAncestor(selection.target, root);
      if (selection && parent) selection = { ...selection, target: parent };
      kick();
    },
    setVisible(on) {
      visible = on;
      kick();
    },
    label: () => (selection ? labelOf(selection) : ''),
    describe() {
      const s = selection;
      if (!s) return '';
      const chain: string[] = [];
      for (let p: THREE.Object3D | null = s.mesh; p && p !== root; p = p.parent) chain.unshift(p.name || p.type);
      const box = new THREE.Box3().setFromPoints(boxCorners(s));
      const mats = (Array.isArray(s.mesh.material) ? s.mesh.material : [s.mesh.material]).map((m) => m.name || m.type);
      const geo = s.mesh.geometry;
      const tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
      const lines = [
        `target (picked by hand): ${labelOf(s)}`,
        `  path: ${chain.join(' > ')}`,
        `  picked point: ${fmt(s.point)}${s.normal ? `  (surface normal ${fmt(s.normal, 2)})` : ''}`,
        `  distance from camera: ${s.distance.toFixed(2)}`,
        `  box center: ${fmt(box.getCenter(new THREE.Vector3()))}  size: ${fmt(box.getSize(new THREE.Vector3()))}`,
        `  mesh: ${s.mesh.name || '(unnamed)'} (${s.mesh.type}), ${tris} triangles, material: ${mats.join(', ')}`,
      ];
      // The atlas ids of its look: an edit to one swaps into the running game (docs/game-bridge.md).
      const looks = [...new Set((Array.isArray(s.mesh.material) ? s.mesh.material : [s.mesh.material]).map(lookIdsOf).filter(Boolean))];
      lines.push(`  look: ${looks.length ? looks.join('; ') : 'not an atlas entry (its look is in the scene code)'}`);
      if (s.instanceId !== undefined) lines.push(`  instance: #${s.instanceId} of ${(s.mesh as THREE.InstancedMesh).count}`);
      if (s.target !== s.mesh) lines.push(`  widened to parent: ${s.target.name}`);
      return lines.join('\n');
    },
  };
}
