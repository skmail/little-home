# Plan: a real sky (all scenes)

Agreed 2026-12-05 with the user. Today the sky is one flat fill.

- Look: a blue gradient with soft, lit cumulus clouds and a warm glow round the sun. Stylised near-realistic, procedural (no image files).
- Scenes: classic, modern and train share it, tuned to each scene's light.
- Night: blends with the game's day/night to a deep blue with soft stars and a moon; clouds go dim, never bright.
- Motion: clouds drift slowly and calmly (period of change >= 3 s, travel small).
- Built through the look system (`docs/plan.md`): its values are atlas entries, its shader stages are `.glsl` files.

## Steps

- [ ] 1. Day sky: gradient, sun glow, clouds, drift. Shots of all three scenes from walking and orbit views, with and without `?effect=amberink`.
- [ ] 2. Night: stars, moon, dim clouds; the day/night blend has no pop.
- [ ] 3. Proof: flicker probe (stars and cloud edges), GPU cost before → after, load time unchanged.
