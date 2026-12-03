# Lap A/B from lap_events.mjs (on vs muted, walker fixed): the whistle in its band, and the chuffs
# just before vs inside the tunnel (body and top bands). Use: python3 scratch/train/lap_ab.py <onDir> <mutedDir>
import sys, json, numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt
def load(d):
    sr, x = wavfile.read(d + '/master.wav'); j = json.load(open(d + '/lap.json'))
    return sr, x.astype(float).mean(1) / 32767, j
sr, a, ja = load(sys.argv[1]); _, b, jb = load(sys.argv[2])
n = min(len(a), len(b)); a, b = a[:n], b[:n]
db = lambda x: 10 * np.log10(np.mean(x * x) + 1e-15)
def lift(lo, hi, t0, t1):
    sos = butter(4, [lo, hi], 'bandpass', fs=sr, output='sos'); fa = sosfilt(sos, a); fb = sosfilt(sos, b)
    i, j = int(t0 * sr), int(t1 * sr); return db(fa[i:j]), db(fb[i:j])
V = ja['voices']; p0 = ja['perf0']
w = [v for v in V if v['kind'] == 'whistle'][0]
tw = w['t'] - p0 + w['when']
d = np.hypot(w['x'], w['z'] - 2)
on, mu = lift(800, 4000, tw + 0.05, tw + 1.3)
print(f"whistle at {tw:.1f} s, loco {d:.1f} units from the walker: 800-4000 Hz on {on:.1f} muted {mu:.1f} lift {on - mu:+.1f} dB")
# Tunnel: chuffs whose loco is within the bore vs 3 s before the rear portal.
rear, front = np.array([5.94, -3.02]), np.array([7.36, -0.78])
ch = [v for v in V if v['kind'] == 'chuff']
def win(pred):
    ts = [v['t'] - p0 + v['when'] for v in ch if pred(v)]
    return (min(ts), max(ts)) if ts else None
mid = (rear + front) / 2
inside = win(lambda v: np.hypot(v['x'] - mid[0], v['z'] - mid[1]) < 0.5)
if inside:
    t0, t1 = inside; before = (t0 - 5.5, t0 - 3.0)
    for lo, hi in [(150, 400), (400, 1000), (1000, 3000)]:
        o1, m1 = lift(lo, hi, *before); o2, m2 = lift(lo, hi, t0, t1)
        print(f"{lo:4}-{hi:<4} Hz  before tunnel on {o1:6.1f} (lift {o1 - m1:+5.1f})  in bore on {o2:6.1f} (lift {o2 - m2:+5.1f})")
