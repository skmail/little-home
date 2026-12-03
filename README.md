# Little Home

A **100% procedural 3D miniature countryside diorama** resting on a handcrafted stoneware plate — the first edition in the *Little Home* miniature series.

Every mesh, PBR texture, shader, animation, sound effect, and chamber music note is synthesized in real time with **Three.js**, **TypeScript**, and the **Web Audio API** — zero external 3D models, image textures, HDRIs, or audio files.

![Little Home — Daytime](docs/screenshot-day.png)

![Little Home — Moonlit Night](docs/screenshot-night.png)

### Modern Edition (`?scene=modern`)

Cantilevered board-formed concrete green-roof residence with panoramic curved glazing, a weathered retro rocket tower with an iron chimney stove, an animated raven patrolling the roof ledges and island sky, cinematic aerial depth & 35mm halation, and optional first-person walk mode (`?scene=modern&control=first`).

![Little Home Modern Edition — Daytime](docs/screenshot-modern-day.png)

![Little Home Modern Edition — Moonlit Night](docs/screenshot-modern-night.png)

### Train Edition (`?scene=train`)

A sculpted steam train runs a continuous grand loop railway: across a high iron viaduct, through a mountain tunnel, over a river trestle and up through the spruce forest. Its chuffs, rail clacks, rod clank and whistle are synthesised in code and follow its motion; the cab windows glow at night. Walk the line in first person (`?scene=train&control=first`): the train stops for a walker close in front and moves on when the line is clear.

![Little Home Train Edition — Daytime](docs/screenshot-train-day.png)

![Little Home Train Edition — Moonlit Night](docs/screenshot-train-night.png)

---

## Highlights

- **100% Procedural Craft**: Fieldstone cottages, spinning wooden watermill, mossy stone bridge, ruined castle keep, conifers, oaks, ferns, wildflowers, and a ceramic stoneware plate — all generated from code.
- **Single-Layer Liquid Glass Water**: Real-time screen-space refraction with chromatic dispersion, pixel-exact depth-buffer shoreline collars, spectral Beer-Lambert emerald absorption, prismatic caustics, and energy-conserving Screen-Space Reflections (SSR) reflecting the bridge arch, trees, watermill, and glowing night windows.
- **Hybrid Static + 60 FPS Dynamic PCSS Shadows**: Split static/dynamic shadow depth maps with a 3-pass min/max blocker pyramid and 1-tap early-out contact-hardening PCF for crisp contact shadows and velvety plate penumbrae at 60 FPS.
- **Living Miniature World**: SDF-sculpted grazing sheep with critically-damped smooth pose transitions, a seated grandfather in a rocking chair, farmyard animals with obstacle-aware walk grids, soaring bird flocks, butterflies, dragonflies, fireflies, and wind-coupled volumetric chimney smoke.
- **Cinematic Optics & Day / Night Cycle**: Smooth linear Day ↔ Moonlit Night transition, half-res GTAO + screen-space contact shadows, quarter-res multi-bounce SSGI, 3-rhombus hexagonal Depth-of-Field bokeh, and custom dual-stock filmic tonemapping.
- **Procedural 3D Spatial Audio & Chamber Music**: Off-thread pre-baked physical waterfalls, Minnaert water bubbles, woodland wind, sheep bells, birdsong, and generative felt-piano, violin, and cello music — with proximity comfort taming at macro zoom.
- **Off-Screen Web Workers & iPad Touch Support**: Procedural textures, PBR maps, and audio DSP buffers build inside dedicated Web Workers behind a fluid stoneware loading screen, with full 1-finger orbit, 2-finger pinch/pan, and double-tap reset support on iPad & touchscreens.

---

## Controls

| Input | Action |
|---|---|
| **Drag** (mouse / 1 finger) | Orbit around the diorama |
| **Scroll / 2-finger pinch & drag** | Smooth zoom & pan |
| **Double-tap** (touch) or **`R`** | Reset to Hero overview |
| **`1` – `5`** | Smooth camera presets |
| **`T`** | Toggle Day / Moonlit Night |
| **`M`** | Toggle 3D spatial audio |
| **`N`** | Toggle chamber music |
| **`Space`** | Toggle gentle auto-orbit |

---

## Getting Started

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
npm run preview
```
