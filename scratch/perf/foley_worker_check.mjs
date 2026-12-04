// Checks the rustle-bank worker starts, finishes all jobs (it closes itself after the last one),
// and the page logs no errors. Use: node scratch/perf/foley_worker_check.mjs <dist> [case] [workerUrlPart=foley]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName = 'classic-orbit', match = 'foley'] = process.argv.slice(2);
const { browser } = await launch();
try {
  const t0 = Date.now();
  const events = [];
  const { page } = await openCase(browser, path.resolve(distArg), caseName, {
    before: (p) => {
      p.on('worker', (w) => { if (w.url().includes(match)) { events.push(`start ${Date.now() - t0} ms`); w.on('close', () => events.push(`closed ${Date.now() - t0} ms`)); } });
      p.on('pageerror', (e) => events.push(`ERROR ${e.message}`));
    },
  });
  await page.waitForTimeout(4000);
  console.log(events.join('\n') || `no ${match} worker seen`);
} finally { await browser.close(); }
