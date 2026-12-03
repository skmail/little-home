"""Builds HEAD's steamTrain.ts and audio.ts plus only this task's edits (blocks copied from the
working copy), leaving the other agent's uncommitted work out. Use: python3 stage_train.py <outDir>"""
import subprocess, sys
out = sys.argv[1]
def head(p): return subprocess.run(['git', 'show', 'HEAD:' + p], capture_output=True, text=True).stdout
def between(cur, a, b, incl_b=False):
    i = cur.index(a); j = cur.index(b, i); return cur[i:j + (len(b) if incl_b else 0)]
def rep(s, old, new):
    assert s.count(old) == 1, old[:80]
    return s.replace(old, new, 1)

cur = open('src/scene/steamTrain.ts').read()
s = head('src/scene/steamTrain.ts')
s = rep(s, "import { TRAIN_EVENT, TRAIN_SOUND, pushTrainEvent } from './trainSoundEvents';\n",
        "import { TRAIN_EVENT, TRAIN_SOUND, pushTrainEvent } from './trainSoundEvents';\nimport { TRAIN_BODY, TRAIN_CAR_STRIDE, TRAIN_WALKER } from './trainContact';\n")
a = "  updateCarTransforms(initialU, startUOffset * trackSys.trackLength);\n  group.updateMatrixWorld(true);\n"
s = rep(s, a, a + between(cur, "\n  // Each car's solid body", "TRAIN_BODY.count = Math.min(", True) + between(cur, "TRAIN_BODY.count = Math.min(", "\n", True).split("TRAIN_BODY.count = Math.min(", 1)[1])
a = "  let lastBeat = Math.floor(distTraveled / driveR / BEAT);\n"
s = rep(s, a, a + "  let lastHalfBeat = Math.floor(distTraveled / driveR / BEAT - 0.5);\n")
a = "  const CRUISE_SPEED_MPS = 1.45;\n"
s = rep(s, a, a + between(cur, "\n  // Driving.", "\n  // Sound: four exhaust beats"))
s = rep(s, "      const clampedDt = Math.min(dt, 0.05);\n      const stepDist = CRUISE_SPEED_MPS * clampedDt;\n      distTraveled += stepDist;\n",
        between(cur, "      const clampedDt = Math.min(dt, 0.05);\n      driveClock", "      distTraveled += stepDist;\n", True))
hb = head('src/scene/steamTrain.ts')
s = rep(s, between(hb, "      const beat = Math.floor(distTraveled / driveR / BEAT);", "      const whistleLap"),
        between(cur, "      const beat = Math.floor(distTraveled / driveR / BEAT);", "      const whistleLap"))
s = rep(s, "          pushTrainEvent(TRAIN_EVENT.clack, (sAxle - j * railLen) / CRUISE_SPEED_MPS, jointPos.x",
        "          drive.clacks++;\n          pushTrainEvent(TRAIN_EVENT.clack, agoOf(sAxle - j * railLen), jointPos.x")
a = "        if (i < TRAIN_SOUND.carCount) {\n          const cm = cars[i].root.matrix.elements;"
s = rep(s, a, between(cur, "        if (i < TRAIN_BODY.count) {", a) + a)
open(out + '/steamTrain.ts', 'w').write(s)

cur = open('src/scene/audio.ts').read()
s = head('src/scene/audio.ts')
s = rep(s, "  WHISTLE_VARIANTS,\n  renderChuff,", "  WHISTLE_VARIANTS,\n  PEEP_VARIANTS,\n  BRAKE_VARIANTS,\n  renderChuff,")
s = rep(s, "  renderWhistle,\n} from './trainFoley';", "  renderWhistle,\n  renderWhistlePeep,\n  renderBrakeHiss,\n} from './trainFoley';")
s = rep(s, "const WHISTLE_GAIN = 0.3;\n", "const WHISTLE_GAIN = 0.3;\n" + between(cur, "// A warning peep is a short blow", "const CLANK_GAIN"))
s = rep(s, "  const whistleBank: AudioBuffer[] = [];\n", "  const whistleBank: AudioBuffer[] = [];\n  const peepBank: AudioBuffer[] = [];\n  const brakeBank: AudioBuffer[] = [];\n")
a = "  const rollDeckGains: GainNode[] = [];\n"
s = rep(s, a, a + between(cur, "  // The rolling loops, slowed with the train", "  let rollTunnelLP"))
a = "    for (let v = 0; v < WHISTLE_VARIANTS; v++) jobs.push("
s = rep(s, a, between(cur, "    for (let v = 0; v < PEEP_VARIANTS; v++)", a) + a)
s = rep(s, "    for (let i = 0; i < n; i++) {\n      if (trainVoices >= TRAIN_MAX_VOICES) break;\n      const o = i * TRAIN_EVENT_STRIDE;\n      const kind = ev[o];\n",
        between(cur, "    for (let i = 0; i < n; i++) {\n      const o = i * TRAIN_EVENT_STRIDE;", "      const x = ev[o + 2]"))
a = "      } else if (kind === TRAIN_EVENT.clack) {"
s = rep(s, a, between(cur, "      } else if (kind === TRAIN_EVENT.peep) {", a) + a)
s = rep(s, "        runningNodes.push(src);\n      };\n      rollBeds.forEach((b, d) => loop(b!, rollDeckGains[d], ROLL_GAIN));",
        "        runningNodes.push(src);\n        return src;\n      };\n      rollBeds.forEach((b, d) => rollSources.push(loop(b!, rollDeckGains[d], ROLL_GAIN)));")
s = rep(s, between(head('src/scene/audio.ts'), "    // Power-balanced so a crossing", "    rollTunnelLP!.frequency"),
        between(cur, "    // Power-balanced so a crossing", "    rollTunnelLP!.frequency"))
open(out + '/audio.ts', 'w').write(s)
