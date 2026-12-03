// Horizontal curvature along the train loop (radius in units), to place the squeal threshold.
import * as THREE from 'three';
const src = await Bun.file('src/scene/trainTrack.ts').text();
const block = src.slice(src.indexOf('MASTER_TRACK_PTS'), src.indexOf('];', src.indexOf('MASTER_TRACK_PTS')));
const pts = [...block.matchAll(/\[\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)\]/g)].map((m) => new THREE.Vector3(+m[1], +m[2], +m[3]));
const c = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
const L = c.getLength(), N = 512, a = new THREE.Vector3(), b = new THREE.Vector3();
console.log(`points ${pts.length}, length ${L.toFixed(1)} units, lap ${(L / 1.45).toFixed(0)} s`);
const rows: Array<[number, number]> = [];
for (let i = 0; i < N; i++) {
  const u = i / N, du = 0.6 / L;
  c.getTangentAt((u - du + 1) % 1, a); c.getTangentAt((u + du) % 1, b);
  const ang = Math.acos(Math.min(1, (a.x * b.x + a.z * b.z) / Math.hypot(a.x, a.z) / Math.hypot(b.x, b.z)));
  rows.push([u, ang > 1e-6 ? 1.2 / ang : 1e9]);
}
const radii = rows.map((r) => r[1]).sort((x, y) => x - y);
console.log('radius percentiles p5 p10 p25 p50:', [0.05, 0.1, 0.25, 0.5].map((p) => radii[Math.floor(p * N)].toFixed(2)).join(' '));
let run = '';
for (const [u, r] of rows) run += r < 2.2 ? '#' : r < 3 ? '+' : '.';
console.log(run.match(/.{1,128}/g)!.join('\n'));
