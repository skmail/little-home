# little-home

## Look changes (materials, textures, post): use the look system, not scene code

- Plan and rules: `docs/plan.md`.
- Find an id: `grep -rn "'<area>\." src/look/atlas/`. Read only that block.
- Try an idea: write `src/look/effects/<name>.ts` (`export default { ... } satisfies Layer`, type-only imports), then open `?effect=<name>` (stack: `?effect=a,b`).
- A grade change replaces one stage chunk (`glsl.grade.*`, files in `src/look/glsl/grade/`), never the whole shader.
- See it: `npx vite build --outDir scratch/look/dist && node scratch/look/look.mjs scratch/look/dist <name>` → `scratch/look/shots/<name>.jpg` (default left, effect right).
