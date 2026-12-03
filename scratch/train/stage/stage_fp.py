"""Builds HEAD's firstPerson.ts plus only this task's train edits (taken from the working copy),
so the commit carries none of the other agent's uncommitted water work.
Use: python3 stage_fp.py <out>"""
import subprocess, sys
cur = open('src/firstPerson.ts').read()
s = subprocess.run(['git', 'show', 'HEAD:src/firstPerson.ts'], capture_output=True, text=True).stdout
def between(a, b):
    i = cur.index(a); return cur[i:cur.index(b, i)]
def ins_after(anchor, text, nth=1):
    global s
    i = -1
    for _ in range(nth): i = s.index(anchor, i + 1)
    j = i + len(anchor); s = s[:j] + text + s[j:]
def ins_before(anchor, text):
    global s
    i = s.index(anchor); s = s[:i] + text + s[i:]
ins_after("import { FoliageSprings } from './foliageSprings';\n", "import { TRAIN_BODY, TRAIN_CAR_STRIDE, TRAIN_WALKER } from './scene/trainContact';\n")
ins_after("    foliageContact: FoliageBrushContact;\n", "    /** The eased velocity a moving train car is pushing the walker with (x, z). */\n    trainPush: [number, number];\n")
ins_after("const ISLAND_WALK_RADIUS = SCENE_PARAMS.island.radius - 0.26;\n", between("// A moving train car eases the walker aside", "const TRAIN_PUSH_EASE = 0.15;\n") + "const TRAIN_PUSH_EASE = 0.15;\n")
ins_after("      if (ancestorMatches(obj, SKIP_SUBTREE_RE)) return;\n", between("      // The train moves: it is collided live", "\n      const mat = ") + "\n")
ins_before("interface FoliagePoint {", between("/**\n * Keeps the walker's capsule", "interface FoliagePoint {"))
ins_after("  let velY = 0;\n", between("  // Eased push from a moving train car", "  let yaw = spawn.yaw;"))
ins_before("    if (wantJump && grounded) {", between("    // A moving car within reach eases the walker off the line", "    if (wantJump && grounded) {"))
line = "      colliders.resolveHorizontal(feetPos, PLAYER_RADIUS, curHeight);\n"
res = "      resolveTrain(feetPos, PLAYER_RADIUS, curHeight, trainPush);\n"
ins_after(line, res, 1)
ins_after(line, res, 2)
ins_after(line + res + "    }\n", between("    TRAIN_WALKER.active = true;\n", "\n    // Smooth camera eye") + "\n")
ins_after("        posZ: +foliageContact.posZ.toFixed(3),\n      },\n", "      trainPush: [+trainPushVx.toFixed(4), +trainPushVz.toFixed(4)],\n")
ins_after("    dispose: () => {\n", "      TRAIN_WALKER.active = false;\n")
# the comment on the first resolve call
s = s.replace("      // Resolve walls/railing/trees/boulders/island rim\n" + line + res, "      // Resolve walls/railing/trees/boulders/island rim, then the train (last: never left inside it)\n" + line + res, 1)
open(sys.argv[1], 'w').write(s)
