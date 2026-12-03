# Applies the brook-babble edits to audio.ts (working tree or a HEAD copy). Usage: python3 brook_wire.py <file>
import sys
p = sys.argv[1]
s = open(p).read()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:70], s.count(a))
    s = s.replace(a, b)
rep("  minnaertBubbles: AudioBuffer;\n  leafRustle: AudioBuffer;", "  minnaertBubbles: AudioBuffer;\n  brookBabble: AudioBuffer;\n  leafRustle: AudioBuffer;")
rep("    minnaertBubbles: float32ToMonoAudioBuffer(ctx, raw.minnaertBubbles, sr),\n", "    minnaertBubbles: float32ToMonoAudioBuffer(ctx, raw.minnaertBubbles, sr),\n    brookBabble: float32ToMonoAudioBuffer(ctx, raw.brookBabble, sr),\n")
rep("""    const bkBubbleG = audioCtx.createGain();
    bkBubbleG.gain.value = 0.68;
    bkBubbleG.connect(brook.clarityLP);
    startLoop(audioCtx, buffers.minnaertBubbles, 1.9, bkBubbleG, 1.0);""", """    // Babble, not bubbles: the sine bubbles stood out as single "boq" pings at the bridge (user,
    // 2026-12-04). At the bubbles' band level (250 Hz-2 kHz, scratch/audio/water_probe.mjs) the
    // steady babble was "a bit loud": -3 dB under it.
    const bkBabbleG = audioCtx.createGain();
    bkBabbleG.gain.value = 0.48;
    bkBabbleG.connect(brook.clarityLP);
    startLoop(audioCtx, buffers.brookBabble, 1.9, bkBabbleG, 1.0);""")
open(p, 'w').write(s)
