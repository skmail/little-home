// Sky contact sheet: each scene from the orbit start view and from the walker looking up toward
// the sun, with and without ?effect=amberink, at one or more night blends.
// Use: node scratch/sky/shots.mjs <dist> <out.jpg> [--night=0,0.5,1] [--scenes=classic,modern,train] [--effects=,amberink]
// Each row is one scene and view; each column one effect at one night blend.
import path from 'node:path';
import sharp from 'sharp';
import { launch, openCase, SCENES } from '../perf/lib.mjs';

const [dist, out] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flag = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
if (!dist || !out) throw new Error('use: node scratch/sky/shots.mjs <dist> <out.jpg> [--night=0] [--scenes=..] [--effects=,amberink]');
const nights = flag('night', '0').split(',').map(Number);
const scenes = flag('scenes', SCENES.join(',')).split(',');
const effects = flag('effects', ',amberink').split(',');
// orbit: the start view; sun: the walker facing the sun, looking up; edge: the walker at the plate's
// rim, looking out and down past it; low: an orbit camera far out near the plate's level.
const views = flag('views', 'orbit,sun').split(',');
const LOW = [0, 3.2, 27, 0, 0.5, 0, 45];
const W = Number(flag('w', 560)), H = Math.round(W * 0.65);

/** The walker on the spawn bridge, turned toward the sun and looking up (pitch in rad). */
async function sunPose(page) {
  await page.evaluate(() => {
    let sun = null;
    window.__SCENE__.traverse((o) => { if (o.isDirectionalLight && o.castShadow) sun = o; });
    const d = sun.position.clone().normalize();
    const yaw = Math.atan2(-d.x, -d.z);
    window.__SKY_POSE__ = [1.95, 1.56, 2.34, yaw, 0.42];
  });
}

const { browser } = await launch();
const rows = [];
try {
  for (const scene of scenes) {
    for (const view of views) {
      const row = [];
      for (const night of nights) {
        for (const effect of effects) {
          const caseName = `${scene}-${view === 'orbit' || view === 'low' ? 'orbit' : 'walk'}`;
          const { page } = await openCase(browser, path.resolve(dist), caseName, { query: effect ? `&effect=${effect}` : '' });
          if (night) await page.evaluate((e) => window.__SET_NIGHT__(e), night);
          if (view === 'sun') await sunPose(page);
          // The rim on the side away from the sun's azimuth (the far cloud sea is lit toward the sun).
          if (view === 'edge') await page.evaluate(() => { window.__SKY_POSE__ = [-7.9, 3, 2.2, 1.3, -0.55]; });
          // user: the pose of a player's report (modern, at the plate's rim, looking out and a little down).
          if (view === 'user') await page.evaluate(() => { window.__SKY_POSE__ = [-8.18, 1.35, 1.73, 2.06, -0.19]; });
          // below: the report of 2026-12-05 23:07 (modern, at the rim, looking out and down onto the clouds below).
          if (view === 'below') await page.evaluate(() => { window.__SKY_POSE__ = [4.175, 1.35, 7.243, -1.979, -0.237]; });
          // Every frame: the live loop eases toward day or night, so a mid blend must be held.
          await page.evaluate(({ view, night, LOW }) => {
            for (let k = 0; k < 90; k++) {
              if (night) window.__SET_NIGHT__(night);
              if (view === 'sun' || view === 'edge' || view === 'user' || view === 'below') window.__FP__.setPose(...window.__SKY_POSE__);
              else if (view === 'low') window.__SET_CAMERA__(...LOW);
              else window.__SET_CAMERA__(...window.__PROBE_CAM__);
              window.__STEP_FRAME__(10000 + k * (1000 / 60));
            }
          }, { view, night, LOW });
          const buf = await page.screenshot({ type: 'png' });
          await page.context().close();
          const label = `${scene} ${view} ${effect || 'default'} night ${night}`;
          const svg = Buffer.from(`<svg width="${W}" height="22"><rect width="${W}" height="22" fill="black" opacity="0.55"/><text x="8" y="16" font-family="Menlo" font-size="13" fill="white">${label}</text></svg>`);
          row.push(await sharp(buf).resize({ width: W, height: H, fit: 'cover' }).composite([{ input: svg, left: 0, top: 0 }]).png().toBuffer());
          console.log('shot', label);
        }
      }
      rows.push(row);
    }
  }
} finally {
  await browser.close();
}
const cols = rows[0].length;
const composite = rows.flatMap((row, r) => row.map((input, c) => ({ input, left: c * W, top: r * H })));
await sharp({ create: { width: cols * W, height: rows.length * H, channels: 3, background: '#000' } })
  .composite(composite).jpeg({ quality: 84 }).toFile(out);
console.log(out);
