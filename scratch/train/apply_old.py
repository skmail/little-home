# Applies a -U0 patch to a file by OLD-file line numbers (bottom-up), so skipped hunks never shift
# the kept ones. Use: python3 scratch/train/apply_old.py <patch> <headFile> <outFile>
import sys, re
patch, src, dst = sys.argv[1:4]
lines = open(src).read().split('\n')
hunks = re.split(r'(?m)^(?=@@ )', open(patch).read())[1:]
parsed = []
for h in hunks:
    m = re.match(r'@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@', h)
    start, cnt = int(m.group(1)), int(m.group(2) if m.group(2) is not None else 1)
    body = h.split('\n')[1:]
    old = [l[1:] for l in body if l.startswith('-')]
    new = [l[1:] for l in body if l.startswith('+')]
    parsed.append((start, cnt, old, new))
for start, cnt, old, new in sorted(parsed, key=lambda p: -p[0]):
    at = start if cnt == 0 else start - 1  # cnt 0: insert after line `start`
    assert lines[at:at + cnt] == old, (start, old, lines[at:at + cnt])
    lines[at:at + cnt] = new
open(dst, 'w').write('\n'.join(lines))
