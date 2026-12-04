// Chrome trace over the first `ms` of walking (W held): long events (> min ms) in every process and
// thread, so a hitch outside the page's JS (GPU process: pipeline builds, uploads) shows up.
// Use: node scratch/perf/trace_walk.mjs <dist> [case=classic-walk] [ms=600] [min=4]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName = 'classic-walk', msArg = '600', minArg = '4'] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  await page.waitForTimeout(1500);
  await browser.startTracing(page, { categories: ['toplevel', 'gpu', 'gpu.angle', 'disabled-by-default-gpu.service', 'devtools.timeline', 'v8', 'blink'] });
  await page.waitForTimeout(200);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(+msArg);
  await page.keyboard.up('KeyW');
  const buf = await browser.stopTracing();
  const { traceEvents } = JSON.parse(buf.toString());
  console.log(`${traceEvents.length} events, ${traceEvents.filter((e) => e.ph === "X").length} complete`);
  const names = new Map();
  for (const e of traceEvents) if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name);
  const t0 = Math.min(...traceEvents.filter((e) => e.ts).map((e) => e.ts));
  const long = traceEvents.filter((e) => e.ph === 'X' && e.dur / 1000 > +minArg);
  // Keep the leaf-most long events: drop an event if a long child on the same thread covers most of it.
  long.sort((a, b) => a.ts - b.ts);
  for (const e of long) console.log(`${((e.ts - t0) / 1000).toFixed(1).padStart(7)} ms  ${(e.dur / 1000).toFixed(1).padStart(6)} ms  ${(names.get(`${e.pid}:${e.tid}`) || e.tid).toString().padEnd(22)} ${e.name}${e.args?.data?.functionName ? ' ' + e.args.data.functionName : ''}`);
} finally { await browser.close(); }
