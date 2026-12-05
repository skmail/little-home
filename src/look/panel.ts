// Look panel, dev only (docs/plan.md step 3). Key L opens a dock at the right: one group per atlas
// entry the scene has read, numbers as sliders, colours as pickers. The edits are one layer above
// the effects (layer.ts setPanelLayer) and reach the scene through the hot-swap watchers, at most
// once a frame. "Save as effect" writes them to src/look/effects/<name>.ts through the dev server
// (the look-save handler in vite.config.ts). main.ts calls this inside `if (import.meta.hot)`, so a
// build drops this module.
import * as THREE from 'three';
import {
  EFFECT_NAMES,
  effectNamesFromQuery,
  lookBelowPanel,
  mergeLayers,
  readIds,
  setPanelLayer,
  topEffect,
  type Id,
  type Layer,
} from './layer';
import { EFFECT_NAME, PANEL_MARK, SAVED_EVENT, SAVE_EVENT, type SaveReply, type SaveRequest } from './effectFile';

type Hot = NonNullable<ImportMeta['hot']>;
type Value = number | number[];

/** A tunable leaf. `hex`: an sRGB 0xrrggbb number. `linear`: [r, g, b] in linear light. */
interface Param {
  id: Id;
  path: string[];
  kind: 'number' | 'hex' | 'linear';
  /** The value below the panel: what a reset returns to, and what the slider range is cut from. */
  base: Value;
}

const COLOUR_KEY = /colou?r$/i;
/** sessionStorage: the panel stays open across a reload (a new effect reloads the page). */
const OPEN_KEY = 'look-panel-open';

const isPlain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const isHex = (key: string, v: unknown): v is number =>
  typeof v === 'number' && COLOUR_KEY.test(key) && Number.isInteger(v) && v >= 0 && v <= 0xffffff;

/** The tunable leaves under `v`. Text and code get no control; `size` is a texture resolution, not a look. */
function collect(id: Id, v: unknown, path: string[], out: Param[]): Param[] {
  const key = path[path.length - 1] ?? '';
  if (isPlain(v)) {
    for (const [k, x] of Object.entries(v)) collect(id, x, [...path, k], out);
  } else if (isHex(key, v)) {
    out.push({ id, path, kind: 'hex', base: v });
  } else if (typeof v === 'number' && Number.isFinite(v) && key !== 'size') {
    out.push({ id, path, kind: 'number', base: v });
  } else if (Array.isArray(v) && v.length === 3 && COLOUR_KEY.test(key) && v.every((x) => typeof x === 'number')) {
    out.push({ id, path, kind: 'linear', base: v as number[] });
  }
  return out;
}

/** Four significant digits: what the slider can set, and exactly what the file gets. */
const round = (v: number) => Number(v.toPrecision(4));

/** The slider span for a default: 0..1 for unit values, else 0 to a round number past twice the value. */
function span(v: number): [number, number] {
  if (v >= 0 && v <= 1) return [0, 1];
  const a = Math.abs(v) * 2;
  const p = 10 ** Math.floor(Math.log10(a));
  const top = [1, 2, 2.5, 5, 10].map((k) => k * p).find((x) => x >= a)!;
  return v > 0 ? [0, top] : [-top, top];
}

// No module-level Color: the bundler keeps a top-level `new` even when nothing imports this module.
const linearToCss = (c: number[]) => `#${new THREE.Color().setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace).getHexString()}`;
const cssToLinear = (css: string) => {
  const c = new THREE.Color(css);
  return [c.r, c.g, c.b].map((x) => Number(x.toFixed(4)));
};
const hexToCss = (v: number) => `#${v.toString(16).padStart(6, '0')}`;

// ---------------------------------------------------------------------------------------------
// The effect file the panel writes. Only data: numbers, number arrays, plain objects.

const IDENT = /^[A-Za-z_$][\w$]*$/;
const keyText = (k: string) => (IDENT.test(k) ? k : `'${k}'`);

function valueText(v: unknown, key: string, indent: string): string {
  if (isHex(key, v)) return `0x${v.toString(16).padStart(6, '0')}`;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) return `[${v.map((x) => valueText(x, '', indent)).join(', ')}]`;
  if (isPlain(v)) {
    const parts = Object.entries(v).map(([k, x]) => `${keyText(k)}: ${valueText(x, k, `${indent}  `)}`);
    const flat = `{ ${parts.join(', ')} }`;
    if (parts.length === 0) return '{}';
    return indent.length + flat.length <= 96 && !flat.includes('\n') ? flat : `{\n${parts.map((p) => `${indent}  ${p},`).join('\n')}\n${indent}}`;
  }
  throw new Error(typeof v === 'function' ? 'code' : typeof v === 'string' ? 'text' : 'an object');
}

function effectSource(layer: Layer): string {
  const body = Object.entries(layer)
    .map(([id, v]) => `  ${keyText(id)}: ${valueText(v, id, '  ')},`)
    .join('\n');
  return `${PANEL_MARK}\nimport type { Layer } from '../layer';\n\nexport default {\n${body}\n} satisfies Layer;\n`;
}

// ---------------------------------------------------------------------------------------------

const STYLE = `
.look-panel {
  position: fixed; top: 0; right: 0; bottom: 0; z-index: 20; width: 320px;
  display: flex; flex-direction: column;
  background: rgba(255, 255, 255, 0.86); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
  border-left: 1px solid rgba(28, 25, 22, 0.12);
  color: #1c1916; font: 400 13px/1.3 system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  user-select: none; -webkit-user-select: none; touch-action: auto;
}
.look-panel[hidden] { display: none; }
.look-head { display: flex; align-items: center; gap: 10px; padding: 14px 12px 10px 16px; }
.look-head h2 { font: 600 13px/1 inherit; font-family: inherit; letter-spacing: 0.02em; }
.look-stack { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0.6; }
.look-close {
  width: 28px; height: 28px; border: 0; border-radius: 50%; background: transparent; color: inherit;
  display: grid; place-items: center; cursor: pointer;
}
.look-close svg { width: 14px; height: 14px; }
.look-body { flex: 1; overflow-y: auto; padding: 0 12px 16px 16px; overscroll-behavior: contain; }
.look-entry { padding-top: 14px; }
.look-entry h3 { font: 600 13px/1.2 inherit; font-family: inherit; margin-bottom: 6px; }
.look-sub { margin: 8px 0 2px 16px; font-size: 12px; opacity: 0.6; }
.look-row { display: grid; grid-template-columns: 10px minmax(0, 1fr) 96px 66px; align-items: center; gap: 6px; height: 28px; }
.look-row label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.look-row.is-changed label { color: #306c6e; font-weight: 600; }
.look-dot { width: 10px; height: 10px; padding: 0; border: 0; border-radius: 50%; background: transparent; cursor: default; }
.look-row.is-changed .look-dot { background: #306c6e; cursor: pointer; }
.look-row input[type='range'] { width: 96px; accent-color: #306c6e; margin: 0; }
.look-row input[type='color'] { width: 96px; height: 22px; padding: 0; border: 0; border-radius: 4px; background: none; cursor: pointer; }
.look-row input[type='color']::-webkit-color-swatch-wrapper { padding: 0; }
.look-row input[type='color']::-webkit-color-swatch { border: 1px solid rgba(28, 25, 22, 0.16); border-radius: 4px; }
.look-panel input[type='text'] {
  width: 100%; height: 24px; padding: 0 5px; border: 0; border-radius: 4px;
  background: rgba(28, 25, 22, 0.06); color: inherit; font: 400 12px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
  user-select: text; -webkit-user-select: text;
}
.look-foot { padding: 12px 12px 14px 16px; border-top: 1px solid rgba(28, 25, 22, 0.12); display: grid; gap: 8px; }
.look-save { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.look-save input[type='text'] { height: 32px; font-size: 13px; }
.look-panel button.look-primary, .look-panel button.look-plain {
  height: 32px; padding: 0 14px; border: 0; border-radius: 16px; font: 500 13px/1 inherit; font-family: inherit; cursor: pointer;
}
.look-primary { background: #306c6e; color: #fff; }
.look-primary:disabled { background: rgba(28, 25, 22, 0.12); color: rgba(28, 25, 22, 0.5); cursor: default; }
.look-plain { background: transparent; color: inherit; justify-self: start; }
.look-plain:disabled { opacity: 0.4; cursor: default; }
.look-status { min-height: 17px; }
.look-status.is-refused { color: #b3261e; }
.look-panel button:focus-visible, .look-panel input:focus-visible {
  outline: none; box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.9), 0 0 0 3.5px rgba(48, 108, 110, 0.55);
}
.look-close:hover, .look-plain:not(:disabled):hover { box-shadow: 0 0 0 1.5px rgba(48, 108, 110, 0.55); }
`;

const CLOSE_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg>';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: Node[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

/** Keys typed here are text, not game input (L would close the panel, T would switch to night). */
const isTyping = (t: EventTarget | null) => t instanceof HTMLInputElement && t.type === 'text';

export function installLookPanel(hot: Hot): void {
  /** The edits, by `id|path`. The layer is built fresh from them each time: the swap compares by value. */
  const edits = new Map<string, { id: Id; path: string[]; value: Value }>();
  const editKey = (p: Param) => `${p.id}|${p.path.join('.')}`;
  /** A replaced effect file: once its update lands, its values are in the file and the edits clear. */
  let awaitingFile: string | null = null;
  let prefill = '';

  const style = el('style', { textContent: STYLE });
  const stackText = el('span', { className: 'look-stack' });
  const close = el('button', { className: 'look-close', type: 'button', title: 'Close (L)', innerHTML: CLOSE_ICON });
  const body = el('div', { className: 'look-body' });
  const name = el('input', { type: 'text', placeholder: 'effect name', spellcheck: false, autocomplete: 'off' });
  const saveBtn = el('button', { className: 'look-primary', type: 'button', textContent: 'Save as effect' });
  const resetAll = el('button', { className: 'look-plain', type: 'button', textContent: 'Reset all' });
  const status = el('p', { className: 'look-status' });
  const title = el('h2', { textContent: 'Look' });
  const head = el('header', { className: 'look-head' }, title, stackText, close);
  const saveRow = el('div', { className: 'look-save' }, name, saveBtn);
  const foot = el('footer', { className: 'look-foot' }, saveRow, resetAll, status);
  const panel = el('aside', { className: 'look-panel', hidden: true }, head, body, foot);
  let shown = false;
  document.head.append(style);
  document.body.append(panel);

  const say = (text: string, refused = false) => {
    status.textContent = text;
    status.classList.toggle('is-refused', refused);
  };

  /** The edits as a new layer object (new objects all the way down, so nothing aliases the edits). */
  const editsLayer = (): Layer => {
    const layer: Record<string, Record<string, unknown>> = {};
    for (const { id, path, value } of edits.values()) {
      let o = (layer[id] ??= {});
      for (const k of path.slice(0, -1)) o = (o[k] ??= {}) as Record<string, unknown>;
      o[path[path.length - 1]] = Array.isArray(value) ? [...value] : value;
    }
    return layer as Layer;
  };

  let queued = false;
  const apply = () => {
    queued = false;
    // A failed watcher must not take the panel down with it: report it here.
    try {
      const unwatched = setPanelLayer(editsLayer());
      if (unwatched.length > 0) say(`No live swap for ${unwatched.join(', ')}. Save, then reload, to see it.`, true);
    } catch (err) {
      console.error('[look] panel edit failed', err);
      say(`Edit failed: ${(err as Error).message}`, true);
    }
    syncFoot();
  };
  // A slider fires many inputs a frame; the watchers run once a frame.
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(apply);
  };

  const syncFoot = () => {
    saveBtn.disabled = edits.size === 0;
    resetAll.disabled = edits.size === 0;
  };

  /** One control row. `show` puts a value on the inputs; `set` records an edit (or drops it at the base value). */
  function row(p: Param): HTMLElement {
    const k = editKey(p);
    const last = p.path[p.path.length - 1];
    const label = el('label', { textContent: last === 'value' ? p.path[p.path.length - 2] : last, title: `${p.id}.${p.path.join('.')}` });
    const dot = el('button', { className: 'look-dot', type: 'button', tabIndex: -1 });
    const line = el('div', { className: 'look-row' }, dot, label);
    let show: (v: Value) => void;

    const set = (v: Value) => {
      const atBase = JSON.stringify(v) === JSON.stringify(p.base);
      if (atBase) edits.delete(k);
      else edits.set(k, { id: p.id, path: p.path, value: v });
      line.classList.toggle('is-changed', !atBase);
      dot.title = atBase ? '' : `Reset to ${JSON.stringify(p.base)}`;
      schedule();
    };

    if (p.kind === 'number') {
      const base = p.base as number;
      const [min, max] = span(base);
      const slider = el('input', { type: 'range', min: String(min), max: String(max), step: String((max - min) / 1000) });
      // Text, not type=number: that one prints the locale's decimal comma, and the file has a point.
      const field = el('input', { type: 'text', inputMode: 'decimal', spellcheck: false });
      show = (v) => {
        const n = v as number;
        // A typed value past the span widens it, so the slider never pins at one end.
        if (n < Number(slider.min)) slider.min = String(n);
        if (n > Number(slider.max)) slider.max = String(n);
        slider.value = String(n);
        field.value = String(n);
      };
      slider.addEventListener('input', () => {
        const n = round(slider.valueAsNumber);
        field.value = String(n);
        set(n);
      });
      field.addEventListener('change', () => {
        const typed = field.value.trim() === '' ? NaN : Number(field.value.replace(',', '.'));
        if (!Number.isFinite(typed)) return show((edits.get(k)?.value ?? base) as number);
        const n = round(typed);
        show(n);
        set(n);
      });
      line.append(slider, field);
    } else {
      const toCss = (v: Value) => (p.kind === 'hex' ? hexToCss(v as number) : linearToCss(v as number[]));
      const fromCss = (css: string): Value => (p.kind === 'hex' ? parseInt(css.slice(1), 16) : cssToLinear(css));
      const picker = el('input', { type: 'color' });
      const field = el('input', { type: 'text', spellcheck: false, maxLength: 7 });
      show = (v) => {
        picker.value = toCss(v);
        field.value = picker.value;
      };
      picker.addEventListener('input', () => {
        field.value = picker.value;
        set(fromCss(picker.value));
      });
      field.addEventListener('change', () => {
        const css = /^#?[0-9a-f]{6}$/i.test(field.value.trim()) ? `#${field.value.trim().replace('#', '').toLowerCase()}` : null;
        if (css === null) return show(edits.get(k)?.value ?? p.base);
        picker.value = css;
        field.value = css;
        set(fromCss(css));
      });
      line.append(picker, field);
    }

    dot.addEventListener('click', () => {
      if (!edits.has(k)) return;
      show(p.base);
      set(p.base);
    });
    const now = edits.get(k)?.value ?? p.base;
    show(now);
    line.classList.toggle('is-changed', edits.has(k));
    if (edits.has(k)) dot.title = `Reset to ${JSON.stringify(p.base)}`;
    return line;
  }

  /** Builds the groups from what the scene has read, at the values below the panel plus the edits. */
  function render() {
    const scroll = body.scrollTop;
    const groups: HTMLElement[] = [];
    for (const id of readIds()) {
      const params = collect(id, lookBelowPanel(id), [], []);
      if (params.length === 0) continue;
      const section = el('section', { className: 'look-entry' }, el('h3', { textContent: id }));
      let sub = '';
      for (const p of params) {
        // Rows sit under their parent key (surface, triplanar, uniforms), the leaf as the label.
        const parent = p.path.slice(0, p.path[p.path.length - 1] === 'value' ? -2 : -1).join('.');
        if (parent !== sub) section.append(el('div', { className: 'look-sub', textContent: (sub = parent) }));
        section.append(row(p));
      }
      groups.push(section);
    }
    body.replaceChildren(...groups);
    body.scrollTop = scroll;
    const effects = effectNamesFromQuery(location.search);
    stackText.textContent = effects.join(' + ');
    stackText.title = effects.length > 0 ? `?effect=${effects.join(',')}` : '';
    // The name follows the last effect until it is typed over.
    const top = topEffect()?.name ?? '';
    if (name.value === prefill) name.value = top;
    prefill = top;
    syncFoot();
  }

  const setOpen = (open: boolean) => {
    if (open === shown) return;
    shown = open;
    panel.hidden = !open;
    sessionStorage.setItem(OPEN_KEY, open ? '1' : '0');
    if (open) {
      // A first-person view holds the pointer; the panel needs it.
      document.exitPointerLock?.();
      render();
    } else if (panel.contains(document.activeElement)) {
      (document.activeElement as HTMLElement).blur();
    }
  };

  const clearEdits = () => {
    edits.clear();
    apply();
    if (shown) render();
  };

  function save() {
    const n = name.value.trim();
    if (!EFFECT_NAME.test(n)) return say('Name: lower-case letters, digits and "-", starting with a letter.', true);
    if (edits.size === 0) return;
    const top = topEffect();
    const replace = top !== null && top.name === n;
    if (!replace && EFFECT_NAMES.includes(n)) {
      return say(`effects/${n}.ts exists. Pick a new name, or put ${n} last in ?effect to save into it.`, true);
    }
    let source: string;
    try {
      source = effectSource(replace && top ? mergeLayers(top.layer, editsLayer()) : editsLayer());
    } catch {
      return say(`${n}.ts holds code or shader text, which the panel can not write. Save under a new name: it stacks on top.`, true);
    }
    saveBtn.disabled = true;
    say('Saving…');
    hot.send(SAVE_EVENT, { name: n, source, replace } satisfies SaveRequest);
  }

  hot.on(SAVED_EVENT, (r: SaveReply) => {
    if (!r.ok) {
      syncFoot();
      return say(r.error, true);
    }
    if (r.created) {
      // The new file joins the stack on a reload; the panel opens again with the edits in the file.
      const q = new URLSearchParams(location.search);
      q.set('effect', [...effectNamesFromQuery(location.search), r.name].join(','));
      location.search = q.toString().replace(/%2C/g, ',');
      return;
    }
    say(`Saved effects/${r.name}.ts`);
    if (r.unchanged) clearEdits();
    else awaitingFile = r.name;
  });

  hot.on('vite:afterUpdate', (p) => {
    if (awaitingFile !== null && p.updates.some((u) => u.acceptedPath === `/src/look/effects/${awaitingFile}.ts`)) {
      awaitingFile = null;
      clearEdits();
    } else if (shown) {
      render(); // a hot swap below the panel moves the base values
    }
  });

  close.addEventListener('click', () => setOpen(false));
  saveBtn.addEventListener('click', save);
  resetAll.addEventListener('click', clearEdits);
  name.addEventListener('keydown', (e) => e.key === 'Enter' && save());
  // Keys inside the panel stay in the panel: a slider's arrow keys must not walk, a name must not toggle sound.
  for (const type of ['keydown', 'keyup'] as const) {
    panel.addEventListener(type, (e) => {
      e.stopPropagation();
      if (type === 'keydown' && e.code === 'KeyL' && !isTyping(e.target) && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) setOpen(false);
    });
  }
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyL' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
    setOpen(!shown);
  });

  syncFoot();
  if (sessionStorage.getItem(OPEN_KEY) === '1') setOpen(true);
}
