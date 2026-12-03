# Train share of the master, on vs muted, from listen.mjs runs: in-band (250-3000 Hz) RMS and the
# loudest 50 ms while the loco is within `near` units, and over the whole run; plus how much of
# the added power sits above 6 kHz. Use: python3 scratch/train/band_ab.py <onDir> <mutedDir> [near]
import sys, json, numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt
def load(d):
    sr, x = wavfile.read(d + '/master.wav'); return sr, x.astype(np.float64).mean(axis=1) / 32767, json.load(open(d + '/run.json'))
sr, a, ra = load(sys.argv[1]); _, b, rb = load(sys.argv[2])
near = float(sys.argv[3]) if len(sys.argv) > 3 else 2.0
n = min(len(a), len(b)); a, b = a[:n], b[:n]
sos = butter(4, [250, 3000], 'bandpass', fs=sr, output='sos')
fa, fb = sosfilt(sos, a), sosfilt(sos, b)
db = lambda x: 10 * np.log10(np.mean(x * x) + 1e-15)
tr = ra['track']; close = [t for t, d in tr if d < near]
segs = [('whole', 0, n / sr)]
if close: segs.append((f'loco<{near}u', min(close), max(close) + 0.1))
# Optional loco distance band lo-hi (units): every 100 ms sample in it becomes a window.
band = [float(v) for v in sys.argv[4].split('-')] if len(sys.argv) > 4 else None
w = int(0.05 * sr)
for name, t0, t1 in segs:
    i, j = int(t0 * sr), min(n, int(t1 * sr))
    pa = max(db(fa[k:k + w]) for k in range(i, j - w, w)); pb = max(db(fb[k:k + w]) for k in range(i, j - w, w))
    print(f"{name:10} {t0:5.1f}-{t1:5.1f}s  band rms on {db(fa[i:j]):6.1f} muted {db(fb[i:j]):6.1f} lift {db(fa[i:j]) - db(fb[i:j]):+5.1f} dB | loudest 50 ms on {pa:6.1f} muted {pb:6.1f} lift {pa - pb:+5.1f}")
    A = np.abs(np.fft.rfft(a[i:j])) ** 2; B = np.abs(np.fft.rfft(b[i:j])) ** 2; f = np.fft.rfftfreq(j - i, 1 / sr)
    # Train power = smoothed spectral difference (on minus muted), floored at 0.
    k = 200; D = np.maximum(np.convolve(A, np.ones(k) / k, 'same') - np.convolve(B, np.ones(k) / k, 'same'), 0)
    print(f"{'':10} added power above 6 kHz: {10 * np.log10(D[f > 6000].sum() / max(D.sum(), 1e-20) + 1e-15):6.1f} dB of the added total; full-band lift {db(a[i:j]) - db(b[i:j]):+5.1f} dB")
if band:
    idx = np.concatenate([np.arange(int(t * sr), min(n, int((t + 0.1) * sr))) for t, d in tr if band[0] <= d <= band[1]] or [np.array([], int)])
    if len(idx):
        print(f"loco {band[0]}-{band[1]}u ({len(idx) / sr:.1f} s)  band rms on {db(fa[idx]):6.1f} muted {db(fb[idx]):6.1f} lift {db(fa[idx]) - db(fb[idx]):+5.1f} dB")
