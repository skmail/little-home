// Hashes every map the texture worker makes (all five parts, every key, each map's bytes and its
// repeat/srgb/clamp), whether or not a material of a case uses it, to prove two dists give the same
// textures. It runs the dist's own worker file in a page served from that dist.
// Use: node scratch/look/worker_textures.mjs <distA> <distB> [effect]
import fs from 'node:fs';
import path from 'node:path';
import { launch, openCase } from '../perf/lib.mjs';
const [a, b, effect] = process.argv.slice(2);

const hashes = async (browser, dist) => {
  const worker = fs.readdirSync(path.join(dist, 'assets')).find((f) => /^textureWorker-.*\.js$/.test(f));
  const { page } = await openCase(browser, path.resolve(dist), 'classic-orbit');
  const out = await page.evaluate(
    async ({ url, effects }) => {
      const run = (part) =>
        new Promise((ok, fail) => {
          const w = new Worker(url, { type: 'module' });
          w.onmessage = (e) => {
            if (e.data.type === 'progress') return;
            w.terminate();
            e.data.type === 'done' ? ok(e.data.bundle) : fail(new Error(e.data.message));
          };
          w.onerror = (e) => fail(new Error(e.message));
          w.postMessage({ type: 'start', part, effects });
        });
      const h = (u8) => {
        let x = 2166136261;
        for (let i = 0; i < u8.length; i++) x = Math.imul(x ^ u8[i], 16777619);
        return (x >>> 0).toString(16);
      };
      const lines = [];
      for (const part of ['masonry', 'roofTimber', 'nature', 'pbr', 'pbrWood']) {
        const bundle = await run(part);
        for (const [k, v] of Object.entries(bundle)) {
          if (k === 'pbr') {
            for (const [s, set] of Object.entries(v)) {
              lines.push(`${part} pbr.${s} ${set.size} albedo:${h(set.albedo)} normal:${h(set.normal)} pack:${h(set.pack)}`);
            }
          } else {
            lines.push(`${part} ${k} ${v.width}x${v.height} repeat=${v.repeat} srgb=${v.srgb} clamp=${v.clamp} ${h(v.data)}`);
          }
        }
      }
      return lines.sort();
    },
    { url: `/assets/${worker}`, effects: effect ? [effect] : [] }
  );
  await page.context().close();
  return out;
};

const { browser } = await launch();
try {
  const [ha, hb] = [await hashes(browser, a), await hashes(browser, b)];
  const onlyA = ha.filter((x) => !hb.includes(x));
  const onlyB = hb.filter((x) => !ha.includes(x));
  console.log(`worker maps: A ${ha.length}, B ${hb.length}; differ: ${onlyA.length + onlyB.length}`);
  for (const l of onlyA) console.log(`  only A: ${l}`);
  for (const l of onlyB) console.log(`  only B: ${l}`);
  process.exitCode = onlyA.length + onlyB.length === 0 && ha.length > 0 ? 0 : 1;
} finally {
  await browser.close();
}
