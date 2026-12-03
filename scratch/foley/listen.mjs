// Real app, real time: music muted (N), audio started, the walker stands 1.5 s (bed baseline), then
// holds W along a path: 3 s walk, 1.5 s stand, 2 s walk, 2 s stand. Records the master output and,
// separately, every rustle voice before its panner (a GainNode feeding an HRTF panner with
// refDistance 1). Writes master.wav / rustle.wav and prints levels.
// Use: node scratch/foley/listen.mjs <distDir> <scene> <x> <z> [yaw] [outDir]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const [distDir, scene, sx, sz] = [path.resolve(process.argv[2]), process.argv[3], +process.argv[4], +process.argv[5]];
const yaw = process.argv[6] ? +process.argv[6] : Math.PI * 1.5;
const outDir = path.resolve(process.argv[7] ?? 'scratch/foley/listen');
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
const muteRustle = !!process.env.MUTE_RUSTLE;
await page.addInitScript((muteRustle) => {
  const rec = (window.__REC__ = { master: [[], []], rustle: [], voices: [], t0: 0, sr: 0, on: false, ctx: null });
  const taps = new WeakMap();
  const tapFor = (ctx) => {
    let t = taps.get(ctx);
    if (t) return t;
    const mk = (ch, sink) => {
      const sp = ctx.createScriptProcessor(2048, ch, ch);
      sp.onaudioprocess = (e) => { if (!rec.on) return; for (let c = 0; c < ch; c++) sink[c].push(new Float32Array(e.inputBuffer.getChannelData(c))); };
      sp.connect(ctx.destination);
      return sp;
    };
    rec.sr = ctx.sampleRate;
    rec.ctx = ctx;
    const rustleSum = ctx.createGain();
    const rustleBox = [rec.rustle];
    rustleSum.connect(mk(1, rustleBox));
    t = { master: mk(2, rec.master), rustle: rustleSum };
    taps.set(ctx, t);
    return t;
  };
  const orig = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    const isRustle = this instanceof GainNode && dest instanceof PannerNode && dest.panningModel === 'HRTF' && dest.refDistance === 1;
    const r = isRustle && muteRustle ? dest : orig.call(this, dest, ...rest);
    if (dest instanceof AudioDestinationNode && !(this instanceof ScriptProcessorNode)) orig.call(this, tapFor(this.context).master);
    if (isRustle) {
      orig.call(this, tapFor(this.context).rustle);
      if (rec.on) rec.voices.push({ t: this.context.currentTime - rec.t0, gain: this.gain.value, x: dest.positionX.value, z: dest.positionZ.value });
    }
    return r;
  };
}, muteRustle);
await page.goto(`http://localhost:${server.address().port}/?probe=1&scene=${scene}&control=first`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__SCENE_READY__ === true && window.__FP__, null, { timeout: 120000 });
await page.keyboard.press('n');
await page.keyboard.press('x');
await page.waitForTimeout(3500);
await page.evaluate(([sx, sz, yaw]) => window.__FP__.setPose(sx, 2.2, sz, yaw, -0.32), [sx, sz, yaw]);
await page.waitForTimeout(600);
await page.evaluate(() => { const r = window.__REC__; r.on = true; r.t0 = r.ctx.currentTime; });
const marks = [];
const mark = async (k) => marks.push([k, await page.evaluate(() => window.__REC__.ctx.currentTime - window.__REC__.t0)]);
await mark('stand'); await page.waitForTimeout(1500);
await mark('walk'); await page.keyboard.down('w'); await page.waitForTimeout(3000); await page.keyboard.up('w');
await mark('stand'); await page.waitForTimeout(1500);
await mark('walk'); await page.keyboard.down('w'); await page.waitForTimeout(2000); await page.keyboard.up('w');
await mark('stand'); await page.waitForTimeout(2000);
await mark('end');
const data = await page.evaluate(() => {
  const r = window.__REC__; r.on = false;
  const cat = (arr) => { const n = arr.reduce((a, b) => a + b.length, 0); const o = new Float32Array(n); let k = 0; for (const b of arr) { o.set(b, k); k += b.length; } return Array.from(o); };
  return { sr: r.sr, L: cat(r.master[0]), R: cat(r.master[1]), rustle: cat(r.rustle), voices: r.voices, pos: window.__FP__.getState() };
});
await browser.close(); server.close();
const sr = data.sr;
const wav = (chs) => {
  const n = chs[0].length, c = chs.length, b = Buffer.alloc(44 + n * c * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * c * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(c, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * c * 2, 28); b.writeUInt16LE(c * 2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * c * 2, 40);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(chs[k][i] * 32767))), 44 + (i * c + k) * 2);
  return b;
};
fs.writeFileSync(path.join(outDir, 'master.wav'), wav([data.L, data.R]));
fs.writeFileSync(path.join(outDir, 'rustle.wav'), wav([data.rustle]));
const dbfs = (x, a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return 10 * Math.log10(s / Math.max(1, b - a) + 1e-12); };
const pk = (x, a, b) => { let m = 0; for (let i = a; i < b; i++) m = Math.max(m, Math.abs(x[i])); return 20 * Math.log10(m + 1e-9); };
const mono = data.L.map((v, i) => 0.5 * (v + data.R[i]));
console.log(`recorded ${(mono.length / sr).toFixed(1)} s at ${sr} Hz; walker ended at (${data.pos.x.toFixed(2)}, ${data.pos.z.toFixed(2)}); rustle voices ${data.voices.length}`);
for (let k = 0; k + 1 < marks.length; k++) {
  const [name, t] = marks[k], t1 = marks[k + 1][1];
  const a = Math.floor(t * sr), b = Math.min(mono.length, Math.floor(t1 * sr));
  const nv = data.voices.filter((v) => v.t >= t && v.t < t1).length;
  console.log(`${name.padEnd(5)} ${t.toFixed(1)}-${t1.toFixed(1)} s | master ${dbfs(mono, a, b).toFixed(1)} dB rms, peak ${pk(mono, a, b).toFixed(1)} | rustle (pre-pan) ${dbfs(data.rustle, a, Math.min(b, data.rustle.length)).toFixed(1)} dB rms, peak ${pk(data.rustle, a, Math.min(b, data.rustle.length)).toFixed(1)} | voices ${nv}`);
}
fs.writeFileSync(path.join(outDir, 'voices.json'), JSON.stringify({ marks, voices: data.voices }, null, 1));
