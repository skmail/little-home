// Times two exact-weld loops on castle-sized data (151,200 vertices, 9 floats, ~6 copies of each).
// Use: node scratch/perf/weld_bench.mjs
const U = 25500, N = 151200, S = [3, 3, 3];
const uniq = S.map((s) => Float32Array.from({ length: U * s }, () => Math.random()));
const pick = Uint32Array.from({ length: N }, (_, i) => (i * 7919) % U);
const attrs = S.map((s, k) => { const a = new Float32Array(N * s); for (let i = 0; i < N; i++) for (let c = 0; c < s; c++) a[i * s + c] = uniq[k][pick[i] * s + c]; return a; });

function weldA(attrs) { // current: per-attribute views + closure compare
  const words = attrs.map((a) => new Uint32Array(a.buffer));
  const count = N; let cap = 1; while (cap < count * 2) cap <<= 1;
  const table = new Int32Array(cap).fill(-1); const remap = new Uint32Array(count); const firstOf = [];
  const same = (i, j) => { for (let k = 0; k < words.length; k++) { const w = words[k], s = S[k]; for (let c = 0; c < s; c++) if (w[i * s + c] !== w[j * s + c]) return false; } return true; };
  for (let i = 0; i < count; i++) {
    let h = 0x811c9dc5;
    for (let k = 0; k < words.length; k++) { const w = words[k], s = S[k]; for (let c = 0; c < s; c++) h = Math.imul(h ^ w[i * s + c], 0x01000193); }
    let slot = (h >>> 0) & (cap - 1);
    for (;;) { const u = table[slot]; if (u < 0) { table[slot] = firstOf.length; remap[i] = firstOf.length; firstOf.push(i); break; } if (same(firstOf[u], i)) { remap[i] = u; break; } slot = (slot + 1) & (cap - 1); }
  }
  return firstOf.length;
}
function weldB(attrs) { // packed key rows of W words, typed first-of table
  const W = S.reduce((a, b) => a + b, 0);
  const key = new Uint32Array(N * W);
  let off = 0;
  for (let k = 0; k < attrs.length; k++) { const w = new Uint32Array(attrs[k].buffer), s = S[k]; for (let i = 0; i < N; i++) for (let c = 0; c < s; c++) key[i * W + off + c] = w[i * s + c]; off += s; }
  let cap = 1; while (cap < N * 2) cap <<= 1;
  const table = new Int32Array(cap).fill(-1); const remap = new Uint32Array(N); const firstOf = new Uint32Array(N); let unique = 0;
  for (let i = 0; i < N; i++) {
    const b = i * W; let h = 0x811c9dc5;
    for (let c = 0; c < W; c++) h = Math.imul(h ^ key[b + c], 0x01000193);
    let slot = (h >>> 0) & (cap - 1);
    for (;;) {
      const u = table[slot];
      if (u < 0) { table[slot] = unique; remap[i] = unique; firstOf[unique++] = i; break; }
      const bj = firstOf[u] * W; let c = 0; while (c < W && key[bj + c] === key[b + c]) c++;
      if (c === W) { remap[i] = u; break; }
      slot = (slot + 1) & (cap - 1);
    }
  }
  return unique;
}
for (const [n, f] of [['A', weldA], ['B', weldB], ['A', weldA], ['B', weldB]]) { const t = performance.now(); const u = f(attrs); console.log(n, u, (performance.now() - t).toFixed(1), 'ms'); }
