import { execFileSync } from 'node:child_process';

const tag = process.argv[2] || 'latest';
const outFile = `renders/${tag}.png`;
const frames = process.argv[3] || '45';
const size = process.argv[4] || '1024x571';

const renOut = execFileSync('node', ['tools/render.mjs', outFile, frames, size], { encoding: 'utf8' });
console.log('=== RENDER & PERF ===');
console.log(renOut.trim());

const cmpOut = execFileSync('node', ['tools/compare.mjs', outFile, 'renders'], { encoding: 'utf8' });
console.log('=== COMPARISON ===');
console.log(cmpOut.trim());
