import type * as THREE from 'three';
import { buildDebugInfo, type DebugInfoSource } from '../debugInfo';
import { createPicker } from './objectPicker';
import { installGameChannel } from './gameChannel';
import type { VariantContext } from './variantApi';

// Claude bridge overlay, dev only: main.ts loads it behind `import.meta.env.DEV`, so a build drops it.
// Enter opens the panel and takes a screenshot and debug report of the current view (both shown as
// attachments, both removable, the report editable). Enter sends to the Claude session picked in the
// header, which gets it as one typed line (tools/claude-bridge/vitePlugin.ts). Esc closes.
// Shift+Enter is a line break (sent as " / ").

export interface ClaudeBridgeSource extends DebugInfoSource {
  renderer: THREE.WebGLRenderer;
  // Renders one frame now, so the canvas holds a picture to copy (no preserveDrawingBuffer).
  render: () => void;
  /** Starts a camera flight (orbit mode); false when the camera can't fly. */
  flyTo: (position: THREE.Vector3, target: THREE.Vector3) => boolean;
}

interface Session {
  id: string;
  tty: string;
  name: string;
  busy: boolean;
  cwd: string;
  sameProject: boolean;
}

const SESSION_KEY = 'claudeBridge.session';
const OPTS_KEY = 'claudeBridge.opts';
const SHOT_MAX_W = 1600;
const LOG_KEEP = 20;
const HEADERS = { 'Content-Type': 'application/json', 'X-Claude-Bridge': '1' };

const CSS = `
.cb-panel{position:fixed;left:50%;bottom:28px;transform:translateX(-50%) translateY(8px);opacity:0;pointer-events:none;
  width:min(520px,calc(100vw - 32px));z-index:10000;box-sizing:border-box;padding:14px;
  font:13px/1.4 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#2e2822;
  background:rgba(255,255,255,.84);backdrop-filter:blur(18px) saturate(1.2);-webkit-backdrop-filter:blur(18px) saturate(1.2);
  border:1px solid rgba(255,255,255,.7);border-radius:20px;box-shadow:0 18px 50px rgba(40,30,20,.28),0 2px 6px rgba(40,30,20,.08);
  transition:opacity .16s ease,transform .16s ease}
.cb-panel.is-open{opacity:1;transform:translateX(-50%);pointer-events:auto}
.cb-panel.is-open.is-picking{opacity:0;pointer-events:none;transform:translateX(-50%) translateY(8px)}
.cb-panel *{box-sizing:border-box}
.cb-panel button{font:inherit;color:inherit;border:0;background:none;cursor:pointer;padding:0}
.cb-panel [hidden]{display:none!important}

.cb-head{display:flex;align-items:center;gap:6px;margin-bottom:12px}
.cb-session{position:relative;display:flex;align-items:center;gap:8px;min-width:0;flex:1;padding:5px 10px 5px 8px;
  border-radius:999px;transition:background .12s}
.cb-session:hover{background:rgba(46,40,34,.06)}
.cb-dot{width:8px;height:8px;border-radius:50%;background:#b9b1a6;flex:none;box-shadow:0 0 0 3px rgba(185,177,166,.25)}
.cb-dot.is-idle{background:#4fa36b;box-shadow:0 0 0 3px rgba(79,163,107,.2)}
.cb-dot.is-busy{background:#e0a03a;box-shadow:0 0 0 3px rgba(224,160,58,.22)}
.cb-dot.is-none{background:#d0614f;box-shadow:0 0 0 3px rgba(208,97,79,.2)}
.cb-who{font-weight:600;flex:none}
.cb-where{color:#7d7368;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.cb-caret{color:#7d7368;font-size:10px;flex:none}
.cb-select{position:absolute;inset:0;opacity:0;cursor:pointer;width:100%}
.cb-icon{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;color:#7d7368;font-size:14px;flex:none;
  transition:background .12s,color .12s}
.cb-icon:hover{background:rgba(46,40,34,.07);color:#2e2822}

.cb-attach{display:flex;gap:8px;margin-bottom:10px}
.cb-target{display:flex;align-items:center;gap:10px;margin-bottom:8px;padding:6px;border-radius:12px;cursor:pointer;
  border:1px dashed rgba(46,40,34,.22);transition:background .12s,border-color .12s}
.cb-target:hover{background:rgba(46,40,34,.05);border-color:rgba(201,119,58,.6)}
.cb-target.is-set{border-style:solid;border-color:rgba(255,159,67,.55);background:rgba(255,159,67,.1)}
.cb-target .cb-glyph{font-size:16px;background:#fff3e4}
.cb-chip{display:flex;align-items:center;gap:10px;flex:1;min-width:0;padding:6px 6px 6px 6px;border-radius:12px;
  background:rgba(46,40,34,.05);border:1px solid rgba(46,40,34,.06);cursor:pointer;transition:background .12s,opacity .12s}
.cb-chip:hover{background:rgba(46,40,34,.08)}
.cb-chip.is-off{opacity:.45}
.cb-chip.is-off .cb-thumb{filter:grayscale(1)}
.cb-thumb{width:56px;height:36px;border-radius:7px;object-fit:cover;background:#ddd5ca;flex:none;display:block}
.cb-glyph{width:36px;height:36px;border-radius:8px;display:grid;place-items:center;flex:none;background:#efe8de;color:#8a6a4a;
  font:600 12px ui-monospace,SFMono-Regular,Menlo,monospace}
.cb-chip-text{display:flex;flex-direction:column;min-width:0;flex:1}
.cb-chip-text b{font-weight:600;font-size:12.5px}
.cb-chip-text span{color:#7d7368;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cb-mini{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;color:#8f857a;font-size:12px;flex:none}
.cb-mini:hover{background:rgba(46,40,34,.1);color:#2e2822}

.cb-debugpane{margin-bottom:10px}
.cb-debugtext{display:block;width:100%;height:170px;resize:vertical;padding:10px 12px;border-radius:12px;outline:none;
  border:1px solid rgba(46,40,34,.1);background:rgba(255,255,255,.7);color:#3a332c;
  font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre;overflow:auto}
.cb-debugtext:focus{border-color:rgba(201,119,58,.6)}

.cb-composer{display:flex;align-items:flex-end;gap:8px;padding:6px 6px 6px 14px;border-radius:14px;background:#fff;
  border:1px solid rgba(46,40,34,.12);transition:border-color .12s,box-shadow .12s}
.cb-composer:focus-within{border-color:rgba(201,119,58,.7);box-shadow:0 0 0 3px rgba(201,119,58,.15)}
.cb-text{flex:1;border:0;outline:none;resize:none;background:none;color:inherit;font:inherit;font-size:14px;
  padding:6px 0;min-height:32px;max-height:140px;line-height:1.4}
.cb-text::placeholder{color:#a69c90}
.cb-panel .cb-send{width:32px;height:32px;border-radius:10px;display:grid;place-items:center;flex:none;
  background:#c9773a;color:#fff;font-size:16px;font-weight:600;transition:background .12s,opacity .12s}
.cb-panel .cb-send:hover{background:#b5682f}
.cb-panel .cb-send:disabled{opacity:.4;cursor:default}

.cb-foot{display:flex;justify-content:space-between;gap:12px;margin-top:8px;padding:0 4px;font-size:11.5px;color:#93897d}
.cb-status{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.cb-status.is-error{color:#c0503e}
.cb-status.is-ok{color:#3f8f5a}
.cb-hint{white-space:nowrap;flex:none}
.cb-hint kbd{font:inherit;padding:0 4px;border-radius:4px;background:rgba(46,40,34,.07);color:#6f665b}

.cb-lightbox{position:fixed;inset:0;z-index:10001;display:none;align-items:center;justify-content:center;
  background:rgba(20,16,12,.78);cursor:zoom-out}
.cb-lightbox.is-open{display:flex}
.cb-lightbox img{max-width:92vw;max-height:92vh;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.5)}
`;

const HTML = `
  <div class="cb-head">
    <label class="cb-session" title="Claude session to send to">
      <span class="cb-dot"></span>
      <span class="cb-who">Claude</span>
      <span class="cb-where">finding sessions…</span>
      <span class="cb-caret">▼</span>
      <select class="cb-select"></select>
    </label>
    <button class="cb-icon cb-refresh" title="Find sessions again">↻</button>
    <button class="cb-icon cb-close" title="Close (Esc)">✕</button>
  </div>
  <div class="cb-target" title="Point at the exact object you mean">
    <div class="cb-glyph">🎯</div>
    <div class="cb-chip-text"><b class="cb-target-name">Target an object</b><span class="cb-target-meta"></span></div>
    <button class="cb-mini cb-target-up" title="Widen to the parent object" hidden>↑</button>
    <button class="cb-mini cb-target-clear" title="Clear the target" hidden>✕</button>
  </div>
  <div class="cb-attach">
    <div class="cb-chip cb-chip-shot" title="Click to view full size">
      <img class="cb-thumb" alt="">
      <div class="cb-chip-text"><b>Screenshot</b><span class="cb-shot-meta"></span></div>
      <button class="cb-mini cb-retake" title="Retake from the current view">↻</button>
      <button class="cb-mini cb-toggle-shot"></button>
    </div>
    <div class="cb-chip cb-chip-debug" title="Click to view and edit">
      <div class="cb-glyph">{ }</div>
      <div class="cb-chip-text"><b>Debug info</b><span class="cb-debug-meta"></span></div>
      <button class="cb-mini cb-toggle-debug"></button>
    </div>
  </div>
  <div class="cb-debugpane" hidden><textarea class="cb-debugtext" spellcheck="false"></textarea></div>
  <div class="cb-composer">
    <textarea class="cb-text" rows="1" placeholder="What should Claude look at?"></textarea>
    <button class="cb-send" title="Send (Enter)">↑</button>
  </div>
  <div class="cb-foot">
    <span class="cb-status"></span>
    <span class="cb-hint"><kbd>Enter</kbd> send · <kbd>⇧ Enter</kbd> new line · <kbd>Esc</kbd> close</span>
  </div>`;

function load<T>(key: string, fallback: T): T {
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(key) ?? '{}') };
  } catch {
    return fallback;
  }
}

// Last console errors and warnings, for the report.
function captureLogs(): string[] {
  const logs: string[] = [];
  const push = (kind: string, args: unknown[]) => {
    const text = args.map((a) => (a instanceof Error ? a.stack ?? a.message : typeof a === 'string' ? a : safeJson(a))).join(' ');
    logs.push(`[${kind}] ${text.slice(0, 600)}`);
    if (logs.length > LOG_KEEP) logs.shift();
  };
  for (const kind of ['error', 'warn'] as const) {
    const orig = console[kind].bind(console);
    console[kind] = (...args: unknown[]) => {
      push(kind, args);
      orig(...args);
    };
  }
  window.addEventListener('error', (e) => push('uncaught', [e.error ?? e.message]));
  window.addEventListener('unhandledrejection', (e) => push('rejection', [e.reason]));
  return logs;
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

// Rolling frame time, so the report has the fps from before the panel opened.
function trackFps(): () => string {
  const times: number[] = [];
  let last = performance.now();
  const tick = (now: number) => {
    times.push(now - last);
    last = now;
    if (times.length > 120) times.shift();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => {
    if (times.length === 0) return 'n/a';
    const sorted = [...times].sort((a, b) => a - b);
    const avg = times.reduce((s, t) => s + t, 0) / times.length;
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    return `${(1000 / avg).toFixed(1)} fps (avg ${avg.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms)`;
  };
}

// Render, then copy the canvas in the same task, before the browser clears it. The scene only: the
// picked target goes to Claude as text (the line and the report), not drawn on the picture.
function screenshot(src: ClaudeBridgeSource): { url: string; w: number; h: number } {
  src.render();
  const gl = src.renderer.domElement;
  const scale = Math.min(1, SHOT_MAX_W / gl.width);
  const c = document.createElement('canvas');
  c.width = Math.round(gl.width * scale);
  c.height = Math.round(gl.height * scale);
  c.getContext('2d')!.drawImage(gl, 0, 0, c.width, c.height);
  return { url: c.toDataURL('image/png'), w: c.width, h: c.height };
}

export function installClaudeBridge(src: ClaudeBridgeSource): void {
  const logs = captureLogs();
  const fps = trackFps();
  const picker = createPicker(src.camera, src.root, src.renderer.domElement);
  // The object picked in the last sent message: variants pushed by Claude can build on it (ctx.target).
  let lastTarget: VariantContext['target'] = null;
  installGameChannel({
    scene: src.root as THREE.Scene,
    camera: src.camera,
    renderer: src.renderer,
    render: src.render,
    flyTo: src.flyTo,
    getTarget: () => lastTarget,
  });

  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.className = 'cb-panel';
  panel.innerHTML = HTML;
  document.body.appendChild(panel);

  // Full-size screenshot lives on <body>: the panel's transform would trap a fixed child inside it.
  const lightbox = document.createElement('div');
  lightbox.className = 'cb-lightbox';
  lightbox.title = 'Click or Esc to close';
  const bigImg = document.createElement('img');
  lightbox.appendChild(bigImg);
  document.body.appendChild(lightbox);

  const $ = <T extends Element>(sel: string) => panel.querySelector(sel) as T;
  const select = $<HTMLSelectElement>('.cb-select');
  const dot = $<HTMLSpanElement>('.cb-dot');
  const where = $<HTMLSpanElement>('.cb-where');
  const text = $<HTMLTextAreaElement>('.cb-text');
  const sendBtn = $<HTMLButtonElement>('.cb-send');
  const status = $<HTMLSpanElement>('.cb-status');
  const shotChip = $<HTMLDivElement>('.cb-chip-shot');
  const debugChip = $<HTMLDivElement>('.cb-chip-debug');
  const thumb = $<HTMLImageElement>('.cb-thumb');
  const shotMeta = $<HTMLSpanElement>('.cb-shot-meta');
  const debugMeta = $<HTMLSpanElement>('.cb-debug-meta');
  const debugPane = $<HTMLDivElement>('.cb-debugpane');
  const debugText = $<HTMLTextAreaElement>('.cb-debugtext');
  const toggleShot = $<HTMLButtonElement>('.cb-toggle-shot');
  const toggleDebug = $<HTMLButtonElement>('.cb-toggle-debug');
  const targetRow = $<HTMLDivElement>('.cb-target');
  const targetName = $<HTMLElement>('.cb-target-name');
  const targetMeta = $<HTMLSpanElement>('.cb-target-meta');
  const targetUp = $<HTMLButtonElement>('.cb-target-up');
  const targetClear = $<HTMLButtonElement>('.cb-target-clear');

  function syncTarget(): void {
    const s = picker.selection;
    targetRow.classList.toggle('is-set', !!s);
    targetName.textContent = s ? picker.label() : 'Target an object';
    targetMeta.textContent = s
      ? `picked at ${s.point.x.toFixed(2)}, ${s.point.y.toFixed(2)}, ${s.point.z.toFixed(2)} · click to re-pick`
      : 'optional · click, then click the object in the scene';
    targetUp.hidden = !picker.canGoUp();
    targetClear.hidden = !s;
  }
  syncTarget();
  targetRow.addEventListener('click', () => {
    if (picker.isPicking()) return;
    panel.classList.add('is-picking');
    picker.start((pick) => {
      panel.classList.remove('is-picking');
      if (pick) takeSnapshot();
      syncTarget();
      text.focus();
    });
  });
  targetUp.addEventListener('click', (e) => {
    e.stopPropagation();
    picker.up();
    takeSnapshot();
    syncTarget();
  });
  targetClear.addEventListener('click', (e) => {
    e.stopPropagation();
    picker.clear();
    takeSnapshot();
    syncTarget();
  });

  let sessions: Session[] = [];
  const opts = load(OPTS_KEY, { shot: true, debug: true });

  // Typing here must not drive the game (WASD, M, T, `, digits): its key handlers are on window.
  for (const type of ['keydown', 'keyup', 'keypress'] as const) panel.addEventListener(type, (e) => e.stopPropagation());

  const setStatus = (msg: string, kind: '' | 'error' | 'ok' = '') => {
    status.textContent = msg;
    status.title = msg;
    status.classList.toggle('is-error', kind === 'error');
    status.classList.toggle('is-ok', kind === 'ok');
  };

  // Attachments: included or not, shown on the chip.
  function syncAttachments(): void {
    shotChip.classList.toggle('is-off', !opts.shot);
    debugChip.classList.toggle('is-off', !opts.debug);
    toggleShot.textContent = opts.shot ? '✕' : '+';
    toggleShot.title = opts.shot ? 'Don’t send the screenshot' : 'Send the screenshot';
    toggleDebug.textContent = opts.debug ? '✕' : '+';
    toggleDebug.title = opts.debug ? 'Don’t send the debug info' : 'Send the debug info';
    if (!opts.debug) debugPane.hidden = true;
    const lines = debugText.value.split('\n').length;
    debugMeta.textContent = opts.debug ? `${lines} lines · ${debugPane.hidden ? 'view' : 'hide'}` : 'not sent';
    if (!opts.shot) shotMeta.textContent = 'not sent';
    localStorage.setItem(OPTS_KEY, JSON.stringify(opts));
  }
  toggleShot.addEventListener('click', (e) => {
    e.stopPropagation();
    opts.shot = !opts.shot;
    syncAttachments();
    if (opts.shot) takeSnapshot();
  });
  toggleDebug.addEventListener('click', (e) => {
    e.stopPropagation();
    opts.debug = !opts.debug;
    syncAttachments();
  });
  shotChip.addEventListener('click', () => {
    if (!opts.shot || !thumb.src) return;
    bigImg.src = thumb.src;
    lightbox.classList.add('is-open');
  });
  debugChip.addEventListener('click', () => {
    if (!opts.debug) return;
    debugPane.hidden = !debugPane.hidden;
    syncAttachments();
  });
  debugText.addEventListener('input', syncAttachments);
  lightbox.addEventListener('click', () => lightbox.classList.remove('is-open'));
  $<HTMLButtonElement>('.cb-retake').addEventListener('click', (e) => {
    e.stopPropagation();
    takeSnapshot();
    setStatus('Retaken from the current view');
  });

  // What will be sent, taken when the panel opens: the view you were looking at, not the one at Send.
  function takeSnapshot(): void {
    const info = src.renderer.info;
    const shot = screenshot(src);
    thumb.src = shot.url;
    shotMeta.textContent = `${shot.w}×${shot.h}`;
    const target = picker.describe();
    debugText.value = [
      buildDebugInfo(src),
      ...(target ? ['', target, ''] : []),
      `fps: ${fps()}`,
      `draw calls: ${info.render.calls}, triangles: ${info.render.triangles}, geometries: ${info.memory.geometries}, textures: ${info.memory.textures}, programs: ${info.programs?.length ?? 0}`,
      '',
      'recent console errors/warnings:',
      ...(logs.length ? logs : ['(none)']),
    ].join('\n');
    syncAttachments();
  }

  function showSession(): void {
    const s = sessions.find((x) => x.id === select.value);
    dot.className = `cb-dot ${s ? (s.busy ? 'is-busy' : 'is-idle') : 'is-none'}`;
    if (!s) {
      where.textContent = 'no session in iTerm2';
      return;
    }
    const folder = s.cwd.split('/').pop() || s.cwd;
    const name = s.name.replace(/\s*\(claude\)\s*$/, '');
    where.textContent = [name, folder].filter(Boolean).join(' · ');
    where.title = `${s.name} · ${s.cwd} · ${s.tty}`;
    setStatus(s.busy ? 'Claude is busy · will queue' : '');
  }

  async function refresh(): Promise<void> {
    try {
      const res = await fetch('/__claude/sessions', { headers: HEADERS });
      const data = (await res.json()) as { sessions?: Session[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? res.statusText);
      sessions = data.sessions ?? [];
      const saved = localStorage.getItem(SESSION_KEY);
      select.innerHTML = '';
      for (const s of sessions) {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = `${s.name || 'claude'} — ${s.cwd.split('/').pop()} (${s.tty})${s.busy ? ' · busy' : ''}`;
        select.appendChild(opt);
      }
      if (sessions.length) select.value = sessions.some((s) => s.id === saved) ? saved! : sessions[0].id;
      showSession();
      if (!sessions.length) setStatus('Start Claude in iTerm2, then press ↻', 'error');
    } catch (err) {
      sessions = [];
      showSession();
      setStatus(`Couldn’t list sessions: ${(err as Error).message}`, 'error');
    }
  }
  select.addEventListener('change', () => {
    localStorage.setItem(SESSION_KEY, select.value);
    showSession();
  });
  $<HTMLButtonElement>('.cb-refresh').addEventListener('click', () => void refresh());
  $<HTMLButtonElement>('.cb-close').addEventListener('click', () => close());

  let sending = false;
  async function sendMessage(): Promise<void> {
    // Never an empty line into Claude's prompt: whitespace or line breaks alone don't count.
    const message = text.value.trim();
    if (sending || picker.isPicking()) return;
    if (!message) {
      setStatus('Type a message first', 'error');
      text.focus();
      return;
    }
    if (!select.value) {
      setStatus('Pick a Claude session first', 'error');
      return;
    }
    sending = true;
    sendBtn.disabled = true;
    setStatus('Sending…');
    try {
      const body = {
        sessionId: select.value,
        message,
        screenshot: opts.shot && thumb.src ? thumb.src : undefined,
        debug: opts.debug && debugText.value.trim() ? debugText.value : undefined,
        target: picker.selection
          ? `${picker.label()} @ ${picker.selection.point.x.toFixed(2)}, ${picker.selection.point.y.toFixed(2)}, ${picker.selection.point.z.toFixed(2)}`
          : undefined,
      };
      const res = await fetch('/__claude/send', { method: 'POST', headers: HEADERS, body: JSON.stringify(body) });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) throw new Error(data.error ?? res.statusText);
      const sel = picker.selection;
      lastTarget = sel ? { object: sel.target, point: sel.point.clone(), name: picker.label() } : null;
      text.value = '';
      autosize();
      syncSendBtn();
      setStatus('Sent to Claude ✓', 'ok');
      window.setTimeout(close, 800);
    } catch (err) {
      setStatus(`Send failed: ${(err as Error).message}`, 'error');
    } finally {
      sending = false;
      syncSendBtn();
    }
  }
  sendBtn.addEventListener('click', () => void sendMessage());

  const isOpen = () => panel.classList.contains('is-open');
  function open(): void {
    if (document.pointerLockElement) document.exitPointerLock();
    picker.clear();
    picker.setVisible(true);
    syncTarget();
    takeSnapshot();
    debugPane.hidden = true;
    syncAttachments();
    setStatus('');
    syncSendBtn();
    panel.classList.add('is-open');
    text.focus();
    void refresh();
  }
  function close(): void {
    if (picker.isPicking()) picker.cancel();
    picker.clear();
    picker.setVisible(false);
    panel.classList.remove('is-open', 'is-picking');
    lightbox.classList.remove('is-open');
    text.blur();
  }
  // Esc backs out one level: picking, then the full-size screenshot, then the panel.
  function escape(): void {
    if (picker.isPicking()) picker.cancel();
    else if (lightbox.classList.contains('is-open')) lightbox.classList.remove('is-open');
    else close();
  }

  const syncSendBtn = () => {
    sendBtn.disabled = sending || !text.value.trim();
  };
  function autosize(): void {
    text.style.height = 'auto';
    text.style.height = `${text.scrollHeight}px`;
  }
  text.addEventListener('input', () => {
    autosize();
    syncSendBtn();
    if (status.classList.contains('is-error') && text.value.trim()) setStatus('');
  });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void sendMessage();
    }
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      escape();
    }
  });

  window.addEventListener('keydown', (e) => {
    // Esc works even after a click on the scene took focus out of the panel.
    if (e.key === 'Escape' && isOpen()) {
      escape();
      return;
    }
    if (e.key !== 'Enter' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isOpen()) return;
    const t = e.target as HTMLElement | null;
    if (t && t.closest('input, textarea, select, button, [contenteditable="true"]')) return;
    e.preventDefault();
    open();
  });
}
