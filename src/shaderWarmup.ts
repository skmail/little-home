import * as THREE from 'three';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { nextPaintFrame } from './frameYield';

// three's WebGLProgram has isReady() (used by compileAsync); @types/three does not declare it.
export type WarmProgram = THREE.WebGLProgram & { isReady(): boolean };

export interface WarmJob {
  object: THREE.Object3D;
  camera: THREE.Camera;
  /** Supplies lights, fog and environment; null = the object is drawn as its own scene. */
  scene: THREE.Scene | null;
  /** Where the object is really drawn: programs bake the output colour space into their key. */
  target: THREE.WebGLRenderTarget | null;
}

/**
 * One job per top-level scene child (or per given root), so the CPU side of compiling (string
 * building, ~250 ms on a throttled phone CPU) splits into slices. A subtree that holds a light
 * cannot be its own job: renderer.compile(child, cam, scene) counts that light twice and keys a
 * program the frame never uses. A group with a light (the architecture section and its village
 * glow) gives one job per child instead; a light that is a drawable's own child sends that
 * drawable to one last whole-scene job, which only re-keys the materials that are already
 * compiled (cheap).
 */
export function sceneWarmJobs(
  scene: THREE.Scene,
  camera: THREE.Camera,
  target: THREE.WebGLRenderTarget,
  roots: readonly THREE.Object3D[] = scene.children
): WarmJob[] {
  const jobs: WarmJob[] = [];
  let needsWholeScene = false;
  const visit = (list: readonly THREE.Object3D[]) => {
    for (const child of list) {
      let hasLight = false;
      let hasDrawable = false;
      child.traverse((o) => {
        if ((o as THREE.Light).isLight) hasLight = true;
        if (isDrawable(o)) hasDrawable = true;
      });
      if (!hasDrawable) continue;
      if (!hasLight) jobs.push({ object: child, camera, scene, target });
      else if (isDrawable(child) || (child as THREE.Light).isLight) needsWholeScene = true;
      else visit(child.children);
    }
  };
  visit(roots);
  if (needsWholeScene) jobs.push({ object: scene, camera, scene, target });
  return jobs;
}

function isDrawable(o: THREE.Object3D): boolean {
  return !!((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite);
}

/**
 * Full-screen materials that the passes own, found one level into each pass and one level into
 * its member objects (the water pass keeps its simulation in a member). A new material field on a
 * pass is warmed without a change here. All of them draw into render targets, except the last
 * enabled pass, which the composer sends to the screen (it sets renderToScreen only while rendering).
 */
export function passWarmJobs(composer: EffectComposer, offscreenTarget: THREE.WebGLRenderTarget): WarmJob[] {
  const passes = composer.passes;
  let screenIdx = -1;
  for (let i = 0; i < passes.length; i++) if (passes[i].enabled) screenIdx = i;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  // Same attributes as FullScreenQuad's triangle (position + uv, no normal): attribute presence
  // is in the program key (a normal attribute sets vertexNormals and keys a different program).
  const quad = new THREE.BufferGeometry();
  quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
  quad.setAttribute('uv', new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
  const jobs: WarmJob[] = [];
  const seen = new Set<THREE.Material>();
  const add = (m: THREE.Material, toScreen: boolean) => {
    if (seen.has(m)) return;
    seen.add(m);
    // A full-screen quad is rendered as its own scene: no lights, no fog.
    jobs.push({ object: new THREE.Mesh(quad, m), camera, scene: null, target: toScreen ? null : offscreenTarget });
  };
  for (let i = 0; i < passes.length; i++) {
    const toScreen = composer.renderToScreen && i === screenIdx;
    for (const v of Object.values(passes[i])) {
      if (!v || typeof v !== 'object') continue;
      if ((v as THREE.Material).isMaterial) add(v as THREE.Material, toScreen);
      else if (!Array.isArray(v) && !(v as THREE.Object3D).isObject3D && !(v as THREE.Texture).isTexture) {
        for (const w of Object.values(v)) if (w && (w as THREE.Material).isMaterial) add(w as THREE.Material, false);
      }
    }
  }
  return jobs;
}

/**
 * Compiles every job's programs without one long main-thread block:
 *   1. compile job by job, giving the loader a frame whenever the slice budget runs out;
 *   2. with KHR_parallel_shader_compile, wait frame by frame until the driver reports every
 *      program done (non-blocking query);
 *   3. first-use each program (uniform lookup, and the link wait itself when the extension is
 *      missing), one slice at a time.
 * `wait = false` (capture mode) compiles in one go and leaves the link waits to the first frame.
 * Returns the number of new programs.
 */
export async function warmProgramsAsync(
  renderer: THREE.WebGLRenderer,
  jobs: WarmJob[],
  sliceYield: () => Promise<void> | null,
  wait: boolean,
  onProgress?: (fraction: number) => void
): Promise<number> {
  const programs = renderer.info.programs as WarmProgram[];
  // A set, not a count: a live look swap drops programs too (dev).
  const before = new Set(programs);
  const prevTarget = renderer.getRenderTarget();
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    renderer.setRenderTarget(job.target);
    renderer.compile(job.object, job.camera, job.scene);
    renderer.setRenderTarget(prevTarget);
    onProgress?.(((i + 1) / jobs.length) * 0.5);
    const pause = sliceYield();
    if (pause) await pause;
  }
  const fresh = programs.filter((p) => !before.has(p));
  if (!wait) return fresh.length;

  if (renderer.extensions.has('KHR_parallel_shader_compile')) {
    for (;;) {
      let ready = 0;
      for (const p of fresh) if (p.isReady()) ready++;
      onProgress?.(0.5 + (ready / Math.max(1, fresh.length)) * 0.3);
      if (ready === fresh.length) break;
      await nextPaintFrame();
    }
  }
  for (let i = 0; i < fresh.length; i++) {
    fresh[i].getUniforms();
    onProgress?.(0.8 + ((i + 1) / fresh.length) * 0.2);
    const pause = sliceYield();
    if (pause) await pause;
  }
  return fresh.length;
}

/**
 * Dev look swap: compiles the programs of a look that is not on screen yet. Each slice runs inside
 * `rehearse`, which puts the new look on the live objects and takes it off again before it returns,
 * so the frames between slices draw the old look with its own programs (a material keeps every
 * program it has used). Then waits, frame by frame, for the driver to link them. Returns the new
 * programs, linked but not used yet: their first use is a sync call (see firstUse).
 */
export async function compileAhead(
  renderer: THREE.WebGLRenderer,
  jobs: () => WarmJob[],
  rehearse: (fn: () => void) => void,
  budgetMs: number
): Promise<WarmProgram[]> {
  const programs = renderer.info.programs as WarmProgram[];
  const before = new Set(programs);
  // The jobs of the new look: it may add objects (outline hulls) and passes.
  let list: WarmJob[] = [];
  rehearse(() => (list = jobs()));
  const prevTarget = renderer.getRenderTarget();
  const currentOf = (m: THREE.Material) => (renderer.properties.get(m) as { currentProgram?: unknown }).currentProgram;
  for (let i = 0; i < list.length; ) {
    const start = performance.now();
    // A compile makes the new program a material's current one; a material whose version the
    // rehearsal did not change would draw with it next frame, so it is told to look again.
    const current: [THREE.Material, unknown][] = [];
    rehearse(() => {
      do {
        const job = list[i++];
        job.object.traverse((o) => {
          for (const m of [(o as THREE.Mesh).material ?? []].flat()) current.push([m, currentOf(m)]);
        });
        renderer.setRenderTarget(job.target);
        renderer.compile(job.object, job.camera, job.scene);
        renderer.setRenderTarget(prevTarget);
      } while (i < list.length && performance.now() - start < budgetMs);
    });
    for (const [m, p] of current) if (currentOf(m) !== p) m.needsUpdate = true;
    if (i < list.length) await nextPaintFrame();
  }
  const fresh = programs.filter((p) => !before.has(p));
  if (renderer.extensions.has('KHR_parallel_shader_compile')) {
    while (!fresh.every((p) => p.isReady())) await nextPaintFrame();
  }
  return fresh;
}

/**
 * The first use of each program (uniform and attribute lookups), in one task: the first sync GL call
 * waits for the GPU's queued frames, the rest are quick, so slices would wait again each time. The
 * driver's program info answers the link check; three's error check (three more sync calls a
 * program, each a wait) runs only for a program that did not link, and prints its logs.
 */
export function firstUse(renderer: THREE.WebGLRenderer, programs: WarmProgram[]): void {
  const gl = renderer.getContext();
  const check = renderer.debug.checkShaderErrors;
  try {
    for (const p of programs) {
      renderer.debug.checkShaderErrors = check && gl.getProgramParameter(p.program as WebGLProgram, gl.LINK_STATUS) === false;
      p.getUniforms();
      p.getAttributes();
    }
  } finally {
    renderer.debug.checkShaderErrors = check;
  }
}
