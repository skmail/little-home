// Self-test of `?solo=` (src/solo.ts) against a built dist, with the shared probe kit. For each case:
// ready time of the solo load against the full load of the same scene (wall time from launch, ms,
// both include the browser start), the named root present, the other section roots absent, mesh
// counts, a shot, zero page errors, zero navigations. Then a bad name: a console error that lists
// the valid names.
// Use: node scratch/lib/solo.selftest.mjs <distDir> [outDir=scratch/out/solo/shots]
import assert from 'node:assert/strict';
import path from 'node:path';
import { launch } from './probe.mjs';

const dist = process.argv[2];
const out = process.argv[3] || 'scratch/out/solo/shots';
const ROOTS = ['architecture', 'river', 'vegetation', 'life', 'rocketTower', 'sheepFlock'];
// The flock stays under its (otherwise empty) life root.
const ALLOWED = { sheepFlock: ['life'] };

const survey = (p) =>
  p.page.evaluate((roots) => {
    let meshes = 0;
    window.__SCENE__.traverse((o) => { if (o.isMesh) meshes++; });
    return { meshes, present: roots.filter((n) => window.__SCENE__.getObjectByName(n)) };
  }, ROOTS);

const timed = async (query) => {
  const t0 = Date.now();
  const p = await launch({ dist, query, clock: false });
  // Page time at ready (since navigation start): the load itself, without the browser start.
  return { p, ms: Date.now() - t0, pageMs: Math.round(await p.page.evaluate(() => performance.now())) };
};

const cases = [
  { scene: 'modern', solo: 'rocketTower', present: ['rocketTower'] },
  { scene: 'classic', solo: 'sheepFlock', present: ['sheepFlock'] },
];
for (const c of cases) {
  const full = await timed(`?probe&scene=${c.scene}`);
  const fullSurvey = await survey(full.p);
  await full.p.close();
  const solo = await timed(`?probe&scene=${c.scene}&solo=${c.solo}`);
  try {
    const s = await survey(solo.p);
    for (const n of c.present) assert.ok(s.present.includes(n), `${c.solo}: ${n} present`);
    for (const n of ROOTS.filter((r) => !c.present.includes(r) && !(ALLOWED[c.solo] ?? []).includes(r))) assert.ok(!s.present.includes(n), `${c.solo}: ${n} absent`);
    assert.ok(s.meshes < fullSurvey.meshes, 'fewer meshes than the full scene');
    await solo.p.shot(path.join(out, `${c.scene}-${c.solo}.png`));
    solo.p.assertClean();
    console.log(`ok ${c.scene} solo=${c.solo}: ready ${solo.pageMs} ms vs full ${full.pageMs} ms in page (${solo.ms} vs ${full.ms} ms from launch); meshes ${s.meshes} vs ${fullSurvey.meshes}; present ${s.present.join(',')}`);
  } finally {
    await solo.p.close();
  }
}

const bad = await timed('?probe&solo=nope');
try {
  const err = bad.p.errors.find((e) => e.kind === 'console' && e.text.includes('?solo: unknown name(s) nope'));
  assert.ok(err && err.text.includes('Valid:') && err.text.includes('sheepFlock'), 'bad name logs the valid names');
  console.log('ok bad name: ' + err.text);
} finally {
  await bad.p.close();
}
