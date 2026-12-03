// Deck along the loop with the same rule as trainTrack.ts 5d (g ground, t timber, I iron, T tunnel),
// and the exact squeak buffer lengths (to tell squeaks apart in lap.json).
import * as THREE from 'three';
import { getRiverSample, getTerrainHeight } from '../../src/scene/terrain';
import { SQUEAK_VARIANTS, renderSqueak } from '../../src/scene/trainFoley';
const src = await Bun.file('src/scene/trainTrack.ts').text();
const block = src.slice(src.indexOf('MASTER_TRACK_PTS'), src.indexOf('];', src.indexOf('MASTER_TRACK_PTS')));
const pts = [...block.matchAll(/\[\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)\]/g)].map((m) => new THREE.Vector3(+m[1], +m[2], +m[3]));
const c = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
const near = (x: number, y: number, z: number) => { const t = new THREE.Vector3(x, y, z), p = new THREE.Vector3(); let b = 0, bd = 1e9; for (let i = 0; i < 640; i++) { c.getPointAt(i / 640, p); const d = p.distanceToSquared(t); if (d < bd) { bd = d; b = i / 640; } } return b; };
const front = near(7.36, 2.02, -0.78), rear = near(5.94, 2.06, -3.02), back = near(-4.6, 2.24, -4.4), inner = near(-5.25, 2.74, -1.2);
const inT = (u: number) => (rear > front ? u >= rear || u <= front : u >= rear && u <= front);
let row = ''; const cnt: Record<string, number> = {};
const p = new THREE.Vector3();
for (let i = 0; i < 256; i++) {
  const u = (i + 0.5) / 256; let ch: string;
  if (inT(u)) ch = 'T'; else {
    c.getPointAt(u, p); const r = getRiverSample(p.x, p.z), ty = getTerrainHeight(p.x, p.z);
    const gy = r.dist < r.halfWidth ? Math.min(ty, r.waterY) : ty;
    ch = p.y - gy < 0.45 ? 'g' : u < back || u > inner ? 'I' : 't';
  }
  row += ch; cnt[ch] = (cnt[ch] || 0) + 1;
}
console.log(`rear portal u ${rear.toFixed(3)}, front ${front.toFixed(3)}, iron ends ${back.toFixed(3)} / starts ${inner.toFixed(3)}`);
console.log(row.match(/.{1,128}/g)!.join('\n'));
console.log(JSON.stringify(cnt));
console.log('squeak lengths', Array.from({ length: SQUEAK_VARIANTS }, (_, v) => (renderSqueak(v + 1, 48000).length / 48000).toFixed(3)).join(' '));
