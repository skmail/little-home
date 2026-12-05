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
- `useEffects(['name'])`: show a look (effect files in `src/look/effects/`), live; undone like the rest.

Everything done through `ctx` is undone when the user switches variant. Other changes: return an
undo function from `apply`. Import only types from app code (`import type`); `THREE` comes from `ctx`.

Object names: the debug report's `object:`/`target:` lines, or `ctx.findAll(/rock/i)`.
Repeated plants and stones are `InstancedMesh` (`target` then names one instance, e.g. `bushFoliage #705`).
Merged models (`*_merged`) are one mesh per model.

## Look changes (colour, material, light, sky, plants, post)

Use the look system (`docs/plan.md`), not a variant that sets values on objects.

- The `target:` block has a `look:` line with the atlas ids of what the user picked, e.g.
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

