// One lap (52 s) of the train in the real app, walker standing at (x, z): logs every buffer
// voice start with its buffer length (the train's kinds differ by length), the loco position and
// the distance to the tunnel's rear (entry) portal. Writes lap.json.
// Use: node scratch/train/lap_events.mjs <distDir> <x> <z> <outDir>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [distDir, sx, sz, outDir] = [path.resolve(process.argv[2]), +process.argv[3], +process.argv[4], path.resolve(process.argv[5])];
fs.mkdirSync(outDir, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = path.join(distDir, p === '/' ? '/index.html' : p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f)); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const exe = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
await page.addInitScript(() => {
  const rec = (window.__REC__ = { L: [], R: [], perf0: 0, sr: 0 });
  const taps = new WeakMap();
  const conn = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    const r = conn.call(this, dest, ...rest);
    if (dest instanceof AudioDestinationNode && !(this instanceof ScriptProcessorNode) && !taps.has(this.context)) {
      const sp = this.context.createScriptProcessor(2048, 2, 2);
      sp.onaudioprocess = (e) => {
        if (!window.__LOG_ON__) return;
        if (!rec.perf0) rec.perf0 = performance.now() / 1000;
        rec.L.push(new Float32Array(e.inputBuffer.getChannelData(0))); rec.R.push(new Float32Array(e.inputBuffer.getChannelData(1)));
      };
      conn.call(sp, this.context.destination);
      taps.set(this.context, sp);
      rec.sr = this.context.sampleRate;
    }
    if (dest instanceof AudioDestinationNode && !(this instanceof ScriptProcessorNode)) conn.call(this, taps.get(this.context));
    return r;
  };
  const log = (window.__VOICES__ = []);
  const orig = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when = 0, ...rest) {
    if (window.__LOG_ON__ && this.buffer && !this.loop) {
      const e = window.__SCENE__?.getObjectByName('steamLocomotive')?.matrixWorld.elements;
      log.push({ t: performance.now() / 1000, when: when - this.context.currentTime, len: +this.buffer.duration.toFixed(3), x: e?.[12], y: e?.[13], z: e?.[14] });
    }
    return orig.call(this, when, ...rest);
  };
});
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=train&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 180000 });
await page.keyboard.press('n');
await page.keyboard.press('x');
await page.waitForTimeout(3000);
await page.evaluate(([x, z]) => window.__FP__.setPose(x, 3, z, 0, 0), [sx, sz]);
await page.waitForTimeout(1500);
await page.evaluate(() => { window.__LOG_ON__ = true; });
await page.waitForTimeout(52000);
const voices = await page.evaluate(() => window.__VOICES__);
const audio = await page.evaluate(() => {
  const r = window.__REC__;
  const cat = (arr) => { const n = arr.reduce((a, b) => a + b.length, 0); const o = new Float32Array(n); let k = 0; for (const b of arr) { o.set(b, k); k += b.length; } return Array.from(o); };
  return { sr: r.sr, perf0: r.perf0, L: cat(r.L), R: cat(r.R) };
});
{
  const n = audio.L.length, b = Buffer.alloc(44 + n * 4), sr = audio.sr;
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(audio.L[i] * 32767))), 44 + i * 4); b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(audio.R[i] * 32767))), 46 + i * 4); }
  fs.writeFileSync(path.join(outDir, 'master.wav'), b);
}
await browser.close(); server.close();
const SQUEAK_LENS = [1.205, 0.951, 1.249, 0.919, 1.047, 0.889];
const kind = (l) => (l === 0.26 ? 'chuff' : l === 0.32 ? 'clack' : l === 0.6 ? 'clackIron' : l === 0.18 ? 'clank' : l >= 1.85 && l <= 2.05 ? 'whistle' : SQUEAK_LENS.includes(l) ? 'squeak' : 'other');
const rear = [5.94, 2.06, -3.02];
const counts = {};
for (const v of voices) { v.kind = kind(v.len); counts[v.kind] = (counts[v.kind] || 0) + 1; v.toRear = Math.hypot(v.x - rear[0], v.z - rear[2]); }
console.log('voices per kind over one lap:', JSON.stringify(counts));
for (const v of voices.filter((v) => v.kind === 'whistle' || v.kind === 'squeak')) console.log(`${v.kind.padEnd(8)} t ${v.t.toFixed(1)} len ${v.len} loco (${v.x.toFixed(2)}, ${v.z.toFixed(2)}) to rear portal ${v.toRear.toFixed(2)}`);
const chuffs = voices.filter((v) => v.kind === 'chuff');
const gaps = chuffs.slice(1).map((v, i) => v.t + v.when - (chuffs[i].t + chuffs[i].when));
gaps.sort((a, b) => a - b);
console.log(`chuff spacing on the audio clock: median ${(gaps[gaps.length >> 1] * 1000).toFixed(1)} ms, p5 ${(gaps[Math.floor(gaps.length * 0.05)] * 1000).toFixed(1)}, p95 ${(gaps[Math.floor(gaps.length * 0.95)] * 1000).toFixed(1)}`);
fs.writeFileSync(path.join(outDir, 'lap.json'), JSON.stringify({ perf0: audio.perf0, voices }));
