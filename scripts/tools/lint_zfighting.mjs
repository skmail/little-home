#!/usr/bin/env node
/**
 * Z-Fighting Linter for Procedural 3D Scene Reconstruction.
 * See ~/.agents/skills/3d-scene/scripts/lint_zfighting.mjs for full documentation.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadDep, parseFlags } from './_deps.mjs';

const { flags } = parseFlags(process.argv.slice(2));
const outDir = flags.out || 'renders/diag';
const pixelDiffThreshold = Number(flags.threshold || 12);
const minClusterPixels = Number(flags.minCluster || 6);

if (!flags.src && !flags.dist && !(flags.imgA && flags.imgB)) {
  console.error(
    'Usage:\n' +
    '  node lint_zfighting.mjs --src=<srcDir> [--dist=<distDir> --ref=<refPath>] [--out=<outDir>] [--fail-on-error]\n' +
    '  node lint_zfighting.mjs --imgA=<basePng> --imgB=<perturbedPng> [--out=<outDir>] [--fail-on-error]'
  );
  process.exit(1);
}

const report = {
  summary: { errors: 0, warnings: 0, pass: true },
};

function addCounts(findings) {
  for (const f of findings) {
    if (f.severity === 'error') report.summary.errors++;
    else if (f.severity === 'warning') report.summary.warnings++;
  }
}

function walkSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(full, out);
    else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function lineNumberAt(text, idx) {
  let line = 1;
  for (let i = 0; i < idx; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function runStaticLint(srcDir) {
  const files = walkSourceFiles(srcDir);
  const findings = [];
  const allText = files.map(f => ({ file: f, text: fs.readFileSync(f, 'utf8') }));
  const usesLogDepth = allText.some(({ text }) => /logarithmicDepthBuffer\s*:\s*true/.test(text));

  for (const { file, text } of allText) {
    const rel = path.relative(process.cwd(), file);

    const camRe = /new\s+(?:THREE\.)?PerspectiveCamera\s*\(([^;{}]{1,220})\)/g;
    for (const m of text.matchAll(camRe)) {
      const args = m[1].split(',').map(s => s.trim());
      if (args.length >= 4) {
        const near = Number(args[2]);
        const far = Number(args[3]);
        if (Number.isFinite(near) && near > 0 && near < 0.05 && !usesLogDepth) {
          findings.push({
            rule: 'camera-tiny-near',
            severity: 'warning',
            file: rel,
            line: lineNumberAt(text, m.index),
            message: `PerspectiveCamera near=${near} is very small (<0.05) without logarithmicDepthBuffer; this severely reduces midground/background depth precision.`,
          });
        }
        if (Number.isFinite(near) && Number.isFinite(far) && near > 0 && far / near > 5000 && !usesLogDepth) {
          findings.push({
            rule: 'camera-depth-ratio',
            severity: far / near > 20000 ? 'error' : 'warning',
            file: rel,
            line: lineNumberAt(text, m.index),
            message: `PerspectiveCamera far/near ratio is ${Math.round(far / near)} (near=${near}, far=${far}) without logarithmicDepthBuffer; tighten near/far to prevent z-fighting.`,
          });
        }
      }
    }

    const polyRe = /polygonOffset\s*:\s*true\b/g;
    for (const m of text.matchAll(polyRe)) {
      const windowSlice = text.slice(Math.max(0, m.index - 120), Math.min(text.length, m.index + 260));
      const factorMatch = windowSlice.match(/polygonOffsetFactor\s*:\s*([+-]?\d*\.?\d+)/);
      const unitsMatch = windowSlice.match(/polygonOffsetUnits\s*:\s*([+-]?\d*\.?\d+)/);
      const fVal = factorMatch ? Number(factorMatch[1]) : 0;
      const uVal = unitsMatch ? Number(unitsMatch[1]) : 0;
      if (fVal === 0 && uVal === 0) {
        findings.push({
          rule: 'polygon-offset-noop',
          severity: 'warning',
          file: rel,
          line: lineNumberAt(text, m.index),
          message: 'polygonOffset: true is set without a non-zero polygonOffsetFactor or polygonOffsetUnits (no effect on z-fighting).',
        });
      }
    }

    const matRe = /new\s+(?:THREE\.)?Mesh(?:Standard|Physical|Lambert|Phong|Basic)Material\s*\(\s*\{([\s\S]{0,600}?)\}\s*\)/g;
    for (const m of text.matchAll(matRe)) {
      const body = m[1];
      if (/side\s*:\s*(?:THREE\.)?DoubleSide/.test(body) && /alphaTest\s*:/.test(body)) {
        findings.push({
          rule: 'doubleside-alphatest',
          severity: 'warning',
          file: rel,
          line: lineNumberAt(text, m.index),
          message: 'DoubleSide combined with alphaTest flips backface normals and often causes dark-hole or coplanar card artifacts; prefer explicit front+back faces with FrontSide and shared upward/dome normals.',
        });
      }
    }

    const hasPolyOffsetInFile = /polygonOffset\s*:\s*true/.test(text);
    const hasFlatGeom = /(?:PlaneGeometry|CircleGeometry|RingGeometry)\s*\(/.test(text);
    if (hasFlatGeom && !hasPolyOffsetInFile) {
      const yMap = new Map();
      const posYRe = /\.position\.y\s*=\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*;/g;
      for (const m of text.matchAll(posYRe)) {
        const yVal = Number(m[1]);
        if (!Number.isFinite(yVal)) continue;
        const key = yVal.toFixed(4);
        if (!yMap.has(key)) yMap.set(key, []);
        yMap.get(key).push(lineNumberAt(text, m.index));
      }
      for (const [yKey, lines] of yMap.entries()) {
        if (lines.length >= 2) {
          findings.push({
            rule: 'coplanar-plane-y',
            severity: 'warning',
            file: rel,
            line: lines[0],
            message: `Multiple placements at identical literal position.y = ${yKey} (lines ${lines.join(', ')}) in a file using Plane/Circle/RingGeometry without polygonOffset.`,
          });
        }
      }
    }

    // --- Texture Flicker / Temporal Aliasing Static Rules ---
    // 1. Alpha-cutout materials without alphaToCoverage flicker as binary 1-pixel pops during camera motion.
    for (const m of text.matchAll(matRe)) {
      const body = m[1];
      if (/alphaTest\s*:\s*(?:0?\.\d+)/.test(body) && !/alphaToCoverage\s*:\s*true/.test(body)) {
        findings.push({
          rule: 'alpha-test-no-a2c',
          severity: 'warning',
          file: rel,
          line: lineNumberAt(text, m.index),
          message: 'Material uses alphaTest without alphaToCoverage: true; binary alpha cutouts shimmer during camera motion under MSAA.',
        });
      }
    }

    // 2. CanvasTexture / DataTexture with disabled mipmaps or non-mipmapped minFilter flickers at distance.
    const texDisableMipRe = /\.generateMipmaps\s*=\s*false\b/g;
    for (const m of text.matchAll(texDisableMipRe)) {
      const slice = text.slice(Math.max(0, m.index - 200), Math.min(text.length, m.index + 200));
      if (!/RenderTarget|DepthTexture|shadow|LUT|data/i.test(slice)) {
        findings.push({
          rule: 'texture-no-mipmaps',
          severity: 'warning',
          file: rel,
          line: lineNumberAt(text, m.index),
          message: 'Texture disables generateMipmaps=false; non-mipmapped color/bump textures cause severe distance shimmering.',
        });
      }
    }

    // 3. Nyquist detail-fade cutoffs above 0.30 cycles/pixel allow sub-pixel procedural noise to sparkle/flicker.
    const nyqRe = /smoothstep\s*\(\s*([0-9]*\.?[0-9]+)\s*,\s*([0-9]*\.?[0-9]+)\s*,\s*\w*(?:Pix|pix|Fw|fw)\w*\s*\*/g;
    for (const m of text.matchAll(nyqRe)) {
      const hi = Number(m[2]);
      if (Number.isFinite(hi) && hi > 0.30) {
        findings.push({
          rule: 'nyquist-fade-too-wide',
          severity: 'warning',
          file: rel,
          line: lineNumberAt(text, m.index),
          message: `Procedural Nyquist fadeout upper bound is ${hi} (>0.30); tighten to <=0.25 (e.g. smoothstep(0.07, 0.22, pixSize * freq)) to prevent sub-pixel shimmer.`,
        });
      }
    }

    // 4. Custom fragment shaders with repeating fract()/mod()/step() or narrow fixed smoothstep() without fwidth AA.
    if (/fragmentShader/.test(text) && !/FullScreenQuad|EffectComposer|ShaderPass|LensBlurPass/.test(text)) {
      // Check hard binary step() on procedural signals inside fragment shader sections
      const fragIdx = text.indexOf('fragmentShader');
      const fragSlice = text.slice(fragIdx);
      const stepRe = /\bstep\s*\(\s*(0?\.\d+)\s*,\s*([a-zA-Z_]\w*)\s*\)/g;
      for (const m of fragSlice.matchAll(stepRe)) {
        const thresh = Number(m[1]);
        const varName = m[2];
        // Ignore pure per-cell discrete hash IDs (h1, h2, h3, ms.y, etc.) used for palette selection
        if (/^(?:h\d|hash|rnd|seed|id|idx|ms)/i.test(varName)) continue;
        if (thresh > 0.05 && thresh < 0.95) {
          findings.push({
            rule: 'hard-step-in-shader',
            severity: 'warning',
            file: rel,
            line: lineNumberAt(text, fragIdx + m.index),
            message: `Hard binary step(${m[1]}, ${varName}) in fragment shader creates 1-pixel aliasing edges; replace with fwidth-widened smoothstep.`,
          });
        }
      }

      // Check procedural pattern blocks with repeating fract() (excluding lattice noise `fract(p)` / hash / time phase) lacking fwidth()
      const hasFwidth = /\bfwidth\s*\(/.test(fragSlice);
      const periodicRe = /\bfract\s*\(\s*(?!p\s*\)|p\s*\*|p\.x|\(p\.x|ph\b)[a-zA-Z_]\w*(?:Coord|Uv|uv|Local|Phase|Row|Col)?\s*\)/;
      const pm = fragSlice.match(periodicRe);
      if (pm && !hasFwidth) {
        findings.push({
          rule: 'unfiltered-procedural-edge',
          severity: 'warning',
          file: rel,
          line: lineNumberAt(text, fragIdx + pm.index),
          message: 'Fragment shader evaluates periodic fract() procedural pattern without fwidth() anti-aliasing; widen transitions with pre-fract fwidth() and fade sub-pixel features.',
        });
      }

      // Function-scoped check: procedural pattern evaluators (non-Hash/Noise/Fbm) with fract() must accept/use fwidth AA
      const glslFnRe = /\b(?:float|vec[234])\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)\s*\{/g;
      for (const fm of fragSlice.matchAll(glslFnRe)) {
        const fnName = fm[1];
        const fnParams = fm[2];
        if (/hash|noise|fbm|main|sample|weight|fade/i.test(fnName)) continue;
        // Extract balanced function body
        let depth = 1;
        let idx = fm.index + fm[0].length;
        const startIdx = idx;
        while (idx < fragSlice.length && depth > 0) {
          const ch = fragSlice[idx];
          if (ch === '{') depth++;
          else if (ch === '}') depth--;
          idx++;
        }
        const fnBody = fragSlice.slice(startIdx, idx - 1);
        if (/\bfract\s*\(/.test(fnBody) && !/\b(?:fwidth|dFdx|dFdy)\s*\(/.test(fnBody) && !/\b(?:fw|aa|pixSize|filterWidth)\b/i.test(fnParams)) {
          findings.push({
            rule: 'unfiltered-procedural-edge',
            severity: 'warning',
            file: rel,
            line: lineNumberAt(text, fragIdx + fm.index),
            message: `GLSL function "${fnName}" uses periodic fract() pattern without fwidth() or filter-width anti-aliasing (causes distance moire/flickering).`,
          });
        }
      }
    }
  }

  addCounts(findings);
  return { filesScanned: files.length, findings };
}

async function analyzeImagePair(bufA, bufB, W, H, maskPath) {
  const sharp = await loadDep('sharp');
  const N = W * H;
  const changed = new Uint8Array(N);
  const diffMag = new Float32Array(N);
  let changedPixels = 0;

  for (let i = 0; i < N; i++) {
    const i3 = i * 3;
    const d = (
      Math.abs(bufA[i3] - bufB[i3]) +
      Math.abs(bufA[i3 + 1] - bufB[i3 + 1]) +
      Math.abs(bufA[i3 + 2] - bufB[i3 + 2])
    ) / 3;
    diffMag[i] = d;
    if (d >= pixelDiffThreshold) {
      changed[i] = 1;
      changedPixels++;
    }
  }

  const visited = new Uint8Array(N);
  const clusters = [];
  const queue = new Int32Array(N);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = y * W + x;
      if (!changed[idx] || visited[idx]) continue;

      let head = 0, tail = 0;
      queue[tail++] = idx;
      visited[idx] = 1;

      let minX = x, maxX = x, minY = y, maxY = y;
      let count = 0, sumDiff = 0, edgeTransitions = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % W;
        const cy = (cur - cx) / W;
        count++;
        sumDiff += diffMag[cur];
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx + 1 < W && changed[cur + 1] === 0) edgeTransitions++;
        if (cy + 1 < H && changed[cur + W] === 0) edgeTransitions++;

        for (let dy = -2; dy <= 2; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= H) continue;
          const row = ny * W;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= W) continue;
            const nIdx = row + nx;
            if (changed[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }

      if (count >= minClusterPixels) {
        clusters.push({
          pixels: count,
          meanDiff: +(sumDiff / count).toFixed(1),
          stripeRatio: +(edgeTransitions / count).toFixed(2),
          bboxPx: [minX, minY, maxX, maxY],
          roiUV: [
            +(minX / W).toFixed(3),
            +(minY / H).toFixed(3),
            +((maxX + 1) / W).toFixed(3),
            +((maxY + 1) / H).toFixed(3),
          ],
        });
      }
    }
  }

  clusters.sort((a, b) => b.pixels - a.pixels);

  const vis = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const i3 = i * 3;
    if (changed[i]) {
      const k = Math.min(1, diffMag[i] / 60);
      vis[i3] = 255;
      vis[i3 + 1] = Math.round(40 + 215 * k);
      vis[i3 + 2] = Math.round(220 * (1 - k * 0.7));
    } else {
      vis[i3] = Math.round(bufA[i3] * 0.35);
      vis[i3 + 1] = Math.round(bufA[i3 + 1] * 0.35);
      vis[i3 + 2] = Math.round(bufA[i3 + 2] * 0.35);
    }
  }

  for (const cl of clusters.slice(0, 12)) {
    const [x0, y0, x1, y1] = cl.bboxPx;
    const bx0 = Math.max(0, x0 - 2), bx1 = Math.min(W - 1, x1 + 2);
    const by0 = Math.max(0, y0 - 2), by1 = Math.min(H - 1, y1 + 2);
    for (let x = bx0; x <= bx1; x++) {
      for (const y of [by0, by1]) {
        const i3 = (y * W + x) * 3;
        vis[i3] = 255; vis[i3 + 1] = 60; vis[i3 + 2] = 60;
      }
    }
    for (let y = by0; y <= by1; y++) {
      for (const x of [bx0, bx1]) {
        const i3 = (y * W + x) * 3;
        vis[i3] = 255; vis[i3 + 1] = 60; vis[i3 + 2] = 60;
      }
    }
  }

  fs.mkdirSync(path.dirname(path.resolve(maskPath)), { recursive: true });
  await sharp(vis, { raw: { width: W, height: H, channels: 3 } }).png().toFile(maskPath);

  const findings = [];
  if (clusters.length > 0) {
    const totalClusterPx = clusters.reduce((s, c) => s + c.pixels, 0);
    findings.push({
      rule: 'depth-perturbation-flicker',
      severity: totalClusterPx >= 25 ? 'error' : 'warning',
      message: `Detected ${clusters.length} z-fighting cluster(s) (${totalClusterPx} clustered px, ${(100 * changedPixels / N).toFixed(3)}% of frame) under depth-precision perturbation. See ${maskPath}.`,
    });
  }
  addCounts(findings);

  return {
    width: W,
    height: H,
    changedPixels,
    changedPercent: +((100 * changedPixels) / N).toFixed(4),
    clusterCount: clusters.length,
    clusters: clusters.slice(0, 15),
    maskPath,
    findings,
  };
}

/**
 * Sub-pixel temporal shimmer / texture-aliasing analyzer.
 * Compares a frozen base render against 0.5-pixel frustum-jittered renders (+0.5, 0) and (+0.5, +0.5).
 * Properly band-limited / anti-aliased pixels fall inside the local 2x2 neighborhood envelope of the base
 * frame and stay close to bilinear interpolation; aliased procedural edges, sub-pixel noise sparkles,
 * binary alpha cutouts, and moire patterns pop outside the envelope or invert phase.
 */
async function analyzeTemporalShimmer(baseBuf, shiftXBuf, shiftXYBuf, W, H, maskPath) {
  const sharp = await loadDep('sharp');
  const N = W * H;
  const shimmerThresh = Number(flags.shimmerThreshold || 12);

  // Auto-detect projection sign (+1 vs -1) for X and XY half-pixel shifts by minimizing global MAE.
  const testMae1D = (sx) => {
    let sum = 0, cnt = 0;
    for (let y = 2; y < H - 2; y += 3) {
      for (let x = 2; x < W - 2; x += 3) {
        const i0 = (y * W + x) * 3;
        const i1 = (y * W + x + sx) * 3;
        for (let c = 0; c < 3; c++) {
          sum += Math.abs(shiftXBuf[i0 + c] - 0.5 * (baseBuf[i0 + c] + baseBuf[i1 + c]));
        }
        cnt++;
      }
    }
    return sum / Math.max(1, cnt);
  };
  const sx1 = testMae1D(1) <= testMae1D(-1) ? 1 : -1;

  const testMae2D = (sx, sy) => {
    let sum = 0, cnt = 0;
    for (let y = 2; y < H - 2; y += 3) {
      for (let x = 2; x < W - 2; x += 3) {
        const i00 = (y * W + x) * 3;
        const i10 = (y * W + x + sx) * 3;
        const i01 = ((y + sy) * W + x) * 3;
        const i11 = ((y + sy) * W + x + sx) * 3;
        for (let c = 0; c < 3; c++) {
          const pred = 0.25 * (baseBuf[i00 + c] + baseBuf[i10 + c] + baseBuf[i01 + c] + baseBuf[i11 + c]);
          sum += Math.abs(shiftXYBuf[i00 + c] - pred);
        }
        cnt++;
      }
    }
    return sum / Math.max(1, cnt);
  };
  let bestSx = 1, bestSy = 1, bestMae = Infinity;
  for (const sx of [1, -1]) {
    for (const sy of [1, -1]) {
      const m = testMae2D(sx, sy);
      if (m < bestMae) { bestMae = m; bestSx = sx; bestSy = sy; }
    }
  }

  const shimmerMag = new Float32Array(N);
  const flagged = new Uint8Array(N);
  let shimmerPixels = 0;
  let sumScore = 0;

  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const idx = y * W + x;
      const i00 = idx * 3;
      const iX1 = (y * W + x + sx1) * 3;

      // 1D horizontal +0.5px shift check
      let scX = 0;
      for (let c = 0; c < 3; c++) {
        const a0 = baseBuf[i00 + c];
        const a1 = baseBuf[iX1 + c];
        const b = shiftXBuf[i00 + c];
        const lo = a0 < a1 ? a0 : a1;
        const hi = a0 > a1 ? a0 : a1;
        const interp = 0.5 * (a0 + a1);
        const pop = Math.max(0, b - hi, lo - b);
        const dev = Math.max(0, Math.abs(b - interp) - 0.35 * (hi - lo));
        scX += Math.max(pop, dev * 0.85);
      }
      scX /= 3;

      // 2D diagonal (+0.5, +0.5) shift check
      const j10 = (y * W + x + bestSx) * 3;
      const j01 = ((y + bestSy) * W + x) * 3;
      const j11 = ((y + bestSy) * W + x + bestSx) * 3;
      let scXY = 0;
      for (let c = 0; c < 3; c++) {
        const p00 = baseBuf[i00 + c];
        const p10 = baseBuf[j10 + c];
        const p01 = baseBuf[j01 + c];
        const p11 = baseBuf[j11 + c];
        const b = shiftXYBuf[i00 + c];
        const lo = Math.min(p00, p10, p01, p11);
        const hi = Math.max(p00, p10, p01, p11);
        const interp = 0.25 * (p00 + p10 + p01 + p11);
        const pop = Math.max(0, b - hi, lo - b);
        const dev = Math.max(0, Math.abs(b - interp) - 0.35 * (hi - lo));
        scXY += Math.max(pop, dev * 0.85);
      }
      scXY /= 3;

      const sc = scX > scXY ? scX : scXY;
      shimmerMag[idx] = sc;
      sumScore += sc;
      if (sc >= shimmerThresh) {
        flagged[idx] = 1;
        shimmerPixels++;
      }
    }
  }

  // Connected-component clustering for shimmer hotspots
  const visited = new Uint8Array(N);
  const clusters = [];
  const queue = new Int32Array(N);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const idx = y * W + x;
      if (!flagged[idx] || visited[idx]) continue;
      let head = 0, tail = 0;
      queue[tail++] = idx;
      visited[idx] = 1;
      let minX = x, maxX = x, minY = y, maxY = y;
      let count = 0, sumS = 0;
      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % W;
        const cy = (cur - cx) / W;
        count++;
        sumS += shimmerMag[cur];
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        for (let dy = -3; dy <= 3; dy++) {
          const ny = cy + dy;
          if (ny < 1 || ny >= H - 1) continue;
          const row = ny * W;
          for (let dx = -3; dx <= 3; dx++) {
            const nx = cx + dx;
            if (nx < 1 || nx >= W - 1) continue;
            const nIdx = row + nx;
            if (flagged[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }
      if (count >= 12) {
        clusters.push({
          pixels: count,
          meanShimmer: +(sumS / count).toFixed(1),
          bboxPx: [minX, minY, maxX, maxY],
          roiUV: [
            +(minX / W).toFixed(3),
            +(minY / H).toFixed(3),
            +((maxX + 1) / W).toFixed(3),
            +((maxY + 1) / H).toFixed(3),
          ],
        });
      }
    }
  }
  clusters.sort((a, b) => b.pixels - a.pixels);

  // Diagnostic heatmap image (dimmed base + glowing cyan->yellow->magenta shimmer hotspots + boxes)
  const vis = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const i3 = i * 3;
    if (flagged[i]) {
      const k = Math.min(1, (shimmerMag[i] - shimmerThresh) / 36);
      vis[i3] = Math.round(40 + 215 * k);
      vis[i3 + 1] = Math.round(235 - 165 * k);
      vis[i3 + 2] = Math.round(255 * (1 - k * 0.55));
    } else {
      vis[i3] = Math.round(baseBuf[i3] * 0.35);
      vis[i3 + 1] = Math.round(baseBuf[i3 + 1] * 0.35);
      vis[i3 + 2] = Math.round(baseBuf[i3 + 2] * 0.35);
    }
  }
  for (const cl of clusters.slice(0, 12)) {
    const [x0, y0, x1, y1] = cl.bboxPx;
    const bx0 = Math.max(0, x0 - 2), bx1 = Math.min(W - 1, x1 + 2);
    const by0 = Math.max(0, y0 - 2), by1 = Math.min(H - 1, y1 + 2);
    for (let x = bx0; x <= bx1; x++) {
      for (const y of [by0, by1]) {
        const i3 = (y * W + x) * 3;
        vis[i3] = 255; vis[i3 + 1] = 210; vis[i3 + 2] = 40;
      }
    }
    for (let y = by0; y <= by1; y++) {
      for (const x of [bx0, bx1]) {
        const i3 = (y * W + x) * 3;
        vis[i3] = 255; vis[i3 + 1] = 210; vis[i3 + 2] = 40;
      }
    }
  }
  fs.mkdirSync(path.dirname(path.resolve(maskPath)), { recursive: true });
  await sharp(vis, { raw: { width: W, height: H, channels: 3 } }).png().toFile(maskPath);

  const shimmerPercent = +((100 * shimmerPixels) / N).toFixed(3);
  const findings = [];
  if (shimmerPercent >= 0.45) {
    findings.push({
      rule: 'temporal-texture-shimmer',
      severity: shimmerPercent >= 2.2 ? 'error' : 'warning',
      message: `Detected ${shimmerPixels} flickering/aliasing pixel(s) (${shimmerPercent}% of frame, ${clusters.length} cluster(s)) under 0.5px sub-pixel camera jitter. See ${maskPath}.`,
    });
  }
  addCounts(findings);

  return {
    width: W,
    height: H,
    shimmerPixels,
    shimmerPercent,
    meanShimmer: +(sumScore / N).toFixed(3),
    clusterCount: clusters.length,
    clusters: clusters.slice(0, 15),
    maskPath,
    findings,
  };
}

function findChromiumExecutable() {
  if (flags.chrome && fs.existsSync(flags.chrome)) return flags.chrome;
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const cacheDirs = [
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ];
  for (const cacheDir of cacheDirs) {
    if (!fs.existsSync(cacheDir)) continue;
    const dirs = fs.readdirSync(cacheDir)
      .filter(d => d.startsWith('chromium-'))
      .sort((a, b) => Number(b.replace('chromium-', '')) - Number(a.replace('chromium-', '')));
    for (const d of dirs) {
      const candidates = [
        path.join(cacheDir, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(cacheDir, d, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(cacheDir, d, 'chrome-linux', 'chrome'),
      ];
      const hit = candidates.find(p => fs.existsSync(p));
      if (hit) return hit;
    }
  }
  const sys = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return sys.find(p => fs.existsSync(p));
}

async function runLiveWebGLLint(distDir) {
  const sharp = await loadDep('sharp');
  const pw = await loadDep('playwright-core');
  const chromium = pw.chromium;

  let width = flags.width ? Number(flags.width) : null;
  let height = flags.height ? Number(flags.height) : null;
  if ((!width || !height) && flags.ref) {
    const meta = await sharp(flags.ref).metadata();
    width = width || meta.width;
    height = height || meta.height;
  }
  width = width || 1024;
  height = height || 576;

  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.json': 'application/json',
    '.wasm': 'application/wasm',
  };

  const launchArgs = ['--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'];
  if (process.platform === 'darwin') launchArgs.unshift('--use-gl=angle', '--use-angle=metal');
  const executablePath = findChromiumExecutable();

  let browser;
  try {
    browser = await chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      headless: true,
      args: launchArgs,
    });
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await context.newPage();

    const absDist = path.resolve(distDir);
    await page.route('http://scene.local/**', async (route) => {
      const reqUrl = new URL(route.request().url());
      let pathname = reqUrl.pathname;
      if (pathname === '/' || pathname === '') pathname = '/index.html';
      const filePath = path.join(absDist, pathname);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        await route.fulfill({
          status: 200,
          contentType: mimeTypes[path.extname(filePath)] || 'application/octet-stream',
          body: fs.readFileSync(filePath),
        });
      } else {
        await route.fulfill({ status: 404, body: 'Not found' });
      }
    });

    const pageErrors = [];
    let resolvePageErr;
    const firstPageErr = new Promise((res) => { resolvePageErr = res; });
    page.on('pageerror', err => {
      pageErrors.push(String(err));
      resolvePageErr();
    });
    page.on('console', msg => {
      if (msg.type() === 'error') pageErrors.push(msg.text());
    });

    const query = flags.query !== undefined ? String(flags.query) : 'capture=1';
    await page.goto(query ? `http://scene.local/?${query}` : 'http://scene.local/', { waitUntil: 'load', timeout: 20000 });
    await Promise.race([
      page.waitForFunction(
        () => window.__SCENE_READY__ === true || (document.querySelector('canvas') !== null && (window.__SCENE__ !== undefined || performance.now() > 2500)),
        { timeout: 20000 }
      ).catch(() => {}),
      firstPageErr.then(() => new Promise(r => setTimeout(r, 150))),
    ]);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    const liveResult = await page.evaluate(() => {
      const scene = window.__SCENE__;
      const camera = window.__CAMERA__;
      const renderer = window.__RENDERER__;

      if (!scene || !camera || !renderer) {
        return {
          hooksAvailable: false,
          missing: [
            !scene && '__SCENE__',
            !camera && '__CAMERA__',
            !renderer && '__RENDERER__',
          ].filter(Boolean),
        };
      }

      const findings = [];
      scene.updateMatrixWorld(true);

      const logDepth = !!renderer.capabilities?.logarithmicDepthBuffer;
      const cameraInfo = {
        type: camera.type,
        near: camera.near ?? null,
        far: camera.far ?? null,
        ratio: (camera.near && camera.far) ? +(camera.far / camera.near).toFixed(1) : null,
        logarithmicDepthBuffer: logDepth,
      };
      if (camera.isPerspectiveCamera && !logDepth) {
        if (camera.near < 0.05) {
          findings.push({
            rule: 'live-camera-tiny-near',
            severity: 'warning',
            message: `Camera near=${camera.near} (<0.05) without logarithmicDepthBuffer reduces depth precision.`,
          });
        }
        if (camera.far / camera.near > 5000) {
          findings.push({
            rule: 'live-camera-depth-ratio',
            severity: camera.far / camera.near > 20000 ? 'error' : 'warning',
            message: `Camera far/near ratio is ${Math.round(camera.far / camera.near)} (near=${camera.near}, far=${camera.far}).`,
          });
        }
      }

      scene.traverse((obj) => {
        if (obj.isLight && obj.castShadow && obj.shadow) {
          const bias = obj.shadow.bias ?? 0;
          const nBias = obj.shadow.normalBias ?? 0;
          if (bias === 0 && nBias === 0) {
            findings.push({
              rule: 'shadow-zero-bias',
              severity: 'warning',
              message: `Shadow-casting light "${obj.name || obj.type}" has bias=0 and normalBias=0 (risk of shadow acne).`,
            });
          }
        }
      });

      const meshes = [];
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

      scene.traverse((obj) => {
        if (!obj.visible || !obj.isMesh || !obj.geometry) return;
        let p = obj.parent;
        while (p) { if (!p.visible) return; p = p.parent; }
        meshes.push(obj);
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
        const bb = obj.geometry.boundingBox;
        if (bb) {
          const e = obj.matrixWorld.elements;
          const cx = (bb.min.x + bb.max.x) * 0.5;
          const cy = (bb.min.y + bb.max.y) * 0.5;
          const cz = (bb.min.z + bb.max.z) * 0.5;
          const wx = e[0] * cx + e[4] * cy + e[8] * cz + e[12];
          const wy = e[1] * cx + e[5] * cy + e[9] * cz + e[13];
          const wz = e[2] * cx + e[6] * cy + e[10] * cz + e[14];
          if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
          if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
          if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
        }
      });

      const sceneDiag = Number.isFinite(minX)
        ? Math.max(1, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ))
        : 10;
      const planeEps = Math.max(0.0015, sceneDiag * 0.00025);
      const dupPosEps = Math.max(0.0005, sceneDiag * 0.0001);

      const dupInstances = [];
      for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
        const mesh = meshes[mIdx];
        if (!mesh.isInstancedMesh || !mesh.instanceMatrix) continue;
        const arr = mesh.instanceMatrix.array;
        const count = Math.min(mesh.count, 5000);
        const seen = new Map();
        let dupCount = 0;
        for (let i = 0; i < count; i++) {
          const o = i * 16;
          const q = (v, eps) => Math.round(v / eps);
          const key = [
            q(arr[o + 12], dupPosEps), q(arr[o + 13], dupPosEps), q(arr[o + 14], dupPosEps),
            q(arr[o + 0], 0.02), q(arr[o + 5], 0.02), q(arr[o + 10], 0.02),
          ].join(',');
          if (seen.has(key)) dupCount++;
          else seen.set(key, i);
        }
        if (dupCount > 0) {
          dupInstances.push({ mesh: mesh.name || `InstancedMesh#${mIdx}`, duplicateCount: dupCount });
          findings.push({
            rule: 'duplicate-instance-transform',
            severity: 'warning',
            message: `InstancedMesh "${mesh.name || '#' + mIdx}" has ${dupCount} overlapping instance(s) with identical transforms.`,
          });
        }
      }

      function tri2DOverlap(a0, a1, a2, b0, b1, b2) {
        const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
        const ensureCCW = (p0, p1, p2) => (cross(p0, p1, p2) >= 0 ? [p0, p1, p2] : [p0, p2, p1]);
        const A = ensureCCW(a0, a1, a2);
        const B = ensureCCW(b0, b1, b2);
        const eps = 1e-7;

        let poly = A;
        for (let i = 0; i < 3; i++) {
          const c0 = B[i];
          const c1 = B[(i + 1) % 3];
          const next = [];
          for (let j = 0; j < poly.length; j++) {
            const p = poly[j];
            const q = poly[(j + 1) % poly.length];
            const dp = cross(c0, c1, p);
            const dq = cross(c0, c1, q);
            if (dp >= -eps) next.push(p);
            if ((dp > eps && dq < -eps) || (dp < -eps && dq > eps)) {
              const t = dp / (dp - dq);
              next.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
            }
          }
          poly = next;
          if (poly.length < 3) return 0;
        }
        let area2 = 0;
        for (let i = 0; i < poly.length; i++) {
          const p = poly[i], q = poly[(i + 1) % poly.length];
          area2 += p[0] * q[1] - q[0] * p[1];
        }
        return Math.abs(area2) * 0.5;
      }

      function matInfo(mat) {
        const m = Array.isArray(mat) ? mat[0] : mat;
        if (!m) return { hasPolyOffset: false, doubleSide: false, noDepth: false, transparentNoWrite: false };
        const hasPolyOffset = !!m.polygonOffset && ((m.polygonOffsetFactor || 0) !== 0 || (m.polygonOffsetUnits || 0) !== 0);
        return {
          hasPolyOffset,
          doubleSide: m.side === 2,
          noDepth: m.depthTest === false,
          transparentNoWrite: !!m.transparent && m.depthWrite === false,
        };
      }

      const buckets = new Map();
      const maxTrisPerMesh = 2500;
      const meshLabel = (m, idx) => {
        const parts = [];
        let cur = m;
        while (cur && cur !== scene) {
          if (cur.name) parts.unshift(cur.name);
          cur = cur.parent;
        }
        const leaf = m.name || `${m.type}#${idx}`;
        return parts.length ? (m.name ? parts.join('/') : `${parts.join('/')}/${leaf}`) : leaf;
      };
      const meshMeta = meshes.map((m, idx) => ({
        name: meshLabel(m, idx),
        mat: matInfo(m.material),
      }));

      for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
        const mesh = meshes[mIdx];
        if (mesh.isInstancedMesh) continue;
        const pos = mesh.geometry.attributes?.position;
        if (!pos) continue;
        const idxAttr = mesh.geometry.index;
        const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(pos.count / 3);
        if (triCount === 0) continue;

        const step = Math.max(1, Math.floor(triCount / maxTrisPerMesh));
        const e = mesh.matrixWorld.elements;
        const tx = (x, y, z) => [
          e[0] * x + e[4] * y + e[8] * z + e[12],
          e[1] * x + e[5] * y + e[9] * z + e[13],
          e[2] * x + e[6] * y + e[10] * z + e[14],
        ];

        for (let t = 0; t < triCount; t += step) {
          const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
          const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
          const v0 = tx(pos.getX(i0), pos.getY(i0), pos.getZ(i0));
          const v1 = tx(pos.getX(i1), pos.getY(i1), pos.getZ(i1));
          const v2 = tx(pos.getX(i2), pos.getY(i2), pos.getZ(i2));

          const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
          const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
          let nx = e1y * e2z - e1z * e2y;
          let ny = e1z * e2x - e1x * e2z;
          let nz = e1x * e2y - e1y * e2x;
          const len = Math.hypot(nx, ny, nz);
          if (len < 1e-7) continue;
          nx /= len; ny /= len; nz /= len;

          let cnx = nx, cny = ny, cnz = nz;
          if (cnx < -1e-4 || (Math.abs(cnx) <= 1e-4 && cny < -1e-4) || (Math.abs(cnx) <= 1e-4 && Math.abs(cny) <= 1e-4 && cnz < 0)) {
            cnx = -cnx; cny = -cny; cnz = -cnz;
          }
          const d = cnx * v0[0] + cny * v0[1] + cnz * v0[2];
          const nKey = `${Math.round(cnx * 30)},${Math.round(cny * 30)},${Math.round(cnz * 30)}`;
          const dBucket = Math.round(d / (planeEps * 2));
          const bKey = `${nKey}|${dBucket}`;

          const tri = {
            mIdx,
            v0, v1, v2,
            n: [nx, ny, nz],
            cn: [cnx, cny, cnz],
            d,
            minX: Math.min(v0[0], v1[0], v2[0]),
            maxX: Math.max(v0[0], v1[0], v2[0]),
            minY: Math.min(v0[1], v1[1], v2[1]),
            maxY: Math.max(v0[1], v1[1], v2[1]),
            minZ: Math.min(v0[2], v1[2], v2[2]),
            maxZ: Math.max(v0[2], v1[2], v2[2]),
          };
          if (!buckets.has(bKey)) buckets.set(bKey, []);
          buckets.get(bKey).push(tri);
        }
      }

      const pairMap = new Map();
      for (const [bKey, list] of buckets.entries()) {
        const [nKey, dStr] = bKey.split('|');
        const nextList = buckets.get(`${nKey}|${Number(dStr) + 1}`) || [];
        if (list.length < 2 && nextList.length === 0) continue;

        const testPair = (a, b) => {
          if (a.mIdx === b.mIdx) return;
          if (a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY || a.maxZ < b.minZ || b.maxZ < a.minZ) return;

          const ma = meshMeta[a.mIdx].mat;
          const mb = meshMeta[b.mIdx].mat;
          if (ma.hasPolyOffset || mb.hasPolyOffset || ma.noDepth || mb.noDepth) return;
          if ((ma.transparentNoWrite && !mb.transparentNoWrite) || (mb.transparentNoWrite && !ma.transparentNoWrite)) return;

          const dot = a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2];
          if (Math.abs(dot) < 0.998) return;
          if (dot < 0 && !ma.doubleSide && !mb.doubleSide) return;

          const dist = (v) => Math.abs((v[0] - a.v0[0]) * a.n[0] + (v[1] - a.v0[1]) * a.n[1] + (v[2] - a.v0[2]) * a.n[2]);
          const gap = Math.max(dist(b.v0), dist(b.v1), dist(b.v2));
          if (gap > planeEps) return;

          const anx = Math.abs(a.n[0]), any = Math.abs(a.n[1]), anz = Math.abs(a.n[2]);
          const proj = (anx >= any && anx >= anz)
            ? (v) => [v[1], v[2]]
            : (any >= anz)
              ? (v) => [v[0], v[2]]
              : (v) => [v[0], v[1]];

          const overlapArea = tri2DOverlap(proj(a.v0), proj(a.v1), proj(a.v2), proj(b.v0), proj(b.v1), proj(b.v2));
          if (overlapArea < 1e-5) return;

          const k0 = Math.min(a.mIdx, b.mIdx), k1 = Math.max(a.mIdx, b.mIdx);
          const pKey = `${k0}:${k1}`;
          if (!pairMap.has(pKey)) {
            pairMap.set(pKey, {
              meshA: meshMeta[k0].name,
              meshB: meshMeta[k1].name,
              triangles: 0,
              totalOverlapArea: 0,
              minGap: gap,
              sampleCenter: [
                +((a.v0[0] + a.v1[0] + a.v2[0]) / 3).toFixed(3),
                +((a.v0[1] + a.v1[1] + a.v2[1]) / 3).toFixed(3),
                +((a.v0[2] + a.v1[2] + a.v2[2]) / 3).toFixed(3),
              ],
            });
          }
          const rec = pairMap.get(pKey);
          rec.triangles++;
          rec.totalOverlapArea += overlapArea;
          if (gap < rec.minGap) rec.minGap = gap;
        };

        const cap = Math.min(list.length, 400);
        for (let i = 0; i < cap; i++) {
          for (let j = i + 1; j < cap; j++) testPair(list[i], list[j]);
          const nCap = Math.min(nextList.length, 200);
          for (let j = 0; j < nCap; j++) testPair(list[i], nextList[j]);
        }
      }

      const coplanarPairs = [...pairMap.values()]
        .map(p => ({ ...p, totalOverlapArea: +p.totalOverlapArea.toFixed(5), minGap: +p.minGap.toFixed(5) }))
        .sort((a, b) => b.totalOverlapArea - a.totalOverlapArea);

      for (const p of coplanarPairs.slice(0, 20)) {
        findings.push({
          rule: 'coplanar-overlapping-faces',
          severity: p.totalOverlapArea > 0.005 ? 'error' : 'warning',
          message: `Meshes "${p.meshA}" and "${p.meshB}" have ${p.triangles} coplanar overlapping triangle pair(s) (area=${p.totalOverlapArea}, gap=${p.minGap}) at [${p.sampleCenter.join(', ')}] without polygonOffset.`,
        });
      }

      let frames = null;
      let shimmerFrames = null;
      if (camera.isPerspectiveCamera && typeof camera.updateProjectionMatrix === 'function') {
        const origNear = camera.near;
        const captureAtNear = (n) => {
          camera.near = n;
          camera.updateProjectionMatrix();
          renderer.render(scene, camera);
          return renderer.domElement.toDataURL('image/png');
        };
        const base = captureAtNear(origNear);
        const near85 = captureAtNear(origNear * 0.85);
        const near70 = captureAtNear(origNear * 0.70);
        camera.near = origNear;
        camera.updateProjectionMatrix();
        renderer.render(scene, camera);
        frames = { base, near85, near70 };

        // Sub-pixel temporal shimmer probe (0.5px projection jitter via setViewOffset, testing the actual full render pipeline)
        if (typeof camera.setViewOffset === 'function' && typeof camera.clearViewOffset === 'function') {
          const cw = renderer.domElement.width;
          const ch = renderer.domElement.height;
          const captureFull = () => {
            if (typeof window.__RENDER_FRAME__ === 'function') window.__RENDER_FRAME__();
            else renderer.render(scene, camera);
            return renderer.domElement.toDataURL('image/png');
          };
          camera.clearViewOffset();
          const sBase = captureFull();
          camera.setViewOffset(cw, ch, 0.5, 0.0, cw, ch);
          const sShiftX = captureFull();
          camera.setViewOffset(cw, ch, 0.5, 0.5, cw, ch);
          const sShiftXY = captureFull();
          camera.clearViewOffset();
          captureFull();
          shimmerFrames = { base: sBase, shiftX: sShiftX, shiftXY: sShiftXY };
        }
      }

      return {
        hooksAvailable: true,
        meshCount: meshes.length,
        sceneDiag: +sceneDiag.toFixed(2),
        camera: cameraInfo,
        duplicateInstances: dupInstances,
        coplanarPairs: coplanarPairs.slice(0, 20),
        findings,
        frames,
        shimmerFrames,
      };
    });

    if (!liveResult.hooksAvailable) {
      const warn = {
        rule: pageErrors.length > 0 ? 'live-webgl-init-error' : 'live-hooks-missing',
        severity: pageErrors.length > 0 ? 'error' : 'warning',
        message: pageErrors.length > 0
          ? `Page threw error(s) before scene initialized (e.g. WebGL context unavailable in sandbox): ${pageErrors[0]}`
          : `Live WebGL scene-graph & depth-perturbation probe skipped: app did not expose ${liveResult.missing.join(', ')} on window (expose them in ?capture=1 mode to enable full live z-fighting linting).`,
      };
      addCounts([warn]);
      return { hooksAvailable: false, pageErrors, findings: [warn] };
    }

    addCounts(liveResult.findings);

    const decodePng = async (dataUrl) => {
      const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      return sharp(Buffer.from(b64, 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    };

    let depthProbe = null;
    if (liveResult.frames) {
      const baseImg = await decodePng(liveResult.frames.base);
      const n85Img = await decodePng(liveResult.frames.near85);
      const n70Img = await decodePng(liveResult.frames.near70);
      const W = baseImg.info.width, H = baseImg.info.height;

      const combined = Buffer.from(n85Img.data);
      for (let i = 0; i < W * H * 3; i += 3) {
        const d1 = Math.abs(baseImg.data[i] - n85Img.data[i]) + Math.abs(baseImg.data[i + 1] - n85Img.data[i + 1]) + Math.abs(baseImg.data[i + 2] - n85Img.data[i + 2]);
        const d2 = Math.abs(baseImg.data[i] - n70Img.data[i]) + Math.abs(baseImg.data[i + 1] - n70Img.data[i + 1]) + Math.abs(baseImg.data[i + 2] - n70Img.data[i + 2]);
        if (d2 > d1) {
          combined[i] = n70Img.data[i];
          combined[i + 1] = n70Img.data[i + 1];
          combined[i + 2] = n70Img.data[i + 2];
        }
      }

      depthProbe = await analyzeImagePair(baseImg.data, combined, W, H, path.join(outDir, 'zfight_mask.png'));
    }

    let shimmerProbe = null;
    if (liveResult.shimmerFrames) {
      const sBaseImg = await decodePng(liveResult.shimmerFrames.base);
      const sXImg = await decodePng(liveResult.shimmerFrames.shiftX);
      const sXYImg = await decodePng(liveResult.shimmerFrames.shiftXY);
      shimmerProbe = await analyzeTemporalShimmer(
        sBaseImg.data,
        sXImg.data,
        sXYImg.data,
        sBaseImg.info.width,
        sBaseImg.info.height,
        path.join(outDir, 'flicker_mask.png')
      );
    }

    return {
      hooksAvailable: true,
      meshCount: liveResult.meshCount,
      sceneDiag: liveResult.sceneDiag,
      camera: liveResult.camera,
      duplicateInstances: liveResult.duplicateInstances,
      coplanarPairs: liveResult.coplanarPairs,
      findings: liveResult.findings,
      depthProbe,
      shimmerProbe,
    };
  } finally {
    if (browser) await browser.close();
  }
}

if (flags.src) {
  report.static = runStaticLint(flags.src);
}

if (flags.imgA && flags.imgB) {
  const sharp = await loadDep('sharp');
  const imgA = await sharp(flags.imgA).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = imgA.info.width, H = imgA.info.height;
  const imgB = await sharp(flags.imgB).resize(W, H, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  report.imagePair = await analyzeImagePair(imgA.data, imgB.data, W, H, path.join(outDir, 'zfight_mask.png'));
}

if (flags.dist) {
  report.liveWebGL = await runLiveWebGLLint(flags.dist);
}

report.summary.pass = report.summary.errors === 0;
console.log(JSON.stringify(report, null, 2));

if (flags['fail-on-error'] && !report.summary.pass) {
  process.exit(1);
}
