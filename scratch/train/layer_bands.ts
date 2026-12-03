// Each train layer as a 4 s stream at its runtime gain and rate (same distance), per band, so the
// layer that carries a band can be named. Rates: chuff 7.4/s, clack ~7/s (12 axles), clank 3.7/s,
// squeak ~1/s on a curve; beds at their loop level.
import { renderChuff, renderRailClack, renderRodClank, renderSqueak, rollLoopSteps, steamHissLoopSteps } from '../../src/scene/trainFoley';
const run = (g: Generator<void, Float32Array>) => { for (;;) { const r = g.next(); if (r.done) return r.value; } };
const SR = 48000, T = 4, N = SR * T;
const src = await Bun.file('src/scene/audio.ts').text();
const g = (k: string) => +src.match(new RegExp(`^const ${k}_GAIN = ([\\d.]+);`, 'm'))![1];
function stream(render: (v: number) => Float32Array, every: number, gain: number) {
  const o = new Float64Array(N);
  for (let e = 0; e * every < T; e++) { const x = render((e % 6) + 1), s = Math.floor(e * every * SR); for (let i = 0; i < x.length && s + i < N; i++) o[s + i] += x[i] * gain; }
  return o;
}
function band(x: Float64Array, lo: number, hi: number) {
  // Power in [lo, hi] via a 16384-point DFT-by-FFT-less Goertzel sum over 25 Hz steps.
  let p = 0;
  for (let f = lo; f < hi; f += 25) { const w = (2 * Math.PI * f) / SR, c = 2 * Math.cos(w); let s1 = 0, s2 = 0; for (let i = 0; i < x.length; i++) { const s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0; } p += s1 * s1 + s2 * s2 - c * s1 * s2; }
  return 10 * Math.log10(p / x.length + 1e-20);
}
const layers: Array<[string, Float64Array]> = [
  ['chuff', stream((v) => renderChuff(v, SR), 0.135, g('CHUFF') * 0.87)],
  ['clack ground', stream((v) => renderRailClack(v, 'ground', SR), 0.163, g('CLACK'))],
  ['clack iron', stream((v) => renderRailClack(v, 'iron', SR), 0.163, g('CLACK'))],
  ['roll ground', Float64Array.from(run(rollLoopSteps('ground', SR)).subarray(0, N), (v) => v * g('ROLL'))],
  ['roll iron', Float64Array.from(run(rollLoopSteps('iron', SR)).subarray(0, N), (v) => v * g('ROLL'))],
  ['hiss', Float64Array.from(run(steamHissLoopSteps(SR)).subarray(0, N), (v) => v * g('HISS'))],
  ['clank', stream((v) => renderRodClank(v, SR), 0.27, g('CLANK'))],
  ['squeak', stream((v) => renderSqueak(v, SR), 1.0, g('SQUEAK'))],
];
console.log("layer          100-400 250-1k  1-1.6k  1.6-2.8k  2.8-5k");
for (const [name, x] of layers) console.log(`${name.padEnd(14)} ${[[100, 400], [250, 1000], [1000, 1600], [1600, 2800], [2800, 5000]].map(([a, b]) => band(x, a, b).toFixed(1).padStart(6)).join('  ')}`);
