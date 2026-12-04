import { renderWhistle } from './trainFoley';

/** Renders the whistle variants off the main thread, one message each, in variant order. */
self.onmessage = (e: MessageEvent<{ sampleRate: number; count: number }>) => {
  const { sampleRate, count } = e.data;
  for (let v = 0; v < count; v++) {
    const samples = renderWhistle(v + 1, sampleRate);
    (self as unknown as Worker).postMessage({ variant: v, samples }, [samples.buffer]);
  }
};
