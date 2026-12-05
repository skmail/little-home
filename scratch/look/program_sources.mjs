// Proves two dists compile the same shaders: hashes every live program's cache key (which holds
// the full shader source for ShaderMaterials) with whitespace collapsed, and lists what differs.
// Use: node scratch/look/program_sources.mjs <distA> <distB> [case,case]
import crypto from 'node:crypto';
import path from 'node:path';
import { launch, openCase } from '../perf/lib.mjs';
const [a, b, only] = process.argv.slice(2);
const cases = (only ?? 'classic-orbit,modern-orbit,train-orbit').split(',');
const keys = async (browser, dist, name) => {
  const { page } = await openCase(browser, path.resolve(dist), name);
  const list = await page.evaluate(() => window.__RENDERER__.info.programs.map((p) => [p.name, p.cacheKey.replace(/\s+/g, ' ')]));
  await page.context().close();
  return list.map(([n, k]) => `${n} ${crypto.createHash('sha1').update(k).digest('hex').slice(0, 12)}`).sort();
};
const { browser } = await launch();
try {
  for (const name of cases) {
    const [ka, kb] = [await keys(browser, a, name), await keys(browser, b, name)];
    const onlyA = ka.filter((k) => !kb.includes(k));
    const onlyB = kb.filter((k) => !ka.includes(k));
    console.log(`${name}: A ${ka.length} programs, B ${kb.length}; only in A: ${onlyA.join(', ') || 'none'}; only in B: ${onlyB.join(', ') || 'none'}`);
  }
} finally {
  await browser.close();
}
