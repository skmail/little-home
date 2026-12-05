#!/bin/zsh
# Step 10 proofs: step 9 build vs step 10 build, then the dev checks, serially. Output: scratch/look/step10_*.txt
cd "${0:A:h}/../.."
A=scratch/look/dist_step9; B=scratch/look/dist_step10
node scratch/look/program_sources.mjs $A $B > scratch/look/step10_programs.txt 2>&1
node scratch/look/stone_values.mjs $A $B > scratch/look/step10_values.txt 2>&1
node scratch/perf/imgdiff.mjs $A $B --out=scratch/look/imgdiff_step10 > scratch/look/step10_imgdiff.txt 2>&1
node scratch/look/hot.mjs > scratch/look/step10_hot.txt 2>&1
node scratch/bridge/live_effects.mjs --shots > scratch/look/step10_live.txt 2>&1
node scratch/bridge/bridge_check.mjs > scratch/look/step10_bridge.txt 2>&1
echo done
