# Train lift per band (on vs muted) over a time window, from listen.mjs runs.
# Use: python3 scratch/train/band_split.py <onDir> <mutedDir> <t0> <t1>
import sys, numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt
sr, a = wavfile.read(sys.argv[1] + '/master.wav'); _, b = wavfile.read(sys.argv[2] + '/master.wav')
a = a.astype(float).mean(1) / 32767; b = b.astype(float).mean(1) / 32767; n = min(len(a), len(b))
t0, t1 = float(sys.argv[3]), float(sys.argv[4]); i, j = int(t0 * sr), int(t1 * sr)
db = lambda x: 10 * np.log10(np.mean(x * x) + 1e-15)
for lo, hi in [(250, 1000), (1000, 1600), (1600, 2800), (2800, 5000)]:
    sos = butter(4, [lo, hi], 'bandpass', fs=sr, output='sos'); fa = sosfilt(sos, a[:n]); fb = sosfilt(sos, b[:n])
    print(f"{lo:5}-{hi:<5} Hz  {t0:.0f}-{t1:.0f} s  on {db(fa[i:j]):6.1f} muted {db(fb[i:j]):6.1f} lift {db(fa[i:j]) - db(fb[i:j]):+5.1f}")
