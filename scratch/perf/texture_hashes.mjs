// Content hashes of every data and canvas texture the scene's materials reference (sorted), to prove a
// generator change gives the same bytes. Use: node scratch/perf/texture_hashes.mjs <distA> <distB> [case]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [a, b, caseName = 'classic-orbit'] = process.argv.slice(2);
const { browser } = await launch();
const hashes = async (dist) => {
  const { page } = await openCase(browser, path.resolve(dist), caseName);
  const h = await page.evaluate(() => {
    const seen = new Set(); const out = [];
    window.__SCENE__.traverse((o) => {
      for (const m of [o.material].flat()) {
        if (!m) continue;
        const vals = [...Object.values(m), ...Object.values(m.uniforms ?? {}).map((u) => u?.value)];
        for (const t of vals) {
          if (!t || !t.isTexture || seen.has(t)) continue;
          seen.add(t);
          let u8;
          const d = t.image?.data;
          if (d) u8 = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
          else if (t.image && t.image.getContext) u8 = t.image.getContext('2d').getImageData(0, 0, t.image.width, t.image.height).data;
          else continue;
          let x = 2166136261;
          for (let i = 0; i < u8.length; i++) x = Math.imul(x ^ u8[i], 16777619);
          out.push(`${t.image.width}x${t.image.height}:${(x >>> 0).toString(16)}`);
        }
      }
    });
    return out.sort();
  });
  await page.context().close();
  return h;
};
try {
  const ha = await hashes(a), hb = await hashes(b);
  const sa = new Set(ha), sb = new Set(hb);
  console.log(`${caseName}: A ${ha.length} textures, B ${hb.length}; only in A: ${ha.filter((x) => !sb.has(x)).join(' ') || 'none'}; only in B: ${hb.filter((x) => !sa.has(x)).join(' ') || 'none'}`);
} finally { await browser.close(); }
