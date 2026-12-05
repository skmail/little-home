#!/bin/zsh
# Step 9 proofs: baseline (HEAD) vs the step-9 build, serially. Output: scratch/look/step9_*.txt
cd "${0:A:h}/../.."
A=scratch/look/dist_base9; B=scratch/look/dist_step9
node scratch/look/program_sources.mjs $A $B > scratch/look/step9_programs.txt 2>&1
node scratch/perf/texture_hashes.mjs $A $B > scratch/look/step9_texhash.txt 2>&1
node scratch/look/worker_textures.mjs $A $B > scratch/look/step9_worker.txt 2>&1
node scratch/look/stone_values.mjs $A $B > scratch/look/step9_values.txt 2>&1
node scratch/perf/imgdiff.mjs $A $B --out=scratch/look/imgdiff_step9 > scratch/look/step9_imgdiff.txt 2>&1
node scratch/perf/imgdiff.mjs $A $A --out=scratch/look/imgdiff_step9_floor > scratch/look/step9_imgdiff_floor.txt 2>&1
echo done
