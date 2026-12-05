// Shoots a built case from a camera placed in a named object's local frame (e.g. a portal).
// Use: node local_shot.mjs <dist> <case> <object> <out.png> cx,cy,cz tx,ty,tz [fov] [query]
import path from 'node:path';
import { launch, openCase } from '../perf/lib.mjs';
const [dist, caseName, name, out, c, t, fov = '30', query = ''] = process.argv.slice(2);
const { browser } = await launch();
const { page } = await openCase(browser, path.resolve(dist), caseName, { query });
await page.evaluate(({ name, c, t, fov }) => {
  const o = window.__SCENE__.getObjectByName(name);
  const T = window.__THREE__;
  const w = (v) => o.localToWorld(new T.Vector3(...v.split(',').map(Number))).toArray();
  window.__SET_CAMERA__(...w(c), ...w(t), +fov);
}, { name, c, t, fov });
await page.waitForTimeout(1500);
await page.screenshot({ path: out });
await browser.close();
