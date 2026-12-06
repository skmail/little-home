// Pure geometry, naming, bounding-box, and SVG toolbar helpers for the dev object picker.
import * as THREE from 'three';
import type { MergedPart } from '../scene/mergeParts';
import { centerOf, insidePolygon, type Shape } from './shapes';
import type { Pick, Tool } from './objectPicker';

export const CLICK_SLOP_PX = 5;
export const CLOSE_PX = 12;
export const HOVER = '#ffd27a';
export const SELECT = '#ff9f43';
export const TOOLS: Tool[] = ['object', 'point', 'path', 'area', 'brush'];
// Line icons in currentColor, so they follow the button ink (dark idle, white when on).
export const svg = (body: string) =>
  `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const TOOL_UI: Record<Tool, { icon: string; name: string; hint: string }> = {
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
export const BRUSH_MIN_PX = 4;
export const BRUSH_MAX_PX = 80;
export const PAINT = '#ff9f43';

// World matrix of a pick's mesh, or of its one instance.
export function objectMatrix(p: Pick): THREE.Matrix4 {
  const m = p.mesh.matrixWorld.clone();
  const inst = p.mesh as THREE.InstancedMesh;
  if (p.instanceId !== undefined && inst.isInstancedMesh) {
    const im = new THREE.Matrix4();
    inst.getMatrixAt(p.instanceId, im);
    m.multiply(im);
  }
  return m;
}

export function facing(n: THREE.Vector3): string {
  const a = [
    [Math.abs(n.x), n.x > 0 ? '+x' : '-x'],
    [Math.abs(n.y), n.y > 0 ? 'up (+y)' : 'down (-y)'],
    [Math.abs(n.z), n.z > 0 ? '+z' : '-z'],
  ] as const;
  return [...a].sort((p, q) => q[0] - p[0])[0][1];
}

export function centroid(points: THREE.Vector3[]): THREE.Vector3 {
  return points.reduce((s, v) => s.add(v), new THREE.Vector3()).divideScalar(Math.max(1, points.length));
}

export const fmt = (v: THREE.Vector3, d = 3) => `${v.x.toFixed(d)}, ${v.y.toFixed(d)}, ${v.z.toFixed(d)}`;
export const fmt2 = (v: THREE.Vector3) => fmt(v, 2);

export function isShown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

export function namedAncestor(o: THREE.Object3D, root: THREE.Object3D): THREE.Object3D | null {
  for (let p = o.parent; p && p !== root; p = p.parent) if (p.name) return p;
  return null;
}

export function displayName(o: THREE.Object3D): string {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.name) return p === o ? p.name : `${p.name} › ${o.type}`;
  return o.type;
}

// An unnamed mesh (the terrain, loose parts): its look id or material name says more than "Mesh".
export function nameOf(o: THREE.Object3D, mesh: THREE.Mesh): string {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.name) return displayName(o);
  const m = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  return (m?.userData.lookUse as string) || (m?.userData.foliageKind as string) || m?.name || 'object';
}

// The part's own box in mesh space: the vertices its index range uses.
export const partBoxes = new WeakMap<MergedPart, THREE.Box3>();
export function partBox(mesh: THREE.Mesh, part: MergedPart): THREE.Box3 {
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
export function boxCorners(pick: Pick): THREE.Vector3[] {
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

export const EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

/** What stands in an area, or near a point: instances counted by mesh name, other meshes by name. */
export function contents(root: THREE.Object3D, shape: Shape): string {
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

