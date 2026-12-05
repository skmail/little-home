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
- [x] 3. Dev panel (`src/look/panel.ts`, dev only). Key **L** opens a 320 px dock at the right: one group per id the scene has read, numbers as sliders (with a typed field), colours as pickers (`0xrrggbb` as sRGB, `[r, g, b]` `*Color` arrays as linear). A changed row is marked; its dot resets it.
  The edits are one more layer, above the effects (`setPanelLayer` in `layer.ts`), applied through the step-2 watchers at most once a frame. There is no second update path.
  "Save as effect": a name field, prefilled with the last effect in `?effect`. The file holds only the changed values. A new name creates `effects/<name>.ts` and loads `?effect=…,<name>`. The last effect's name saves into it, in place, but only if the panel wrote that file (first-line marker). Hand-written effects and other existing names are refused, with the reason. The dev server writes the file (`look-save` in `vite.config.ts`, over the HMR socket).
  Proof: `node scratch/look/panel.mjs` (29 checks, real app on its own dev server).
- [x] 4. The other stone uses move to `use` lines: 17 calls (architecture 10, trainMountain 3, trainTrack 1, rocketTower 2, modernBuilding 1; terrain has none). 16 new `stone.*` entries plus a walk-mode bridge entry, values unchanged, and 18 uses.
  Facts of the place that are not look (a waterline) come from the call: `stoneMaterial(use, textures, { waterY })`, with `wetRise` in the entry. The two roofs (`procMode: 'roof'`, `mossyRoof`) are not stone and stay for step 5.
  `EFFECT_NAMES` is marked pure, so the sculpt worker (it imports trainTrack for the tunnel frames) drops the look code and the effect files.
  Near-duplicate stones are not merged (needs a side-by-side and your choice).
- [ ] 5. Other materials as entries: `extends` for entries, then the roofs, wood and metal, and the triplanar `procMode` chains (`triplanarPBR.ts:178`) become `surface.*` entries.
- [ ] 6. A global `lighting` slot (three's lighting chunk; the default sets nothing), and effects that **add** things (passes, outline hulls).
- [ ] 7. Other texture sets and the other post passes (lens, volumetric, depth light) as atlas entries.
- [ ] 8. Vibe trial: you describe one vibe; the agent builds it as one effect file and shows shots. Report the edits and tokens it took, and what the atlas could not reach.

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
