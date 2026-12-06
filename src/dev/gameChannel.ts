import * as THREE from 'three';
import { getTerrainHeight } from '../scene/terrain';
import { applyGroundBlend } from '../scene/triplanarPBR';
import { showEffects } from '../look/hot';
import type { Variant, VariantContext, Vec3 } from './variantApi';
import { insidePolygon, samplePoints } from './shapes';
import { buildPbrMaps, cloneSceneLookMaterial } from './variantKit';
import { fbm2D, hash2, mulberry32, ridged2D, valueNoise2D } from '../scene/noise';

// Game side of the Claude push channel, dev only. Claude calls an MCP tool (tools/claude-bridge/mcp.mjs),
// the dev server forwards it over Vite's socket as 'claude:push', and this module answers with
// 'claude:reply'. Kinds: notify, variant, focus, screenshot, clear.
//
// Variants: a set ("rocks") holds alternatives; one is shown at a time. A new one arrives as a
// notification with "See it"; viewing applies it (undoing the previous one) and flies the camera to
// it. The bar at the top switches between them; Keep messages Claude through the bridge.

export interface GameChannelSource {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  render: () => void;
  /** Starts the camera flight; false when the camera can't fly (first-person mode). */
  flyTo: (position: THREE.Vector3, target: THREE.Vector3) => boolean;
  getTargets: () => VariantContext['targets'];
}

interface Push {
  id: string;
  type: 'notify' | 'variant' | 'focus' | 'screenshot' | 'clear';
  [key: string]: unknown;
}

interface LoadedVariant {
  module: string;
  label: string;
  variant: Variant;
  seen: boolean;
}

interface VariantSet {
  id: string;
  variants: LoadedVariant[];
  active: LoadedVariant | null;
  undo: (() => void) | null;
}

const SESSION_KEY = 'claudeBridge.session';
const HEADERS = { 'Content-Type': 'application/json', 'X-Claude-Bridge': '1' };
const SHOT_MAX_W = 1024;
const NOTE_MS = 9000;

const CSS = `
.gc-toasts{position:fixed;top:16px;right:16px;z-index:10003;display:flex;flex-direction:column;gap:10px;width:min(340px,calc(100vw - 32px));
  font:13px/1.4 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#2e2822;pointer-events:none}
.gc-toast{pointer-events:auto;display:flex;gap:12px;padding:12px 12px 12px 14px;border-radius:16px;
  background:rgba(255,255,255,.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);
  border:1px solid rgba(255,255,255,.7);box-shadow:0 14px 40px rgba(40,30,20,.25);
  animation:gc-in .22s ease both}
.gc-toast.is-out{animation:gc-out .18s ease both}
@keyframes gc-in{from{opacity:0;transform:translateY(-8px) scale(.98)}to{opacity:1;transform:none}}
@keyframes gc-out{to{opacity:0;transform:translateY(-6px) scale(.98)}}
.gc-icon{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;flex:none;background:#fff3e4;font-size:17px}
.gc-toast.is-error .gc-icon{background:#fde8e4}
.gc-body{flex:1;min-width:0}
.gc-title{font-weight:600}
.gc-msg{color:#6f665b;margin-top:2px;word-wrap:break-word}
.gc-actions{display:flex;gap:6px;margin-top:9px}
.gc-btn{font:inherit;font-size:12.5px;font-weight:600;border:0;border-radius:9px;padding:6px 12px;cursor:pointer;
  background:rgba(46,40,34,.07);color:#2e2822;transition:background .12s}
.gc-btn:hover{background:rgba(46,40,34,.12)}
.gc-btn.is-primary{background:#c9773a;color:#fff}
.gc-btn.is-primary:hover{background:#b5682f}
.gc-x{border:0;background:none;color:#a0968a;cursor:pointer;font-size:13px;align-self:flex-start;padding:2px 4px;border-radius:6px}
.gc-x:hover{color:#2e2822;background:rgba(46,40,34,.07)}

.gc-bar{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:10002;display:flex;flex-direction:column;gap:6px;
  font:13px/1.3 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#2e2822}
.gc-set{display:flex;align-items:center;gap:4px;padding:5px;border-radius:999px;
  background:rgba(255,255,255,.86);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);
  border:1px solid rgba(255,255,255,.7);box-shadow:0 10px 30px rgba(40,30,20,.22)}
.gc-set-name{font-weight:600;padding:0 8px 0 10px;color:#6f665b;white-space:nowrap}
.gc-opt{position:relative;font:inherit;border:0;background:none;cursor:pointer;padding:6px 12px;border-radius:999px;color:#2e2822;white-space:nowrap;
  transition:background .12s}
.gc-opt:hover{background:rgba(46,40,34,.07)}
.gc-opt.is-active{background:#2e2822;color:#fff}
.gc-opt.is-new::after{content:'';position:absolute;top:4px;right:4px;width:7px;height:7px;border-radius:50%;background:#c9773a}
.gc-sep{width:1px;height:20px;background:rgba(46,40,34,.12);margin:0 2px}
.gc-keep{font:inherit;font-weight:600;border:0;cursor:pointer;padding:6px 12px;border-radius:999px;background:#c9773a;color:#fff}
.gc-keep:disabled{opacity:.35;cursor:default}
.gc-close{font:inherit;border:0;background:none;cursor:pointer;width:28px;height:28px;border-radius:50%;color:#8f857a}
.gc-close:hover{background:rgba(46,40,34,.07);color:#2e2822}
`;

const v3 = (v: Vec3) => (Array.isArray(v) ? new THREE.Vector3(v[0], v[1], v[2]) : v.clone());

export function installGameChannel(src: GameChannelSource): void {
  const hot = import.meta.hot;
  if (!hot) return;

  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const toasts = document.createElement('div');
  toasts.className = 'gc-toasts';
  const bar = document.createElement('div');
  bar.className = 'gc-bar';
  document.body.append(toasts, bar);

  const sets = new Map<string, VariantSet>();

  // Per-frame callbacks of the shown variants.
  const frameFns = new Set<(dt: number, t: number) => void>();
  let raf = 0;
  let last = 0;
  const loop = (now: number) => {
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now;
    for (const fn of frameFns) fn(dt, now / 1000);
    raf = frameFns.size ? requestAnimationFrame(loop) : 0;
  };
  const kickLoop = () => {
    if (!raf && frameFns.size) {
      last = 0;
      raf = requestAnimationFrame(loop);
    }
  };

  // ---- notifications ----
  const keyedToasts = new Map<string, () => void>();

  function toast(opts: {
    key?: string;
    icon?: string;
    title: string;
    message?: string;
    error?: boolean;
    actions?: { label: string; primary?: boolean; run: () => void | Promise<void> }[];
    sticky?: boolean;
  }): () => void {
    if (opts.key) keyedToasts.get(opts.key)?.();
    const el = document.createElement('div');
    el.className = `gc-toast${opts.error ? ' is-error' : ''}`;
    const icon = document.createElement('div');
    icon.className = 'gc-icon';
    icon.textContent = opts.icon ?? (opts.error ? '⚠️' : '✨');
    const body = document.createElement('div');
    body.className = 'gc-body';
    const title = document.createElement('div');
    title.className = 'gc-title';
    title.textContent = opts.title;
    body.appendChild(title);
    if (opts.message) {
      const msg = document.createElement('div');
      msg.className = 'gc-msg';
      msg.textContent = opts.message;
      body.appendChild(msg);
    }
    let timer = 0;
    const dismiss = () => {
      if (opts.key && keyedToasts.get(opts.key) === dismiss) keyedToasts.delete(opts.key);
      window.clearTimeout(timer);
      el.classList.add('is-out');
      window.setTimeout(() => el.remove(), 200);
    };
    if (opts.key) keyedToasts.set(opts.key, dismiss);
    if (opts.actions?.length) {
      const row = document.createElement('div');
      row.className = 'gc-actions';
      for (const a of opts.actions) {
        const b = document.createElement('button');
        b.className = `gc-btn${a.primary ? ' is-primary' : ''}`;
        b.textContent = a.label;
        b.addEventListener('click', async () => {
          dismiss();
          await a.run();
        });
        row.appendChild(b);
      }
      body.appendChild(row);
    }
    const x = document.createElement('button');
    x.className = 'gc-x';
    x.textContent = '✕';
    x.title = 'Dismiss';
    x.addEventListener('click', dismiss);
    el.append(icon, body, x);
    toasts.prepend(el);
    if (!opts.sticky) timer = window.setTimeout(dismiss, NOTE_MS);
    return dismiss;
  }

  // ---- talking back to Claude / Antigravity CLI through the bridge (types a line into its iTerm2 session) ----
  async function sendToAgent(message: string): Promise<void> {
    try {
      let sessionId = localStorage.getItem(SESSION_KEY);
      const list = (await (await fetch('/__claude/sessions', { headers: HEADERS })).json()) as {
        sessions?: { id: string; agent?: 'claude' | 'antigravity'; sameProject: boolean }[];
      };
      const sessions = list.sessions ?? [];
      let chosen = sessions.find((s) => s.id === sessionId);
      if (!chosen) chosen = sessions.find((s) => s.sameProject) ?? sessions[0];
      if (!chosen) throw new Error('no claude or agy session in iTerm2');
      sessionId = chosen.id;
      const res = await fetch('/__claude/send', { method: 'POST', headers: HEADERS, body: JSON.stringify({ sessionId, message }) });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? res.statusText);
      const who = chosen.agent === 'antigravity' ? 'Antigravity' : 'Claude';
      toast({ icon: '✓', title: `Sent to ${who}`, message });
    } catch (err) {
      toast({ error: true, title: 'Couldn’t send message', message: (err as Error).message });
    }
  }

  // ---- camera ----
  function frame(box: THREE.Box3, forceMove = false): boolean {
    if (box.isEmpty()) return false;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.14);
    const cam = src.camera;
    // Room around it without backing small close-up props into nearby bushes/walls.
    const minDist = Math.max(radius * 3.0, 0.72);
    const dist = Math.max((radius / Math.sin(THREE.MathUtils.degToRad(cam.fov) / 2)) * 2.1, minDist);
    // Keep the user's framing when the object is already cleanly visible at a sensible distance.
    if (!forceMove) {
      const camDist = cam.position.distanceTo(center);
      const ndc = center.clone().project(cam);
      const inView = ndc.z > -1 && ndc.z < 1 && Math.abs(ndc.x) < 0.65 && Math.abs(ndc.y) < 0.65;
      if (inView && camDist >= radius * 1.4 && camDist <= Math.max(dist * 1.8, 2.2)) return false;
    }
    const dir = cam.getWorldDirection(new THREE.Vector3()).negate();
    if (dir.y < 0.3) dir.setY(0.3).normalize(); // keep looking a little down on it
    return src.flyTo(center.clone().addScaledVector(dir, dist), center);
  }

  // ---- variants ----
  function makeContext(focusBox: THREE.Box3): { ctx: VariantContext; undo: () => void } {
    const undos: (() => void)[] = [];
    let focusSet = false;
    const addFocus = (o: THREE.Object3D) => {
      if (focusSet) return;
      o.updateWorldMatrix(true, true);
      const b = new THREE.Box3().setFromObject(o);
      if (
        !b.isEmpty() &&
        (!Number.isFinite(b.min.x) || !Number.isFinite(b.min.y) || !Number.isFinite(b.min.z) ||
         !Number.isFinite(b.max.x) || !Number.isFinite(b.max.y) || !Number.isFinite(b.max.z))
      ) {
        throw new Error(`Object "${o.name || o.type}" has non-finite bounds (NaN in position/transform — note ctx.groundAt() returns a Vector3).`);
      }
      focusBox.union(b);
    };
    const find = (name: string) => src.scene.getObjectByName(name);
    const ctx: VariantContext = {
      THREE,
      scene: src.scene,
      camera: src.camera,
      renderer: src.renderer,
      target: src.getTargets()[0] ?? null,
      targets: [...src.getTargets()],
      groundAt: (x, z, lift = 0) => new THREE.Vector3(x, getTerrainHeight(x, z) + lift, z),
      groundNormalAt: (x, z) => {
        const eps = 0.08;
        const hx = getTerrainHeight(x - eps, z) - getTerrainHeight(x + eps, z);
        const hz = getTerrainHeight(x, z - eps) - getTerrainHeight(x, z + eps);
        return new THREE.Vector3(hx, 2 * eps, hz).normalize();
      },
      applyGroundBlend: (mat, opts) => applyGroundBlend(mat, opts),
      material: (id, opts) => {
        const m = cloneSceneLookMaterial(src.scene, id, opts);
        undos.push(() => m.dispose());
        return m;
      },
      makePbrMaps: (size, sample, opts) => {
        const maps = buildPbrMaps(size, sample, opts);
        undos.push(() => {
          maps.map.dispose();
          maps.roughnessMap.dispose();
          maps.normalMap.dispose();
        });
        return maps;
      },
      track: <T extends { dispose(): void }>(resource: T): T => {
        undos.push(() => resource.dispose());
        return resource;
      },
      noise: { mulberry32, hash2, valueNoise2D, fbm2D, ridged2D },
      pointsIn: (t, count, o = {}) =>
        t.kind === 'brush'
          ? t.points.filter((_, i, all) => i % Math.max(1, Math.floor(all.length / count)) === 0).slice(0, count).map((p) => p.clone())
          : samplePoints({ kind: t.kind === 'object' ? 'point' : t.kind, points: t.points }, count, o.spacing ?? 0, o.seed ?? 1),
      inside: (t, x, z) => t.kind === 'area' && insidePolygon(t.points, x, z),
      find,
      findAll(test) {
        const match =
          typeof test === 'function' ? test : typeof test === 'string' ? (o: THREE.Object3D) => o.name === test : (o: THREE.Object3D) => test.test(o.name);
        const out: THREE.Object3D[] = [];
        src.scene.traverse((o) => match(o) && out.push(o));
        return out;
      },
      add(object, opts = {}) {
        const parent = opts.parent ?? src.scene;
        parent.add(object);
        if (opts.at) {
          const p = v3(opts.at);
          parent.updateWorldMatrix(true, false);
          object.position.copy(parent.worldToLocal(p));
        }
        undos.push(() => object.removeFromParent());
        addFocus(object);
        return object;
      },
      replace(original, replacement, opts = {}) {
        const o = typeof original === 'string' ? find(original) : original;
        if (!o) throw new Error(`replace: no object named "${String(original)}"`);
        const parent = o.parent ?? src.scene;
        parent.add(replacement);
        if (!opts.keepTransform) {
          replacement.position.copy(o.position);
          replacement.quaternion.copy(o.quaternion);
          replacement.scale.copy(o.scale);
        }
        const wasVisible = o.visible;
        o.visible = false;
        undos.push(() => {
          replacement.removeFromParent();
          o.visible = wasVisible;
        });
        addFocus(replacement);
        return replacement;
      },
      set(obj, key, value) {
        const parts = key.split('.');
        let host = obj as Record<string, unknown>;
        for (const p of parts.slice(0, -1)) host = host[p] as Record<string, unknown>;
        const k = parts[parts.length - 1];
        const old = host[k] as { clone?: () => unknown; copy?: (v: unknown) => void; set?: (v: unknown) => void } | undefined;
        const prev = old && typeof old.clone === 'function' ? old.clone() : old;
        const write = (v: unknown) => {
          const cur = host[k] as typeof old;
          if (cur && typeof cur.copy === 'function' && v && typeof v === 'object') cur.copy(v);
          else if (cur && typeof cur.set === 'function' && (typeof v === 'string' || typeof v === 'number')) cur.set(v);
          else host[k] = v;
          if ((host as { isMaterial?: boolean }).isMaterial) (host as unknown as THREE.Material).needsUpdate = true;
        };
        write(value);
        undos.push(() => write(prev));
      },
      onFrame(fn) {
        frameFns.add(fn);
        kickLoop();
        undos.push(() => frameFns.delete(fn));
      },
      focus(what, radius = 0.6) {
        focusBox.makeEmpty();
        focusSet = false;
        if ((what as THREE.Object3D).isObject3D) addFocus(what as THREE.Object3D);
        else {
          const c = v3(what as Vec3);
          focusBox.setFromCenterAndSize(c, new THREE.Vector3(radius, radius, radius).multiplyScalar(2));
        }
        focusSet = true;
      },
      async useEffects(names) {
        const { previous, unwatched } = await showEffects(names);
        if (unwatched.length > 0) {
          throw new Error(`useEffects: ${unwatched.join(', ')} cannot change live (no watcher). Add a watchLook for it, or show the look with ?effect= after a reload.`);
        }
        undos.push(() => void showEffects(previous));
      },
    };
    return {
      ctx,
      undo: () => {
        for (const u of undos.reverse()) {
          try {
            u();
          } catch (err) {
            console.warn('[variants] undo failed', err);
          }
        }
      },
    };
  }

  function unapply(set: VariantSet): void {
    set.undo?.();
    set.undo = null;
    set.active = null;
  }

  async function view(set: VariantSet, v: LoadedVariant | null, moveCamera = true): Promise<string> {
    unapply(set);
    v && (v.seen = true);
    if (!v) {
      renderBar();
      return `Showing the original (set "${set.id}").`;
    }
    const focusBox = new THREE.Box3();
    const { ctx, undo } = makeContext(focusBox);
    try {
      const extra = await v.variant.apply(ctx);
      set.undo = () => {
        if (typeof extra === 'function') extra();
        undo();
      };
      set.active = v;
    } catch (err) {
      undo();
      renderBar();
      throw err;
    }
    renderBar();
    const flew = moveCamera ? frame(focusBox) : false;
    return `Showing "${v.label}" (set "${set.id}").${flew ? ' Camera moved to it.' : focusBox.isEmpty() ? ' Nothing to frame (use ctx.add/replace/focus).' : ' Camera kept in place.'}`;
  }

  async function viewSafely(set: VariantSet, v: LoadedVariant | null): Promise<void> {
    try {
      await view(set, v);
    } catch (err) {
      const msg = (err as Error).message;
      console.error(`[variants] ${v?.module}:`, err);
      toast({
        key: `variant:${set.id}`,
        error: true,
        sticky: true,
        title: `“${v?.label}” failed`,
        message: msg,
        actions: [{ label: 'Send error to agent', primary: true, run: () => sendToAgent(`Variant ${v?.module} failed when shown: ${msg}`) }],
      });
    }
  }

  function renderBar(): void {
    bar.innerHTML = '';
    for (const set of sets.values()) {
      const row = document.createElement('div');
      row.className = 'gc-set';
      const name = document.createElement('span');
      name.className = 'gc-set-name';
      name.textContent = set.id;
      row.appendChild(name);
      const opt = (label: string, v: LoadedVariant | null) => {
        const b = document.createElement('button');
        b.className = `gc-opt${set.active === v ? ' is-active' : ''}${v && !v.seen ? ' is-new' : ''}`;
        b.textContent = label;
        b.title = v ? v.module : 'The scene without this set';
        b.addEventListener('click', () => void viewSafely(set, v));
        row.appendChild(b);
      };
      opt('Original', null);
      set.variants.forEach((v) => opt(v.label, v));
      const sep = document.createElement('span');
      sep.className = 'gc-sep';
      const keep = document.createElement('button');
      keep.className = 'gc-keep';
      keep.textContent = '✓ Keep';
      keep.disabled = !set.active;
      keep.title = 'Tell the agent to make this one permanent';
      keep.addEventListener('click', () => {
        const v = set.active;
        if (!v) return;
        void sendToAgent(`Keep variant "${v.label}" of set "${set.id}" (${v.module}). Make it permanent in the real scene code and remove the variant files.`);
      });
      const close = document.createElement('button');
      close.className = 'gc-close';
      close.textContent = '✕';
      close.title = 'Remove this set and restore the original';
      close.addEventListener('click', () => {
        unapply(set);
        sets.delete(set.id);
        renderBar();
      });
      row.append(sep, keep, close);
      bar.appendChild(row);
    }
  }

  async function loadVariant(module: string): Promise<Variant> {
    const mod = (await import(/* @vite-ignore */ `/${module}?t=${Date.now()}`)) as { default?: Variant };
    const v = mod.default;
    if (!v || typeof v.apply !== 'function') throw new Error(`${module}: default export must be { label, apply(ctx) }`);
    return v;
  }

  // ---- screenshot ----
  function screenshot(): string {
    src.render();
    const gl = src.renderer.domElement;
    const scale = Math.min(1, SHOT_MAX_W / gl.width);
    const c = document.createElement('canvas');
    c.width = Math.round(gl.width * scale);
    c.height = Math.round(gl.height * scale);
    c.getContext('2d')!.drawImage(gl, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  }
  const shownSummary = () =>
    [...sets.values()].map((s) => `set "${s.id}": ${s.active ? `"${s.active.label}"` : 'original'}`).join('; ') || 'no variant sets';

  // ---- dispatch ----
  async function handle(msg: Push): Promise<Record<string, unknown>> {
    switch (msg.type) {
      case 'notify':
        toast({ icon: '💬', title: String(msg.title ?? 'Game bridge'), message: msg.message ? String(msg.message) : undefined });
        return { result: 'Notification shown.' };

      case 'variant': {
        const setId = String(msg.set ?? 'variants');
        const module = String(msg.module);
        const variant = await loadVariant(module);
        let set = sets.get(setId);
        if (!set) sets.set(setId, (set = { id: setId, variants: [], active: null, undo: null }));
        const label = String(msg.label ?? variant.label ?? module.split('/').pop());
        const existing = set.variants.find((v) => v.module === module);
        const entry: LoadedVariant = existing ?? { module, label, variant, seen: false };
        entry.variant = variant;
        entry.label = label;
        if (!existing) set.variants.push(entry);
        const wasActive = set.active === entry;
        renderBar();
        if (msg.showNow || wasActive) {
          // Shown now (or re-pushed while on screen): apply at once, errors go back to Claude.
          let result: string;
          try {
            result = await view(set, entry, !wasActive);
          } catch (err) {
            // A new variant that fails doesn't stay in the bar.
            if (!existing) set.variants.splice(set.variants.indexOf(entry), 1);
            if (!set.variants.length) sets.delete(setId);
            renderBar();
            throw err;
          }
          toast({ key: `variant:${setId}`, title: `${label}${wasActive ? ' updated' : ''}`, message: msg.message ? String(msg.message) : `${setId} · now on screen` });
          return msg.screenshot ? { result, image: screenshot() } : { result };
        }
        const n = set.variants.indexOf(entry) + 1;
        const theSet = set;
        toast({
          key: `variant:${setId}`,
          title: `${label} is ready`,
          message: msg.message ? String(msg.message) : `${setId} · variant ${n}`,
          sticky: true,
          actions: [{ label: 'See it', primary: true, run: () => viewSafely(theSet, entry) }],
        });
        return { result: `Loaded "${label}" into set "${setId}" (${set.variants.length} variant(s)). The user was notified and will click "See it"; the variant is applied then.` };
      }

      case 'focus': {
        let box = new THREE.Box3();
        if (msg.object) {
          const o = src.scene.getObjectByName(String(msg.object));
          if (!o) throw new Error(`No object named "${msg.object}"`);
          box = new THREE.Box3().setFromObject(o);
        }
        if (Array.isArray(msg.lookAt)) {
          const t = v3(msg.lookAt as [number, number, number]);
          if (Array.isArray(msg.position)) {
            if (!src.flyTo(v3(msg.position as [number, number, number]), t)) throw new Error('Camera can’t fly in first-person mode');
            return { result: 'Camera moved.' };
          }
          box = new THREE.Box3().setFromCenterAndSize(t, new THREE.Vector3(1, 1, 1));
        }
        if (box.isEmpty()) throw new Error('Give object or look_at');
        if (!frame(box, true)) throw new Error('Camera can’t fly in first-person mode');
        return { result: 'Camera moved.' };
      }

      case 'screenshot':
        return { image: screenshot(), result: `Showing: ${shownSummary()}.` };

      case 'clear': {
        const ids = msg.set ? [String(msg.set)] : [...sets.keys()];
        for (const id of ids) {
          const s = sets.get(id);
          if (s) unapply(s);
          sets.delete(id);
        }
        renderBar();
        return { result: `Cleared ${ids.length} set(s).` };
      }
    }
    throw new Error(`Unknown push type ${String(msg.type)}`);
  }

  hot.on('claude:push', async (msg: Push) => {
    // Only one tab answers: the visible one, else the first to try.
    if (document.visibilityState === 'hidden') return;
    try {
      hot.send('claude:reply', { id: msg.id, ok: true, ...(await handle(msg)) });
    } catch (err) {
      console.error('[claude push]', err);
      hot.send('claude:reply', { id: msg.id, ok: false, error: (err as Error).message });
    }
  });
}
