// Varyings of the compiled programs of one material family (from the live GL program).
// Use: node scratch/perf/varyings.mjs <dist> <case> <keyPrefix>
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName, prefix] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  console.log(await page.evaluate((prefix) => {
    const r = window.__RENDERER__;
    const out = [];
    for (const p of r.info.programs) {
      if (!p.cacheKey.includes(prefix)) continue;
      const gl = r.getContext();
      const shaders = gl.getAttachedShaders(p.program);
      const vs = gl.getShaderSource(shaders.find((s) => gl.getShaderParameter(s, gl.SHADER_TYPE) === gl.VERTEX_SHADER));
      const fs = gl.getShaderSource(shaders.find((s) => gl.getShaderParameter(s, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER));
      const vary = [...vs.matchAll(/^\s*(?:flat\s+)?(?:out|varying)\s+(?:highp\s+|mediump\s+)?(\w+)\s+(\w+)/gm)].map((m) => `${m[1]} ${m[2]}`);
      const used = vary.filter((v) => new RegExp(`\\b${v.split(' ')[1]}\\b`).test(fs.replace(/^\s*(?:in|varying)\s.*$/gm, '')));
      out.push(`${p.name || p.id}: ${vary.length} varyings: ${vary.join(', ')}\n   unused in fragment: ${vary.filter((v) => !used.includes(v)).join(', ') || 'none'}`);
    }
    return out.join('\n');
  }, prefix));
} finally { await browser.close(); }
