// Loads each case and prints every page error and console warning/error (workers included).
// Use: node scratch/perf/console_check.mjs <dist> [case,case,...]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, list = 'classic-orbit,modern-orbit,train-orbit,classic-walk'] = process.argv.slice(2);
const { browser } = await launch();
try {
  for (const c of list.split(',')) {
    const msgs = [];
    const watch = (src) => (m) => { if (m.type() === 'error' || m.type() === 'warning') msgs.push(`${src} ${m.type()}: ${m.text().slice(0, 200)}`); };
    const { page } = await openCase(browser, path.resolve(distArg), c, {
      before: (p) => {
        p.on('console', watch('page'));
        p.on('pageerror', (e) => msgs.push(`pageerror: ${e.message}`));
        p.on('worker', (w) => w.on('console', watch('worker')));
      },
    });
    await page.waitForTimeout(3000);
    console.log(`${c}: ${msgs.length} messages`);
    for (const m of msgs) console.log('  ' + m);
    await page.close();
  }
} finally { await browser.close(); }
