#!/bin/zsh
# Builds a probe copy of the app that exposes FOLIAGE_SWINGS as window.__SWINGS__ (never in src/).
# Use: zsh scratch/foley/build_probe.sh <outDir>
set -e
out=${1:A}
root=${0:A:h:h:h}
tmp=$root/scratch/foley/probe_app
rm -rf $tmp && mkdir -p $tmp
cp -R $root/src $root/public $root/index.html $root/tsconfig.json $tmp/
ln -s $root/node_modules $tmp/node_modules
print "\n(window as unknown as { __SWINGS__: unknown }).__SWINGS__ = FOLIAGE_SWINGS;" >> $tmp/src/foliageSprings.ts
(cd $tmp && npx vite build --outDir $out --emptyOutDir --logLevel error)
