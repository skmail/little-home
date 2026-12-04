// Lights in the scene: type, parent chain, intensity, distance, castShadow, visible. Day or night.
// Use: node scratch/perf/lights_list.mjs <dist> <case>
import path from 'node:path';
import { launch, openCase } from './lib.mjs';
const [distArg, caseName] = process.argv.slice(2);
const { browser } = await launch();
try {
  const { page } = await openCase(browser, path.resolve(distArg), caseName);
  console.log((await page.evaluate(() => {
    const out = [];
    window.__SCENE__.traverse((o) => {
      if (!o.isLight) return;
      let vis = true; for (let p = o; p; p = p.parent) vis &&= p.visible;
      const chain = []; for (let p = o.parent; p && p !== window.__SCENE__; p = p.parent) chain.push(p.name || p.type);
      out.push(`${o.type.padEnd(16)} ${(o.name || '-').padEnd(18)} I ${o.intensity.toFixed(3).padStart(6)} d ${(o.distance ?? 0).toFixed(1)} vis ${vis} shadow ${o.castShadow} < ${chain.join(' < ')}`);
    });
    return out;
  })).join('\n'));
} finally { await browser.close(); }
