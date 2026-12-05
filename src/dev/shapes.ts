import * as THREE from 'three';
import { getTerrainHeight } from '../scene/terrain';

// Ground shapes for the bridge, dev only: points, paths and areas marked on the terrain (in the
// picker) and used by variants (ctx.pointsIn, ctx.inside). Work in x/z; y is the terrain height.

export type ShapeKind = 'point' | 'path' | 'area';

export interface Shape {
  kind: ShapeKind;
  /** On the ground, in the order clicked. An area is closed (last point joins the first). */
  points: THREE.Vector3[];
}

export const groundY = (x: number, z: number) => getTerrainHeight(x, z);
export const onGround = (x: number, z: number, lift = 0) => new THREE.Vector3(x, getTerrainHeight(x, z) + lift, z);

/** Where a ray meets the terrain (under plants, roofs and water), or null. */
export function rayToGround(ray: THREE.Ray, maxDist = 150): THREE.Vector3 | null {
  const o = ray.origin;
  const d = ray.direction;
  const above = (t: number) => o.y + d.y * t - getTerrainHeight(o.x + d.x * t, o.z + d.z * t);
  if (above(0) <= 0) return null;
  let prev = 0;
  for (let t = 0.05; t < maxDist; t += Math.max(0.04, t * 0.012)) {
    if (above(t) <= 0) {
      let lo = prev;
      let hi = t;
      for (let i = 0; i < 18; i++) {
        const mid = (lo + hi) / 2;
        if (above(mid) > 0) lo = mid;
        else hi = mid;
      }
      const x = o.x + d.x * hi;
      const z = o.z + d.z * hi;
      return new THREE.Vector3(x, getTerrainHeight(x, z), z);
    }
    prev = t;
  }
  return null;
}

export function insidePolygon(points: THREE.Vector3[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

export function polygonArea(points: THREE.Vector3[]): number {
  let s = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) s += (points[j].x + points[i].x) * (points[j].z - points[i].z);
  return Math.abs(s) / 2;
}

export function pathLength(points: THREE.Vector3[], closed = false): number {
  let s = 0;
  for (let i = 1; i < points.length; i++) s += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  if (closed && points.length > 2) s += Math.hypot(points[0].x - points.at(-1)!.x, points[0].z - points.at(-1)!.z);
  return s;
}

/** Area centroid (x/z) on the ground; the mean point for a path. */
export function centerOf(shape: Shape): THREE.Vector3 {
  const p = shape.points;
  if (shape.kind === 'area' && p.length > 2) {
    let a = 0;
    let cx = 0;
    let cz = 0;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const f = p[j].x * p[i].z - p[i].x * p[j].z;
      a += f;
      cx += (p[j].x + p[i].x) * f;
      cz += (p[j].z + p[i].z) * f;
    }
    if (Math.abs(a) > 1e-9) return onGround(cx / (3 * a), cz / (3 * a));
  }
  const m = p.reduce((s, v) => s.add(v), new THREE.Vector3()).divideScalar(Math.max(1, p.length));
  return onGround(m.x, m.z);
}

/** Points along the ground for drawing: each edge sampled every `step`. */
export function drape(points: THREE.Vector3[], closed: boolean, step = 0.2, lift = 0.02): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const n = points.length;
  const edges = closed ? n : n - 1;
  for (let i = 0; i < edges; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const k = Math.max(1, Math.ceil(len / step));
    for (let s = 0; s < k; s++) {
      const t = s / k;
      out.push(onGround(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, lift));
    }
  }
  if (n) out.push(closed ? onGround(points[0].x, points[0].z, lift) : onGround(points[n - 1].x, points[n - 1].z, lift));
  return out;
}

/** Up to `count` ground points: random inside an area (at least `spacing` apart), even along a path. */
export function samplePoints(shape: Shape, count: number, spacing = 0, seed = 1): THREE.Vector3[] {
  const p = shape.points;
  if (shape.kind === 'point' || p.length < 2) return p.slice(0, 1).map((v) => onGround(v.x, v.z));
  if (shape.kind === 'path') {
    const total = pathLength(p);
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < count; i++) {
      let d = count === 1 ? total / 2 : (total * i) / (count - 1);
      for (let s = 1; s < p.length; s++) {
        const len = Math.hypot(p[s].x - p[s - 1].x, p[s].z - p[s - 1].z);
        if (d <= len || s === p.length - 1) {
          const t = len > 0 ? Math.min(1, d / len) : 0;
          out.push(onGround(p[s - 1].x + (p[s].x - p[s - 1].x) * t, p[s - 1].z + (p[s].z - p[s - 1].z) * t));
          break;
        }
        d -= len;
      }
    }
    return out;
  }
  // Area: rejection sampling in its bounds, seeded so a variant places the same points each time.
  let s = seed >>> 0 || 1;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const minX = Math.min(...p.map((v) => v.x));
  const maxX = Math.max(...p.map((v) => v.x));
  const minZ = Math.min(...p.map((v) => v.z));
  const maxZ = Math.max(...p.map((v) => v.z));
  const out: THREE.Vector3[] = [];
  for (let tries = 0; out.length < count && tries < count * 60; tries++) {
    const x = minX + rand() * (maxX - minX);
    const z = minZ + rand() * (maxZ - minZ);
    if (!insidePolygon(p, x, z)) continue;
    if (spacing > 0 && out.some((o) => Math.hypot(o.x - x, o.z - z) < spacing)) continue;
    out.push(onGround(x, z));
  }
  return out;
}
