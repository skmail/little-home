import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { EFFECT_NAME, PANEL_MARK, SAVED_EVENT, SAVE_EVENT, type SaveReply, type SaveRequest } from './src/look/effectFile';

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

// "Save as effect" from the look panel (src/look/panel.ts), dev only. The panel sends the file text
// over the HMR socket; this writes src/look/effects/<name>.ts and replies to that client. It creates
// a new file, or overwrites one only when the panel asks to (the last effect in ?effect) and the
// file starts with PANEL_MARK: a file written by hand is never overwritten.
const EFFECTS_DIR = path.resolve(import.meta.dirname, 'src/look/effects');
const LAYER_FILE = path.resolve(import.meta.dirname, 'src/look/layer.ts');
/** Effect files the panel created whose watcher event has not come yet. */
const created = new Set<string>();

function saveEffect({ name, source, replace }: SaveRequest): SaveReply {
  const refuse = (error: string): SaveReply => ({ name, ok: false, error });
  if (typeof name !== 'string' || !EFFECT_NAME.test(name)) return refuse(`"${name}" is not an effect name.`);
  if (typeof source !== 'string' || !source.startsWith(`${PANEL_MARK}\n`)) return refuse('The file text is not from the panel.');
  const file = path.join(EFFECTS_DIR, `${name}.ts`);
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (old !== null && !replace) return refuse(`effects/${name}.ts exists. Pick a new name.`);
  if (old !== null && !old.startsWith(PANEL_MARK)) {
    return refuse(`effects/${name}.ts was written by hand. Save under a new name: it stacks on top.`);
  }
  if (old === source) return { name, ok: true, created: false, unchanged: true };
  // Write then rename: the watcher never reads half a file.
  const tmp = path.join(EFFECTS_DIR, `.${name}.ts.tmp`);
  fs.writeFileSync(tmp, source);
  if (old === null) created.add(file);
  fs.renameSync(tmp, file);
  return { name, ok: true, created: old === null, unchanged: false };
}

const lookSave: Plugin = {
  name: 'look-save',
  apply: 'serve',
  configureServer(server) {
    server.ws.on(SAVE_EVENT, (req: SaveRequest, client) => {
      let reply: SaveReply;
      try {
        reply = saveEffect(req);
        // A new file changes layer.ts's effect glob. The panel loads the page next, maybe before the
        // watcher sees the file, so layer.ts is made stale here (the page transforms it again).
        if (reply.ok && reply.created) {
          const graph = server.environments.client.moduleGraph;
          for (const m of graph.getModulesByFile(LAYER_FILE) ?? []) graph.invalidateModule(m);
        }
      } catch (err) {
        reply = { name: String(req?.name), ok: false, error: `Write failed: ${(err as Error).message}` };
      }
      client.send(SAVED_EVENT, reply);
    });
  },
  // The glob plugin answers a new effect file with layer.ts, which reloads the page without the
  // new effect, racing the panel's own load of ?effect=<name>. For a file the panel created, the
  // panel's load is the only one. A file made by hand keeps Vite's reload.
  hotUpdate: {
    order: 'post',
    handler({ type, file }) {
      if (type === 'create' && created.delete(path.normalize(file))) return [];
    },
  },
};

export default defineConfig({ plugins: [lookHot, lookSave] });
