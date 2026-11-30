import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const outDir = "scratch/closeups";
fs.mkdirSync(outDir, { recursive: true });
const distDir = path.resolve('dist');
const mimeTypes = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };
const candidates = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const executablePath = candidates.find(p => fs.existsSync(p));

// Shots from the command line: name:px,py,pz:tx,ty,tz[:fov]
const shots = process.argv.slice(2).map((a) => { const [name, p, t, fov] = a.split(":"); return { name, pos: p.split(",").map(Number), target: t.split(",").map(Number), fov: fov ? Number(fov) : 23 }; });

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
});
try {
  // VIEW=1800x1300 shoots at another size (a Retina window has a tall render target; blur radius is in pixels of it).
  const [vw, vh] = (process.env.VIEW || '900x700').split('x').map(Number);
  const page = await (await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: 1 })).newPage();
  await page.route('http://scene.local/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const filePath = path.join(distDir, pathname === '/' ? '/index.html' : pathname);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      await route.fulfill({ status: 200, contentType: mimeTypes[path.extname(filePath)] || 'application/octet-stream', body: fs.readFileSync(filePath) });
    } else await route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.goto('http://scene.local/?capture=1', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 15000 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

  // DOF=<strength> shoots with the live lens strength (capture mode uses 0.45).
  if (process.env.DOF) await page.evaluate((v) => { window.__LENS__.uDofStrength.value = v; }, Number(process.env.DOF));

  // LENS="uAperture=1,uMaxCoc=0.03" overrides lens uniforms for an experiment.
  if (process.env.LENS) await page.evaluate((pairs) => { for (const [k, v] of pairs) window.__LENS__[k].value = v; }, process.env.LENS.split(',').map((kv) => { const [k, v] = kv.split('='); return [k, Number(v)]; }));
  // HIDE="name1,name2" hides scene objects by name (to find which object makes an artefact).
  if (process.env.HIDE) await page.evaluate((names) => { window.__SCENE__.traverse((o) => { if (names.includes(o.name)) o.visible = false; }); }, process.env.HIDE.split(','));

  for (const s of shots) {
    await page.evaluate(({ pos, target, fov }) => {
      const cam = window.__CAMERA__;
      cam.position.set(pos[0], pos[1], pos[2]);
      cam.lookAt(target[0], target[1], target[2]);
      cam.fov = fov; cam.updateProjectionMatrix();
      window.__RENDER_FRAME__();
    }, s);
    await page.screenshot({ path: path.join(outDir, `${s.name}.png`), type: 'png' });
  }
  console.log(`Saved ${shots.length} close-ups to ${outDir}`);
} finally {
  await browser.close();
}
