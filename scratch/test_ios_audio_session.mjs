// iOS silent-switch fix probe: Chromium has no navigator.audioSession, so stub it and
// record the order of events. Pass = session set to "playback" before the first
// AudioContext opens, and the context runs after a canvas click.
import { chromium } from 'playwright-core';

const URL = process.argv[2] ?? 'http://localhost:5174/';
const browser = await chromium.launch({
  executablePath: process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  args: ['--autoplay-policy=user-gesture-required', '--use-angle=metal'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

await page.addInitScript(() => {
  const log = (window.__audioLog = []);
  let type = 'auto';
  Object.defineProperty(navigator, 'audioSession', {
    value: { get type() { return type; }, set type(v) { type = v; log.push('session=' + v); } },
  });
  const Native = window.AudioContext;
  window.__contexts = [];
  window.AudioContext = class extends Native {
    constructor(...a) { super(...a); log.push('context(session=' + type + ')'); window.__contexts.push(this); }
  };
});

await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.__contexts.length > 0, null, { timeout: 60000 });
await page.waitForTimeout(1500);
const box = await page.locator('canvas').first().boundingBox();
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
await page.waitForTimeout(1500);

const result = await page.evaluate(() => ({
  log: window.__audioLog,
  states: window.__contexts.map((c) => c.state),
}));
const firstContext = result.log.findIndex((l) => l.startsWith('context'));
const pass = result.log.indexOf('session=playback') !== -1
  && result.log.indexOf('session=playback') < firstContext
  && result.log.filter((l) => l.startsWith('context')).every((l) => l === 'context(session=playback)')
  && result.states.every((s) => s === 'running')
  && errors.length === 0;
console.log(JSON.stringify({ ...result, errors }, null, 1));
console.log(pass ? 'PASS' : 'FAIL');
await browser.close();
process.exit(pass ? 0 : 1);
