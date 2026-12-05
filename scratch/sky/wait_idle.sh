#!/bin/zsh
# Waits (max 20 min) until no other vite build or headless Chrome runs: one heavy job at a time.
for i in {1..40}; do
  n=$(ps -Ao pid,command | grep -E "vite build|Chrome for Testing" | grep -v grep | wc -l | tr -d ' ')
  [[ $n == 0 ]] && exit 0
  sleep 30
done
echo "still busy after 20 min" >&2
exit 1
