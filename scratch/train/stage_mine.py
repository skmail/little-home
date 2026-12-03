# Stages only my hunks of shared files: keeps the -U0 hunks whose old-file start line is listed.
# Use: python3 scratch/train/stage_mine.py <file> <oldStart,...>   (prints the patch path)
import subprocess, sys, re
f, keep = sys.argv[1], set(sys.argv[2].split(','))
d = subprocess.run(['git', 'diff', 'HEAD', '-U0', '--', f], capture_output=True, text=True, check=True).stdout
head, *hunks = re.split(r'(?m)^(?=@@ )', d)
sel = [h for h in hunks if re.match(r'@@ -(\d+)', h).group(1) in keep]
assert len(sel) == len(keep), (len(sel), keep)
out = f'scratch/train/mine_{f.split("/")[-1]}.patch'
open(out, 'w').write(head + ''.join(sel))
print(out)
