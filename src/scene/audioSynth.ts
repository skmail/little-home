/**
 * Pure zero-DOM, zero-WebAudio procedural DSP synthesis for all spatial nature audio buffers
 * and stereo hall/valley convolution impulse responses.
 * Runs off the main thread inside `audioWorker.ts` so the user's first click/touch to grab
 * the camera has 0 ms freeze!
 */

export interface PrebakedAudioRaw {
  sampleRate: number;
  waterRumble: Float32Array;
  waterCascadeA: Float32Array;
  waterCascadeB: Float32Array;
  minnaertBubbles: Float32Array;
  brookBabble: Float32Array;
  leafRustle: Float32Array;
  pineWhisper: Float32Array;
  crackleNoise: Float32Array;
  valleyReverbL: Float32Array;
  valleyReverbR: Float32Array;
  hallReverbL: Float32Array;
  hallReverbR: Float32Array;
  hammerNoise: Float32Array;
}

function makeRng(seedInit: number) {
  let s = seedInit | 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return (s >>> 0) / 4294967296;
  };
}

function makeSeamlessLoop(data: Float32Array, xfSamples: number): void {
  const len = data.length;
  for (let i = 0; i < xfSamples; i++) {
    const t = i / xfSamples;
    const wIn = Math.sin(t * Math.PI * 0.5);
    const wOut = Math.cos(t * Math.PI * 0.5);
    data[i] = data[i] * wIn + data[len - xfSamples + i] * wOut;
  }
}

function filterBufferWarm(data: Float32Array, sr: number, lpHz: number, hpHz = 28): void {
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * lpHz) / sr);
  const hpR = Math.exp((-2 * Math.PI * hpHz) / sr);
  let lp1 = 0;
  let lp2 = 0;
  let prevIn = 0;
  let prevHp = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    const hp = x - prevIn + hpR * prevHp;
    prevIn = x;
    prevHp = hp;
    lp1 += (hp - lp1) * lpAlpha;
    lp2 += (lp1 - lp2) * lpAlpha;
    data[i] = lp2;
  }
}

function normalizeBuffer(data: Float32Array, targetPeak: number): void {
  let maxAbs = 1e-6;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = targetPeak / maxAbs;
  for (let i = 0; i < data.length; i++) data[i] *= scale;
}

export function synthesizeAllAudioRaw(sr = 48000): PrebakedAudioRaw {
  const durSec = 6;
  const len = sr * durSec;
  const xf = Math.floor(sr * 0.5);

  // 1. Deep Pillowy Waterfall Basin Swell (35–240 Hz)
  const waterRumble = new Float32Array(len);
  {
    const rng = makeRng(10139);
    let b = 0;
    let eddy = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      b = (b + 0.018 * w) / 1.018;
      eddy = eddy * 0.9997 + (rng() * 2 - 1) * 0.0008;
      const swell = 0.72 + 0.35 * Math.sin((i / sr) * 0.85 + eddy * 40.0) * 0.5 + eddy * 14.0;
      waterRumble[i] = b * Math.max(0.35, Math.min(1.35, swell));
    }
    filterBufferWarm(waterRumble, sr, 240, 38);
    makeSeamlessLoop(waterRumble, xf);
    normalizeBuffer(waterRumble, 0.78);
  }

  // 2 & 3. Granular Tumbling Waterfall Cascade Sheets
  const buildGranularCascade = (seed: number, lpHz: number): Float32Array => {
    const d = new Float32Array(len);
    const rng = makeRng(seed);

    let p0 = 0, p1 = 0, p2 = 0, p3 = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      p0 = 0.997 * p0 + w * 0.05;
      p1 = 0.985 * p1 + w * 0.08;
      p2 = 0.940 * p2 + w * 0.14;
      p3 = 0.780 * p3 + w * 0.22;
      d[i] = (p0 + p1 + p2 + p3) * 0.14;
    }

    const numGrains = 1450;
    for (let g = 0; g < numGrains; g++) {
      const start = Math.floor(rng() * len);
      const gLen = Math.floor((0.028 + rng() * 0.11) * sr);
      const amp = 0.12 + rng() * 0.26;
      const fCut = 260 + Math.pow(rng(), 1.65) * 2400;
      const alpha = 1 - Math.exp((-2 * Math.PI * fCut) / sr);
      const hpR = Math.exp((-2 * Math.PI * (fCut * 0.42)) / sr);
      let lp = 0;
      let prevX = 0;
      let prevHp = 0;
      const invLen = 1 / gLen;
      for (let k = 0; k < gLen; k++) {
        const t = k * invLen;
        const env = Math.sin(Math.pow(t, 0.72) * Math.PI);
        const w = rng() * 2 - 1;
        const hp = w - prevX + hpR * prevHp;
        prevX = w;
        prevHp = hp;
        lp += (hp - lp) * alpha;
        d[(start + k) % len] += lp * env * amp;
      }
    }

    for (let b = 0; b < 260; b++) {
      const start = Math.floor(rng() * len);
      const f0 = 320 + Math.pow(rng(), 1.8) * 1450;
      const bLen = Math.floor((0.016 + rng() * 0.036) * sr);
      const amp = 0.045 + rng() * 0.075;
      const tau = bLen * 0.32;
      let phase = 0;
      for (let k = 0; k < bLen; k++) {
        const env = (k < 48 ? k / 48 : 1) * Math.exp(-k / tau);
        const freq = f0 * (1 + 0.22 * (1 - Math.exp(-k / (tau * 0.9))));
        phase += (2 * Math.PI * freq) / sr;
        d[(start + k) % len] += Math.sin(phase) * env * amp;
      }
    }

    filterBufferWarm(d, sr, lpHz, 120);
    makeSeamlessLoop(d, xf);
    normalizeBuffer(d, 0.76);
    return d;
  };

  const waterCascadeA = buildGranularCascade(21401, 3400);
  const waterCascadeB = buildGranularCascade(33911, 2950);

  // 4a. Brook babble, for the stream under the stone bridge: dense noise grains (~40 overlapping)
  // through a broad resonance that glides up a little as each one fades, like a bubble's chirp but
  // never a pitch. Even grain levels, so no single "boq" stands out of the flow (the sine
  // bubbles below did: user, 2026-12-04). 350-1500 Hz body, no bright top.
  const brookBabble = new Float32Array(len);
  {
    const rng = makeRng(58321);
    const grains = Math.round(durSec * 1000);
    for (let g = 0; g < grains; g++) {
      const start = Math.floor(rng() * len);
      const gLen = Math.floor((0.025 + rng() * 0.035) * sr);
      const amp = 0.75 + rng() * 0.25;
      const fStart = 350 * Math.pow(1500 / 350, rng());
      const glide = 0.15 + rng() * 0.2;
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      let b0 = 0, a1 = 0, a2 = 0;
      for (let k = 0; k < gLen; k++) {
        const t = k / gLen;
        // RBJ band-pass (0 dB peak), Q 2.2: liquid colour, still noise. Coefficients every 32
        // samples are smooth enough for a 15-35 % glide.
        if ((k & 31) === 0) {
          const w0 = (2 * Math.PI * fStart * (1 + glide * t)) / sr;
          const alpha = Math.sin(w0) / (2 * 2.2);
          const a0 = 1 + alpha;
          b0 = alpha / a0;
          a1 = (-2 * Math.cos(w0)) / a0;
          a2 = (1 - alpha) / a0;
        }
        const x = rng() * 2 - 1;
        const y = b0 * x - b0 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        const env = 0.5 - 0.5 * Math.cos(2 * Math.PI * t);
        brookBabble[(start + k) % len] += y * env * amp;
      }
    }
    filterBufferWarm(brookBabble, sr, 2000, 220);
    makeSeamlessLoop(brookBabble, xf);
    normalizeBuffer(brookBabble, 0.72);
  }

  // 4b. Physical Minnaert Resonant Water Bubbles
  const minnaertBubbles = new Float32Array(len);
  {
    const rng = makeRng(47809);
    const numBubbles = 1150;
    for (let b = 0; b < numBubbles; b++) {
      const start = Math.floor(rng() * len);
      const f0 = 420 * Math.pow(8.2, rng());
      const decaySec = Math.max(0.008, Math.min(0.052, 26 / f0)) * (0.75 + rng() * 0.65);
      const bLen = Math.floor(decaySec * 3.4 * sr);
      const amp = (0.08 + rng() * 0.22) * (f0 > 2200 ? 0.62 : 1.0);
      const chirpAmt = 0.16 + rng() * 0.24;
      const tau = decaySec * sr;
      const att = Math.max(12, Math.floor(0.0014 * sr));
      let phase = 0;
      for (let k = 0; k < bLen; k++) {
        const env = (k < att ? k / att : 1) * Math.exp(-k / tau);
        const freq = f0 * (1 + chirpAmt * (1 - Math.exp(-k / (tau * 0.85))));
        phase += (2 * Math.PI * freq) / sr;
        minnaertBubbles[(start + k) % len] += Math.sin(phase) * env * amp;
      }
    }
    filterBufferWarm(minnaertBubbles, sr, 4600, 260);
    makeSeamlessLoop(minnaertBubbles, xf);
    normalizeBuffer(minnaertBubbles, 0.72);
  }

  // 5. Realistic Deciduous Oak Leaf-Flutter & Patter
  const leafRustle = new Float32Array(len);
  {
    const rng = makeRng(58217);
    for (let wv = 0; wv < 220; wv++) {
      const start = Math.floor(rng() * len);
      const wLen = Math.floor((0.24 + rng() * 0.52) * sr);
      const flutterHz = 2.6 + rng() * 4.2;
      const flutterPh = rng() * Math.PI * 2;
      const amp = 0.08 + rng() * 0.14;
      const lpHz = 1150 + rng() * 1450;
      const hpHz = 440 + rng() * 480;
      const lpA = 1 - Math.exp((-2 * Math.PI * lpHz) / sr);
      const hpR = Math.exp((-2 * Math.PI * hpHz) / sr);
      let lp = 0;
      let prevX = 0;
      let prevHp = 0;
      const invLen = 1 / wLen;
      for (let k = 0; k < wLen; k++) {
        const t = k * invLen;
        const env = Math.sin(t * Math.PI);
        const flutter = 0.42 + 0.58 * Math.pow(0.5 + 0.5 * Math.sin((k / sr) * flutterHz * Math.PI * 2 + flutterPh), 1.6);
        const w = rng() * 2 - 1;
        const hp = w - prevX + hpR * prevHp;
        prevX = w;
        prevHp = hp;
        lp += (hp - lp) * lpA;
        leafRustle[(start + k) % len] += lp * env * env * flutter * amp;
      }
    }
    filterBufferWarm(leafRustle, sr, 2650, 380);
    makeSeamlessLoop(leafRustle, xf);
    normalizeBuffer(leafRustle, 0.64);
  }

  // 6. Silky Whispering Pine-Needle Sigh
  const pineWhisper = new Float32Array(len);
  {
    const rng = makeRng(69403);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      b0 = 0.994 * b0 + w * 0.045;
      b1 = 0.970 * b1 + w * 0.075;
      b2 = 0.905 * b2 + w * 0.115;
      const comb = 0.65 + 0.35 * Math.sin((i / sr) * 1.45 + b0 * 6.0);
      pineWhisper[i] = (b0 + b1 + b2) * comb;
    }
    filterBufferWarm(pineWhisper, sr, 920, 180);
    makeSeamlessLoop(pineWhisper, xf);
    normalizeBuffer(pineWhisper, 0.66);
  }

  // 7. Hearth wood crackles & wooden paddle accents
  const crackleNoise = new Float32Array(sr * 3);
  {
    const rng = makeRng(79109);
    let p = 0;
    for (let i = 0; i < crackleNoise.length; i++) {
      p = 0.86 * p + (rng() * 2 - 1) * 0.25;
      crackleNoise[i] = p;
    }
    filterBufferWarm(crackleNoise, sr, 4400, 180);
    normalizeBuffer(crackleNoise, 0.75);
  }

  // 8. 1.1 s outdoor valley stereo reverb IR (for spatial SFX)
  const vLen = Math.floor(sr * 1.1);
  const valleyReverbL = new Float32Array(vLen);
  const valleyReverbR = new Float32Array(vLen);
  {
    const rng = makeRng(918273);
    const chans = [valleyReverbL, valleyReverbR];
    for (let ch = 0; ch < 2; ch++) {
      const d = chans[ch];
      let lp1 = 0;
      let lp2 = 0;
      for (let i = 0; i < vLen; i++) {
        const t = i / vLen;
        const decay = Math.pow(1 - t, 3.0) * (i < sr * 0.022 ? i / (sr * 0.022) : 1);
        const damp = 0.16 + 0.36 * (1 - t);
        lp1 = lp1 * (1 - damp) + (rng() * 2 - 1) * damp;
        lp2 = lp2 * (1 - damp) + lp1 * damp;
        d[i] = lp2 * decay * 0.38;
      }
    }
  }

  // 9. 2.6 s warm wooden-chamber hall stereo reverb IR (for cozy chamber music)
  const hLen = Math.floor(sr * 2.6);
  const hallReverbL = new Float32Array(hLen);
  const hallReverbR = new Float32Array(hLen);
  {
    const rng = makeRng(44109);
    const chans = [hallReverbL, hallReverbR];
    for (let ch = 0; ch < 2; ch++) {
      const d = chans[ch];
      let lp1 = 0;
      let lp2 = 0;
      const preDelay = Math.floor(sr * (0.022 + ch * 0.006));
      for (let i = 0; i < hLen; i++) {
        if (i < preDelay) { d[i] = 0; continue; }
        const t = (i - preDelay) / (hLen - preDelay);
        const env = Math.pow(1 - t, 2.55) * (i - preDelay < sr * 0.04 ? (i - preDelay) / (sr * 0.04) : 1);
        const damp = 0.08 + 0.24 * (1 - t);
        lp1 = lp1 * (1 - damp) + (rng() * 2 - 1) * damp;
        lp2 = lp2 * (1 - damp) + lp1 * damp;
        d[i] = lp2 * env * 0.44;
      }
    }
  }

  // 10. 60 ms felt piano hammer strike thump (for cozy chamber music)
  const hammerNoise = new Float32Array(Math.floor(sr * 0.06));
  {
    const rng = makeRng(9907);
    let lp = 0;
    for (let i = 0; i < hammerNoise.length; i++) {
      const t = i / hammerNoise.length;
      const env = Math.exp(-t * 9.5) * (i < 16 ? i / 16 : 1);
      lp = lp * 0.88 + (rng() * 2 - 1) * 0.12;
      hammerNoise[i] = lp * env;
    }
  }

  return {
    sampleRate: sr,
    waterRumble,
    waterCascadeA,
    waterCascadeB,
    minnaertBubbles,
    brookBabble,
    leafRustle,
    pineWhisper,
    crackleNoise,
    valleyReverbL,
    valleyReverbR,
    hallReverbL,
    hallReverbR,
    hammerNoise,
  };
}

export function collectAudioTransferables(raw: PrebakedAudioRaw): Transferable[] {
  return [
    raw.waterRumble.buffer,
    raw.waterCascadeA.buffer,
    raw.waterCascadeB.buffer,
    raw.minnaertBubbles.buffer,
    raw.brookBabble.buffer,
    raw.leafRustle.buffer,
    raw.pineWhisper.buffer,
    raw.crackleNoise.buffer,
    raw.valleyReverbL.buffer,
    raw.valleyReverbR.buffer,
    raw.hallReverbL.buffer,
    raw.hallReverbR.buffer,
    raw.hammerNoise.buffer,
  ];
}
