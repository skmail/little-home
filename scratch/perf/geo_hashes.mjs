// Content hashes of every mesh geometry in the scene (attributes + index bytes), A vs B, to prove a
// builder change makes the same geometry. Use: node scratch/perf/geo_hashes.mjs <distA> <distB> [case] [--names=a,b]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const pos = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [a, b, caseName = 'classic-orbit'] = pos;
const only = (process.argv.find((x) => x.startsWith('--names=')) || '').slice(8);
async function hashes(dist) {
  const { browser } = await launch();
  try {
    const { page } = await openCase(browser, path.resolve(dist), caseName);
    return await page.evaluate((only) => {
      const want = only ? new Set(only.split(',')) : null;
      const out = [];
      const seen = new Set();
      window.__SCENE__.traverse((o) => {
        if (!o.isMesh || seen.has(o.geometry)) return;
        if (want && !want.has(o.name)) return;
        seen.add(o.geometry);
        const g = o.geometry;
        let h = 0x811c9dc5;
        const eat = (arr) => { const u = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength); for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 0x01000193); };
        for (const k of Object.keys(g.attributes).sort()) { const at = g.attributes[k]; eat(at.isInterleavedBufferAttribute ? at.data.array : at.array); }
        if (g.index) eat(g.index.array);
        out.push(`${o.name || '?'}:${(h >>> 0).toString(16)}`);
      });
      return out.sort();
    }, only);
  } finally { await browser.close(); }
}
const A = await hashes(a), B = await hashes(b);
const sa = new Set(A), sb = new Set(B);
console.log(`${caseName}: A ${A.length} geometries, B ${B.length}; only in A: ${A.filter((x) => !sb.has(x)).slice(0, 8).join(' ') || 'none'}; only in B: ${B.filter((x) => !sa.has(x)).slice(0, 8).join(' ') || 'none'}`);
