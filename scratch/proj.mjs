// Camera projection helper: world <-> reference (u,v). Usage:
//   node scratch/proj.mjs un <y> u,v u,v ...   -> world x,z on the plane at height y
//   node scratch/proj.mjs pr x,y,z ...         -> u,v
const cam = { fov: 23.0, pos: [0, 13.65, 30.2], tgt: [0, 0.8, 0], aspect: 1024 / 571 };
const sub = (a, b) => a.map((v, i) => v - b[i]); const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return a.map(v => v / l); };
const f = norm(sub(cam.tgt, cam.pos)); const r = norm(cross(f, [0, 1, 0])); const up = cross(r, f);
const th = Math.tan((cam.fov * Math.PI / 180) / 2);
export function project(p) { const d = sub(p, cam.pos); const z = dot(d, f); return [0.5 + dot(d, r) / (z * th * cam.aspect) / 2, 0.5 - dot(d, up) / (z * th) / 2, z]; }
export function unproject(u, v, y) {
  const dx = (u - 0.5) * 2 * th * cam.aspect, dy = (0.5 - v) * 2 * th;
  const dir = [0, 1, 2].map(i => f[i] + r[i] * dx + up[i] * dy);
  const t = (y - cam.pos[1]) / dir[1]; return [cam.pos[0] + dir[0] * t, y, cam.pos[2] + dir[2] * t];
}
const [,, mode, ...rest] = process.argv[1].endsWith("proj.mjs") ? process.argv : [];
if (mode === 'un') { const y = +rest[0]; for (const s of rest.slice(1)) { const [u, v] = s.split(',').map(Number); const p = unproject(u, v, y); console.log(`${s} @y=${y} -> x=${p[0].toFixed(2)} z=${p[2].toFixed(2)}`); } }
if (mode === 'pr') for (const s of rest) { const p = project(s.split(',').map(Number)); console.log(`${s} -> u=${p[0].toFixed(3)} v=${p[1].toFixed(3)} depth=${p[2].toFixed(1)}`); }
