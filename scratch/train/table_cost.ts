// Load-time cost of the deck table (1024 bins: getPointAt + terrain + river) and the curve table
// (512 bins: two getTangentAt), the same calls trainTrack.ts / steamTrain.ts make.
import * as THREE from 'three';
import { getRiverSample, getTerrainHeight } from '../../src/scene/terrain';
const src = await Bun.file('src/scene/trainTrack.ts').text();
const block = src.slice(src.indexOf('MASTER_TRACK_PTS'), src.indexOf('];', src.indexOf('MASTER_TRACK_PTS')));
const pts = [...block.matchAll(/\[\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)\]/g)].map((m) => new THREE.Vector3(+m[1], +m[2], +m[3]));
const c = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
c.getLength();
const p = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
let t0 = performance.now();
for (let i = 0; i < 1024; i++) { c.getPointAt((i + 0.5) / 1024, p); getRiverSample(p.x, p.z); getTerrainHeight(p.x, p.z); }
const deck = performance.now() - t0;
t0 = performance.now();
for (let i = 0; i < 512; i++) { c.getTangentAt(i / 512, a); c.getTangentAt((i + 1) / 512, b); }
console.log(`deck table ${deck.toFixed(1)} ms, curve table ${(performance.now() - t0).toFixed(1)} ms (bun, first run, warm-up included)`);
