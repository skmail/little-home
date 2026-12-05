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

## Tools

| Tool | Use |
|---|---|
| `game_show_variant { set, module, label?, message?, show_now? }` | Load a variant file; the user gets "<label> is ready · See it". Clicking applies it and flies the camera to it. |
| `game_notify { title, message? }` | Short note ("3 rocks coming", a question). |
| `game_focus { object? , look_at?, position? }` | Fly the camera (orbit mode). |
| `game_screenshot {}` | See what the game shows now: check your variant yourself. |
| `game_clear_variants { set? }` | Remove a set, restore the original. |
| `game_get_messages { wait_seconds?, include_read?, include_screenshots? }` | Read messages queued from the in-game overlay (`Antigravity · Inbox / Copy`) or Keep button. Optionally waits up to 60s for the next message. |

## Targets (Claude Code & Antigravity)

Press **Enter** in the game to open the bridge overlay and pick a target in the header:

- **Claude / Antigravity CLI (`agy`) in iTerm2**: detected automatically; sends one typed line to that iTerm2 session.
- **Antigravity — New conversation**: available when the dev server runs with `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` (e.g. started from Antigravity); creates a new conversation in this project with the `[from game]` prompt.
- **Antigravity — Inbox / Copy**: always available; saves the screenshot and debug report, queues the message in the dev server inbox (readable via `game_get_messages`), and copies the `[from game]` line to the clipboard so you can paste it into an active Antigravity chat.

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

