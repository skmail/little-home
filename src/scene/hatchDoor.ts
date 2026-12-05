// Opening hatch doors on the rocket tower (docs/rocket-doors.md): the hole in the hull behind a
// door and the leaf's swing. Geometry the tower closure does not need: rocketTower.ts places the
// parts, rocketRoom.ts builds the room behind.
import * as THREE from 'three';

/** A door's opening in the hull, in the hull's own (lx = arc length, ly = height) frame at (y, theta). */
export interface HullOpening {
  y: number;
  theta: number;
  w: number;
  h: number;
  /** Corner radius of the rounded-rectangle opening. */
  cr: number;
}

/** Signed distance from (x, y) to a rounded rectangle centred on the origin (negative inside). */
export function roundedRectSdf(x: number, y: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(x) - hw + r;
  const qy = Math.abs(y) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

const wrapPi = (a: number) => a - Math.round(a / (Math.PI * 2)) * Math.PI * 2;

/**
 * The hull lathe with every opening cut out. Cells of the lathe near an opening are split into a
 * fine grid on their own flat faces (bilinear, so the surface does not move) and the grid cells that
 * touch the opening are dropped; the ragged edge left is at most one fine cell outside the opening,
 * under the door frame outside and the reveal inside. Cells next to a split cell get a fan through
 * the split points, so no edge has a T-junction (they sparkle).
 */
export function cutLatheOpenings(
  lathe: THREE.BufferGeometry,
  segments: number,
  openings: readonly HullOpening[],
  radiusAt: (y: number) => number
): THREE.BufferGeometry {
  const pos = lathe.attributes.position as THREE.BufferAttribute;
  const nrm = lathe.attributes.normal as THREE.BufferAttribute;
  const uvA = lathe.attributes.uv as THREE.BufferAttribute;
  const P = pos.count / (segments + 1);
  const vid = (i: number, j: number) => i * P + j;
  const cid = (i: number, j: number) => ((i + segments) % segments) * (P - 1) + j;

  const local = (x: number, y: number, z: number, o: HullOpening): [number, number] => [
    wrapPi(Math.atan2(x, z) - o.theta) * Math.max(0.18, radiusAt(y)),
    y - o.y,
  ];

  // The cells an opening reaches into (with a margin): they are split.
  const MARGIN = 0.05;
  const split = new Set<number>();
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < P - 1; j++) {
      for (const o of openings) {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const [a, b] of [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]]) {
          const v = vid(a, b);
          const [lx, ly] = local(pos.getX(v), pos.getY(v), pos.getZ(v), o);
          x0 = Math.min(x0, lx); x1 = Math.max(x1, lx); y0 = Math.min(y0, ly); y1 = Math.max(y1, ly);
        }
        const hw = o.w / 2 + MARGIN, hh = o.h / 2 + MARGIN;
        // A cell across the back of the hull reads as one spanning -pi..pi: never near an opening.
        if (x1 - x0 < Math.PI && x1 > -hw && x0 < hw && y1 > -hh && y0 < hh) split.add(cid(i, j));
      }
    }
  }

  // One column count for every split cell (cells in a row share their top and bottom edges with
  // the rows above and below), one row count per lathe row (cells in a row share their sides).
  const FINE = 0.02;
  let maxW = 0;
  const rowsOf = new Map<number, number>();
  for (const c of split) {
    const i = Math.floor(c / (P - 1)), j = c % (P - 1);
    const a = vid(i, j), b = vid(i + 1, j), d = vid(i, j + 1);
    maxW = Math.max(maxW, Math.hypot(pos.getX(b) - pos.getX(a), pos.getZ(b) - pos.getZ(a)));
    const hgt = Math.hypot(pos.getX(d) - pos.getX(a), pos.getY(d) - pos.getY(a), pos.getZ(d) - pos.getZ(a));
    rowsOf.set(j, Math.max(1, Math.ceil(hgt / FINE)));
  }
  const nU = Math.max(1, Math.ceil(maxW / FINE));

  const outPos: number[] = Array.from(pos.array as Float32Array);
  const outNrm: number[] = Array.from(nrm.array as Float32Array);
  const outUv: number[] = Array.from(uvA.array as Float32Array);
  const index: number[] = [];

  // Points along a cell edge and inside a cell, by one formula so shared points match bit for bit.
  const lerp = (a: number, b: number, t: number) => (t === 0 ? a : t === 1 ? b : a + (b - a) * t);
  const tmpN = new THREE.Vector3();
  const addPoint = (a: number, b: number, c: number, d: number, s: number, t: number): number => {
    // Bilinear over corners a (s0 t0), b (s1 t0), d (s0 t1), c (s1 t1); along an edge it is the
    // lerp of that edge's two corners.
    const at = (arr: ArrayLike<number>, k: number, n: number) =>
      lerp(lerp(arr[a * n + k], arr[b * n + k], s), lerp(arr[d * n + k], arr[c * n + k], s), t);
    const p = pos.array, nn = nrm.array, uu = uvA.array;
    outPos.push(at(p, 0, 3), at(p, 1, 3), at(p, 2, 3));
    tmpN.set(at(nn, 0, 3), at(nn, 1, 3), at(nn, 2, 3)).normalize();
    outNrm.push(tmpN.x, tmpN.y, tmpN.z);
    outUv.push(at(uu, 0, 2), at(uu, 1, 2));
    return outPos.length / 3 - 1;
  };

  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < P - 1; j++) {
      const a = vid(i, j), b = vid(i + 1, j), c = vid(i + 1, j + 1), d = vid(i, j + 1);
      if (split.has(cid(i, j))) {
        const nV = rowsOf.get(j)!;
        const grid: number[] = [];
        for (let tv = 0; tv <= nV; tv++) {
          for (let su = 0; su <= nU; su++) grid.push(addPoint(a, b, c, d, su / nU, tv / nV));
        }
        const g = (su: number, tv: number) => grid[tv * (nU + 1) + su];
        for (let tv = 0; tv < nV; tv++) {
          for (let su = 0; su < nU; su++) {
            const q00 = g(su, tv), q10 = g(su + 1, tv), q11 = g(su + 1, tv + 1), q01 = g(su, tv + 1);
            const cx = (outPos[q00 * 3] + outPos[q11 * 3]) / 2;
            const cy = (outPos[q00 * 3 + 1] + outPos[q11 * 3 + 1]) / 2;
            const cz = (outPos[q00 * 3 + 2] + outPos[q11 * 3 + 2]) / 2;
            const half =
              0.5 * Math.hypot(outPos[q11 * 3] - outPos[q00 * 3], outPos[q11 * 3 + 1] - outPos[q00 * 3 + 1], outPos[q11 * 3 + 2] - outPos[q00 * 3 + 2]);
            let open = false;
            for (const o of openings) {
              const [lx, ly] = local(cx, cy, cz, o);
              if (roundedRectSdf(lx, ly, o.w / 2, o.h / 2, o.cr) < half + 0.002) open = true;
            }
            if (open) continue;
            index.push(q00, q10, q01, q11, q01, q10);
          }
        }
        continue;
      }
      // A whole cell: its two triangles, or a fan through the points of split neighbours' edges.
      const below = j > 0 && split.has(cid(i, j - 1));
      const above = j < P - 2 && split.has(cid(i, j + 1));
      const left = split.has(cid(i - 1, j));
      const right = split.has(cid(i + 1, j));
      if (!below && !above && !left && !right) {
        index.push(a, b, d, c, d, b);
        continue;
      }
      const ring: number[] = [a];
      if (below) for (let su = 1; su < nU; su++) ring.push(addPoint(a, b, c, d, su / nU, 0));
      ring.push(b);
      if (right) for (let tv = 1; tv < rowsOf.get(j)!; tv++) ring.push(addPoint(a, b, c, d, 1, tv / rowsOf.get(j)!));
      ring.push(c);
      if (above) for (let su = nU - 1; su > 0; su--) ring.push(addPoint(a, b, c, d, su / nU, 1));
      ring.push(d);
      if (left) for (let tv = rowsOf.get(j)! - 1; tv > 0; tv--) ring.push(addPoint(a, b, c, d, 0, tv / rowsOf.get(j)!));
      const mid = addPoint(a, b, c, d, 0.5, 0.5);
      for (let k = 0; k < ring.length; k++) index.push(mid, ring[k], ring[(k + 1) % ring.length]);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(outNrm, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  out.setIndex(index);
  out.computeBoundingSphere();
  return out;
}

/**
 * The swing of a door leaf (its rotation about the hinge, local Y) towards open or shut: a critically
 * damped spring chasing a target that itself eases towards the click's goal (three equal poles), so
 * the leaf starts from rest, eases in and out, and is 98 % of the way there in 0.25 s. A click
 * mid-swing only turns the goal round: speed carries over, so the leaf never jumps.
 */
export function hatchSwing(leaf: THREE.Object3D, openAngle: number): { toggle: () => void; update: (dt: number) => void } {
  const OMEGA = 30; // 1 - e^(-w t) (1 + w t + (w t)^2 / 2) = 0.98 at t = 0.25 s
  let goal = 0;
  let target = 0;
  let angle = 0;
  let vel = 0;
  return {
    toggle: () => {
      goal = goal === 0 ? openAngle : 0;
    },
    update: (dt) => {
      if (angle === goal && target === goal && vel === 0) return;
      const e = Math.exp(-OMEGA * dt);
      target = goal + (target - goal) * e;
      const x = angle - target;
      const k = (vel + OMEGA * x) * dt;
      angle = target + (x + k) * e;
      vel = (vel - OMEGA * k) * e;
      if (Math.abs(angle - goal) < 1e-4 && Math.abs(target - goal) < 1e-4 && Math.abs(vel) < 1e-3) {
        angle = target = goal;
        vel = 0;
      }
      leaf.rotation.y = angle;
    },
  };
}
