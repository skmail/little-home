# Puts the spray layer on both waterfalls in audio.ts (working tree or a HEAD copy). Usage: python3 spray_wire.py <file>
import sys
p = sys.argv[1]
s = open(p).read()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:70], s.count(a))
    s = s.replace(a, b)
rep("  minnaertBubbles: AudioBuffer;\n  leafRustle: AudioBuffer;", "  minnaertBubbles: AudioBuffer;\n  waterSpray: AudioBuffer;\n  leafRustle: AudioBuffer;")
rep("    minnaertBubbles: float32ToMonoAudioBuffer(ctx, raw.minnaertBubbles, sr),\n", "    minnaertBubbles: float32ToMonoAudioBuffer(ctx, raw.minnaertBubbles, sr),\n    waterSpray: float32ToMonoAudioBuffer(ctx, raw.waterSpray, sr),\n")
rep("    // Clamped, soothing liquid cascade + Minnaert bubbles (smooth ceiling <= 3.4 kHz -> never noisy up close!)",
    "    // Rumble + cascade body + dense spray. No tonal bubbles on the falls: single sine chirps read as\n    // separate \"boq\" events over the roar (user, 2026-12-04). Ceiling <= 3.4 kHz.")
rep("    const lfBubbleG = audioCtx.createGain();\n    lfBubbleG.gain.value = 0.42;\n    lfBubbleG.connect(lowerFallGain);\n    startLoop(audioCtx, buffers.minnaertBubbles, 0.8, lfBubbleG, 1.04);",
    "    const lfSprayG = audioCtx.createGain();\n    lfSprayG.gain.value = 0.42;\n    lfSprayG.connect(lowerFallGain);\n    startLoop(audioCtx, buffers.waterSpray, 0.8, lfSprayG, 1.04);")
rep("    const ufBubbleG = audioCtx.createGain();\n    ufBubbleG.gain.value = 0.36;\n    ufBubbleG.connect(upperFallGain);\n    startLoop(audioCtx, buffers.minnaertBubbles, 3.8, ufBubbleG, 0.96);",
    "    const ufSprayG = audioCtx.createGain();\n    ufSprayG.gain.value = 0.36;\n    ufSprayG.connect(upperFallGain);\n    startLoop(audioCtx, buffers.waterSpray, 3.8, ufSprayG, 0.96);")
open(p, 'w').write(s)
