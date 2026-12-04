// ANGLE's translated (preprocessed) vertex/fragment source of the first program whose key has a prefix.
// Use: node scratch/perf/translated.mjs <dist> <case> <keyPrefix> <vs|fs> [grep]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName, prefix, which, pat] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  const src = await page.evaluate(({ prefix, which }) => {
    const r = window.__RENDERER__;
    const gl = r.getContext();
    const ext = gl.getExtension('WEBGL_debug_shaders');
    const p = r.info.programs.find((x) => x.cacheKey.includes(prefix));
    const sh = gl.getAttachedShaders(p.program).find((s) => gl.getShaderParameter(s, gl.SHADER_TYPE) === (which === 'vs' ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER));
    return ext ? ext.getTranslatedShaderSource(sh) : 'NO WEBGL_debug_shaders';
  }, { prefix, which });
  console.log(pat ? src.split('\n').filter((l) => new RegExp(pat).test(l)).join('\n') : src);
} finally { await browser.close(); }
