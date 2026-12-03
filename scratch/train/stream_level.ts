// Expected in-band level of the chuff stream at the master (voice gain x beat pattern x SFX master 0.45),
// before distance: what the A/B should show near the loco if nothing in the chain loses level.
import { renderChuff, renderRailClack } from '../../src/scene/trainFoley';
const SR = 48000, T = 4, n = SR * T;
const out = new Float64Array(n), clk = new Float64Array(n);
const lvl = [1, 0.8, 0.93, 0.74];
for (let b = 0; b * 0.1354 < T; b++) {
  const x = renderChuff((b % 8) + 1, SR), s = Math.floor(b * 0.1354 * SR);
  for (let i = 0; i < x.length && s + i < n; i++) out[s + i] += x[i] * 0.34 * lvl[b % 4] * 0.45;
}
for (let c = 0; c * 0.55 < T; c++) {
  const x = renderRailClack((c % 8) + 1, SR), s = Math.floor(c * 0.55 * SR);
  for (let i = 0; i < x.length && s + i < n; i++) clk[s + i] += x[i] * 0.2 * 0.45;
}
const db = (x: Float64Array) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length);
console.log(`chuff stream ${db(out).toFixed(1)} dBFS rms full band; clacks every 0.55 s ${db(clk).toFixed(1)}`);
