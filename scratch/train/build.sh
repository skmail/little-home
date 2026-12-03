#!/bin/zsh
# Builds the app as-is into <out>/on and a copy with the train voices at gain 0 into <out>/muted
# (probe copies live under scratch/, never in src/). Use: zsh scratch/train/build.sh <out>
set -e
out=${1:A}
root=${0:A:h:h:h}
tmp=$root/scratch/train/probe_app
rm -rf $tmp && mkdir -p $tmp
cp -R $root/src $root/public $root/index.html $root/tsconfig.json $tmp/
ln -s $root/node_modules $tmp/node_modules
(cd $root && npx vite build --outDir $out/on --emptyOutDir --logLevel error)
sed -i '' -E 's/^const (CHUFF|CLACK|WHISTLE|CLANK|SQUEAK|ROLL|HISS)_GAIN = .*/const \1_GAIN = 0;/' $tmp/src/scene/audio.ts
[[ $(grep -cE '^const (CHUFF|CLACK|WHISTLE|CLANK|SQUEAK|ROLL|HISS)_GAIN = 0;' $tmp/src/scene/audio.ts) == 7 ]]
(cd $tmp && npx vite build --outDir $out/muted --emptyOutDir --logLevel error)
