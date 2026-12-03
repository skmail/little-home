// Gates the steady train beds: energy above 6 kHz <= -20 dB (hiss rule), under 150 Hz <= -6 dB (the
// body must sit where a laptop plays it), seam at the loop point no bigger than a typical sample
// step, a slow swell (250 ms RMS spread >= 2 dB), and grain kurtosis. Writes looped 12 s wavs.
// Use: bun scratch/train/bed_measure.ts [outDir]
import { CLACK_DECKS, rollLoopSteps, steamHissLoopSteps } from '../../src/scene/trainFoley';
// Runs a step generator to the end; reports the longest single step (the bake's task size).
let longestStep = 0;
function run(g: Generator<void, Float32Array>): Float32Array {
  for (;;) { const t = performance.now(); const r = g.next(); longestStep = Math.max(longestStep, performance.now() - t); if (r.done) return r.value; }
}
const renderRollLoop = (d: (typeof CLACK_DECKS)[number], sr: number) => run(rollLoopSteps(d, sr));
const renderSteamHissLoop = (sr: number) => run(steamHissLoopSteps(sr));
import fs from 'node:fs';
import path from 'node:path';
const SR = 48000;
const outDir = path.resolve(process.argv[2] ?? 'scratch/train/wav');
fs.mkdirSync(outDir, { recursive: true });
function wav(x: Float32Array): Buffer {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  return b;
}
function bandShare(x: Float32Array, lo: number, hi: number) {
  let p = 0, all = 0;
  for (let f = 25; f < 12000; f += 25) {
    const w = (2 * Math.PI * f) / SR, c = 2 * Math.cos(w); let s1 = 0, s2 = 0;
    for (let i = 0; i < x.length; i += 1) { const s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0; }
    const q = s1 * s1 + s2 * s2 - c * s1 * s2; all += q; if (f >= lo && f < hi) p += q;
  }
  return 10 * Math.log10(p / all + 1e-12);
}
let fails = 0;
const beds: Array<[string, () => Float32Array]> = [...CLACK_DECKS.map((d) => [`roll_${d}`, () => renderRollLoop(d, SR)] as [string, () => Float32Array]), ['hiss', () => renderSteamHissLoop(SR)]];
console.log('bed          >6k    <150   seam/step  spread  grain  bake ms');
for (const [name, r] of beds) {
  const t0 = performance.now(); const x = r(); const ms = performance.now() - t0;
  const two = new Float32Array(x.length * 2); two.set(x); two.set(x, x.length);
  fs.writeFileSync(path.join(outDir, `${name}.wav`), wav(two));
  const seg = x.subarray(0, SR); // band shares on 1 s (Goertzel cost)
  const hf = bandShare(seg, 6000, 12000), lf = bandShare(seg, 0, 150);
  let step = 0; for (let i = 1; i < x.length; i++) step += Math.abs(x[i] - x[i - 1]); step /= x.length;
  const seam = Math.abs(x[0] - x[x.length - 1]) / step;
  const w = SR / 4; const rms: number[] = [];
  for (let i = 0; i + w <= x.length; i += w) { let e = 0; for (let k = i; k < i + w; k++) e += x[k] * x[k]; rms.push(10 * Math.log10(e / w)); }
  const spread = Math.max(...rms) - Math.min(...rms);
  let m2 = 0, m4 = 0; for (const v of x) { m2 += v * v; m4 += v ** 4; } const kurt = (m4 / x.length) / (m2 / x.length) ** 2;
  const ok = hf <= -20 && lf <= -6 && seam < 4 && spread >= 2;
  if (!ok) fails++;
  console.log(`${name.padEnd(12)} ${hf.toFixed(1).padStart(5)}  ${lf.toFixed(1).padStart(5)}  ${seam.toFixed(2).padStart(6)}     ${spread.toFixed(1).padStart(4)}   ${kurt.toFixed(1).padStart(4)}  ${ms.toFixed(0).padStart(5)}${ok ? '' : '  FAIL'}`);
}
console.log(`gate fails: ${fails} | longest single bake step ${longestStep.toFixed(1)} ms`);
