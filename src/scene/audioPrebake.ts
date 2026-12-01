import { synthesizeAllAudioRaw, type PrebakedAudioRaw } from './audioSynth';

let pendingPromise: Promise<PrebakedAudioRaw> | null = null;

/**
 * Starts pre-synthesizing all procedural nature & music DSP buffers off-screen in a dedicated
 * Web Worker right after boot. Because it runs completely off-thread, pressing the canvas to take
 * control of the camera unlocks audio with 0 ms main-thread stall!
 */
export function prewarmAudioBuffersAsync(sampleRate = 48000): Promise<PrebakedAudioRaw> {
  if (pendingPromise) return pendingPromise;

  if (typeof Worker === 'undefined') {
    pendingPromise = Promise.resolve(synthesizeAllAudioRaw(sampleRate));
    return pendingPromise;
  }

  pendingPromise = new Promise<PrebakedAudioRaw>((resolve) => {
    let worker: Worker | null = null;
    const fallback = () => {
      try { worker?.terminate(); } catch { /* ignore */ }
      worker = null;
      resolve(synthesizeAllAudioRaw(sampleRate));
    };

    try {
      worker = new Worker(new URL('./audioWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      fallback();
      return;
    }

    worker.onmessage = (
      e: MessageEvent<{ type: 'done'; raw: PrebakedAudioRaw } | { type: 'error'; message: string }>
    ) => {
      try { worker?.terminate(); } catch { /* ignore */ }
      worker = null;
      if (e.data.type === 'done') {
        resolve(e.data.raw);
      } else {
        resolve(synthesizeAllAudioRaw(sampleRate));
      }
    };
    worker.onerror = () => fallback();
    worker.postMessage({ type: 'start', sampleRate });
  });

  return pendingPromise;
}

export function getPrebakedAudioAsync(): Promise<PrebakedAudioRaw> {
  return prewarmAudioBuffersAsync();
}

function resampleLinear(src: Float32Array, srcSr: number, dstSr: number): Float32Array {
  if (srcSr === dstSr) return src;
  const dstLen = Math.max(1, Math.round((src.length * dstSr) / srcSr));
  const out = new Float32Array(dstLen);
  const ratio = (src.length - 1) / Math.max(1, dstLen - 1);
  for (let i = 0; i < dstLen; i++) {
    const pos = i * ratio;
    const idx = pos | 0;
    const frac = pos - idx;
    const a = src[idx];
    const b = idx + 1 < src.length ? src[idx + 1] : a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function float32ToMonoAudioBuffer(ctx: AudioContext, samples: Float32Array, sr: number): AudioBuffer {
  const buf = ctx.createBuffer(1, samples.length, sr);
  buf.getChannelData(0).set(samples);
  return buf;
}

export function float32ToStereoAudioBuffer(
  ctx: AudioContext,
  left: Float32Array,
  right: Float32Array,
  sr: number
): AudioBuffer {
  // ConvolverNode strictly requires buffer.sampleRate === ctx.sampleRate; resample cleanly if device is 44.1/96 kHz!
  const dstSr = ctx.sampleRate;
  const chL = resampleLinear(left, sr, dstSr);
  const chR = resampleLinear(right, sr, dstSr);
  const buf = ctx.createBuffer(2, chL.length, dstSr);
  buf.getChannelData(0).set(chL);
  buf.getChannelData(1).set(chR);
  return buf;
}
