# little-home

## Look changes (materials, textures, post): use the look system, not scene code

- Plan and rules: `docs/plan.md`.
- Find an id: `grep -rn "'<area>\." src/look/atlas/`. Read only that block.
- Try an idea: write `src/look/effects/<name>.ts` (`export default { ... } satisfies Layer`, type-only imports), then open `?effect=<name>` (stack: `?effect=a,b`).
- In `npm run dev`, saving an atlas, effect or `.glsl` file swaps it in place (no reload); the console says what was rebuilt.
- A grade change replaces one stage chunk (`glsl.grade.*`, files in `src/look/glsl/grade/`), never the whole shader.
- See it: `npx vite build --outDir scratch/look/dist && node scratch/look/look.mjs scratch/look/dist <name>` → `scratch/look/shots/<name>.jpg` (default left, effect right).

## Showing work in the running game (dev)

- `[from game]` lines come from the user in the game (pasted, queued in the bridge inbox, sent via `agy` in iTerm2, or started as a new Antigravity conversation).
- To show variations live (no reload) or read queued in-game messages (`game_get_messages`), use the `little-home-game` MCP tools (provided by `.agents/plugins/little-home-game/`): read `docs/game-bridge.md`.

## Throwaway output

- Builds, shots, recordings, logs, backups and patches from a probe go under `scratch/out/<area>/` (ignored). Harness scripts stay in `scratch/<area>/` and are committed.

## Rocket tower doors

- Plan and progress: `docs/rocket-doors.md`.
- Sky plan: `docs/sky.md`.

## Agent workers

- Rules for every worker: `docs/workers.md`.
