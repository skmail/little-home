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
- **Default for `[from game]` prop/placement requests** ("add a X here", "put Y at @spot1"): always start with a **live variant** (`src/dev/variants/<set>/v1.ts`) and push via `game_show_variant` with `show_now: true, screenshot: true` — do **not** read/edit `src/scene/` or run `tsc` / `cam_shot.mjs` until the user clicks **Keep** (or explicitly asks for scene code).
- **MCP invocation**: in Antigravity (`agy`), the bridge tools are **lazy MCP tools** on server `little-home-game_bridge` — invoke via `call_mcp_tool(ServerName: "little-home-game_bridge", ToolName: "game_show_variant" | "game_screenshot" | "game_focus" | "game_notify" | "game_clear_variants", Arguments: {...})`. Key args: `game_show_variant({ set, module, label?, message?, show_now?, screenshot? })` (no need to read its schema JSON). In Claude Code, call the `game_*` MCP tools directly.
- **Variant quick-ref** (full docs for `@paint`/`@area`/look options: `docs/game-bridge.md` — only read when needed):
  - `src/dev/variants/<set>/v1.ts`: `import type { Variant } from '../../variantApi'; export default { label: '...', apply(ctx) { ... } } satisfies Variant;` (`THREE` is a runtime value from `ctx` — use `import type * as THREE_NS from 'three'` for type annotations, only `import type` from app code, and call `ctx.track(res)` directly rather than detaching it).
  - `ctx`: `add(obj, { at? })`, `groundAt(x, z, lift?) → Vector3`, `groundNormalAt(x, z)`, `applyGroundBlend(mat, { height?, strength?, moss?, grain? })`, `makePbrMaps(size, (u,v)=>({r,g,b,rough?,height?}), { normalStrength?, wrapS?, wrapT? }?) → { map, roughnessMap, normalMap }` (`r,g,b` in `0..255`, `rough`/`height` in `0..1`, auto-disposed), `material(id, { color?, roughness? })`, `track(res)`, `noise` (`mulberry32`, `fbm2D`, `ridged2D`), `target`/`targets`, `pointsIn`, `inside`, `useEffects`.
  - Scale & framing: `EYE_HEIGHT_STAND = 0.50` (~0.30 units/m; knee-high ≈ 0.15–0.25). Orient asymmetric props at **60°–75° (3/4 profile)** to `looking_at → camera`, never head-on. Sink half-buried props by **`0.35–0.5×` radius** below `groundY`. Keep albedos muted/matte (`roughness 0.84–0.96`, `envMapIntensity ~0.35`) and check the `light:` line in `debug.md`.
- To re-shoot a `[from game]` debug pose without touching the user's tab (e.g. after porting to `src/scene/`): `node scratch/look/cam_shot.mjs --debug <debug.md> --out scratch/out/<name>.jpg [--orbit scratch/out/orbit.jpg]`.

## Keep context lean

- **Start with [`docs/codebase-map.md`](docs/codebase-map.md)** to jump directly to the right module (architecture structures live per-file in `src/scene/architecture/`, scenes live per-file in `src/scene/scenes/`).
- **Batch independent reads/greps in one turn** instead of sequential 1-at-a-time chains (every extra turn re-reads the full cached prefix and pays turn overhead).
- **Use word-bounded `grep -w`** for short terms (`urn`, `pot`, `sky`) to avoid noisy matches, then read narrow line ranges (±40 lines) instead of 300-line chunks or full files.
- **Fast path for `[from game]` prop tasks**: Turn 1 reads only the screenshot + debug `.md` (which already includes `light:` sun/exposure; skip `docs/game-bridge.md`, `variantApi.ts`, MCP schema JSON, effect files, and `src/scene/`), Turn 2 writes a lean first-pass `src/dev/variants/<set>/v1.ts` (~120–180 lines, ≤1 `makePbrMaps` or reuse `ctx.material`; polish only after feedback), Turn 3 calls `game_show_variant` with `show_now: true, screenshot: true` (or `screenshot: false` when `NO visual tests` is specified). For look-change tasks, read the active `?effect=` file on Turn 1 as well.
- **Prefer `edit_file` over full-file `write_file`** when iterating on an existing file or variant.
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
