import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { claudeBridge } from './tools/claude-bridge/vitePlugin.ts';

// Hot swap of the look, dev only (docs/plan.md, step 2). An edit to an atlas area, an effect, or a
// .glsl file one of them imports re-runs only that module, and src/look/hot.ts rebuilds what read
// a changed entry, without a page reload. A build is untouched.
//  - Each atlas area module accepts its own update.
//  - layer.ts accepts its effect modules and gets the new ones. Vite needs those paths as literals,
//    so they are written in here. Accepting them also keeps layer.ts off the HMR timestamp: else the
//    next atlas module to re-run would import a second layer.ts with an empty atlas.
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

export default defineConfig({ plugins: [lookHot, claudeBridge()] });
