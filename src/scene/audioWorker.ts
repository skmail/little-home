import { collectAudioTransferables, synthesizeAllAudioRaw } from './audioSynth';

self.onmessage = (e: MessageEvent<{ type: string; sampleRate?: number }>) => {
  if (e.data?.type !== 'start') return;
  try {
    const raw = synthesizeAllAudioRaw(e.data.sampleRate ?? 48000);
    const transferables = collectAudioTransferables(raw);
    (self as unknown as Worker).postMessage({ type: 'done', raw }, transferables);
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
