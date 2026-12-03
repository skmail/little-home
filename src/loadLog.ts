import type * as THREE from 'three';

/**
 * ?loadlog: an on-device report of where loading spends its time, for phones that a desktop
 * probe cannot stand in for (their shader compiles are far slower). Shows a panel 10 s after the
 * scene is ready; screenshot it.
 *   per loader phase: wall time, the longest main-thread freeze (largest gap between animation
 *   frames; Safari has no long-task API) and the time spent blocked in shader status queries.
 *   after ready: frame intervals over 10 s and programs compiled late.
 */
interface Phase {
  label: string;
  start: number;
  freeze: number;
  shaderMs: number;
  shaderN: number;
}

const READY_WINDOW_MS = 10000;

function createLoadLog() {
  const t0 = performance.now();
  const phases: Phase[] = [{ label: '(script start)', start: t0, freeze: 0, shaderMs: 0, shaderN: 0 }];
  const notes: string[] = [];
  let cur = phases[0];

  // Blocking status queries are where a synchronous compile or link stalls the main thread.
  for (const C of [WebGL2RenderingContext, WebGLRenderingContext]) {
    const proto = C.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const name of ['getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getShaderInfoLog']) {
      const orig = proto[name];
      proto[name] = function (this: unknown, ...a: unknown[]) {
        const s = performance.now();
        const r = orig.apply(this, a);
        cur.shaderMs += performance.now() - s;
        cur.shaderN++;
        return r;
      };
    }
  }

  let lastTick = t0;
  // A freeze belongs to the phase it started in: labels change inside the long task.
  let tickPhase = cur;
  let readyAt = -1;
  const after: number[] = [];
  const tick = (now: number) => {
    const gap = now - lastTick;
    lastTick = now;
    if (readyAt < 0) {
      if (gap > tickPhase.freeze) tickPhase.freeze = gap;
      tickPhase = cur;
    } else {
      after.push(gap);
      if (now - readyAt > READY_WINDOW_MS) return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  const sec = (ms: number) => (ms / 1000).toFixed(1);
  const pad = (s: string | number, n: number) => String(s).padStart(n);

  return {
    phase(label: string) {
      if (readyAt >= 0 || label === cur.label) return;
      cur = { label, start: performance.now(), freeze: 0, shaderMs: 0, shaderN: 0 };
      phases.push(cur);
    },
    note(text: string) {
      notes.push(text);
    },
    mark(what: string) {
      notes.push(`${what} at ${sec(performance.now() - t0)} s`);
    },
    ready(renderer: THREE.WebGLRenderer) {
      readyAt = performance.now();
      const programsAtReady = renderer.info.programs?.length ?? 0;
      // Sentinel: closes the last load phase; shader waits after ready collect here.
      cur = { label: '(ready)', start: readyAt, freeze: 0, shaderMs: 0, shaderN: 0 };
      phases.push(cur);
      window.setTimeout(() => {
        const gl = renderer.getContext();
        let gpu = String(gl.getParameter(gl.RENDERER));
        if (/^WebKit WebGL$/.test(gpu)) {
          const dbg = gl.getExtension('WEBGL_debug_renderer_info');
          if (dbg) gpu = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL));
        }
        const programsEnd = renderer.info.programs?.length ?? 0;
        const sorted = after.slice(1).sort((a, b) => a - b);
        const q = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))].toFixed(1) : '-');
        const lines = [
          `loadlog  ${gpu.slice(0, 34)}`,
          `parallel compile ${renderer.extensions.has('KHR_parallel_shader_compile') ? 'yes' : 'NO'} · dpr ${renderer.getPixelRatio()}`,
          `ready ${sec(readyAt - t0)} s · programs ${programsAtReady} (+${programsEnd - programsAtReady} later)`,
          '',
          `${'phase'.padEnd(22)}${pad('ms', 6)}${pad('freeze', 7)}${pad('shader', 7)}`,
        ];
        for (let i = 0; i < phases.length - 1; i++) {
          const p = phases[i];
          const ms = phases[i + 1].start - p.start;
          lines.push(`${p.label.slice(0, 21).padEnd(22)}${pad(ms.toFixed(0), 6)}${pad(p.freeze.toFixed(0), 7)}${pad(p.shaderMs.toFixed(0), 7)}`);
        }
        lines.push('', `shader waits after ready: ${cur.shaderMs.toFixed(0)} ms`, `after ready ${READY_WINDOW_MS / 1000} s: p50 ${q(0.5)} p95 ${q(0.95)} max ${q(1)} ms`, `frames > 50 ms: ${sorted.filter((x) => x > 50).length} of ${sorted.length}`, ...notes);
        const el = document.createElement('pre');
        el.textContent = lines.join('\n');
        el.style.cssText =
          'position:fixed;left:8px;top:8px;z-index:9999;margin:0;padding:8px 10px;max-width:calc(100vw - 16px);max-height:80vh;overflow:auto;' +
          'font:13px/1.35 ui-monospace,Menlo,monospace;color:#fff;background:rgba(10,12,16,0.82);border-radius:6px;white-space:pre;user-select:text;';
        document.body.appendChild(el);
      }, READY_WINDOW_MS + 200);
    },
  };
}

export const loadLog = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('loadlog') ? createLoadLog() : null;
