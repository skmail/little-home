// Shoots a built case from a fixed camera (e.g. the camera of a [from game] debug report).
// Use: node scratch/train/cam_shot.mjs <dist> <case> <out.png> px py pz tx ty tz fov [query]
import path from 'node:path';
import { launch, openCase } from '../perf/lib.mjs';
const [dist, caseName, out, ...rest] = process.argv.slice(2);
const cam = rest.slice(0, 7).map(Number);
const query = rest[7] ?? '';
const { browser } = await launch();
const { page } = await openCase(browser, path.resolve(dist), caseName, { query });
await page.evaluate((cam) => window.__SET_CAMERA__(...cam), cam);
await page.waitForTimeout(1500);
await page.screenshot({ path: out });
await browser.close();
