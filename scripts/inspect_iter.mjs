import { execFileSync } from 'node:child_process';

const imgPath = process.argv[2] || 'renders/latest.png';
const run = (title, script, args) => {
  console.log(`\n========== ${title} ==========`);
  const out = execFileSync('node', [script, ...args], { encoding: 'utf8' });
  console.log(out.trim());
};

run('GLOBAL & GRID COMPARE', 'tools/compare.mjs', [imgPath, 'renders']);
run('ERROR DECOMPOSITION (LOW vs HIGH FREQ + SIGNED BIAS)', 'scripts/tools/error_decomp.mjs', [imgPath, 'renders/diag']);
run('SILHOUETTE IoU & EXACT PIXEL SHIFT', 'scripts/tools/silhouette_iou.mjs', [imgPath]);
run('TEXTURE & COLOR STATS PER ZONE', 'scripts/tools/texture_stats.mjs', [imgPath]);
run('1:1 ZOOM CROPS', 'scripts/tools/zoom_crops.mjs', [imgPath, 'renders/diag/crops']);
