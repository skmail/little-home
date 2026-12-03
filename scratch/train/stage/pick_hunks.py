"""Splits `git diff -U0 HEAD -- <file>` into hunks and keeps the ones whose changed lines match
this task's keywords (train stop / walker collision). Prints every hunk's verdict for review and
writes the kept hunks to <out>. Use: python3 pick_hunks.py <file> <out> <regex>"""
import re, subprocess, sys
f, out, rx = sys.argv[1], sys.argv[2], re.compile(sys.argv[3])
d = subprocess.run(['git', 'diff', '-U0', 'HEAD', '--', f], capture_output=True, text=True).stdout
head, *rest = re.split(r'(?m)^(?=@@ )', d)
kept = []
for h in rest:
    ch = [l for l in h.splitlines()[1:] if l[:1] in '+-']
    hit = [bool(rx.search(l)) for l in ch]
    verdict = 'MINE' if all(hit) else 'MIXED' if any(hit) else 'theirs'
    print(verdict, h.splitlines()[0], '|', (ch[0][:90] if ch else ''))
    if verdict == 'MIXED':
        for l, k in zip(ch, hit):
            print('   ', 'm' if k else '-', l[:110])
    if verdict != 'theirs':
        kept.append(h)
open(out, 'w').write(head + ''.join(kept) if kept else '')
