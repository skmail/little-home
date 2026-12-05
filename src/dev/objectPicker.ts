import * as THREE from 'three';
import { mergedPartAt, type MergedPart } from '../scene/mergeParts';
import { lookIdsOf } from './lookIds';
import { createOutlineLayer, type PaintSource } from './outline';
import { centerOf, drape, insidePolygon, pathLength, polygonArea, rayToGround, type Shape, type ShapeKind } from './shapes';

// Marking tools for the Claude bridge, dev only. Pick mode has four tools (Tab or the toolbar):
//  - Object: hovering outlines the object under the cursor, a click selects it. The highlight follows
//    the object's shape (src/dev/outline.ts, its own WebGL canvas; a box if WebGL fails). An
//    InstancedMesh hit is one instance (one tree, one flower); a merged mesh (castle_merged) is the
//    part clicked (castle › brazierLog, from the merge's part table), the pin marks the exact point.
//  - Point, Path, Area: marks on the terrain (under plants), drawn draped on the ground.
// A click is a click, not a drag, so the camera still orbits while marking. Only on screen: the
// screenshot is the scene alone. No scene, material or pass change.
// The panel names each mark with a tag (@bridge_merged, @area1) and the picker draws them all.

export interface Pick {
  mesh: THREE.Mesh;
  instanceId?: number;
  point: THREE.Vector3;
  normal?: THREE.Vector3;
  distance: number;
  // The selected object: the mesh itself, or a named ancestor after widen().
  target: THREE.Object3D;
  /** On a merged mesh: the source part hit (its name and index range), while target is the mesh. */
  part?: MergedPart;
}

export type Tool = 'object' | ShapeKind | 'brush';

/** A dab of the brush on an object's surface. */
export interface BrushSample {
  point: THREE.Vector3;
  /** World-space surface normal. */
  normal: THREE.Vector3;
  /** World-space brush radius at that dab. */
  radius: number;
  face: number;
  uv?: THREE.Vector2;
}

export type Mark = { kind: 'object'; pick: Pick } | Shape | { kind: 'brush'; pick: Pick; samples: BrushSample[] };

export interface Target {
  mark: Mark;
  tag: string;
}

export interface Picker {
  isPicking(): boolean;
  /** Pick mode; `onDone` gets the mark, or null on cancel. */
  start(onDone: (mark: Mark | null) => void): void;
  cancel(): void;
  /** The marks outlined and labelled on screen (while visible). */
  setTargets(targets: Target[]): void;
  setVisible(on: boolean): void;
  canWiden(mark: Mark): boolean;
  /** An object mark moved to the nearest named parent. */
  widen(mark: Mark): Mark;
  /** Object name ("bushFoliage #705"), or the shape kind. */
  label(mark: Mark): string;
  /** One line for the message to Claude. */
  summary(mark: Mark, tag: string): string;
  /** The block for the debug report. */
  describe(mark: Mark, tag: string): string;
  /** Where the mark is: the picked point, a shape's center, the painted patch's center. */
  center(mark: Mark): THREE.Vector3;
  /** A brush mark: every triangle of the mesh the brush covered. */
  paintedFaces(mark: Mark): number[];
}

const CLICK_SLOP_PX = 5;
const CLOSE_PX = 12;
const HOVER = '#ffd27a';
const SELECT = '#ff9f43';
const TOOLS: Tool[] = ['object', 'point', 'path', 'area', 'brush'];
// Line icons in currentColor, so they follow the button ink (dark idle, white when on).
const svg = (body: string) =>
  `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const TOOL_UI: Record<Tool, { icon: string; name: string; hint: string }> = {
  object: {
    icon: svg('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'),
    name: 'Object',
    hint: 'Click the object you mean',
  },
  point: {
    icon: svg('<path d="M12 21.5s-6.5-6-6.5-11.5a6.5 6.5 0 0 1 13 0c0 5.5-6.5 11.5-6.5 11.5z"/><circle cx="12" cy="10" r="2.3"/>'),
    name: 'Point',
    hint: 'Click a spot on the ground',
  },
  path: {
    icon: svg('<path d="M5 18c4 0 3.5-9 7-9s3 6 7-3"/><circle cx="5" cy="18" r="2" fill="currentColor" stroke="none"/><circle cx="19" cy="6" r="2" fill="currentColor" stroke="none"/>'),
    name: 'Path',
    hint: 'Click along the ground · <b>Enter</b> or double-click to finish',
  },
  area: {
    icon: svg('<path d="M12 3.5l8.5 6.2-3.2 10.3H6.7L3.5 9.7z" fill="currentColor" fill-opacity=".18"/>'),
    name: 'Area',
    hint: 'Click the corners · click the first one or <b>Enter</b> to close',
  },
  brush: {
    icon: svg('<path d="M20.5 3.5l-8 8"/><path d="M12.5 11.5l1.5 1.5"/><path d="M10.5 13c-2.5-.6-4.6.9-4.9 3.4-.2 1.6-1.1 2.6-2.6 3.1 3.2 1.4 7.3 1 8.6-1.7.9-1.9.4-3.9-1.1-4.8z"/>'),
    name: 'Brush',
    hint: 'Paint on one object · <b>[ ]</b> size · <b>Shift</b> erase · <b>Alt</b>-drag camera · <b>Enter</b> done',
  },
};
const BRUSH_MIN_PX = 4;
const BRUSH_MAX_PX = 80;
const PAINT = '#ff9f43';

// World matrix of a pick's mesh, or of its one instance.
function objectMatrix(p: Pick): THREE.Matrix4 {
  const m = p.mesh.matrixWorld.clone();
  const inst = p.mesh as THREE.InstancedMesh;
  if (p.instanceId !== undefined && inst.isInstancedMesh) {
    const im = new THREE.Matrix4();
    inst.getMatrixAt(p.instanceId, im);
    m.multiply(im);
  }
  return m;
}

function facing(n: THREE.Vector3): string {
  const a = [
    [Math.abs(n.x), n.x > 0 ? '+x' : '-x'],
    [Math.abs(n.y), n.y > 0 ? 'up (+y)' : 'down (-y)'],
    [Math.abs(n.z), n.z > 0 ? '+z' : '-z'],
  ] as const;
  return [...a].sort((p, q) => q[0] - p[0])[0][1];
}

function centroid(points: THREE.Vector3[]): THREE.Vector3 {
  return points.reduce((s, v) => s.add(v), new THREE.Vector3()).divideScalar(Math.max(1, points.length));
}

const fmt = (v: THREE.Vector3, d = 3) => `${v.x.toFixed(d)}, ${v.y.toFixed(d)}, ${v.z.toFixed(d)}`;
const fmt2 = (v: THREE.Vector3) => fmt(v, 2);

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

// An unnamed mesh (the terrain, loose parts): its look id or material name says more than "Mesh".
function nameOf(o: THREE.Object3D, mesh: THREE.Mesh): string {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.name) return displayName(o);
  const m = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  return (m?.userData.lookUse as string) || (m?.userData.foliageKind as string) || m?.name || 'object';
}

// The part's own box in mesh space: the vertices its index range uses.
const partBoxes = new WeakMap<MergedPart, THREE.Box3>();
function partBox(mesh: THREE.Mesh, part: MergedPart): THREE.Box3 {
  let box = partBoxes.get(part);
  if (box) return box;
  box = new THREE.Box3();
  const geo = mesh.geometry;
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = part.start; i < part.start + part.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, geo.index ? geo.index.getX(i) : i));
  partBoxes.set(part, box);
  return box;
}

// 8 corners of the selection's box, world space: oriented for a mesh, a merged mesh's part or one
// instance, axis-aligned for a parent group.
function boxCorners(pick: Pick): THREE.Vector3[] {
  const { mesh, target, instanceId, part } = pick;
  let box: THREE.Box3;
  const m = new THREE.Matrix4();
  if (target === mesh) {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box = part ? partBox(mesh, part) : mesh.geometry.boundingBox!;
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

/** What stands in an area, or near a point: instances counted by mesh name, other meshes by name. */
function contents(root: THREE.Object3D, shape: Shape): string {
  const counts = new Map<string, number>();
  const near: { name: string; d: number }[] = [];
  const p = shape.points;
  const area = shape.kind === 'area';
  const c = centerOf(shape);
  const minX = Math.min(...p.map((v) => v.x));
  const maxX = Math.max(...p.map((v) => v.x));
  const minZ = Math.min(...p.map((v) => v.z));
  const maxZ = Math.max(...p.map((v) => v.z));
  const span = Math.max(maxX - minX, maxZ - minZ, 1);
  const RADIUS = 1.5;
  const test = (name: string, x: number, z: number) => {
    if (area) {
      if (x >= minX && x <= maxX && z >= minZ && z <= maxZ && insidePolygon(p, x, z)) counts.set(name, (counts.get(name) ?? 0) + 1);
    } else {
      const d = Math.hypot(x - c.x, z - c.z);
      if (d < RADIUS) near.push({ name, d });
    }
  };
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
  root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const name = nameOf(mesh, mesh);
    const inst = mesh as THREE.InstancedMesh;
    if (inst.isInstancedMesh) {
      const a = inst.instanceMatrix.array;
      for (let i = 0; i < inst.count; i++) {
        v.set(a[i * 16 + 12], a[i * 16 + 13], a[i * 16 + 14]).applyMatrix4(mesh.matrixWorld);
        test(area ? name : `${name} #${i}`, v.x, v.z);
      }
      return;
    }
    box.setFromObject(mesh);
    const size = box.getSize(v);
    if (Math.max(size.x, size.z) > span * 4) return; // the terrain, the plate: around everything
    box.getCenter(v);
    test(name, v.x, v.z);
  });
  if (area) {
    const list = [...counts].sort((a, b) => b[1] - a[1]);
    return list.length ? list.slice(0, 14).map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(', ') + (list.length > 14 ? `, +${list.length - 14} more` : '') : 'nothing (bare ground)';
  }
  near.sort((a, b) => a.d - b.d);
  return near.length ? near.slice(0, 6).map((n) => `${n.name} (${n.d.toFixed(2)})`).join(', ') : `nothing within ${RADIUS}`;
}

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

  // Toolbar while marking.
  const style = document.createElement('style');
  style.textContent = `
.pk-bar{position:fixed;bottom:64px;left:50%;transform:translateX(-50%);z-index:10002;display:none;flex-direction:column-reverse;align-items:center;gap:6px;
  font:13px/1.3 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#2e2822}
.pk-bar.is-on{display:flex}
.pk-tools{display:flex;gap:2px;padding:4px;border-radius:999px;background:rgba(255,255,255,.9);backdrop-filter:blur(14px);
  -webkit-backdrop-filter:blur(14px);box-shadow:0 8px 30px rgba(40,30,20,.25)}
.pk-tool{display:flex;align-items:center;gap:6px;font:inherit;border:0;background:none;cursor:pointer;padding:6px 12px;border-radius:999px;color:#2e2822;white-space:nowrap}
.pk-tool:hover{background:rgba(46,40,34,.07)}
.pk-tool.is-on{background:#2e2822;color:#fff}
.pk-hint{padding:5px 12px;border-radius:999px;background:rgba(30,24,18,.72);color:#fff;font-size:12px;white-space:nowrap;pointer-events:none}
.pk-hint b{font-weight:600}`;
  document.head.appendChild(style);
  const bar = document.createElement('div');
  bar.className = 'pk-bar';
  const toolRow = document.createElement('div');
  toolRow.className = 'pk-tools';
  const hint = document.createElement('div');
  hint.className = 'pk-hint';
  bar.append(toolRow, hint);
  document.body.appendChild(bar);
  const toolButtons = new Map<Tool, HTMLButtonElement>();
  for (const t of TOOLS) {
    const b = document.createElement('button');
    b.className = 'pk-tool';
    b.innerHTML = `${TOOL_UI[t].icon}<span>${TOOL_UI[t].name}</span>`;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      setTool(t);
    });
    toolRow.appendChild(b);
    toolButtons.set(t, b);
  }

  const ray = new THREE.Raycaster();
  ray.camera = camera;
  let picking = false;
  let visible = false;
  let tool: Tool = 'object';
  let drawing: THREE.Vector3[] = [];
  let targets: Target[] = [];
  let hover: Pick | null = null;
  let cursorGround: THREE.Vector3 | null = null;
  let mouse: { x: number; y: number } | null = null;
  let mouseDirty = false;
  let down: { x: number; y: number } | null = null;
  let onDone: ((m: Mark | null) => void) | null = null;
  let raf = 0;
  // Brush: the object being painted (set by the first dab) and the strokes on it. The size is a world
  // radius (perspective: smaller on screen when farther), set from brushPx at the first surface hovered.
  let brushPx = 16;
  let brushWorld: number | null = null;
  let brushHover: { point: THREE.Vector3; normal: THREE.Vector3; distance: number } | null = null;
  let brushPick: Pick | null = null;
  let strokes: BrushSample[][] = [];
  let painting = false;
  let erasing = false;
  const paintCanvas = document.createElement('canvas');
  const pctx = paintCanvas.getContext('2d')!;

  function syncBar(): void {
    for (const [t, b] of toolButtons) b.classList.toggle('is-on', t === tool);
    const extra = tool === 'path' || tool === 'area' || tool === 'brush' ? ' · <b>⌫</b> undo' : '';
    const cam = tool === 'brush' ? '' : ' · drag to move the camera';
    hint.innerHTML = `${TOOL_UI[tool].hint}${extra} · <b>Tab</b> tool${cam} · <b>Esc</b> cancel`;
  }
  function setTool(t: Tool): void {
    tool = t;
    drawing = [];
    brushPick = null;
    strokes = [];
    hover = null;
    mouseDirty = true;
    syncBar();
    kick();
  }

  function rayAt(clientX: number, clientY: number): void {
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    camera.updateMatrixWorld();
    ray.setFromCamera(ndc, camera);
  }
  function pickAt(clientX: number, clientY: number): Pick | null {
    rayAt(clientX, clientY);
    // A solid, shown mesh only: particles, lines and sprites are not what a report points at.
    const hit = ray.intersectObject(root, true).find((h) => (h.object as THREE.Mesh).isMesh && isShown(h.object));
    if (!hit) return null;
    const mesh = hit.object as THREE.Mesh;
    const normal = hit.face ? hit.face.normal.clone().transformDirection(mesh.matrixWorld) : undefined;
    const part = mergedPartAt(mesh, hit.faceIndex) ?? undefined;
    return { mesh, instanceId: hit.instanceId, point: hit.point.clone(), normal, distance: hit.distance, target: mesh, part };
  }
  function groundAt(clientX: number, clientY: number): THREE.Vector3 | null {
    rayAt(clientX, clientY);
    return rayToGround(ray.ray);
  }

  // ---- brush ----
  // The surface under the cursor: any shown mesh for the first dab, then only the painted object.
  function brushHitAt(clientX: number, clientY: number): THREE.Intersection | null {
    rayAt(clientX, clientY);
    const only = brushPick;
    const hits = only ? ray.intersectObject(only.mesh, false) : ray.intersectObject(root, true);
    return (
      hits.find((h) => (h.object as THREE.Mesh).isMesh && isShown(h.object) && (!only || h.instanceId === only.instanceId)) ?? null
    );
  }
  function brushRadiusAt(distance: number): number {
    if (brushWorld === null) {
      const r = canvas.getBoundingClientRect();
      brushWorld = (brushPx * 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / r.height;
    }
    return brushWorld;
  }
  function hitNormal(hit: THREE.Intersection): THREE.Vector3 {
    const mesh = hit.object as THREE.Mesh;
    const p: Pick = { mesh, instanceId: hit.instanceId, point: hit.point, distance: hit.distance, target: mesh };
    return hit.face ? hit.face.normal.clone().transformDirection(objectMatrix(p)) : new THREE.Vector3(0, 1, 0);
  }
  function brushSurfaceAt(clientX: number, clientY: number): typeof brushHover {
    const hit = brushHitAt(clientX, clientY);
    return hit ? { point: hit.point.clone(), normal: hitNormal(hit), distance: hit.distance } : null;
  }
  function paintAt(clientX: number, clientY: number): void {
    const hit = brushHitAt(clientX, clientY);
    if (!hit) return;
    const mesh = hit.object as THREE.Mesh;
    if (!brushPick) {
      if (erasing) return;
      brushPick = { mesh, instanceId: hit.instanceId, point: hit.point.clone(), distance: hit.distance, target: mesh };
    }
    const radius = brushRadiusAt(hit.distance);
    if (erasing) {
      strokes = strokes.map((s) => s.filter((d) => d.point.distanceTo(hit.point) > radius)).filter((s) => s.length);
      if (!strokes.length) brushPick = null;
      return;
    }
    const stroke = strokes[strokes.length - 1];
    const last = stroke?.[stroke.length - 1];
    if (last && last.point.distanceTo(hit.point) < radius * 0.35) return;
    const normal = hitNormal(hit);
    stroke?.push({ point: hit.point.clone(), normal, radius, face: hit.faceIndex ?? -1, uv: hit.uv?.clone() });
  }
  // Brush dabs take the left button from the camera (capture, before OrbitControls); Alt-drag still
  // turns the camera.
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (!picking || tool !== 'brush' || e.button !== 0 || e.altKey) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      painting = true;
      erasing = e.shiftKey;
      if (!erasing) strokes.push([]);
      paintAt(e.clientX, e.clientY);
      kick();
    },
    true
  );
  window.addEventListener('pointerup', () => {
    if (!painting) return;
    painting = false;
    strokes = strokes.filter((s) => s.length);
    if (!strokes.length) brushPick = null;
    kick();
  });
  const brushSamples = () => strokes.flat();

  // ---- drawing ----
  let view = { x0: 0, y0: 0, w: 1, h: 1, px: 1 };
  const toScreen = (v: THREE.Vector3) => {
    const p = v.clone().project(camera);
    return { x: view.x0 + ((p.x + 1) / 2) * view.w, y: view.y0 + ((1 - p.y) / 2) * view.h, ok: p.z > -1 && p.z < 1 };
  };

  function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number): void {
    const { px, x0, y0, w } = view;
    ctx.font = `600 ${12 * px}px ui-sans-serif,system-ui,-apple-system,sans-serif`;
    const tw = ctx.measureText(text).width;
    const lx = Math.max(x0 + 4 * px, Math.min(x - tw / 2 - 8 * px, x0 + w - tw - 20 * px));
    const ly = Math.max(y0 + 4 * px, y);
    ctx.fillStyle = 'rgba(30,24,18,.82)';
    ctx.beginPath();
    ctx.roundRect(lx, ly, tw + 16 * px, 22 * px, 11 * px);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(text, lx + 8 * px, ly + 15.5 * px);
  }

  function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
    ctx.fillStyle = color;
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.lineWidth = 2 * view.px;
    ctx.beginPath();
    ctx.arc(x, y, r * view.px, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  function drawObject(ctx: CanvasRenderingContext2D, pick: Pick, text: string, color: string, dashed: boolean): void {
    const { px } = view;
    const pts = boxCorners(pick).map(toScreen);
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.setLineDash(dashed ? [6 * px, 4 * px] : []);
    // The box only when the shape outline is unavailable.
    if (!outline) {
      for (const [style, width] of [
        ['rgba(0,0,0,.45)', 3.5],
        [color, 1.75],
      ] as const) {
        ctx.strokeStyle = style;
        ctx.lineWidth = width * px;
        ctx.beginPath();
        for (const [a, b] of EDGES) {
          if (!pts[a].ok || !pts[b].ok) continue;
          ctx.moveTo(pts[a].x, pts[a].y);
          ctx.lineTo(pts[b].x, pts[b].y);
        }
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    const pin = toScreen(pick.point);
    if (pin.ok) {
      dot(ctx, pin.x, pin.y, 5, color);
      const top = Math.min(...pts.filter((p) => p.ok).map((p) => p.y), pin.y);
      label(ctx, text, pin.x, top - 30 * px);
    }
    ctx.restore();
  }

  // A shape draped on the ground; `open` is a preview point (the cursor) while drawing.
  function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, text: string | null, color: string, preview: THREE.Vector3 | null): void {
    const { px } = view;
    const pts = preview ? [...shape.points, preview] : shape.points;
    if (!pts.length) return;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (shape.kind === 'point') {
      const s = toScreen(pts[0]);
      if (s.ok) {
        // A pin: stem and head.
        ctx.strokeStyle = 'rgba(0,0,0,.55)';
        ctx.lineWidth = 4 * px;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x, s.y - 22 * px);
        ctx.stroke();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2 * px;
        ctx.stroke();
        dot(ctx, s.x, s.y - 24 * px, 6, color);
        dot(ctx, s.x, s.y, 2.5, '#fff');
        if (text) label(ctx, text, s.x, s.y - 58 * px);
      }
      ctx.restore();
      return;
    }
    const closed = shape.kind === 'area' && pts.length > 2;
    const line = drape(pts, closed).map(toScreen);
    const trace = () => {
      ctx.beginPath();
      let pen = false;
      for (const p of line) {
        if (!p.ok) {
          pen = false;
          continue;
        }
        if (pen) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
        pen = true;
      }
    };
    if (closed) {
      trace();
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,159,67,.2)';
      ctx.fill();
    }
    trace();
    if (closed) ctx.closePath();
    ctx.strokeStyle = 'rgba(0,0,0,.45)';
    ctx.lineWidth = 4.5 * px;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.25 * px;
    if (preview) ctx.setLineDash([7 * px, 5 * px]);
    ctx.stroke();
    ctx.setLineDash([]);
    shape.points.forEach((v, i) => {
      const s = toScreen(v);
      // The first corner of an unfinished area grows when a click there would close it.
      if (s.ok) dot(ctx, s.x, s.y, preview && shape.kind === 'area' && i === 0 && shape.points.length > 2 ? 6 : 3.5, i === 0 ? color : '#fff');
    });
    if (text) {
      const c = toScreen(centerOf(shape));
      const top = Math.min(...line.filter((p) => p.ok).map((p) => p.y));
      if (c.ok) label(ctx, text, c.x, shape.kind === 'area' ? c.y - 11 * px : top - 30 * px);
    }
    ctx.restore();
  }

  // Painted dabs, stuck to the surface: each dab a disc of its world radius lying on the surface
  // (an ellipse in perspective), only where the surface faces the camera. Drawn solid on a side
  // canvas, then laid over at partial alpha, so overlapping dabs don't darken.
  function drawBrush(ctx: CanvasRenderingContext2D, samples: BrushSample[], text: string | null, alpha: number): void {
    if (!samples.length) return;
    const { px } = view;
    // With the WebGL layer the paint is drawn on the object itself (outline.ts); here only the label.
    if (outline) {
      if (!text) return;
      const camPos = camera.getWorldPosition(new THREE.Vector3());
      const toCam = new THREE.Vector3();
      const shown = samples.filter((d) => toCam.subVectors(camPos, d.point).dot(d.normal) > 0);
      const ys = shown.flatMap((d) => {
        const s = toScreen(d.point.clone().add(new THREE.Vector3(0, d.radius, 0)));
        return s.ok ? [s.y] : [];
      });
      const c = toScreen(centroid(samples.map((s) => s.point)));
      if (c.ok && ys.length) label(ctx, text, c.x, Math.min(...ys) - 30 * px);
      return;
    }
    if (paintCanvas.width !== overlay.width || paintCanvas.height !== overlay.height) {
      paintCanvas.width = overlay.width;
      paintCanvas.height = overlay.height;
    }
    pctx.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
    const camPos = camera.getWorldPosition(new THREE.Vector3());
    const toCam = new THREE.Vector3();
    const shown = samples.filter((d) => toCam.subVectors(camPos, d.point).dot(d.normal) > 0);
    const rims = shown.map((d) => surfaceDisc(d.point, d.normal, d.radius * 1.12, 18));
    const discs = shown.map((d) => surfaceDisc(d.point, d.normal, d.radius, 18));
    for (const [color, polys] of [
      ['rgba(40,20,0,1)', rims],
      [PAINT, discs],
    ] as const) {
      pctx.fillStyle = color;
      pctx.beginPath();
      for (const poly of polys) tracePoly(pctx, poly);
      pctx.fill();
    }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(paintCanvas, 0, 0);
    ctx.restore();
    const ys = discs.flat().map((p) => p.y);
    if (text && ys.length) {
      const c = toScreen(centroid(samples.map((s) => s.point)));
      if (c.ok) label(ctx, text, c.x, Math.min(...ys) - 30 * px);
    }
  }

  // A disc of world radius r on the plane through `center` with `normal`, projected to the screen.
  function surfaceDisc(center: THREE.Vector3, normal: THREE.Vector3, r: number, segments: number): { x: number; y: number }[] {
    const u = new THREE.Vector3().crossVectors(normal, Math.abs(normal.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize();
    const v = new THREE.Vector3().crossVectors(normal, u);
    const out: { x: number; y: number }[] = [];
    const p = new THREE.Vector3();
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      p.copy(center).addScaledVector(u, Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r);
      const s = toScreen(p);
      if (!s.ok) return [];
      out.push(s);
    }
    return out;
  }
  function tracePoly(c: CanvasRenderingContext2D, poly: { x: number; y: number }[]): void {
    if (!poly.length) return;
    c.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < poly.length; i++) c.lineTo(poly[i].x, poly[i].y);
    c.closePath();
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
      if (tool === 'object') hover = pickAt(mouse.x, mouse.y);
      else if (tool === 'brush') brushHover = brushSurfaceAt(mouse.x, mouse.y);
      else cursorGround = groundAt(mouse.x, mouse.y);
      mouseDirty = false;
    }
    const r = canvas.getBoundingClientRect();
    view = { x0: r.left * dpr, y0: r.top * dpr, w: r.width * dpr, h: r.height * dpr, px: dpr };
    if (outline) {
      const objects = targets.flatMap((t) => (t.mark.kind === 'object' ? [t.mark.pick] : []));
      outline.set('select', visible ? objects : null);
      // While painting, the painted object is outlined as the hover, so its edges show.
      outline.set('hover', picking && tool === 'object' ? hover : picking && tool === 'brush' ? brushPick : null);
      const paint: PaintSource[] = [];
      if (visible)
        for (const t of targets)
          if (t.mark.kind === 'brush') paint.push({ mesh: t.mark.pick.mesh, instanceId: t.mark.pick.instanceId, dabs: t.mark.samples, alpha: 0.45 });
      if (picking && tool === 'brush' && brushPick) paint.push({ mesh: brushPick.mesh, instanceId: brushPick.instanceId, dabs: brushSamples(), alpha: 0.55 });
      outline.setPaint(paint);
      const s = outline.canvas.style;
      Object.assign(s, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      const drawn = outline.render(Math.round(r.width * dpr), Math.round(r.height * dpr), performance.now() / 1000);
      s.display = drawn ? 'block' : 'none';
    }
    if (visible)
      for (const t of targets) {
        if (t.mark.kind === 'object') drawObject(octx, t.mark.pick, `@${t.tag}`, SELECT, false);
        else if (t.mark.kind === 'brush') drawBrush(octx, t.mark.samples, `@${t.tag}`, 0.5);
        else drawShape(octx, t.mark, `@${t.tag}`, SELECT, null);
      }
    if (picking) {
      if (tool === 'object' && hover) drawObject(octx, hover, labelOf(hover), HOVER, true);
      if (tool === 'brush') {
        drawBrush(octx, brushSamples(), brushPick ? labelOf(brushPick) : null, 0.55);
        if (mouse) {
          // The brush ring lies on the surface under the cursor (perspective, tilted with it); a
          // dashed screen circle where there is no surface. Red while erasing.
          octx.save();
          const ring = brushHover ? surfaceDisc(brushHover.point, brushHover.normal, brushRadiusAt(brushHover.distance), 40) : [];
          const traceRing = () => {
            octx.beginPath();
            if (ring.length) tracePoly(octx, ring);
            else {
              octx.setLineDash([5 * dpr, 4 * dpr]);
              octx.arc(mouse!.x * dpr, mouse!.y * dpr, brushPx * dpr, 0, Math.PI * 2);
            }
          };
          traceRing();
          octx.lineWidth = 3 * dpr;
          octx.strokeStyle = 'rgba(0,0,0,.5)';
          octx.stroke();
          octx.lineWidth = 1.5 * dpr;
          octx.strokeStyle = erasing ? '#ff6b5a' : '#fff';
          octx.stroke();
          if (brushHover) {
            // Centre dot and a short normal tick: which way the surface faces.
            const c = toScreen(brushHover.point);
            const t = toScreen(brushHover.point.clone().addScaledVector(brushHover.normal, brushRadiusAt(brushHover.distance) * 0.6));
            if (c.ok && t.ok) {
              octx.setLineDash([]);
              octx.beginPath();
              octx.moveTo(c.x, c.y);
              octx.lineTo(t.x, t.y);
              octx.stroke();
              dot(octx, c.x, c.y, 2, erasing ? '#ff6b5a' : '#fff');
            }
          }
          octx.restore();
        }
      } else if (tool !== 'object') {
        if (drawing.length) drawShape(octx, { kind: tool, points: drawing }, null, HOVER, cursorGround);
        else if (cursorGround) drawShape(octx, { kind: 'point', points: [cursorGround] }, null, HOVER, null);
      }
    }
    canvas.style.cursor = picking ? (tool === 'brush' ? 'none' : 'crosshair') : '';
    if (picking || (visible && targets.length)) raf = requestAnimationFrame(frame);
  }
  const kick = () => {
    if (!raf) raf = requestAnimationFrame(frame);
  };

  // ---- input ----
  window.addEventListener('pointermove', (e) => {
    if (!picking) return;
    mouse = { x: e.clientX, y: e.clientY };
    mouseDirty = true;
    if (tool === 'brush') {
      if (!painting) erasing = e.shiftKey;
      else paintAt(e.clientX, e.clientY);
      kick();
    }
  });
  canvas.addEventListener('pointerdown', (e) => {
    if (picking) down = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!picking || !down || tool === 'brush') return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > CLICK_SLOP_PX) return; // a drag moved the camera
    if (tool === 'object') {
      const pick = pickAt(e.clientX, e.clientY);
      if (pick) finish({ kind: 'object', pick });
      return;
    }
    const g = groundAt(e.clientX, e.clientY);
    if (!g) return;
    if (tool === 'point') return finish({ kind: 'point', points: [g] });
    const dpr = window.devicePixelRatio || 1;
    const screenDist = (v: THREE.Vector3) => {
      const s = toScreen(v);
      return Math.hypot(s.x / dpr - e.clientX, s.y / dpr - e.clientY);
    };
    if (tool === 'area' && drawing.length > 2 && screenDist(drawing[0]) < CLOSE_PX) return finishShape();
    if (drawing.length && screenDist(drawing[drawing.length - 1]) < 4) return; // the second click of a double-click
    drawing.push(g);
    kick();
  });
  canvas.addEventListener('dblclick', () => {
    if (picking && (tool === 'path' || tool === 'area')) finishShape();
  });
  // While marking, keys belong to the tools, not the game (WASD, M, T, digits). Esc passes on to the
  // panel (cancel) unless it only clears an unfinished shape.
  window.addEventListener(
    'keydown',
    (e) => {
      if (!picking) return;
      if (e.key === 'Escape') {
        if (drawing.length || strokes.length) {
          drawing = [];
          strokes = [];
          brushPick = null;
          e.stopImmediatePropagation();
          kick();
        }
        return;
      }
      e.stopImmediatePropagation();
      if (e.key === 'Shift' && tool === 'brush' && !painting) {
        erasing = true;
        kick();
      } else if (e.key === '[' || e.key === ']') {
        const k = e.key === ']' ? 1.25 : 0.8;
        brushPx = Math.min(BRUSH_MAX_PX, Math.max(BRUSH_MIN_PX, Math.round(brushPx * k)));
        if (brushWorld !== null) brushWorld *= k;
        mouseDirty = true;
        kick();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const i = TOOLS.indexOf(tool);
        setTool(TOOLS[(i + (e.shiftKey ? TOOLS.length - 1 : 1)) % TOOLS.length]);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        finishShape();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        if (tool === 'brush') {
          strokes.pop();
          if (!strokes.length) brushPick = null;
        } else drawing.pop();
        kick();
      }
    },
    true
  );
  window.addEventListener(
    'keyup',
    (e) => {
      if (!picking) return;
      e.stopImmediatePropagation();
      if (e.key === 'Shift' && !painting) {
        erasing = false;
        kick();
      }
    },
    true
  );

  function finishShape(): void {
    if (tool === 'path' && drawing.length >= 2) finish({ kind: 'path', points: drawing });
    else if (tool === 'area' && drawing.length >= 3) finish({ kind: 'area', points: drawing });
    else if (tool === 'brush' && brushPick && brushSamples().length) finish({ kind: 'brush', pick: brushPick, samples: brushSamples() });
  }

  function finish(mark: Mark | null): void {
    picking = false;
    delete canvas.dataset.picking;
    painting = false;
    hover = null;
    cursorGround = null;
    drawing = [];
    strokes = [];
    brushPick = null;
    bar.classList.remove('is-on');
    const cb = onDone;
    onDone = null;
    kick();
    cb?.(mark);
  }

  function labelOf(p: Pick): string {
    // A part of a merged mesh: "castle › brazierLog" (the merge root, then the part).
    if (p.target === p.mesh && p.part?.name) return `${nameOf(p.mesh.parent ?? p.mesh, p.mesh)} › ${p.part.name}`;
    const name = nameOf(p.target, p.mesh);
    return p.target === p.mesh && p.instanceId !== undefined ? `${name} #${p.instanceId}` : name;
  }

  function describeObject(s: Pick, tag: string): string {
    const chain: string[] = [];
    for (let p: THREE.Object3D | null = s.mesh; p && p !== root; p = p.parent) chain.unshift(p.name || p.type);
    const box = new THREE.Box3().setFromPoints(boxCorners(s));
    const mats = (Array.isArray(s.mesh.material) ? s.mesh.material : [s.mesh.material]).map((m) => m.name || m.type);
    const geo = s.mesh.geometry;
    const tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
    const lines = [
      `target @${tag} (picked by hand): ${labelOf(s)}`,
      `  path: ${chain.join(' > ')}`,
      `  picked point: ${fmt(s.point)}${s.normal ? `  (surface normal ${fmt(s.normal, 2)})` : ''}`,
      `  distance from camera: ${s.distance.toFixed(2)}`,
      `  box center: ${fmt(box.getCenter(new THREE.Vector3()))}  size: ${fmt(box.getSize(new THREE.Vector3()))}`,
      `  mesh: ${s.mesh.name || '(unnamed)'} (${s.mesh.type}), ${tris} triangles, material: ${mats.join(', ')}`,
    ];
    if (s.part && s.target === s.mesh) {
      const parts = s.mesh.userData.parts as MergedPart[];
      const same = parts.filter((p) => p.name === s.part!.name);
      lines.push(
        `  part: ${s.part.name || '(unnamed)'}${same.length > 1 ? ` (${same.indexOf(s.part) + 1} of ${same.length} so named)` : ''}, triangles ${s.part.start / 3}..${(s.part.start + s.part.count) / 3 - 1} of the merged mesh (${parts.length} parts)`
      );
    }
    // The atlas ids of its look: an edit to one swaps into the running game (docs/game-bridge.md).
    const looks = [...new Set((Array.isArray(s.mesh.material) ? s.mesh.material : [s.mesh.material]).map(lookIdsOf).filter(Boolean))];
    lines.push(`  look: ${looks.length ? looks.join('; ') : 'not an atlas entry (its look is in the scene code)'}`);
    if (s.instanceId !== undefined) lines.push(`  instance: #${s.instanceId} of ${(s.mesh as THREE.InstancedMesh).count}`);
    if (s.target !== s.mesh) lines.push(`  widened to parent: ${s.target.name}`);
    return lines.join('\n');
  }

  function describeShape(s: Shape, tag: string): string {
    const p = s.points;
    const c = centerOf(s);
    const ys = p.map((v) => v.y);
    const xz = p.map((v) => `(${v.x.toFixed(2)}, ${v.z.toFixed(2)} → y ${v.y.toFixed(2)})`).join(' ');
    if (s.kind === 'point') {
      return [`target @${tag} (a spot marked on the ground): ${fmt(p[0])}`, `  near: ${contents(root, s)}`].join('\n');
    }
    const lines = [
      s.kind === 'area'
        ? `target @${tag} (an area drawn on the ground): ${p.length} corners, closed`
        : `target @${tag} (a path drawn on the ground): ${p.length} points, open, in the order drawn`,
      `  points (x, z → ground y): ${xz}`,
      s.kind === 'area'
        ? `  size: ${polygonArea(p).toFixed(2)} sq units, perimeter ${pathLength(p, true).toFixed(2)}, center ${fmt(c)}`
        : `  length: ${pathLength(p).toFixed(2)} units, from ${fmt2(p[0])} to ${fmt2(p[p.length - 1])}`,
      `  bounds: x ${Math.min(...p.map((v) => v.x)).toFixed(2)}..${Math.max(...p.map((v) => v.x)).toFixed(2)}, z ${Math.min(...p.map((v) => v.z)).toFixed(2)}..${Math.max(...p.map((v) => v.z)).toFixed(2)}, ground y ${Math.min(...ys).toFixed(2)}..${Math.max(...ys).toFixed(2)}`,
    ];
    if (s.kind === 'area') lines.push(`  inside: ${contents(root, s)}`);
    return lines.join('\n');
  }

  // The painted patch: where it is in the world and on the object, which way it faces, its triangles and UVs.
  // Triangles: every one whose centre lies under a dab (within its radius) and faces the same way.
  const statsCache = new WeakMap<BrushSample[], ReturnType<typeof computeBrushStats>>();
  function brushStats(pick: Pick, samples: BrushSample[]) {
    let st = statsCache.get(samples);
    if (!st) statsCache.set(samples, (st = computeBrushStats(pick, samples)));
    return st;
  }
  function computeBrushStats(pick: Pick, samples: BrushSample[]) {
    const world = samples.map((s) => s.point);
    const toLocal = objectMatrix(pick).invert();
    const local = world.map((p) => p.clone().applyMatrix4(toLocal));
    const normal = samples.reduce((n, s) => n.add(s.normal), new THREE.Vector3()).normalize();
    const geo = pick.mesh.geometry;
    const pos = geo.attributes.position;
    const m = objectMatrix(pick);
    const maxR = Math.max(...samples.map((s) => s.radius));
    const reach = new THREE.Box3().setFromPoints(world).expandByScalar(maxR);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const n = new THREE.Vector3();
    const faces: number[] = [];
    let area = 0;
    const triCount = (geo.index ? geo.index.count : pos.count) / 3;
    for (let f = 0; f < triCount; f++) {
      const i0 = geo.index ? geo.index.getX(f * 3) : f * 3;
      const i1 = geo.index ? geo.index.getX(f * 3 + 1) : f * 3 + 1;
      const i2 = geo.index ? geo.index.getX(f * 3 + 2) : f * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(m);
      b.fromBufferAttribute(pos, i1).applyMatrix4(m);
      c.fromBufferAttribute(pos, i2).applyMatrix4(m);
      mid.copy(a).add(b).add(c).divideScalar(3);
      if (!reach.containsPoint(mid)) continue;
      n.subVectors(b, a).cross(c.clone().sub(a));
      const triArea = n.length() / 2;
      n.normalize();
      if (!samples.some((s) => s.point.distanceTo(mid) <= s.radius && n.dot(s.normal) > 0.2)) continue;
      faces.push(f);
      area += triArea;
    }
    const uvs = samples.flatMap((s) => (s.uv ? [s.uv] : []));
    return {
      center: centroid(world),
      localCenter: centroid(local),
      worldBox: new THREE.Box3().setFromPoints(world),
      localBox: new THREE.Box3().setFromPoints(local),
      normal,
      faces,
      area,
      radius: samples.reduce((s, d) => s + d.radius, 0) / samples.length,
      uvBox: uvs.length ? new THREE.Box2().setFromPoints(uvs) : null,
    };
  }

  function describeBrush(pick: Pick, samples: BrushSample[], tag: string): string {
    const st = brushStats(pick, samples);
    const box = (bx: THREE.Box3) => `x ${bx.min.x.toFixed(3)}..${bx.max.x.toFixed(3)}, y ${bx.min.y.toFixed(3)}..${bx.max.y.toFixed(3)}, z ${bx.min.z.toFixed(3)}..${bx.max.z.toFixed(3)}`;
    const every = Math.max(1, Math.ceil(samples.length / 24));
    const faces = st.faces.length > 40 ? `${st.faces.slice(0, 40).join(', ')}, … (+${st.faces.length - 40})` : st.faces.join(', ');
    const lines = [
      `target @${tag} (a patch painted by hand on one object): ${labelOf(pick)}`,
      `  painted: ${samples.length} dabs, brush radius ~${st.radius.toFixed(3)} units, ${st.faces.length} triangles covered (${st.area.toFixed(3)} sq units)`,
      `  center: ${fmt(st.center)} (world); ${fmt(st.localCenter)} (object space${pick.instanceId !== undefined ? ', this instance' : ''})`,
      `  bounds in object space: ${box(st.localBox)}`,
      `  bounds in world: ${box(st.worldBox)}`,
      `  facing: ${facing(st.normal)} (mean normal ${fmt(st.normal, 2)})`,
      st.uvBox ? `  uv: u ${st.uvBox.min.x.toFixed(3)}..${st.uvBox.max.x.toFixed(3)}, v ${st.uvBox.min.y.toFixed(3)}..${st.uvBox.max.y.toFixed(3)}` : '  uv: none (no uv attribute)',
      `  triangle indices: ${faces}`,
      `  dabs (world, every ${every}): ${samples.filter((_, i) => i % every === 0).map((s) => `(${fmt2(s.point)})`).join(' ')}`,
      '  the object:',
      ...describeObject(pick, tag).split('\n').slice(1).map((l) => `  ${l}`),
    ];
    return lines.join('\n');
  }

  syncBar();
  return {
    isPicking: () => picking,
    start(cb) {
      if (document.pointerLockElement) document.exitPointerLock();
      picking = true;
      // The walker (firstPerson.ts) leaves the scene's clicks to the picker while this is set.
      canvas.dataset.picking = '1';
      onDone = cb;
      mouseDirty = true;
      drawing = [];
      strokes = [];
      brushPick = null;
      syncBar();
      bar.classList.add('is-on');
      kick();
    },
    cancel: () => finish(null),
    setTargets(list) {
      targets = [...list];
      kick();
    },
    canWiden: (m) => m.kind === 'object' && !!namedAncestor(m.pick.target, root),
    widen(m) {
      if (m.kind !== 'object') return m;
      const parent = namedAncestor(m.pick.target, root);
      return parent ? { kind: 'object', pick: { ...m.pick, target: parent, part: undefined } } : m;
    },
    setVisible(on) {
      visible = on;
      kick();
    },
    label: (m) => (m.kind === 'object' || m.kind === 'brush' ? labelOf(m.pick) : m.kind),
    summary(m, tag) {
      if (m.kind === 'object') return `@${tag} at ${fmt2(m.pick.point)}`;
      if (m.kind === 'brush') {
        const st = brushStats(m.pick, m.samples);
        return `@${tag} = patch painted on ${labelOf(m.pick)} around ${fmt2(st.center)}, ${st.area.toFixed(2)} sq units, facing ${facing(st.normal)}`;
      }
      if (m.kind === 'point') return `@${tag} = spot at ${fmt2(m.points[0])}`;
      const c = centerOf(m);
      return m.kind === 'area'
        ? `@${tag} = area of ${polygonArea(m.points).toFixed(1)} sq units around ${fmt2(c)}, ${m.points.length} corners`
        : `@${tag} = path ${pathLength(m.points).toFixed(1)} units long from ${fmt2(m.points[0])} to ${fmt2(m.points[m.points.length - 1])}`;
    },
    describe: (m, tag) =>
      m.kind === 'object' ? describeObject(m.pick, tag) : m.kind === 'brush' ? describeBrush(m.pick, m.samples, tag) : describeShape(m, tag),
    center: (m) => (m.kind === 'object' ? m.pick.point.clone() : m.kind === 'brush' ? centroid(m.samples.map((s) => s.point)) : centerOf(m)),
    paintedFaces: (m) => (m.kind === 'brush' ? [...brushStats(m.pick, m.samples).faces] : []),
  };
}
