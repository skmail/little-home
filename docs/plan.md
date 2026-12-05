# Plan: the look system (atlas, layers, effects)

Goal: you describe a vibe (how things look in the game), and the agent builds it as **one effect file**
with few edits and few tokens. There are **no UI controls**: no new panel work, no panel test cases.
**No cost in the architecture**: everything resolves once during the build, and nothing runs in the frame loop.
Test for each step: does it make "vibe → one effect file → shot" cheaper or more reliable?

```mermaid
flowchart LR
  URL["?scene=train&effect=a,b"] --> Stack["layer stack<br/>atlas ← a ← b"]
  Atlas["src/look/atlas/*<br/>(defaults)"] --> Stack
  Stack -->|"look(id), once, at build"| Build["builders<br/>materials, passes, textures"]
  Stack -->|"{ id, effects } via postMessage"| Worker["texture worker<br/>(imports its own atlas area)"]
```

## Rules

- **Atlas** (`src/look/atlas/`): typed entries by id. Areas register on import; a worker imports only the areas it reads.
- **Names say what a thing is, not where it is**: `stone.mossyGrey` (material), `pbr.naturalStone` (texture), and one line for each place: `river.bankRock: { material }`.
- **Effects** (`src/look/effects/<name>.ts`): `export default { ... } satisfies Layer`. Later effects win for each key. Plain objects merge. Anything else replaces.
- **Effects import only types.** A runtime import from an effect splits app code out of the main chunk (measured: 400 kB). To wrap a default function, take it as the last argument (`base`).
- **No names of themes in code.** Lists come from the files (`import.meta.glob`). A search for an effect name must find only its own file.
- **Shader chunks**: a `#include "glsl.x"` line resolves against the atlas, so an effect replaces one stage, not a whole shader.
- **Proof for each step**: identical program sources (`scratch/look/program_sources.mjs`), identical texture bytes (`scratch/perf/texture_hashes.mjs`), a pixel diff (`scratch/perf/imgdiff.mjs`) whose residue is only moving state, and the main chunk size reported.

## Steps

- [x] 1. Core: `look`, `glsl` includes, layer stack from `?effect=a,b`, the effect dropdown from the files.
  Atlas areas: `post.grade` (split into 11 stage chunks), `pbr.naturalStone`, the river stones (`stone.*`, `river.*Rock`).
  Example effect `granite` (wraps a texture, changes a material, replaces a grade stage and adds a uniform).
- [x] 2. Hot-swap in place (dev only): a Vite plugin re-imports a changed atlas, effect or `.glsl` file. Only the slots that changed rebuild. Shader text: one program. Values: set on the object.
  The `look-hot` plugin (`vite.config.ts`, serve only) makes each atlas area accept its own update, and `layer.ts` accept its effects.
  `watchLook(read, apply)` records the ids that `read` looks up. After an update, `layer.ts` compares each id's default and layer values, before and after, and runs `apply` again only where an id changed.
  Watchers: the grade pass (uniform values; new text = one program), stone materials (values on the material), PBR sets (the generator runs again on the main thread, bytes into the live textures).
  A changed id that was read but has no watcher reloads the page. Proof: `node scratch/look/hot.mjs` (8 cases, real app on its own dev server).
- [x] 3. Dev panel (key L, sliders, "Save as effect"). Removed on 2026-12-05: the goal has no UI controls. Git history keeps it (commit 9710b34).
- [x] 4. The other stone uses move to `use` lines: 17 calls (architecture 10, trainMountain 3, trainTrack 1, rocketTower 2, modernBuilding 1; terrain has none). 16 new `stone.*` entries plus a walk-mode bridge entry, values unchanged, and 18 uses.
  Facts of the place that are not look (a waterline) come from the call: `stoneMaterial(use, textures, { waterY })`, with `wetRise` in the entry. The two roofs (`procMode: 'roof'`, `mossyRoof`) are not stone and stay for step 5.
  `EFFECT_NAMES` is marked pure, so the sculpt worker (it imports trainTrack for the tunnel frames) drops the look code and the effect files.
  Near-duplicate stones are not merged (needs a side-by-side and your choice).
- [x] 5. Other materials as entries. `extends`: an entry names a base in its area and gives only the keys that differ (`roof.paleSlab`, `metal.dullBrass`); a layer that changes the base changes the child.
  `procMode` became `surface.rock`, `surface.masonry`, `surface.roof`: projection space, ground-blend defaults, damp weight and the albedo GLSL. One program per surface, as before.
  The analytic branches (no texture set: `rock`, `masonry`, `wood`, `roof`, `default`) had no caller and were deleted on approval, with the helpers and the `uStoneRows` uniform that only they used (~250 GLSL lines).
  The two roofs are `roof.*` entries; stone and roofs share `triplanarMaterial(use)` (`src/look/material.ts`, was `stone.ts`). Entry key `surface` (the MeshStandardMaterial values) is now `standard`.
  22 wood and metal materials are `standardMaterial(use, maps)` calls: 5 `wood.*` and 16 `metal.*` entries, 22 use lines. Their maps come from the call (texture sets are step 7).
  Not in this step: the Lambert timbers (track trestle, tower timber and shingles, prop wood, train wood) and the batched tag colours of the train and the track props. A vibe that changes all wood needs them.
  Proof in dev: `node scratch/look/hot.mjs`, now 11 cases (new: a wood value, a base entry reaching its `extends` child, surface GLSL text).
- [x] 5b. The rest of the wood and metal. Lambert entries have their own shape (`LambertMaterial`: colour, vertex colours, bump scale, `silver`) and builder `lambertMaterial(use, maps)` beside `standardMaterial`, with the same `watchLook` hot swap.
  The silvered-timber shader is look, so its `sat`/`gain` sit in the entry (`silver`) and the builder sets it (program keys unchanged). Rust, brush and sleeper shaders stay with their places: their parameters are part shape.
  New entries: 4 `wood.*` (silver timber, silver shingle, tinted silver timber, tinted coach), 5 `metal.*` (lattice steel, dark cast iron, girder steel, rusty iron, pressed steel), `matte.tinted`; 11 Lambert uses (trestle, viaduct, track, signal tower, the four batches).
  Batched tag colours are tint uses: `'train.coal': { batch: 'train.matte', tint: 0x18181b }` (15 train, 6 track props). `batch` names the shared material's use; `tinted(use, batches)` resolves both, so a tag cannot name a batch its batcher lacks (tsc).
  In dev a changed tint repaints its parts' vertex runs in the merged geometry (`watchTints`); a tint moved to another batch reloads.
  The six signal-tower key materials held values that never drew (they only keyed the batcher): they are bare tags now, and `metal.castIron` / `metal.polishedBrass` (used only by two of them) are deleted.
  Not reached: the rail (its colour is GLSL only), hay, twine, the train's canvas roof (not wood or metal).
  Proof in dev: `node scratch/look/hot.mjs`, now 13 cases on 3 pages (new, train scene: a Lambert wood value, a use tint).
- [x] 6. The light, a global lighting slot, and effects that **add** things.
  Light entries (`src/look/atlas/light.ts`): the day rig of each scene (`light.classic`; `light.modern` and `light.train` extend it: backdrop, sun, hemisphere, fill, bounce, environment strength), the blend targets `light.dusk` and `light.night`, `light.shadow` (softness, bias), `light.exposure`, `light.environment` (the PMREM studio: dome colours and the three cards).
  Code keeps the facts: shadow-camera bounds, map size, the lanterns, the day/night animation. Dev watchers set new values on the live lights, the shadow, the ivy's sun and rebake the environment.
  The lighting slot `glsl.lighting.direct` runs for each direct light in every lit material (`src/look/lighting.ts`). Empty, it leaves three's chunk untouched; in dev a new text recompiles every lit material.
  A layer adds through open entries keyed by its own names: `post.added` (a pass `beforeGrade` or `afterGrade`, `src/look/post.ts`) and `outline.hulls` (back-face hulls pushed out along view-space normals, on meshes named by use or material id or `area.*`, `src/look/outline.ts`; look materials carry their use in `userData.lookUse`).
  Example effect `amberink`: a lower warmer sun, amber grazing light (slot), a graduated amber filter (afterGrade pass) and ink hulls on `wood.*`. The `beforeGrade` place was probed with a scratch effect (one pass, image darker), not committed.
  The uncalled synchronous scene build (`buildScene`, its assemble copy and five sync wrappers) is deleted, with the dead shadow values it set (HybridShadowSystem overwrote them) and `SCENE_PARAMS.lights`, `.tone`, `.table`.
  Proof in dev: `node scratch/look/hot.mjs`, now 15 cases (new: a light value on the live sun, the lighting slot text in 43 recompiled programs).
- [x] 7. Texture sets, the other post passes and the golden-evening gaps, as atlas entries (partly: the rest is open below).
  Textures: the six PBR sets are `pbr.*` entries (was `naturalStone` only). Every canvas texture of the texture worker is a `texture.*` entry, `{ generator, params }` (`src/look/atlas/texture.ts`): the generator gets its params and, wrapped by an effect, the default as `base`. The three part functions became 18 generators; a table (`TEXTURE_PARTS`, textures.ts) gives each its set keys and loader label.
  Colours lifted into `params` for the foliage textures: `texture.leafCluster` (leaf shade/sun ramp, sheen), `texture.fernFrond` (rachis, old/fresh pinnae), `texture.bladeDetail` (blade), `texture.foliageAtlas` (leaf, hosta, pinna, twig); the rubble masonry's brightness, warmth and mortar (`texture.fieldstone`, `texture.castleStone`). In dev a changed texture entry repaints the live map from the main thread (`watchTextures`).
  Foliage: `glsl.foliage.translucency` (the backlit leaf glow, every wind material) and the slot `glsl.foliage.color` (after the map and vertex colours; empty = nothing inserted). Water: `water.river` (body colours, ripple, gloss, env) and `glsl.water.skyReflection`. Lamps: `light.villageLantern`, `.castleBrazier`, `.frontLantern`, `.millLantern`, `.hearthGlow` (colour, day value, what night adds). `table.top`: the tabletop's day/dusk/night colours.
  Passes: `post.volumetric` (the god-ray/fog shader, GLSL in `src/look/glsl/volumetric/`) with its density zones as `glsl.volumetric.density`; `post.lens` (aperture, focus range). The depth light's look is already the grade's `glsl.grade.ao`; its pass is sampling, not look.
  Deleted: the uncalled `forgeProceduralPBRMaterials`, `SCENE_PARAMS.tableShadow.tint` and `plate.rimHeight/baseHeight/wellHeight` (no readers).
  Proof in dev: `node scratch/look/hot.mjs`, now 17 cases (new: a texture value repaints the leaf map, a lens value reaches the pass uniform).
  Open (not entries yet): colours inside the other canvas generators and the PBR forges (reachable only by wrapping the generator); the paint-worker textures (oak bark, rocket, modern) and the local scene textures (terrain ground map, hay, knit, concrete); the per-plant instance colour palettes in vegetation.ts (the foliage slot reaches them as one); the river's ShaderMaterials (falls, caps, boil, spray), smoke, window glow; the water's other GLSL colour constants; the train headlamp, rocket sconces and modern spots.
- [x] 8. Vibe trial (chosen vibe: **golden autumn evening**: low warm sun, long shadows, amber foliage, damp moss, warm wood): you describe one vibe; the agent builds it as one effect file and shows shots. Report the edits and tokens it took, and what the atlas could not reach.
  Intent: a low amber sun rakes across the diorama and lays long cool shadows; the broadleaf trees and the meadow turn gold and russet against evergreen pines and dark damp moss; the timber reads warm; all of it matte and unclipped.
  Decisions: (1) the sun: low (19°), amber, the same in all three rigs, with a cool violet sky fill; (2) the leaf hue shift in `glsl.foliage.color` (brightness kept, the plant's own hue picks gold or russet, pines stay green); (3) the evening balance in `glsl.grade.tonemap` (amber highs, violet shadows, day only). Moss, wood, table and the river's sky only support them.
  Effect: `src/look/effects/goldenEvening.ts` (74 lines) + 2 GLSL chunks (`foliage.glsl` 13, `tonemap.glsl` 15) + 1 inline chunk (the river's sky). 38 atlas ids, of which 21 are the same moss colour on every stone and roof entry.
  Tokens: 131,962 for the whole trial (one worker: reading, 4 rounds, the taste check and this report), 62 tool calls, 12 min.
  Cost: 4 of 5 build-and-shot rounds; 3 files written, then 6 edits (round 2: sun stronger, table, an unseen `background` removed; round 3: pines kept green, all broadleaf turned; round 4: sun and leaf brightness).
  Taste check: near-white pixels 0.000 % in the orbit shots, 0.001 % vs 0.003 % default in the walk (`scratch/look/clip_halves.mjs`); no bloom or glow added; no material made glossier or metallic; water keeps its 3 tones and gets no new white; no flicker source added (all values are static); buildings stay at stone, warm wood and moss roof. Mean luma is 20-25 % below the default in orbit: deliberate, it is evening.
  Default look unchanged: no shared file touched; main chunk +82 B (the effect name in the list); pixel diff vs a build without the file at the floor (classic 0.45 %, modern 0.06 %, train walk 2.76 % vs A-vs-A 1.91 %: the moving train only).
  Shots: `scratch/look/shots/goldenEvening.jpg` (classic, modern, train orbit, train walk; default left).
  The atlas could not reach, worst first:
  1. (Fixed in step 9.) **Plant kinds in the foliage slot.** Meadow grass and tree canopies turn together, so the whole ground goes amber. The pines stay green only because their translucency (0.28) is unique, which breaks the day that value changes. Wanted: `foliage.*` entries per `applyWindSway` call (vegetation.ts:1949-2886: pine, sprig, canopy, grass, fern, hosta, petal, floret, reed) with a hue/shift value, or a kind uniform in the slot's scope.
  2. (Step 9: a wrong finding; now the rig's `sky`.) **The first-person sky.** In the walk it stays the day beige: neither `light.*.background` (no visible change in any shot) nor `table.top` reaches it. Its source was not found in a short search.
  3. **The plate's shadow on the table** is analytic (`src/scene/plateAndTable.ts`) and keeps its day shape under the low sun.
  4. (Fixed in step 9.) **An area-wide moss colour.** The default sits in code (`triplanarPBR.ts:187`), so one moss colour costs 21 entries. A `mossColor` on `surface.*` would make it one line. The bright green roof moss comes from the roof vertex colours through `surface.roof.albedo` (GLSL), not from `mossColor`.
  5. **Wood texture colours.** `texture.oakPlank`, `texture.beamWood`, `pbr.agedWood`, `pbr.timberBeam` have no colour params; the warm wood came only from the material colours (and a generator wrap would cost a full pixel loop).

- [x] 9. Step-8 gaps 1, 2 and 4, then the trial again.
  Plant kinds: `foliage.*` entries (`src/look/atlas/foliage.ts`), one per `applyWindSway` call: 15 (spruce needles and bark, oak bark, broadleaf canopy, leaf sprig, grass blade, fern frond, hosta leaf, reed, ivy leaf, flower stem, heart and petal; the spire stem and floret `extends` the flower ones). An entry holds the colour, the translucency (both were in the call) and a `tint` (colour and amount) that the foliage slot reads as `uFoliageTint`. The uniform is declared only when an effect fills the slot, so default programs are unchanged. The motion stays in the call. In dev a changed entry sets the live colour and uniforms.
  The sky: `sky` (day, dusk, night) in each scene's rig (`light.classic`; the others extend it), was `background` there and in `light.dusk` / `light.night`. (Step 9 made it one `light.sky` entry; step 10 put it back in the rig, so each scene can have its own.) Gap 2 was a wrong finding: `background` already was the walk's sky. The orbit shots do not show it (the orbit camera sees the tabletop), and nothing named it the sky.
  Moss: one `moss.color` (linear RGB). The default left the code (`triplanarPBR.ts`). A material that differs gives `mossTint`, a multiplier (6 stone and 2 roof entries; 2 stone entries held the default and drop it; 6-digit ratios, so the values stay the same at the probe's 6 decimals).
  Proof in dev: `node scratch/look/hot.mjs`, now 20 cases (new: a foliage value on the live uniform, the sky on the live background, the shared moss on every stone; the moss swap compiles the 6 triplanar programs again, in dev only).
  Trial again (same vibe, one fresh worker, effect written from scratch, brief `scratch/look/trial_brief_step9.md`): `goldenEvening.ts` 57 lines + 2 GLSL chunks (`autumnLeaf.glsl` 8, `roofAlbedo.glsl` 7).

  | | Step 8 | Step 9 |
  |---|---|---|
  | Atlas ids set | 38 (21 of them one moss colour) | 21 |
  | GLSL ids | 4 (foliage slot, grade globals, tonemap, river sky) | 2 (foliage slot, `surface.roof`) |
  | Lines (effect + GLSL) | 102 | 72 |
  | Rounds | 4 of 5 | 5 of 5 |
  | Worker tokens / tool calls / time | 131,962 / 62 / 12 min | 96,411 / 25 / 7.8 min |

  One sample each, and the briefs differ (step 9 names the shot command and the files not to read), so the token figure is a direction, not a measurement of the atlas alone.
  What changed in use: per-kind tints (canopy amber 0.85, shrubs bronze-olive 0.5, grass olive-gold 0.45, fern, hosta, reed, ivy; spruce and petals untouched) replace the translucency trick; the meadow no longer turns solid amber. The walk sky is set (`light.sky`; step 10: `light.classic` `sky`). Moss is one line. No grade stage was replaced.
  Taste check (`clip_halves.mjs`): near-white 0.000 % in every orbit row, 0.003 % vs 0.003 % in the walk; mean luma 72 vs 85-88 in orbit (evening), 86 vs 90 in the walk. Draws and programs equal to the default (248 / 259 / 183 / 104; 72 / 76 / 91). Main chunk the same size as step 9; only the lazy effect's file hash differs.
  Weak points: `surface.roof` copies the default roof GLSL to add an olive shift, which the worker saw almost no effect from (a copy also misses later default changes). The train-walk girder arch reads pale cream under the low side sun.
  Not reached, per the worker, worst first: (1) the bright green roofs (the worker thinks the green is the `pbr.mossyRoof` texture, unchecked; the modern green roofs' source was not found); (2) variation inside one plant kind (the instance palettes in vegetation.ts); (3) the shadow-camera bounds at this sun height, unchecked; (4) the water stays day turquoise (`glsl.water.skyReflection` was not tried).
- [x] 10. Talk to the running game: the look loop through the game bridge (`docs/game-bridge.md`, committed as it was in e632bcb).
  The picker's report names the look: a `look:` line with the atlas ids of the picked material (`src/dev/lookIds.ts`: `house.wall → stone.fieldstoneWall (surface.masonry, pbr.fieldstone, moss.color)`, `foliage.grassBlade (…)`, or "not an atlas entry"). Plant materials carry their kind (`userData.foliageKind`). In the classic scene 40 of 95 drawn materials name their ids, 18 of them plants.
  Effects swap live: `setEffects(names)` (layer.ts, dev) takes the path of a hot update, so only the watchers of the changed ids run (7-130 ms); `showEffects` (hot.ts) keeps `?effect=` in the URL. The effect dropdown swaps in place in dev; a variant shows a look with `ctx.useEffects(['name'])` and puts the old stack back on undo, so Keep needs no porting.
  New watchers, so every effect swaps without a reload: `light.exposure` (grade uniform), `table.top` (the table's colours), `post.added` (passes rebuilt in place), `glsl.foliage.color` (the slot text is in the wind cache key when filled; the ivy key chains it).
  Every scene, now and later: the scene list is `SCENE_VARIANTS` in `src/scene/params.ts`; the picker, `?scene=` and the probe cases (`scratch/perf/lib.mjs`) read it. The sky went back into each rig (above).
  Bridge fix: a second dev server (a test harness) no longer takes `scratch/claude-bridge/server.json` from the user's.
  Proof in dev: `scratch/bridge/bridge_check.mjs` (MCP tools over stdio, variants, look variants with a switch and a clear, no reload, picker ids), `scratch/bridge/live_effects.mjs --shots` (each effect in each scene: no id without a watcher, and the live page's programs and look values equal a page loaded with `?effect=`), `hot.mjs` (20 cases).

Later (structure, not look; not needed for a vibe):
- Scenes as layers: `?scene=` loads `src/look/scenes/<name>.ts` (builders, camera, uses). The 32 `variant ===` branches move area by area.
- Terrain features as data: brook / mill race / pond modules (`terrain.ts:278, :393, :735, :827` today). `getTerrainHeight` cost per call is measured before and after; if the loop is slower, the feature list compiles into one function at load.

## Measured

| Step | Main chunk | Texture worker | Pixels vs baseline | Texture bytes |
|---|---|---|---|---|
| baseline (6983fc2) | 1,671,849 B | 42,453 B | — | — |
| 1 | 1,676,672 B (+4.8 kB, +0.29 %), no extra chunk | 45,083 B (+2.6 kB) | programs identical (72 / 76 / 91, source hashes); pixel diff only on moving objects (wheel, train, water) | identical (28 / 28) |
| 2 | 1,676,699 B (+27 B vs 1), no hot-swap code in the build | 45,083 B (same bytes) | programs identical (72 / 76 / 91) | not run: worker chunk same bytes |
| 3 | 1,676,699 B: every build file byte-identical to step 2 (SHA-1) | same bytes | identical by bytes | identical by bytes |
| 4 | 1,678,959 B (+2,260 B, +0.13 % vs 3); sculpt worker byte-identical | 45,099 B (+16 B: the kept `/* @__PURE__ */` comment) | programs identical (72 / 76 / 91); every triplanar material's parameters and uniforms identical (`scratch/look/stone_values.mjs`, 14 / 7 / 8 / 8); pixel diff at the floor except the moving train and smoke | identical (28 / 45 / 33) |
| 5 | 1,657,121 B (−21,838 B, −1.30 % vs 4: the deleted GLSL); sculpt and paint workers byte-identical | 45,242 B (+143 B: `extends` in layer.ts) | `program_sources.mjs` now hashes the compiled source too (a key alone misses onBeforeCompile text): all programs identical except the triplanar ones (6 / 4 / 6), whose vertex source is identical and whose fragment only loses the 183 unused lines (three's bump chunk returns under an undefined `USE_BUMPMAP`); every material's values identical (`stone_values.mjs` widened to all standard materials: 14+52 / 7+74 / 8+40 / 8+40; only the flickering ember and firebox differ, as A vs A); pixel diff at the floor (classic 0.016 % > 8 levels on a repeat; the first run caught the mill wheel at another angle) | identical (28 / 45 / 33) |
| 5b | 1,658,919 B (+1,798 B, +0.11 % vs 5); sculpt, paint and texture workers byte-identical | 45,242 B (same bytes) | programs identical (72 / 76 / 91, sources); every material's values identical, now with Lambert materials and a hash of every batched mesh's vertex colours (`stone_values.mjs`: 14+52+20 lambert+68 vcolors / 7+74+20+54 / 8+40+36+55); only the ember and firebox flicker (as A vs A) and one 512² map that flipped A→B in classic and B→A in train (not in A vs A or B vs B; texture bytes identical); pixel diff at the floor (train-orbit 2.31 %, 0.69 % on a repeat, A-vs-A floor 1.88 %: the moving train and smoke; classic 0.98 % / 1.18 %: the mill wheel, sheep and flowers, and classic builds no track or train) | identical (28 / 45 / 33) |
| 6 | 1,662,238 B (+3,319 B, +0.20 % vs 5b); paint and sculpt workers −318 B each (the removed params), audio workers byte-identical | 46,453 B (+1,211 B: the `amberink` effect file, inlined like `granite`) | programs identical (72 / 76 / 91, sources); every material's values identical, and the light rig now too (`stone_values.mjs`: lights with shadow settings, backdrop, environment strength, exposure, the pass chain, the ivy's sun; 12 / 14 / 7 / 7 lines): only the ember and firebox and the lantern and spot flicker differ (as A vs A); pixel diff at the floor (>8 levels: classic 0.24 %, modern 0.12 %, train 0.39 %, classic night 0.20 %, train walk 1.15 %) | identical (28 / 45 / 33) |
| 7 | 1,666,204 B (+3,966 B, +0.24 % vs 6); paint and sculpt workers −61 B each (removed params), audio workers byte-identical | 49,570 B (+3,117 B: the texture area and its dispatch) | programs identical (72 / 76 / 91, sources); every material's values identical, now with the look uniforms of water, table, foliage and the lens (`stone_values.mjs`); only the brazier, lantern and hearth flicker, the ember/firebox emissive and the modern spots differ (as A vs A); pixel diff at the floor (repeat: classic 0.45 % vs A-vs-A 0.94 %, train-orbit 1.69 % vs 1.11 %, train walk 0.80 %: the moving train and smoke only; modern 0.03 %, classic night 0.05 %); load at 4x throttle 4,740 / 4,619 ms vs base 4,820 / 4,686 ms | identical (28 / 45 / 33); all 33 worker maps identical, default and `granite` (`scratch/look/worker_textures.mjs`) |
| 8 | 1,666,286 B (+82 B vs 7: the effect name in the lazy list); the effect is its own lazy chunk | 53,563 B (+3,993 B: the effect inlined, like granite and amberink) | default: pixel diff at the floor (above); `goldenEvening`: draws and programs equal to the default (248 / 259 / 183 / 104 calls; 72 / 76 / 91 programs) | not run: no texture entry changed |
| 9 | 1,667,347 B (+1,061 B, +0.06 % vs 8 (1,666,286 B)) | 53,021 B (−542 B: the step-8 effect's 21 moss lines are now one) | programs identical (72 / 76 / 91, sources); every material's values identical (triplanar moss uniforms included); only the lamp, ember and spot flicker and one 512² map differ, and that map flips A vs A too; pixel diff at the floor (classic 0.08 % vs A-vs-A 0.11 %, modern 0.005 % vs 0.03 %, classic night 0.19 % vs 0.12 %, train-orbit 0.80 % vs 0.35 %, train walk 2.35 % vs 1.83 %: the residue is the moving train and its smoke); load at 4x throttle 3,614 / 3,660 ms vs base 3,720 / 3,596 ms | identical (28); all 33 worker maps identical |
| 10 | 1,667,387 B (+40 B vs 9); the live-swap code is dev only and not in the build | — | programs identical by source (72 / 76 / 91; only the ivy's cache key is renamed, on purpose); every material's values and the sky identical (only the known flicker differs); pixel diff at the floor (classic 0.21 %, modern 0.02 %, train-orbit 0.16 %, classic night 0.07 %, train walk 2.23 %: the moving train) | not run: no texture entry changed |
