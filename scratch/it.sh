#!/bin/zsh
# One iteration: typecheck, build, render, compare. Usage: scratch/it.sh <tag>
cd "$(dirname "$0")/.." || exit 1
npx tsc --noEmit | head -5  # report only: another agent edits this folder too, its half-done edits must not block a render
npx vite build 2>&1 | grep -iE "error|✓ built" 
node tools/eval.mjs "$1" 20 2>&1 | grep -E '"ssim"|"mae"|genTime|serial|drawCalls|triangles|error' | head -8
node scripts/tools/error_decomp.mjs "renders/$1.png" renders/diag 2>&1 | grep -E 'lowFreqMAE|highFreqMAE|"dL"' | head -4
