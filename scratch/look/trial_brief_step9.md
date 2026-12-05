You are the worker for a look-system vibe trial in the repo (a three.js diorama game). Work alone and directly; do not spawn agents.

## The vibe (from the user)
**Golden autumn evening**: low warm sun, long shadows, amber foliage, damp moss, warm wood.

## Task
Build this vibe as ONE effect file, `src/look/effects/goldenEvening.ts` (plus any `.glsl` files it imports from `src/look/effects/goldenEvening/`), then show shots. There is no existing version for you to use: write it from scratch. Do NOT read any older version of these files, the git history or log of them, or step 8 of docs/plan.md (that is the earlier answer; reading it spoils the comparison).

## Read first (narrowly: grep, then read only the block you need)
- `CLAUDE.md` (project) and `docs/plan.md`: the intro, "Rules" and the step lines 1-7 and 9. Skip step 8.
- Find an id: `grep -rn "'<area>\." src/look/atlas/`. Read only that block.
- Effect rules: `export default { ... } satisfies Layer`, type-only imports, later keys win, plain objects merge, anything else replaces.

## Build and see
- `npx vite build --outDir scratch/look/dist && node scratch/look/look.mjs scratch/look/dist goldenEvening --cases=classic-orbit,modern-orbit,train-orbit,train-walk`
  → `scratch/look/shots/goldenEvening.jpg` (default left, effect right). Read the jpg to see it. Smaller sheets while iterating: `--width=700`.
- `npx tsc --noEmit -p .` must pass.
- Budget: at most 5 build-and-shot rounds. Count them.

## Taste rules (check before you finish; fix or name a deliberate departure)
- Every surface matte: no new gloss, metalness or reflections; no bloom, no glow halos; nothing clips to white except lights.
  Check: `node scratch/look/clip_halves.mjs scratch/look/shots/goldenEvening.jpg 4` (near-white % and mean luma, default vs effect per row).
- Water keeps 3 tones (body, deep, foam); no new white on water.
- Buildings: at most 3 hues each.
- No flicker sources (static values only).
- Form does the work; the vibe must read at a glance in every row.

## Do not
- Edit any file outside `src/look/effects/goldenEvening.ts` and `src/look/effects/goldenEvening/`. If the atlas cannot reach something, write it down; do not change shared code.
- Commit, push, or run a dev server.

## Report (final message, short)
1. The intent in one sentence, and the 2-3 decisions that carry it.
2. Files and line counts; the atlas ids the effect sets (count them; say how many are GLSL text).
3. Rounds used, and what changed in each round.
4. The taste check numbers (near-white %, mean luma per row).
5. What the atlas could not reach, worst first.
