// Wall time of synthesizeAllAudioRaw (the audio worker's whole bake), best of 3. Usage: node bake_time.mjs <synth.ts>
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { synthesizeAllAudioRaw } = await import(pathToFileURL(path.resolve(process.argv[2])).href);
const t = [];
for (let i = 0; i < 3; i++) { const s = performance.now(); synthesizeAllAudioRaw(48000); t.push(performance.now() - s); }
console.log(process.argv[2], 'best', Math.min(...t).toFixed(0), 'ms', t.map((x) => x.toFixed(0)).join(' '));
