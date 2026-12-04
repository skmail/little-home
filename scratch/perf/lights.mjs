// Lists the lights in a case's scene and the light counts the programs were compiled with.
import path from 'node:path';
import { buildDist, launch, openCase } from './lib.mjs';
const [caseName, distArg] = process.argv.slice(2);
const dist = distArg ? path.resolve(distArg) : buildDist();
const { browser } = await launch();
try {
  const { page } = await openCase(browser, dist, caseName);
  console.log(JSON.stringify(await page.evaluate(() => {
    const out = [];
    window.__SCENE__.traverse((o) => { if (o.isLight) out.push(`${o.type} ${o.name} vis=${o.visible} I=${o.intensity.toFixed(2)} shadow=${o.castShadow} dist=${o.distance ?? ''}`); });
    const st = window.__RENDERER__.info;
    return { lights: out, programs: st.programs.length };
  }), null, 1));
} finally { await browser.close(); }
