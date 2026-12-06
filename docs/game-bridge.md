# Game bridge: push variants into the running game (dev only)

The user plays the game in the dev server (`bun run dev`) while you work. The `little-home-game`
MCP server (`tools/claude-bridge/mcp.mjs`, configured in `.mcp.json` for Claude Code and
`.agents/plugins/little-home-game/mcp_config.json` for Antigravity) lets you show them results live,
without a page reload. Messages from the user arrive as lines starting with `[from game]` (with a
screenshot, a debug report and maybe the things they marked). The user marks things with `@` tags:

- **objects** picked in the scene: `@bridge_merged`, `@castlePathSteppingRocks#10` (one instance);
- **spots** on the ground: `@spot1`; **paths** drawn along the ground: `@path1` (open, in the order
  drawn); **areas** drawn on the ground: `@area1` (a closed polygon);
- **painted patches** on one object: `@paint1` (brushed on its surface, e.g. "moss on @paint1").

E.g. `plant wildflowers in @area1 and run a footpath along @path1 to @bridge_merged`. The line ends
with `targets: @area1 = area of 6.2 sq units around x, y, z, 5 corners; @path1 = path …; @bridge_merged at …`.
The debug report has a `target @<tag>` block for each: all points (x, z and ground y), size, bounds,
and for an area what stands inside it (`grassTufts ×120, bushFoliage ×3, …`), for a spot what is near.
A painted patch's block names the object (with its look ids) and gives the patch's center and bounds
in world and **object space**, the way it faces, its area, its UV range and the indices of the
triangles it covers: enough to change only that part (a shader mask by object-space bounds or UV,
or the listed triangles).

## Tools (exact MCP signatures — no need to read schema JSONs)

In Antigravity (`agy`), these are **lazy MCP tools** on server `little-home-game_bridge` — invoke via `call_mcp_tool(ServerName: "little-home-game_bridge", ToolName: "<name>", Arguments: {...})`. In Claude Code, invoke them directly. For `[from game]` prop/placement requests, default to a live variant (`show_now: true, screenshot: true`) rather than editing `src/scene/` directly; port to `src/scene/` on **Keep**.

| Tool | Parameters (`*` = required) | Use |
|---|---|---|
| `game_show_variant` | `set*` (string), `module*` (`src/dev/variants/<set>/<name>.ts`), `label?` (string), `message?` (string), `show_now?` (boolean), `screenshot?` (boolean) | Load a variant; `show_now: true` applies at once; `screenshot: true` returns the rendered shot in the same call (saves a round-trip). |
| `game_notify` | `title*` (string), `message?` (string) | Short note ("3 rocks coming", a question). |
| `game_focus` | `object?` (string), `look_at?` (`[x,y,z]`), `position?` (`[x,y,z]`) | Move the camera (orbit, or first-person when given `position` + `look_at`). |
| `game_screenshot` | `{}` | Take a screenshot of the current game view. |
| `game_clear_variants` | `set?` (string; omit to clear all) | Remove a set and restore the original scene. |

## Targets (Claude Code & Antigravity CLI)

Press **Enter** in the game to open the bridge overlay and pick an iTerm2 session running `claude` or `agy` (Antigravity CLI) in the header. Messages arrive as one typed `[from game]` line in that session.

## Asked for N variations of something

1. One file per variation: `src/dev/variants/<set>/<name>.ts` (git-ignored, temporary).
2. Push each one **as soon as it is ready** (`game_show_variant`), then start the next. Don't wait
   to finish all of them.
3. A load error comes back as the tool result: fix the file and push again. To see apply errors
   too, push with `show_now: true` and then `game_screenshot` to check the look.
4. Pushing a file again reloads it (and re-applies it if it is on screen). Saving a variant file
   does not reload the page.
5. The user switches between `Original` and the variants in the bar at the top, and presses
   **Keep**, which sends you: `Keep variant "<label>" of set "<set>" (<module>)…`. Then move that
   variant into the real scene code (or the look system for looks: `docs/plan.md`) and delete the
   set folder.

## A variant file

```ts
import type { Variant } from '../../variantApi';

export default {
  label: 'Mossy boulder',
  apply(ctx) {
    const { THREE } = ctx;
    const rock = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.35, 2),
      new THREE.MeshStandardMaterial({ color: '#7d776c', roughness: 0.95 })
    );
    rock.castShadow = rock.receiveShadow = true;
    // Next to what the user picked, else on the ground at x, z (raised by half its height).
    ctx.add(rock, { at: ctx.target?.point ?? ctx.groundAt(1.2, 2.6, 0.2) });
  },
} satisfies Variant;
```

`ctx` (full types: `src/dev/variantApi.ts`):

- `add(obj, { at?, parent? })`: add to the scene; the camera frames it.
- `replace(nameOrObject, obj, { keepTransform? })`: hide the original, put `obj` in its place.
- `set(obj, 'material.color', '#a0522d')`: change a value (colours, vectors, numbers, uniforms).
- `onFrame((dt, t) => …)`: animate while shown.
- `focus(objOrPoint, radius?)`: what the camera should frame.
- `find(name)`, `findAll(name | RegExp | fn)`, `scene`, `camera`, `renderer`, `THREE`.
- `targets`: what the user marked with `@` in their last message, in the order written
  (`targets[0]` is the first `@`): `{ kind: 'object' | 'point' | 'path' | 'area' | 'brush', object, point, points, name, tag }`.
  `object` is null for ground marks; `points` are on the ground (a brush: its dabs on the surface;
  `faces` the covered triangle indices, `instanceId` the painted instance). `target` is `targets[0]` or `null`.
- `pointsIn(target, count, { spacing?, seed? })`: ground points to place things: random inside an
  area (seeded, so the same each time), evenly along a path, the spot itself.
- `inside(areaTarget, x, z)`: whether x, z is in the area (e.g. to hide the grass inside it).
- `groundAt(x, z, lift?)`: a point on the terrain (not on top of plants). Use it for `at`.
- `groundNormalAt(x, z)`: unit terrain normal at x, z (to tilt grounded props to local slope).
- `applyGroundBlend(mat, { height?, strength?, moss?, grain? })`: patches any `MeshStandardMaterial`
  with the scene's shared terrain contact blend (`uGroundMap`), upward olive moss and fine micro-grain.
  Use this for grounded/buried props instead of writing custom GLSL or adding dark dirt-collar meshes.
- `material(id, { color?, roughness? })`: clones an existing scene material by atlas use id
  (`'castle.stepRock'`, `'house.timber'`), material id (`'stone.buriedFieldRock'`), or name, preserving
  its triplanar/ground-blend shader. Auto-disposed on undo.
- `makePbrMaps(size, (u, v, x, y) => ({ r, g, b, rough?, height? }), opts?)`: builds albedo, roughness
  and Sobel normal `CanvasTexture`s (`{ map, roughnessMap, normalMap }`), auto-disposed on undo.
- `track(resource)`: registers any geometry, material or texture for automatic `.dispose()` on undo.
- `noise`: `{ mulberry32, hash2, valueNoise2D, fbm2D, ridged2D }` from `src/scene/noise.ts`.
- `useEffects(['name'])`: show a look (effect files in `src/look/effects/`), live; undone like the rest.

Everything done through `ctx` is undone when the user switches variant. Other changes: return an
undo function from `apply`. Import only types from app code (`import type`); `THREE` comes from `ctx`.

Object names: the debug report's `object:`/`target:` lines, or `ctx.findAll(/rock/i)`.
Repeated plants and stones are `InstancedMesh` (`target` then names one instance, e.g. `bushFoliage #705`).
Merged models (`*_merged`) are one mesh per model.

## Look changes (colour, material, light, sky, plants, post)

Use the look system (`docs/plan.md`), not a variant that sets values on objects.

- Each `target @<tag>` block has a `look:` line with the atlas ids of what the user picked, e.g.
  `house.wall → stone.fieldstoneWall (surface.masonry, pbr.fieldstone, moss.color)` or
  `foliage.grassBlade (glsl.foliage.color, …)`. "not an atlas entry" means its look is in scene code.
- **One change, no choice to make**: edit that entry in `src/look/atlas/` (or in the effect that is on).
  The open game swaps it in place when the file is saved; there is nothing to push. Check with `game_screenshot`.
- **Options to compare** (a vibe, or "show me a few"): one effect file per option in
  `src/look/effects/<name>.ts`, and one 2-line variant for each that shows it:

  ```ts
  import type { Variant } from '../../variantApi';
  export default { label: 'Golden evening', apply: (ctx) => ctx.useEffects(['goldenEvening']) } satisfies Variant;
  ```

  The bar switches Original and the options live; the effect file is the result, so **Keep** needs no
  porting (delete the variant set folder; the kept effect stays in `src/look/effects/`).
- `useEffects` rejects when the effect changes an id that only a reload can show (it names the ids):
  add a `watchLook` for it where it is read, or tell the user to pick the effect in the dropdown.

## Scene scale & look cheat sheet (for props & variants)

Check this before writing a variant so v1 matches the scene without extra discovery turns:

- **Scale & framing**: `EYE_HEIGHT_STAND = 0.50` (~0.30 world units/m; a knee-high prop is ~0.15–0.25 units). Orient asymmetric props (jars, tools, crates) at **~60°–75° (3/4 profile)** to the `looking_at → camera` horizontal vector — never dead-on. For half-buried props, sink the center **`~0.35–0.5×` radius** below `groundY`.
- **Active lighting**: check the `light:` line in the debug report (`sun #hex @ intensity, exp ...`) — no need to read the `?effect=` file for prop adds unless editing the look itself. Under warm/amber suns (`goldenEvening`, `amberink`), saturated oranges/reds look neon — keep base albedos muted, dusty and chalky.
- **Surface language**: weathered matte roughness (`0.84–0.96`), low `envMapIntensity` (`0.32–0.38`),
  subtle mineral/lichen mottling, fine dark fracture cracks, and `ctx.applyGroundBlend(mat)` for
  seamless terrain contact (never dark collar/skirt meshes).
- **Stable anchoring**: when refining an active variant after the user picks the variant mesh itself,
  `ctx.target` becomes that picked mesh — guard `ctx.target?.kind === 'point'` if you want to keep
  the original ground spot anchored.
- **Common look IDs for `ctx.material(id)`** (ready on turn 1, no atlas grep needed):
  `stone.buriedFieldRock`, `stone.fieldstoneWall`, `stone.mossyFieldstone`, `stone.brownFieldRock`,
  `stone.greyFieldRock`, `wood.weatheredOak`, `wood.bleachedPlank`, `metal.agedBronze`,
  `metal.rustedStrap`.
- **Iterating**: use `edit_file` to tweak an existing variant instead of rewriting the whole file.

