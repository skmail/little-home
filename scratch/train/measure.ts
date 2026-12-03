// Renders every train sound variant with the shipping code and gates it (generated-sfx-must-decay
// rules 2-3): decay >= 15 dB, energy above 6 kHz <= -20 dB, ring (peak to -40 dB) <= 0.4 s, and a
// low-end cap (< 150 Hz share) so no event is a bare thud. "grain" = kurtosis over the 10 ms RMS.
// Use: bun scratch/train/measure.ts [outDir]
import { CHUFF_VARIANTS, CLACK_DECKS, CLACK_VARIANTS, CLANK_VARIANTS, SQUEAK_VARIANTS, WHISTLE_VARIANTS, renderChuff, renderRailClack, renderRodClank, renderSqueak, renderWhistle } from '../../src/scene/trainFoley';
import fs from 'node:fs';
import path from 'node:path';

const SR = 48000;
const outDir = path.resolve(process.argv[2] ?? 'scratch/train/wav');
fs.mkdirSync(outDir, { recursive: true });

function wav(x: Float32Array): Buffer {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  return b;
}

function powerSpectrum(x: Float32Array): Float64Array {
  let n = 1;
  while (n < x.length) n <<= 1;
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(x);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
      const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
      const a = i + k, b = a + len / 2;
      const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
      re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
    }
  }
  const p = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) p[k] = re[k] * re[k] + im[k] * im[k];
  return p;
}

const db = (r: number) => 10 * Math.log10(Math.max(r, 1e-12));
function measure(x: Float32Array) {
  const n = x.length;
  const sq = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sq[i + 1] = sq[i] + x[i] * x[i];
  const rms = (a: number, b: number) => Math.sqrt((sq[b] - sq[a]) / Math.max(1, b - a));
  const w = Math.max(1, Math.floor(n * 0.15));
  let loud = 0;
  for (let i = 0; i + w <= n; i += 64) loud = Math.max(loud, rms(i, i + w));
  const decay = 20 * Math.log10(loud / Math.max(rms(Math.floor(n * 0.75), n), 1e-9));
  // 10 ms envelope for ring and grain.
  const h = Math.round(0.005 * SR);
  let pk = 0, pkAt = 0;
  for (let i = 0; i < n; i += 48) { const r = rms(Math.max(0, i - h), Math.min(n, i + h)); if (r > pk) { pk = r; pkAt = i; } }
  let ringEnd = n;
  for (let i = pkAt; i < n; i += 48) if (rms(Math.max(0, i - h), Math.min(n, i + h)) < pk * 0.01) { ringEnd = i; break; }
  let m2 = 0, m4 = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    const r = rms(Math.max(0, i - h), Math.min(n, i + h));
    if (r < pk * 0.05) continue;
    const z = x[i] / r; m2 += z * z; m4 += z * z * z * z; cnt++;
  }
  const kurt = m4 / cnt / Math.pow(m2 / cnt, 2);
  const p = powerSpectrum(x);
  const binHz = SR / (p.length * 2);
  let tot = 0, hf = 0, lf = 0, cen = 0;
  for (let k = 1; k < p.length; k++) { tot += p[k]; cen += p[k] * k * binHz; if (k * binHz > 6000) hf += p[k]; if (k * binHz < 150) lf += p[k]; }
  return { dur: n / SR, decay, ring: (ringEnd - pkAt) / SR, hf: db(hf / tot), lf: db(lf / tot), kurt, centroid: cen / tot };
}

type Gate = { name: string; n: number; render: (v: number) => Float32Array; lf: number; ring: number };
const GATES: Gate[] = [
  { name: 'chuff', n: CHUFF_VARIANTS, render: (v) => renderChuff(v + 1, SR), lf: -12, ring: 0.4 },
  ...CLACK_DECKS.map((d) => ({ name: `clack_${d}`, n: CLACK_VARIANTS, render: (v: number) => renderRailClack(v + 1, d, SR), lf: -15, ring: 0.4 })),
  // The whistle and a squeak are events that last: ring is measured from the loudest moment.
  { name: 'whistle', n: WHISTLE_VARIANTS, render: (v) => renderWhistle(v + 1, SR), lf: -20, ring: 2.0 },
  { name: 'clank', n: CLANK_VARIANTS, render: (v) => renderRodClank(v + 1, SR), lf: -20, ring: 0.4 },
  { name: 'squeak', n: SQUEAK_VARIANTS, render: (v) => renderSqueak(v + 1, SR), lf: -20, ring: 1.0 },
];
let fails = 0;
console.log('event            dur   decay  ring   >6k    <150   grain centroid');
for (const g of GATES) for (let v = 0; v < g.n; v++) {
  const x = g.render(v);
  fs.writeFileSync(path.join(outDir, `${g.name}_${v}.wav`), wav(x));
  const m = measure(x);
  const ok = m.decay >= 15 && m.hf <= -20 && m.lf <= g.lf && m.ring <= g.ring;
  if (!ok) fails++;
  console.log(`${(g.name + '_' + v).padEnd(16)} ${m.dur.toFixed(2)}  ${m.decay.toFixed(1).padStart(5)}  ${m.ring.toFixed(2)}  ${m.hf.toFixed(1).padStart(5)}  ${m.lf.toFixed(1).padStart(5)}  ${m.kurt.toFixed(1).padStart(4)}  ${m.centroid.toFixed(0).padStart(5)}${ok ? '' : '  FAIL'}`);
}
const t0 = performance.now();
for (const g of GATES) for (let v = 0; v < g.n; v++) g.render(v);
console.log(`bake time for the whole bank: ${(performance.now() - t0).toFixed(0)} ms | gate fails: ${fails}`);
