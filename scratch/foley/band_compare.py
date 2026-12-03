# Rustle share of the master in its own band (1.5-5 kHz): with vs muted, per segment, from voices.json marks.
# Use: python3 scratch/foley/band_compare.py <withDir> <mutedDir>
import sys, json, numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt
def load(d):
    sr, x = wavfile.read(d + '/master.wav'); x = x.astype(np.float64).mean(axis=1) / 32767
    return sr, x
sr, a = load(sys.argv[1]); _, b = load(sys.argv[2])
marks = json.load(open(sys.argv[1] + '/voices.json'))['marks']
sos = butter(4, [1500, 5000], 'bandpass', fs=sr, output='sos')
fa, fb = sosfilt(sos, a), sosfilt(sos, b)
db = lambda x: 10 * np.log10(np.mean(x * x) + 1e-15)
for (name, t0), (_, t1) in zip(marks, marks[1:]):
    i, j = int(t0 * sr), min(len(fa), len(fb), int(t1 * sr))
    # 50 ms windows: loudest moments, where dominance is heard
    w = int(0.05 * sr); pa = max(db(fa[k:k + w]) for k in range(i, j - w, w)); pb = max(db(fb[k:k + w]) for k in range(i, j - w, w))
    print(f"{name:5} {t0:4.1f}-{t1:4.1f}s  band rms with {db(fa[i:j]):6.1f}  muted {db(fb[i:j]):6.1f}  | loudest 50ms with {pa:6.1f} muted {pb:6.1f}")
