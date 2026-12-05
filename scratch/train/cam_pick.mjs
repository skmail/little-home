// Names what sits under screen points from a fixed camera. Use: [FRAME=objectName] node cam_pick.mjs <dist> <case> px py pz tx ty tz fov query ndcX,ndcY ...
// FRAME also gives each hit in that object's local space.
import path from 'node:path';
import { launch, openCase } from '../perf/lib.mjs';
const [dist, caseName, ...rest] = process.argv.slice(2);
const cam = rest.slice(0, 7).map(Number);
const query = rest[7];
const pts = rest.slice(8).map((p) => p.split(',').map(Number));
const { browser } = await launch();
const { page } = await openCase(browser, path.resolve(dist), caseName, { query });
const out = await page.evaluate(({ cam, pts, frame }) => {
  window.__SET_CAMERA__(...cam);
  const T = window.__THREE__, c = window.__CAMERA__;
  c.updateMatrixWorld();
  const rc = new T.Raycaster();
  return pts.map(([x, y]) => {
    rc.setFromCamera({ x, y }, c);
    const h = rc.intersectObject(window.__SCENE__, true).find((h) => h.object.visible && h.object.material && !h.object.isPoints);
    if (!h) return null;
    const names = []; for (let o = h.object; o; o = o.parent) names.push(o.name || o.type);
    const m = Array.isArray(h.object.material) ? h.object.material[0] : h.object.material;
    const f = frame && window.__SCENE__.getObjectByName(frame);
    const local = f ? f.worldToLocal(h.point.clone()).toArray().map((v) => +v.toFixed(3)) : undefined;
    return { local, path: names.join(' < '), inst: h.instanceId, mat: m.name || m.type, use: m.userData?.lookUse, p: h.point.toArray().map((v) => +v.toFixed(3)) };
  });
}, { cam, pts, frame: process.env.FRAME });
console.log(JSON.stringify(out, null, 1));
await browser.close();
