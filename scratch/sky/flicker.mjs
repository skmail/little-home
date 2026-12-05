// Sky flicker probe: the walker turns slowly (constant yaw rate) under the sky; every frame is shot
// and, on the sky's pixels only, the second difference in time of the luminance is measured:
// |L(t+1) - 2 L(t) + L(t-1)|. Smooth content moving at a steady rate gives ~0; aliasing, popping stars
// or strobing twinkle give spikes. The grade's grain and dither are in every frame, so a flat sky
// (the build before) is the floor. Also reported on a 3x3 box blur (grain mostly averaged out).
// Use: node scratch/sky/flicker.mjs <dist> [--scene=classic] [--night=0] [--frames=40] [--rate=0.0015] [--pitch=0.42]
// Sky mask: the sky hidden and a magenta background drawn instead, at the first and the last pose.
import path from 'node:path';
import sharp from 'sharp';
import { launch, openCase } from '../perf/lib.mjs';

const [dist] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flag = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const scene = flag('scene', 'classic');
const night = Number(flag('night', '0'));
const frames = Number(flag('frames', '40'));
const rate = Number(flag('rate', '0.0015'));
const pitch = Number(flag('pitch', '0.42'));

const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(dist), `${scene}-walk`, {});
  if (night) await page.evaluate((e) => window.__SET_NIGHT__(e), night);
  // Facing the sun by day, the moon at night: the key light either way.
  await page.evaluate((pitch) => {
    let key = null;
    window.__SCENE__.traverse((o) => { if (o.isDirectionalLight && o.castShadow) key = o; });
    const d = key.position.clone().normalize();
    window.__SKY_YAW__ = Math.atan2(-d.x, -d.z) + 0.25;
    window.__SKY_PITCH__ = pitch;
    window.__SKY_T__ = 10000;
    window.__SKY_STEP__ = (yaw) => {
      window.__FP__.setPose(1.95, 1.56, 2.34, yaw, window.__SKY_PITCH__);
      window.__SKY_T__ += 1000 / 60;
      window.__STEP_FRAME__(window.__SKY_T__);
    };
    for (let k = 0; k < 60; k++) window.__SKY_STEP__(window.__SKY_YAW__);
  }, pitch);

  const grab = async () => {
    const { data, info } = await sharp(await page.screenshot({ type: 'png' })).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, w: info.width, h: info.height };
  };
  // Mask: sky pixels = magenta with the sky hidden.
  const maskAt = async (yaw) => {
    await page.evaluate((yaw) => {
      const T = window.__THREE__;
      const s = window.__SCENE__;
      const sky = s.getObjectByName('sky');
      if (sky) sky.visible = false;
      window.__SKY_BG__ = s.background;
      // A build with a flat background copies its day colour into it every frame: this one ignores that.
      const magenta = new T.Color(1, 0, 1);
      magenta.copy = () => magenta;
      magenta.lerp = () => magenta;
      s.background = magenta;
      window.__SKY_STEP__(yaw);
      window.__SKY_T__ -= 1000 / 60;
    }, yaw);
    const img = await grab();
    await page.evaluate(() => {
      const s = window.__SCENE__;
      const sky = s.getObjectByName('sky');
      if (sky) sky.visible = true;
      s.background = window.__SKY_BG__;
    });
    const m = new Uint8Array(img.w * img.h);
    for (let i = 0; i < m.length; i++) {
      const r = img.data[i * 3], g = img.data[i * 3 + 1], b = img.data[i * 3 + 2];
      m[i] = r > g + 80 && b > g + 80 ? 1 : 0;
    }
    return { m, w: img.w, h: img.h };
  };
  const yaw0 = await page.evaluate(() => window.__SKY_YAW__);
  const a = await maskAt(yaw0);
  const b = await maskAt(yaw0 + rate * frames);
  const { w, h } = a;
  // Both poses, eroded by 3 px (edges of the scene against the sky are not the sky's flicker); the
  // UI bar at the bottom and the hint at the top are left out.
  const mask = new Uint8Array(w * h);
  for (let y = 40; y < h - 60; y++) for (let x = 3; x < w - 3; x++) {
    let ok = 1;
    for (let dy = -3; dy <= 3 && ok; dy++) for (let dx = -3; dx <= 3; dx++) {
      const j = (y + dy) * w + x + dx;
      if (!a.m[j] || !b.m[j]) { ok = 0; break; }
    }
    mask[y * w + x] = ok;
  }
  // Only the sky's pixels are kept per frame (a full Retina frame is 6 M pixels): luminance and
  // its 3x3 box mean.
  const idx = [];
  // Every 5th sky pixel: enough samples, a tenth of the memory.
  for (let i = 0; i < mask.length; i += 5) if (mask[i]) idx.push(i);
  const lumAt = (d, i) => 0.2126 * d[i * 3] + 0.7152 * d[i * 3 + 1] + 0.0722 * d[i * 3 + 2];
  const seq = [];
  for (let k = 0; k < frames; k++) {
    await page.evaluate((yaw) => window.__SKY_STEP__(yaw), yaw0 + rate * k);
    const { data } = await grab();
    const raw = new Float32Array(idx.length);
    const box = new Float32Array(idx.length);
    for (let n = 0; n < idx.length; n++) {
      const i = idx[n];
      raw[n] = lumAt(data, i);
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += lumAt(data, i + dy * w + dx);
      box[n] = s / 9;
    }
    seq.push({ raw, box });
  }
  const stats = (key) => {
    const vals = new Float32Array(idx.length * (frames - 2));
    let m = 0;
    for (let k = 1; k < frames - 1; k++) {
      const p = seq[k - 1][key], c = seq[k][key], n = seq[k + 1][key];
      for (let i = 0; i < idx.length; i++) vals[m++] = Math.abs(n[i] - 2 * c[i] + p[i]);
    }
    vals.sort();
    let sum = 0, over = 0;
    for (const v of vals) { sum += v; if (v > 8) over++; }
    const q = (p) => vals[Math.min(vals.length - 1, Math.floor(vals.length * p))] ?? 0;
    const n = Math.max(1, vals.length);
    return { mean: +(sum / n).toFixed(3), p99: +q(0.99).toFixed(2), p999: +q(0.999).toFixed(2), max: +(vals[vals.length - 1] ?? 0).toFixed(1), over8: +((over / n) * 100).toFixed(4) };
  };
  let skyPx = 0;
  for (let i = 0; i < mask.length; i++) skyPx += mask[i];
  console.log(JSON.stringify({ dist: path.basename(dist), scene, night, frames, rate, skyShare: +(skyPx / (w * h)).toFixed(3), raw: stats('raw'), box: stats('box') }));
} finally {
  await browser.close();
}
