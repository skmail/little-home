// Waterfall bed probe: renders the lower-fall mix offline from the real synth code and measures it.
//   tonal  : share of 43 ms frames with a narrow 300-4000 Hz peak >= 12 dB over its local median
//            (a sine chirp, the "boq"); noise of any spectral shape stays under it.
//   spiky  : p99 / median of the 5 ms RMS envelope in 300-4000 Hz (single events stick out).
//   bands  : RMS dB in <250, 250-2k, 2k-4k, >4k Hz.
// Usage: node scratch/audio/water_probe.mjs <synth.ts> <layerField> <tag> [fall|brook]   (writes <tag>.wav)
//   fall : lower fall (rumble 0.48 + cascade A 0.36 + layer 0.42)
//   brook: stone-bridge brook (layer 0.68 + cascade B low-passed 980 Hz x 0.20)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [synthPath, layerField, tag, mode = 'fall'] = process.argv.slice(2);
const { synthesizeAllAudioRaw } = await import(pathToFileURL(path.resolve(synthPath)).href);
const sr = 48000;
const raw = synthesizeAllAudioRaw(sr);
const n = raw.waterRumble.length;
// audio.ts lower fall: rumble 0.48, cascade A 0.36, top layer 0.42 (rates ~1, ignored).
const mix = new Float32Array(n);
if (mode === 'brook') {
  // Two one-pole stages stand in for the 980 Hz BiquadFilter low-pass.
  const a = 1 - Math.exp((-2 * Math.PI * 980) / sr); let l1 = 0, l2 = 0;
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n; i++) {
    l1 += (raw.waterCascadeB[i] - l1) * a; l2 += (l1 - l2) * a;
    if (pass === 1) mix[i] = raw[layerField][i] * 0.68 + l2 * 0.2;
  }
} else {
  for (let i = 0; i < n; i++) mix[i] = raw.waterRumble[i] * 0.48 + raw.waterCascadeA[i] * 0.36 + raw[layerField][i] * 0.42;
}

function fft(re, im) {
  const N = re.length;
  for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= N; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) {
      const c = Math.cos(a * k), s = Math.sin(a * k);
      const ur = re[i + k], ui = im[i + k];
      const vr = re[i + k + len / 2] * c - im[i + k + len / 2] * s, vi = re[i + k + len / 2] * s + im[i + k + len / 2] * c;
      re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
    }
  }
}
function measure(x) {
  const N = 2048, hop = 1024; const binHz = sr / N;
  let tonal = 0, frames = 0; const bandPow = [0, 0, 0, 0];
  const env = [];
  for (let s = 0; s + N <= x.length; s += hop) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = x[s + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    fft(re, im);
    const mag = []; 
    for (let k = 1; k < N / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k]; const f = k * binHz;
      bandPow[f < 250 ? 0 : f < 2000 ? 1 : f < 4000 ? 2 : 3] += p;
      if (f >= 300 && f <= 4000) mag.push(p);
    }
    // Narrow peak: a bin over its neighbours' median by 12 dB, as well as over the band median.
    // A tone: one bin >= 12 dB over the median of its +-8 neighbours (noise of any spectral
    // shape stays well under: exponential bins, max over ~170 of them ~ 8-9 dB).
    let peak = 0; for (let k = 8; k < mag.length - 8; k++) { const nb = mag.slice(k - 8, k + 9).sort((a, b) => a - b); if (mag[k] > 15.8 * nb[8]) { peak = 1; break; } }
    tonal += peak; frames++;
  }
  // 5 ms RMS envelope of a 300-4000 Hz band (one-pole HP + LP).
  const a1 = Math.exp((-2 * Math.PI * 300) / sr), a2 = 1 - Math.exp((-2 * Math.PI * 4000) / sr);
  let hpX = 0, hpY = 0, lp = 0, acc = 0, cnt = 0; const w = Math.round(sr * 0.005);
  for (let i = 0; i < x.length; i++) {
    hpY = a1 * (hpY + x[i] - hpX); hpX = x[i]; lp += (hpY - lp) * a2;
    acc += lp * lp; if (++cnt === w) { env.push(Math.sqrt(acc / w)); acc = 0; cnt = 0; }
  }
  const es = env.slice().sort((a, b) => a - b);
  const tot = bandPow.reduce((a, b) => a + b, 0);
  return {
    tonalPct: +((100 * tonal) / frames).toFixed(1),
    spiky: +(es[Math.floor(es.length * 0.99)] / es[es.length >> 1]).toFixed(2),
    bandsDb: bandPow.map((p) => +(10 * Math.log10(p / tot)).toFixed(1)),
    midRmsDb: +(10 * Math.log10(bandPow[1] / frames)).toFixed(1),
  };
}
console.log(JSON.stringify({ tag, layer: measure(raw[layerField]), mix: measure(mix) }));
// 16-bit mono WAV of the mix.
const out = path.resolve('scratch/audio', `${tag}.wav`);
let peak = 0; for (const v of mix) peak = Math.max(peak, Math.abs(v));
const buf = Buffer.alloc(44 + n * 2);
buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round((mix[i] / peak) * 0.8 * 32767), 44 + i * 2);
fs.writeFileSync(out, buf);
