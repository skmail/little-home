// Look guard: same frames from two builds, compared pixel by pixel.
// Use: node scratch/perf/imgdiff.mjs <distA> <distB> [--only=case,case] [--out=dir] [--query=&effect=name]
// Both pages step the same fixed clock (t = 10 s + k/60), so wind, water and animals pose alike.
// A vs A (same dist twice) gives the floor (particles that use Math.random, GPU nondeterminism).
// Reports mean |diff| (0-255), the 99.9th percentile and the share of pixels over 8 levels.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { CASES, ROOT, launch, openCase, SCENES } from './lib.mjs';

const args = process.argv.slice(2);
const flag = (n) => (args.find((a) => a.startsWith(`--${n}=`)) || '').slice(n.length + 3);
const [distA, distB] = args.filter((a) => !a.startsWith('--')).map((d) => path.resolve(d));
const only = flag('only').split(',').filter(Boolean);
const outDir = flag('out') ? path.resolve(flag('out')) : path.join(ROOT, 'scratch/perf/imgdiff');
fs.mkdirSync(outDir, { recursive: true });
const caseNames = only.length ? only : [...SCENES.map((s) => `${s}-orbit`), `${SCENES[0]}-orbit-night`, `${SCENES.at(-1)}-walk`];

// The start camera drifts with the auto-orbit before the probe stops it, so B reuses A's camera.
const shot = async (browser, dist, name, cam) => {
  const { page } = await openCase(browser, dist, name, { query: flag('query') });
  const used = await page.evaluate((cam) => {
    const c = cam ?? window.__PROBE_CAM__;
    for (let k = 0; k < 90; k++) {
      window.__SET_CAMERA__(...c);
      window.__STEP_FRAME__(10000 + k * (1000 / 60));
    }
    return c;
  }, cam);
  const buf = await page.screenshot({ type: 'png' });
  await page.context().close();
  return { buf, cam: used };
};

const { browser } = await launch();
try {
  for (const name of caseNames) {
    if (!CASES[name]) throw new Error(`unknown case ${name}`);
    const { buf: a, cam } = await shot(browser, distA, name);
    const { buf: b } = await shot(browser, distB, name, cam);
    fs.writeFileSync(path.join(outDir, `${name}_A.png`), a);
    fs.writeFileSync(path.join(outDir, `${name}_B.png`), b);
    const ra = await sharp(a).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const rb = await sharp(b).removeAlpha().raw().toBuffer();
    const n = ra.data.length;
    const hist = new Uint32Array(256);
    let sum = 0, over = 0;
    const diff = Buffer.alloc(n);
    for (let i = 0; i < n; i++) {
      const d = Math.abs(ra.data[i] - rb[i]);
      sum += d; hist[d]++;
      diff[i] = Math.min(255, d * 8);
    }
    for (let i = 0; i < n; i += 3) if (Math.max(Math.abs(ra.data[i] - rb[i]), Math.abs(ra.data[i + 1] - rb[i + 1]), Math.abs(ra.data[i + 2] - rb[i + 2])) > 8) over++;
    let acc = 0, p999 = 0;
    for (let d = 0; d < 256; d++) { acc += hist[d]; if (acc >= n * 0.999) { p999 = d; break; } }
    await sharp(diff, { raw: { width: ra.info.width, height: ra.info.height, channels: 3 } }).png().toFile(path.join(outDir, `${name}_diff_x8.png`));
    console.log(`${name.padEnd(22)} mean ${(sum / n).toFixed(3)}  p99.9 ${p999}  >8 levels ${(100 * over / (n / 3)).toFixed(3)} %`);
  }
} finally {
  await browser.close();
}
