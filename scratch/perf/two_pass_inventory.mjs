// Meshes three draws in two passes (transparent + DoubleSide + !forceSinglePass), per scene.
// Use: node scratch/perf/two_pass_inventory.mjs <dist> [case...]
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, ...cases] = process.argv.slice(2);
const { browser } = await launch();
try {
  for (const c of cases.length ? cases : ['classic-orbit', 'modern-orbit', 'train-orbit']) {
    const { page } = await openCase(browser, path.resolve(distArg), c);
    console.log(c, JSON.stringify(await page.evaluate(() => {
      const rows = {};
      window.__SCENE__.traverse((o) => {
        if (!o.material || Array.isArray(o.material)) return;
        const m = o.material;
        if (m.transparent && m.side === 2 && !m.forceSinglePass) {
          const k = `${m.type}:${(m.customProgramCacheKey && String(m.customProgramCacheKey()).slice(0, 24)) || m.name}#${m.id}`;
          (rows[k] ??= []).push(`${o.name || o.type}${o.visible ? '' : '(hidden)'}${o.onBeforeRender.toString().length > 20 ? '(onBeforeRender)' : ''}`);
        }
      });
      return rows;
    }), null, 1));
    await page.context().close();
  }
} finally { await browser.close(); }
