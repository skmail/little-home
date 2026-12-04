// Checks the walk grid's island-band shortcut: old (atan2 per cell) and new (band test first)
// give the same inside/outside decision on every one of the 512 x 512 cells.
const R = 8.62, M = 0.3, GRID = 512, HALF = 9.0, CELL = (HALF * 2) / GRID;
const radiusAt = (a) => R + (Math.sin(a * 5 + 0.6) * 0.08 + Math.cos(a * 11 - 0.3) * 0.05 + Math.sin(a * 19 + 1.2) * 0.03);
const rIn = R - M - 0.17, rOut = R - M + 0.17;
let diff = 0, band = 0;
for (let gj = 0; gj < GRID; gj++) {
  const z = -HALF + (gj + 0.5) * CELL;
  for (let gi = 0; gi < GRID; gi++) {
    const x = -HALF + (gi + 0.5) * CELL;
    const r2 = x * x + z * z;
    const rI = radiusAt(Math.atan2(z, x)) - M;
    const oldOut = r2 > rI * rI;
    let newOut;
    if (r2 > rOut * rOut) newOut = true;
    else if (r2 >= rIn * rIn) { band++; newOut = r2 > rI * rI; }
    else newOut = false;
    if (oldOut !== newOut) diff++;
  }
}
console.log(`cells ${GRID * GRID}, in band ${band}, decisions differing ${diff}`);
