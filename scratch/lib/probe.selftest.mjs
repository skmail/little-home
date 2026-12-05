// Self-test of probe.mjs against a built dist (classic scene, sheep flock).
// Use: node scratch/lib/probe.selftest.mjs <distDir> [outDir=scratch/out/lib/selftest]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './probe.mjs';

const dist = process.argv[2];
const out = process.argv[3] || 'scratch/out/lib/selftest';
const t0 = Date.now();
const p = await launch({ dist, query: '?probe' });
try {
  assert.ok(Date.now() - t0 < 90_000, 'ready within 90 s');
  console.log(`ok ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  const before = await p.instances('sculptedSheepFlock', ['aSheepAnim']);
  assert.ok(before.length > 0, 'flock has instances');
  assert.ok(before[0].attrs.aSheepAnim?.length === 4, 'aSheepAnim read');
  await p.step(30);
  const after = await p.instances('sculptedSheepFlock');
  const changed = after.some((s, i) => s.e.some((v, k) => v !== before[i].e[k]));
  assert.ok(changed, 'stepping 30 frames changes a sheep matrix');
  console.log(`ok ${before.length} sheep, a matrix changed after 30 frames`);

  const s = after[0].e;
  const pos = [s[12], s[13], s[14]];
  await p.hideExcept(['sheepFlock']);
  await p.setCamera([pos[0] + 2, pos[1] + 1, pos[2] + 2], pos, 30);
  const px = await p.project(pos);
  const { width, height } = p.page.viewportSize();
  assert.ok(px.visible && px.x >= 0 && px.x <= width && px.y >= 0 && px.y <= height, 'sheep projects inside viewport: ' + JSON.stringify(px));
  console.log(`ok project -> ${px.x.toFixed(0)}, ${px.y.toFixed(0)} in ${width}x${height}`);

  const file = await p.shot(path.join(out, 'shot.png'));
  assert.ok(fs.existsSync(file) && fs.statSync(file).size > 0, 'shot file non-empty');
  console.log(`ok shot ${fs.statSync(file).size} bytes`);

  p.assertClean();
  assert.equal(p.errors.filter((e) => e.kind === 'pageerror').length, 0, 'zero page errors');
  assert.equal(p.navigations, 0, 'zero navigations after load');
  console.log(`ok zero page errors, zero navigations (${p.errors.length} console errors, not asserted)`);
} finally {
  await p.close();
}
console.log('SELFTEST PASS');
