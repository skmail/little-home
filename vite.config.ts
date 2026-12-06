import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { claudeBridge } from './tools/claude-bridge/vitePlugin.ts';

// Hot swap of the look, dev only (docs/plan.md, step 2). An edit to an atlas area, an effect, or a
// .glsl file one of them imports re-runs only that module, and src/look/hot.ts rebuilds what read
// a changed entry, without a page reload. A build is untouched.
const ATLAS_MODULE = /\/src\/look\/atlas\/[^/]+\.ts$/;
const LAYER_MODULE = /\/src\/look\/layer\.ts$/;

const lookHot: Plugin = {
  name: 'look-hot',
  apply: 'serve',
  transform(code, id) {
    const file = id.split('?')[0];
    if (ATLAS_MODULE.test(file)) {
      return { code: `${code}\nif (import.meta.hot) import.meta.hot.accept();\n`, map: null };
    }
    if (LAYER_MODULE.test(file)) {
      const names = fs.readdirSync(path.join(path.dirname(file), 'effects')).filter((f) => f.endsWith('.ts')).map((f) => f.slice(0, -3));
      if (names.length === 0) return;
      const deps = JSON.stringify(names.map((n) => `./effects/${n}.ts`));
      const accept = `import.meta.hot.accept(${deps}, (mods) => mods.forEach((m, i) => m && swapLayer(${JSON.stringify(names)}[i], m.default)));`;
      return { code: `${code}\nif (import.meta.hot) ${accept}\n`, map: null };
    }
  },
};

/**
 * Minifies GLSL source while keeping preprocessor directives (`#include`, `#ifdef`, `#endif`, etc.)
 * on their own lines so WebGL2/Three.js shader chunk replacement stays 100% intact.
 */
function compactGlsl(src: string): string {
  // Strip block comments and single-line comments (preserving URLs if any, though GLSL has none)
  const noComments = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  const out: string[] = [];
  for (const rawLine of noComments.split('\n')) {
    const line = rawLine.trim().replace(/[ \t]+/g, ' ');
    if (!line) continue;
    out.push(line);
  }
  return out.join('\n');
}

/**
 * Build-time GLSL minifier: compacts `.glsl?raw` files and `/* glsl *\/ \`...\`` template literals
 * in production builds to shrink bundle size and reduce WebGL driver shader parse time.
 */
const minifyGlsl: Plugin = {
  name: 'minify-glsl',
  apply: 'build',
  transform(code, id) {
    if (id.includes('.glsl?raw')) {
      const m = code.match(/^export default ("[\s\S]*");?\s*$/);
      if (!m) return null;
      try {
        const raw = JSON.parse(m[1]) as string;
        return { code: `export default ${JSON.stringify(compactGlsl(raw))};\n`, map: null };
      } catch {
        return null;
      }
    }
    if (!id.endsWith('.ts') || !code.includes('/* glsl */')) return null;
    const next = code.replace(/\/\*\s*glsl\s*\*\/\s*`([^`]*)`/g, (_m, body: string) => {
      return '`' + compactGlsl(body) + '`';
    });
    return next === code ? null : { code: next, map: null };
  },
};

export default defineConfig({
  plugins: [lookHot, minifyGlsl, claudeBridge()],
  build: {
    target: 'es2023',
    modulePreload: { polyfill: false },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'three',
              test: /node_modules\/three\//,
              priority: 20,
            },
          ],
        },
      },
    },
  },
});
