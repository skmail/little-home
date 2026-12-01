import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const candidates = [
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  process.env.HOME + '/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
];
const executablePath = candidates.find((p) => fs.existsSync(p));
const distDir = path.resolve('dist');
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const filePath = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
  if (!fs.existsSync(filePath)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--use-gl=angle', '--enable-webgl', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

// Intercept AudioContext creation to attach a passive AnalyserNode onto destination!
await page.addInitScript(() => {
  const OrigAC = window.AudioContext;
  window.__AUDIO_ANALYSER__ = null;
  window.__AUDIO_CTX__ = null;
  window.AudioContext = class extends OrigAC {
    constructor(opts) {
      super(opts);
      const analyser = this.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.7;
      window.__AUDIO_ANALYSER__ = analyser;
      window.__AUDIO_CTX__ = this;
      const origConnect = AudioNode.prototype.connect;
      const dest = this.destination;
      AudioNode.prototype.connect = function (target, ...rest) {
        if (target === dest) {
          origConnect.call(this, analyser);
        }
        return origConnect.call(this, target, ...rest);
      };
    }
  };
});

await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SCENE_READY__ === true, { timeout: 25000 });

const tStart = Date.now();
await page.click('button'); // Click 3D Audio toggle
await page.waitForTimeout(1600);
const initPlusWarmupMs = Date.now() - tStart;

const measureBands = async () => {
  return page.evaluate(() => {
    const a = window.__AUDIO_ANALYSER__;
    const c = window.__AUDIO_CTX__;
    if (!a || !c) return null;
    const freq = new Float32Array(a.frequencyBinCount);
    const time = new Float32Array(a.fftSize);
    a.getFloatFrequencyData(freq);
    a.getFloatTimeDomainData(time);
    let rmsSq = 0, peak = 0;
    for (let i = 0; i < time.length; i++) {
      const v = time[i];
      rmsSq += v * v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    const rms = Math.sqrt(rmsSq / time.length);
    const binHz = c.sampleRate / a.fftSize;
    const avgBandDb = (fMin, fMax) => {
      const i0 = Math.max(1, Math.floor(fMin / binHz));
      const i1 = Math.min(freq.length - 1, Math.ceil(fMax / binHz));
      let sumLin = 0, cnt = 0;
      for (let i = i0; i <= i1; i++) {
        sumLin += Math.pow(10, freq[i] / 10);
        cnt++;
      }
      return +(10 * Math.log10(Math.max(1e-12, sumLin / Math.max(1, cnt)))).toFixed(1);
    };
    return {
      state: c.state,
      sampleRate: c.sampleRate,
      rmsDb: +(20 * Math.log10(Math.max(1e-7, rms))).toFixed(1),
      peakDb: +(20 * Math.log10(Math.max(1e-7, peak))).toFixed(1),
      bandsDb: {
        sub_40_150: avgBandDb(40, 150),
        warm_150_500: avgBandDb(150, 500),
        liquidMid_500_2k: avgBandDb(500, 2000),
        presence_2k_5k: avgBandDb(2000, 5000),
        harshStatic_6k_18k: avgBandDb(6000, 18000),
      },
    };
  });
};

const heroSpec = await measureBands();
// Fly to Preset 3 (Bridge & Lower Waterfall)
await page.keyboard.press('3');
await page.waitForTimeout(1700);
const waterfallSpec = await measureBands();
// Fly to Preset 2 (Forest & Watermill)
await page.keyboard.press('2');
await page.waitForTimeout(1700);
const forestMillSpec = await measureBands();

console.log(JSON.stringify({
  initPlusWarmupMs,
  heroSpec,
  waterfallSpec,
  forestMillSpec,
  errors,
}, null, 2));

await browser.close();
server.close();
process.exit(errors.length > 0 ? 1 : 0);
