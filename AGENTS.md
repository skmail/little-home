# little-home

## Look changes (materials, textures, post): use the look system, not scene code

- Look rules: `docs/plan.md` (short rules only; historical step log is in `docs/plan-log.md`).
- Find an id: `grep -rn "'<area>\." src/look/atlas/`. Read only that block.
- Try an idea: write `src/look/effects/<name>.ts` (`export default { ... } satisfies Layer`, type-only imports), then open `?effect=<name>` (stack: `?effect=a,b`).
- In `npm run dev`, saving an atlas, effect or `.glsl` file swaps it in place (no reload); the console says what was rebuilt.
- A grade change replaces one stage chunk (`glsl.grade.*`, files in `src/look/glsl/grade/`), never the whole shader.
- See it: `npx vite build --outDir scratch/look/dist && node scratch/look/look.mjs scratch/look/dist <name>` → `scratch/look/shots/<name>.jpg` (default left, effect right).

## Showing work in the running game (dev)

- `[from game]` lines come from the user in the game (typed into the `claude` or `agy` iTerm2 session).
- To show variations live (no reload), use the `little-home-game` MCP tools (provided by `.agents/plugins/little-home-game/`): read `docs/game-bridge.md`.
- To re-shoot a `[from game]` debug pose (first-person or orbit) without touching the user's tab: `node scratch/look/cam_shot.mjs --debug <debug.md> --out scratch/out/<name>.jpg [--orbit scratch/out/orbit.jpg]`.

## Keep context lean

- Grep for exact symbols/ids first, then read narrow line ranges (±40 lines) instead of 300-line chunks or full files.
- Delegate multi-file "why" investigations across large scene files (`vegetation.ts`, `textures.ts`, `architecture.ts`, `trainTrack.ts`) to the `research` subagent so raw file chunks stay out of the main conversation context.
- Don't read `docs/plan-log.md` (68 KB changelog) unless specifically checking past step history.
- Never write ad-hoc Playwright scripts to capture a camera angle — use `scratch/look/cam_shot.mjs` or `game_focus` + `game_screenshot`.

## Throwaway output

- Builds, shots, recordings, logs, backups and patches from a probe go under `scratch/out/<area>/` (ignored). Harness scripts stay in `scratch/<area>/` and are committed.

## Rocket tower doors

- Plan and progress: `docs/rocket-doors.md`.
- Sky plan: `docs/sky.md`.

## Agent workers

- Rules for every worker: `docs/workers.md`.
