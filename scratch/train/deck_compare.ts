// How the three decks differ: share of energy in 150-700 Hz (body), and energy after 80 ms (ring), per deck mean.
import { CLACK_DECKS, CLACK_VARIANTS, renderRailClack } from '../../src/scene/trainFoley';
const SR = 48000;
for (const d of CLACK_DECKS) {
  let lowShare = 0, tail = 0;
  for (let v = 0; v < CLACK_VARIANTS; v++) {
    const x = renderRailClack(v + 1, d, SR);
    let tot = 0, aft = 0;
    for (let i = 0; i < x.length; i++) { tot += x[i] * x[i]; if (i > 0.08 * SR) aft += x[i] * x[i]; }
    // 150-700 Hz via DFT bins on a 4096 window.
    const N = 8192; let lo = 0, all = 0;
    for (let k = 1; k < N / 2; k += 1) { const f = (k * SR) / N; if (f > 6000) break; let re = 0, im = 0; for (let i = 0; i < Math.min(N, x.length); i++) { const a = (2 * Math.PI * k * i) / N; re += x[i] * Math.cos(a); im -= x[i] * Math.sin(a); } const p = re * re + im * im; all += p; if (f >= 150 && f <= 700) lo += p; }
    lowShare += lo / all / CLACK_VARIANTS; tail += aft / tot / CLACK_VARIANTS;
  }
  console.log(`${d.padEnd(7)} 150-700 Hz share ${(10 * Math.log10(lowShare)).toFixed(1)} dB | energy after 80 ms ${(10 * Math.log10(tail)).toFixed(1)} dB`);
}
