# Step 7: splits the three texture-part functions of src/scene/textures.ts into one generator per
# texture (each an atlas entry). Line numbers are those of commit 7fdad7d. Run once.
import re, sys
p = 'src/scene/textures.ts'
L = open(p).read().split('\n')
def ln(a, b):  # 1-based inclusive
    return L[a-1:b]
def rhs(line):
    m = re.match(r'\s*const \w+ = (packCanvasRaw\(.*\));\s*$', line)
    assert m, line
    return m.group(1)
# (name, params type or None, comment range, body range, pack lines (map, bump?))
S = [
  ('drawPlateGlaze', None, (223, 224), (225, 253), [254]),
  ('drawSlateShingles', None, (417, 417), (418, 495), [496, 497]),
  ('drawOakPlanks', None, (500, 500), (501, 568), [569, 570]),
  ('drawBeamWood', None, (572, 572), (573, 617), [618, 619]),
  ('drawLimestoneBlock', None, (628, 628), (629, 675), [676, 677]),
  ('drawSoilSection', None, (679, 679), (680, 725), [726, 727]),
  ('drawTerrainDetail', None, (729, 729), (730, 746), [747]),
  ('drawCliffRock', None, (749, 749), (750, 798), [799, 800]),
  ('drawLeafCluster', 'LeafClusterLook', (803, 803), (804, 998), [999]),
  ('drawPineBough', None, (1001, 1001), (1002, 1039), [1040]),
  ('drawSpruceWhorl', None, (1042, 1044), (1045, 1119), [1120]),
  ('drawFernFrond', 'FernFrondLook', (1122, 1122), (1123, 1212), [1213]),
  ('drawFlowerPetals', None, (1215, 1218), (1219, 1371), [1372]),
  ('drawMushrooms', None, (1374, 1374), (1375, 1439), [1440]),
  ('drawBladeDetail', 'BladeDetailLook', (1442, 1444), (1445, 1477), [1478]),
  ('drawFoliageAtlas', 'FoliageAtlasLook', (1480, 1484), (1485, 1684), [1685]),
  ('drawSmokePuff', None, (1688, 1688), (1689, 1708), [1709]),
]
out = []
def emit_fn(name, ptype, crange, brange, packs):
    com = [l.strip()[3:] if l.strip().startswith('// ') else l.strip()[2:] for l in ln(*crange)]
    out.append('/** ' + com[0])
    for c in com[1:]:
        out.append(' * ' + c)
    out[-1] += ' */'
    arg = f'p: {ptype}' if ptype else ''
    out.append(f'export function {name}({arg}): TextureMaps {{')
    out.extend(ln(*brange))
    maps = [rhs(L[i-1]) for i in packs]
    if len(maps) == 1:
        out.append(f'  return {{ map: {maps[0]} }};')
    else:
        out.append('  return {')
        out.append(f'    map: {maps[0]},')
        out.append(f'    bump: {maps[1]},')
        out.append('  };')
    out.append('}')
    out.append('')

head = L[:217]  # up to line 217 (before generateMasonryRaw)
tail = L[1711:]  # from line 1712 (after generateNatureRaw)
# rubble: lines 257-398 dedented, as a top-level function
rub = ln(257, 398)
rubble = []
rubble.append('/** ' + rub[0].strip()[3:] + ' */')
for l in rub[1:]:
    rubble.append(l[2:] if l.startswith('  ') else l)
emit_fn(*S[0])
out.extend(rubble)
out.append('')
out.append('''/** Hand-laid rubble masonry in one of two looks (see texture.fieldstone and texture.castleStone). */
export function drawRubbleStone(p: RubbleStoneLook): TextureMaps {
  const [c, bc] = buildRubbleStone(p.seed, p.brightness, p.warmShift, p.rows, p.mortarLuma);
  return {
    map: packCanvasRaw(c, { repeat: [1, 1], srgb: true }),
    bump: packCanvasRaw(bc, { repeat: [1, 1], srgb: false }),
  };
}
''')
for s in S[1:]:
    emit_fn(*s)
open(p, 'w').write('\n'.join(head + ['@@PARTS@@', ''] + out + tail))
