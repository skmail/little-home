// Finds the world height y at ground point (x,z) whose projection lands on image row v.
// Usage: node scratch/height.mjs "label:x,z,v" ...
import { project } from './proj.mjs';
for (const s of process.argv.slice(2)) {
  const [label, rest] = s.split(':'); const [x, z, v] = rest.split(',').map(Number);
  let lo = 0, hi = 12; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (project([x, m, z])[1] > v) lo = m; else hi = m; }
  const p = project([x, lo, z]); console.log(`${label}: (x=${x}, z=${z}) v=${v} -> y=${lo.toFixed(2)} (u=${p[0].toFixed(3)})`);
}
