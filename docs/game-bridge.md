# Game bridge: push variants into the running game (dev only)

The user plays the game in the dev server (`bun run dev`) while you work. The `little-home-game`
MCP server (`.mcp.json` → `tools/claude-bridge/mcp.mjs`) lets you show them results live, without
a page reload. Messages from the user arrive as lines starting with `[from game]` (with a
screenshot, a debug report and maybe a `target:` object they picked).

## Tools

| Tool | Use |
|---|---|
| `game_show_variant { set, module, label?, message?, show_now? }` | Load a variant file; the user gets "<label> is ready · See it". Clicking applies it and flies the camera to it. |
| `game_notify { title, message? }` | Short note ("3 rocks coming", a question). |
| `game_focus { object? , look_at?, position? }` | Fly the camera (orbit mode). |
| `game_screenshot {}` | See what the game shows now: check your variant yourself. |
| `game_clear_variants { set? }` | Remove a set, restore the original. |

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
- `target`: `{ object, point, name }` the user picked with 🎯 in their last message, or `null`.
- `groundAt(x, z, lift?)`: a point on the terrain (not on top of plants). Use it for `at`.

Everything done through `ctx` is undone when the user switches variant. Other changes: return an
undo function from `apply`. Import only types from app code (`import type`); `THREE` comes from `ctx`.

Object names: the debug report's `object:`/`target:` lines, or `ctx.findAll(/rock/i)`.
Repeated plants and stones are `InstancedMesh` (`target` then names one instance, e.g. `bushFoliage #705`).
Merged models (`*_merged`) are one mesh per model.
