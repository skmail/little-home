# Plan: a real sky (all scenes)

Agreed 2026-12-05 with the user. Before, the sky was one flat fill.

- Look: a blue gradient with soft, lit cumulus clouds and a warm glow round the sun. Stylised near-realistic, procedural (no image files).
- Scenes: classic, modern and train share it, tuned to each scene's light.
- Night: blends with the game's day/night to a deep blue with soft stars and a moon; clouds go dim, never bright.
- Motion: clouds drift slowly and calmly (period of change >= 3 s, travel small).
- Built through the look system (`docs/plan.md`): its values are atlas entries, its shader stages are `.glsl` files.
- Concept change (same day, approved): no tabletop. The plate floats in a sky that is a whole sphere, with no horizon line. Far below it lies a sunlit sea of clouds, so the edge of the plate feels high up and never opens onto an empty void. A few loose clouds drift at and under the plate's level and give depth as the camera orbits. At night the stars cover the whole sphere and the sea goes dim.

## Steps

- [x] 1. Day sky: gradient, sun glow, clouds, drift. Shots of all three scenes from walking and orbit views, with and without `?effect=amberink` (ab5c003, ce7b992).
- [ ] 1b. No tabletop, full sphere, cloud sea below (first cut in ca44d89; refine, see State).
- [ ] 2. Night over the whole sphere: stars, moon, dim clouds and sea; the day/night blend has no pop (first cut in ce7b992 and ca44d89; not reviewed).
- [ ] 3. Proof: flicker probe (stars and cloud edges), GPU cost before → after, load time unchanged.

## State (2026-12-05, for the next worker)

Where it lives:
- `src/scene/sky.ts`: one full-screen triangle at the far plane (`ShaderMaterial`, `renderOrder` 2, depth test on, no depth write). It draws after every opaque mesh, so early-Z leaves it only the pixels nothing covered. The vertex shader gives the world view ray. `setLighting(e, key, sunAmount, moonAmount)` is called from the lighting controller in `buildScene.ts`, and `setTime` from its `update`. The walk grid skips it by name (`SKY_NAME`), and its `raycast` is a no-op. `scene.background` is no longer set.
- Atlas: each rig's `sky` in `src/look/atlas/light.ts` (`zenith`, `horizon`, `nadir`, each with day, dusk and night, as display sRGB hex, converted with `linearForDisplay`). `sky.dome` in `src/look/atlas/sky.ts` holds the shader main, `gradient`, `sun`, `clouds`, `sea`, `near`, `stars` and `moon`.
- GLSL (`src/look/glsl/sky/`, ids in `atlas/glsl.ts`): `main.glsl` (uniforms, stage order), `glsl.sky.lib` (hash, value noise, an fbm that drops each octave once it is finer than a pixel, smooth-Voronoi puffs, `skyLayer`), `.gradient`, `.sun` (a broad warm side and a small soft disc), `.clouds` (cumulus above), `.sea` (the sea far below, and the near plane with real parallax), `.night` (stars and moon). The stages share `dir`, `pixelAngle`, `col`, `hide` (cloud cover, so the sun, moon and stars go behind clouds) and `sunWay`.
- Dev hot swap: `watchLook` on the rig and dome values (uniforms), `watchFragment` on the shader text.
- The tabletop is gone: `table.top` and `table.shadow` are deleted, and `src/scene/plate.ts` builds only the plate. The `hot.mjs` table case is removed, and its sky case now reads the zenith uniform.
- Harness: `scratch/sky/shots.mjs` (views: `orbit`, `sun`, `edge`, `low`; `--night=0,0.5,1` holds the blend each frame), `scratch/sky/flicker.mjs` (the second time difference on sky pixels during a slow turn), `scratch/sky/load_ab.mjs` (ready time and programs compiled after ready, A/B).

Measured:
- Flicker (classic walk, slow turn, day; sky pixels; 0-255 luminance): mean 0.87 vs 0.89 for the flat sky, p99.9 3.9 vs 3.7. The day sky is at the floor of the grade's grain. Night and the sea are not measured yet.
- Not measured yet: GPU cost before → after (`scratch/perf120.mjs <before> <after> --only=classic-walk,...`; the baseline build is `scratch/out/sky/dist_before`), load and programs after ready (`load_ab.mjs`).

Weak, worst first:
1. (2026-12-05 late, after the user said the near clouds read as a 2D layer and the far sea had dense dark blue: the near clouds are now 12 separate cumulus volumes (`glsl.sky.near`, placed and orbited in `sky.ts`, 18 steps and 2 light taps each, only inside each cloud's bounds); the sea is a lit height field with haze gaps that close toward the horizon, no nadir blue. Flicker looking down: equal to before. GPU cost not measured yet. Shots: `scratch/out/sky/b5.jpg`, `b5_all.jpg`.) Earlier: (sea lit and shaded; the near clouds are now a 2.4-thick slab marched in 5 steps, so they have height, after the user said they looked like a 2D texture. GPU cost of the 5 steps is not measured yet.) The sea and the near clouds read bright cream and flat. Their tops need lit and shaded form from the sun's side, with more deep blue in the gaps. The near layer reads as a close cloud floor, not a few loose clouds. Shots: `scratch/out/sky/sp2.jpg`.
2. The clouds above get their light from noise steps. Each cloud should read as a lit top over a soft grey base (form, not noise).
3. In the walk, the lens blurs the far sky (focus on the near subject), so cloud detail goes soft.
4. Night is a first cut: the stars are faint, the moon is plain, and nobody has looked at the sea by night. No mid-blend shot has been reviewed.
5. The bright haze over the castle top in the amberink sun shots was in the build before the sky too (`scratch/out/sky/before_day.jpg`). It comes from the existing grade and volumetric sun light, not from the sky.

Next slices, in order:
1. Refine the full-sphere sky: form in the cloud sea and the near clouds, and fewer, smaller near clouds. Shoot `low` and `edge` in all three scenes, with and without amberink, and run the flicker probe from the edge.
2. Night over the whole sphere: stars all round (below too), the moon, the sea dim with no white. Shoot night and the 0.5 blend, and run the flicker probe at night.
3. Proof: GPU cost before → after, load time and programs after ready, then tick step 3.
