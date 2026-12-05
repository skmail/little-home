---
name: new-look
description: Create a NEW look for little-home (lighting, colour, atmosphere, post) from a brief such as "create a new look to make the lighting and colours cinematic". Every run is a fresh iteration that reuses nothing from existing looks or earlier iterations. It writes a technique document (the maths) first, then builds one effect file and shows it. Use whenever the user asks for a "new look", "another look", "a different take on the look", or repeats a look brief.
---

# new-look

The user asks for a new look because what exists does not satisfy them. A tweak of an existing look is a
failure of this skill, even if it looks good. The same brief asked again means **a new iteration that must
differ in technique from every earlier one**, not in parameter values.

## 0. Rules that bind every run

- **Reuse nothing that makes a look.** Do not open, copy, extend, stack or tune:
  - any existing effect (`src/look/effects/*.ts` and their `.glsl` files: e.g. amberink, goldenEvening, granite),
  - any earlier iteration of this skill (`docs/looks/*.md` and their effect files),
  - the default grade chunks' maths (`src/look/glsl/grade/*.glsl`). An effect that changes a stage replaces
    that chunk with new code. It does not copy the default chunk and nudge numbers.
- **The plumbing is allowed. It is the canvas, not a look:** the `Layer` type, atlas ids, the `glsl.*` stage
  slots (one stage per `#include`), `post.added`, `light.<scene>`, `outline.hulls`, `?effect=`, and the
  shot and bridge tools. Read `docs/plan.md` "Rules" for how they work.
- **New name, new file, every iteration.** Never overwrite an earlier iteration's effect: the user compares them.
  The name says the technique, not a theme word from the brief (`logPrintAgx`, not `cinematic2`).
- **The user's taste rules bind** (global `~/.claude/MEMORY.md`, type `taste`, and the feedback rules there).
  Known ones that a look can break: every surface matte (no specular hotspots), **no bloom, no glow halos,
  nothing clips to white except lights**, **no film grain**, crisp post (sharpen is allowed), water has 3 tones
  and no white at night, ≤ 4 hues in a HUD. A technique that breaks one is named in the document as a
  deliberate departure, with the reason, or it is not used.
- **Scene code is out of scope.** Only the effect file and its `.glsl`. If the atlas cannot reach something
  the look needs, write it under "Gaps" in the document; do not edit defaults or builders.

## 1. Read the ledger (before thinking about the look)

`docs/looks/README.md` lists every iteration: brief, name, the techniques per axis, and the user's verdict.
For this brief (and close variants of it), list the techniques already used on each axis. Those are banned
for this run. If the user rejected an iteration, read its verdict line: it says what they did not want.

## 2. Write the technique document first (no code before it exists)

`docs/looks/<name>.md`, in short plain sentences:

1. **Intent**: one sentence on what the frame should feel like. Then the 2-3 decisions that carry it.
2. **How this differs**: one line per earlier iteration of this brief, naming the technique swapped out.
3. **Pipeline**: a Mermaid flowchart of the stages this look touches, in render order (light → material → fog → tone map → grade → lens).
4. **Techniques**: one section per axis this look changes. For each one:
   - its name and source (paper, standard or author; e.g. "AgX (Sobotka 2022)", "ASC CDL", "Bradford CAT", "Henyey-Greenstein phase"),
   - **the maths**: the equations as they will run, with every symbol defined,
   - where it plugs in: the atlas id or `glsl.*` stage it replaces,
   - its parameters with the starting values and why,
   - its per-pixel cost (ALU, texture reads) and what it reads (depth, normals, scene colour).
5. **Taste check**: each taste rule above, and how this look keeps it (or the named departure).
6. **Gaps**: what the atlas could not reach.

Pick each axis's technique from a family not used before for this brief. The families to draw from (not a
limit, an aid; a new technique beats a listed one):

| Axis | Families |
|---|---|
| Tone map | AgX; ACES (RRT+ODT fit, Hill); Hable/Uncharted 2; Lottes; GT (Uchimura); Reinhard extended / per-luminance; Hejl-Burgess; log encoding + an analytic print curve (film emulation); a custom spline toe/shoulder |
| White balance | Kelvin → xy (Planckian locus, Kang 2002) → von Kries or Bradford CAT in LMS |
| Grade | ASC CDL (slope, offset, power, saturation); lift-gamma-gain; split toning or hue rotation in OKLab/OKLCh; hue-vs-hue / hue-vs-sat curves; channel mixer; two-strip / three-strip Technicolor matrices; bleach bypass (luma blend); an analytic 3D LUT |
| Light | key/fill ratio and colour contrast; wrap or half-Lambert diffuse; sky-dome hemisphere gradient; a colour temperature per light; shadow tint |
| Atmosphere | height fog (Beer-Lambert, exponential density); aerial perspective (Rayleigh + Mie, Henyey-Greenstein phase); depth-based desaturation |
| Lens | natural vignette (cos⁴ falloff); anamorphic aspect of the vignette; chromatic aberration (radial, per channel); local contrast or unsharp mask; a letterbox (frame) |

Commit the document on `main` (path-scoped `git add`) before writing code. Do not wait for approval: the user
redirects from the shots.

## 3. Build

- Load the `webgl-performance` skill before writing a shader.
- `src/look/effects/<name>.ts` (`export default { ... } satisfies Layer`, type-only imports) and
  `src/look/effects/<name>/*.glsl`. Implement exactly the maths in the document. If the build makes you
  change a technique, change the document in the same commit.
- In `npm run dev`, saving the effect or its `.glsl` swaps it live (no reload). The user's game is on :5173.

## 4. Check and show

- Shots: `npx vite build --outDir scratch/look/dist && node scratch/look/look.mjs scratch/look/dist <name>`
  → `scratch/look/shots/<name>.jpg` (default left, the look right). Shoot classic, modern and train (day and
  night where the look touches light). Look at them yourself against the intent and the taste rules: up to
  3 fix rounds.
- Cost: `before → after` GPU ms on the orbit view (the cheap rung of the ladder in `webgl-performance`). Name
  the rung.
- Show it live: a 2-line bridge variant (`docs/game-bridge.md`, "Options to compare") that calls
  `ctx.useEffects(['<name>'])`, pushed with `game_show_variant`, so the user switches Original / this look in
  the game. Send the shots with `SendUserFile`.
- Commit the effect on `main` (path-scoped, `npx tsc --noEmit && git commit`), never push unasked.

## 5. Update the ledger

Add one row to `docs/looks/README.md`: date, brief (the user's words), name (link to its document), the
technique per axis, cost, and `verdict: —`. When the user reacts to it, write their words in the verdict.
