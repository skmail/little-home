// Shoots default vs effect from a camera placed near a named wood mesh (walking distance) in a case.
// Use: node near.mjs <dist> <case> <effect> <out.png> [ndcX ndcY dist]
import path from 'node:path';
import sharp from 'sharp';
import { launch, openCase } from '../../perf/lib.mjs';
const [dist, caseName, effect, out, px = '360', py = '370', back = '0.35'] = process.argv.slice(2);
const { browser } = await launch();
const shots = [];
let cam = null;
for (const q of ['', `&effect=${effect}`]) {
  const { page } = await openCase(browser, path.resolve(dist), caseName, { query: q });
  const r = await page.evaluate(({ cam, px, py, back }) => {
    const T = window.__THREE__;
    const c = window.__CAMERA__;
    if (!cam) {
      window.__SET_CAMERA__(...window.__PROBE_CAM__);
      c.updateMatrixWorld();
      const rc = new T.Raycaster();
      rc.setFromCamera({ x: px / 800 * 2 - 1, y: -(py / 520 * 2 - 1) }, c);
      const hit = rc.intersectObject(window.__SCENE__, true).find((h) => h.object.visible && h.object.material && !h.object.isPoints && h.object.name !== 'particleField');
      const p = hit.point;
      const d = p.clone().sub(c.position);
      const L = d.length();
      const eye = c.position.clone().add(d.multiplyScalar(1 - Number(back) / L * 1));
      cam = [eye.x, eye.y, eye.z, p.x, p.y, p.z, c.fov];
    }
    for (let k = 0; k < 90; k++) {
      window.__SET_CAMERA__(...cam);
      window.__STEP_FRAME__(10000 + k * (1000 / 60));
    }
    return cam;
  }, { cam, px: Number(px), py: Number(py), back });
  cam = r;
  shots.push(await sharp(await page.screenshot({ type: 'png' })).resize({ width: 800 }).png().toBuffer());
  await page.context().close();
}
await browser.close();
const h = (await sharp(shots[0]).metadata()).height;
await sharp({ create: { width: 1600, height: h, channels: 3, background: '#000' } }).composite([{ input: shots[0], left: 0, top: 0 }, { input: shots[1], left: 800, top: 0 }]).jpeg({ quality: 85 }).toFile(out);
console.log(out, JSON.stringify(cam));
