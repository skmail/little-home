---
name: procedural-3d-scene-reconstruction
description: Reconstruct a 3D scene from a reference image with procedural generation, measured image comparison, and a performance budget. Use when the user gives an image and asks to rebuild, recreate, or match it as a 3D scene in three.js, Blender, or another 3D tool.
---

# Procedural 3D scene reconstruction

Reconstruct the 3D scene in the reference image as a real 3D scene.

## Inputs

- **Reference image**: the user gives it. If there is no image, ask for it. This is the only permitted question.
- **3D tool or language**: use the one that the user gives. If the user gives none, select the tool that is best for this image and tell the user your selection.
- **Performance budget**: use the values that the user gives. If the user gives none, use the defaults below.
- **Iteration limit**: use the value that the user gives. The default is 40.

## Goal

A render from the reconstructed camera that is identical to the reference image. Each visible difference is a defect that you must correct. The user will compare the final render with the reference pixel by pixel. A visual estimate is not sufficient. Measure each difference with code.

## Rules

### Procedural generation

Generate all content procedurally. Code must make all geometry, materials, textures, and surface detail. Do not use external models, image textures, HDRI files, or other asset files. Give each generator named parameters (dimensions, counts, colors, noise scale, roughness) so that you can adjust them from the comparison results.

### Performance

Performance is a requirement, not an optional improvement. The scene must stay in this budget (defaults):

- Real-time tools: frame time less than 16 ms at the reference resolution
- Offline tools: render time less than 60 seconds for each frame
- Scene generation time less than 10 seconds

Measure these values with code, as you measure the image match. Use only the detail that the camera can see. Make small detail in shaders, not in geometry. Use instancing for objects that repeat, and share geometry and materials. Do not make geometry for surfaces that the camera cannot see. When two solutions give the same match, use the one with the lower cost.

### Autonomy

Work autonomously until the scene is complete. Do not stop to ask questions and do not stop after the analysis or after a plan. The comparison results and the performance measurements are your feedback: use them to make the decision for each next step. The task is complete only when the scene is built, its render shows no visible difference from the reference, and it is in the performance budget.

### No shortcuts

Do not put the reference image, or data sampled from its pixels, into the scene as a texture or background to increase the score. One image cannot show hidden surfaces. For those, make a reasonable estimate and include it in the final list.

## Procedure

### 1. Analyze the reference image before you build

Write scripts that extract:

- resolution and aspect ratio
- vanishing points, horizon line, and contour asymmetry (for camera position, pitch, and focal length)
- object outlines, positions, and horizontal/vertical symmetry profiles (to detect lighting falloff or vignette)
- dominant colors, contrast (`std`, `p10/p50/p90`), and luminance range for each region
- shadow directions (for key light vs. ambient/contact shadow separation)
- texture properties for each surface (pattern type, scale, directional gradients `Gx/Gy`, contrast)

Use the results as build inputs.

### 2. Build or reuse the measurement tools

The comparison tools must be independent of the 3D tool: they compare two images only. Reusable, scene-agnostic scripts are bundled in this skill's `scripts/` directory (requiring only `sharp`, plus `playwright-core` for headless browser capture, installed in the project workspace). Copy `scripts/` into `<workspace>/scripts/` at the start of a project (so they execute cleanly inside a workspace sandbox without path restrictions; they also resolve workspace dependencies from `process.cwd()`) and pass optional per-scene JSON ROI/zone configs rather than rewriting tooling from scratch:

- **`scripts/analyze_ref.mjs <refPath> [outDir]`**: extracts resolution, aspect ratio, border/corner color samples, horizontal & vertical symmetry (vignette/gradient detection), global luminance percentiles, and saves a 20×20 labeled normalized `(u, v)` coordinate grid (`reference_grid.png`).
- **`scripts/compare.mjs <refPath> <renderPath> [outDir]`**: global SSIM, MAE, RMSE/PSNR, 4×4 grid of per-cell scores, unsigned `diff_heatmap.png`, `edge_overlay.png` (cyan = ref edges, magenta = render edges), and `side_by_side.png`.
- **`scripts/error_decomp.mjs <refPath> <renderPath> [outDir] [--sigma=5]`**: splits MAE into **low-frequency** (blurred — layout, lighting, macro color) vs. **high-frequency** (texture detail and phase), reports signed luminance/RGB bias, and outputs `signed_luma.png` (red = too bright, blue = too dark) and `signed_chroma.png`. An unsigned heatmap alone hides error direction.
- **`scripts/silhouette_iou.mjs <refPath> <renderPath> [--config=rois.json]`**: per-object IoU, area ratio, and exact `(dxPx, dyPx)` pixel shift (auto-estimates corner-interpolated background by default, or takes `[{ name, roi: [u0,v0,u1,v1], mode: "non_bg"|"dark"|"bright"|"color", ... }]`). Convert measured pixel deltas to world units via camera projection math (`worldDx = (dxPx / width) * 2 * tan(fov/2) * aspect * D`) rather than eyeballing offsets.
- **`scripts/texture_stats.mjs <refPath> <renderPath> [--config=zones.json]`**: per-zone mean RGB, `dRGB`, `std`, `p10/p50/p90` percentiles (catches washed-out shadows or crushed highlights even when mean RGB matches), and directional gradients `Gx/Gy` (catches overly smooth or overly noisy textures). Defaults to a 3×3 grid or takes `[{ name, roi: [u0,v0,u1,v1] }]`.
- **`scripts/zoom_crops.mjs <refPath> <renderPath> [outDir] [--config=crops.json]`**: 1:1 native-resolution side-by-side crops (ref | red divider | render, no downscaling). Defaults to 4 quadrants + center or takes `[{ name, roi: [u,v,uw,vh] }]`.
- **`scripts/inspect_iter.mjs <refPath> <renderPath> [outDir] [--rois=...] [--zones=...] [--crops=...]`**: thin runner executing all five diagnostic tools in one pass.
- **Close-up macro camera audit**: in addition to the hero-camera renders above, add a lightweight multi-angle close-up capture script inspecting key surfaces, seams, joints, interiors, and silhouette boundaries, because hero-distance metrics hide close-up geometry gaps, primitive seams, floating detail, and placeholder plugs.
- **`scripts/render_webgl.mjs <outPath> [--dist=dist] [--ref=<refPath>] [--frames=45]`**: headless Playwright Chromium WebGL2 screenshot (`deviceScaleFactor: 1`, auto-sized to `--ref`) and performance capture (`genTimeMs`, `avgFrameMs`, `p95FrameMs`, `cpuRenderMs`, `rendererInfo`). Serves `dist/` in memory via `page.route('http://scene.local/**', ...)` so no loopback TCP port is required; isolate only this hardware-WebGL step if unsandboxed GPU access is needed.
- **`scripts/lint_zfighting.mjs`**: dedicated z-fighting linter supporting three complementary checks (combine any flags in one run; pass `--fail-on-error` as a gate):
  - `--src=<dir>` (static, sandboxed): flags tiny `camera.near` (`<0.05`) or excessive `far/near` ratio (`>5000`) without `logarithmicDepthBuffer`, no-op `polygonOffset: true` (zero factor/units), `DoubleSide` + `alphaTest`, and multiple flat `Plane`/`Circle`/`Ring` placements at identical literal `y` without `polygonOffset`.
  - `--dist=<dir> [--ref=<refPath>] [--out=<dir>]` (live WebGL): when the app exposes `window.__SCENE__`, `window.__CAMERA__`, and `window.__RENDERER__` (in `?capture=1` mode), audits live camera depth ratio & shadow bias, detects duplicate mesh/instance transforms, runs plane spatial hashing + 2D triangle overlap to catch coplanar overlapping faces across distinct meshes (ignoring culled `FrontSide` back-to-back touching faces), and runs a **synchronous zero-parallax depth-buffer perturbation probe** (`camera.near` perturbed downward to `0.85×` and `0.70×` with animation frozen, writing `zfight_mask.png` with exact flickering clusters).
  - `--imgA=<basePng> --imgB=<perturbedPng> [--out=<dir>]` (3D-tool agnostic, sandboxed): compares any two same-camera renders captured at slightly different `camera.near` values and outputs `zfight_mask.png` + pixel cluster bounding boxes.

For non-browser 3D tools, write a lightweight equivalent render & performance script measuring render time, generation time, triangle count, and draw calls, then feed its output PNG into `scripts/inspect_iter.mjs`.

### 3. Build in this sequence

Do not go to the next step until the current step is stable.

1. **Camera**: fit `(fov, position, target)` mathematically against *all* silhouette contour constraints (left, right, top, bottom, and perspective foreshortening/midline inflection) before modeling detail. Matching only width or three sides hides focal-length errors.
2. **Layout**: place major masses with simple shapes and verify alignment via edge overlay and silhouette IoU.
3. **Geometry**: build accurate shapes from procedural generators.
4. **Materials and colors**: build procedural shaders and procedural textures matched to measured zone RGB, `p10/p50/p90`, and `Gx/Gy`.
5. **Lights and shadows**: calibrate key, fill, ambient occlusion, and contact shadows against the signed luminance map.

### 4. Common procedural traps to avoid

For subject-specific recipes (organic figures, masonry/architecture, foliage/terrain, or fluids), read `references/procedural-patterns.md` only when your scene contains those elements. The universal rules below apply to every 3D scene:

- **Primitive assembly for sculpted organic forms**: never approximate continuous organic or curved sculpted subjects by gluing disconnected geometric primitives (`Box`, `Cylinder`, `Sphere`, `Capsule`)—seams and floating joints break down immediately at close range. Sculpt continuous watertight meshes (e.g., 3D SDF + smooth-min blending + Surface Nets / Marching Cubes, or true lofted/subdivided surfaces) with analytical or smooth normals.
- **Loose unit scattering and opaque interior filler plugs**: never approximate continuous structured surfaces by pasting hundreds of loose chamfered block instances onto a dark core (causes spacing gaps, missing courses near curved boundaries, and exposed flat cores), and never plug hollow openings or open-air interiors with opaque dark boxes that become obvious from elevated or off-axis angles. Build watertight continuous displaced surfaces, genuine hollow cutouts/extrusions, and real recessed interior floors/cavities.
- **Oversized proxy blobs and detached surface scatter**: never fake fine surface cover or layered volume with oversized spheres/icosahedrons or coarse single-triangle cards, and never manually transform surface-mounted scatter in world space when it can be parented in the host surface's local frame (preventing sign flips and floating detachments).
- **Stretched UVs, fixed-constant pattern collapse, and tiling seams**:
  - Use **world-space triplanar PBR** (with subtle world-space phase jitter and macro tonal modulation to break repetition) on non-uniformly scaled or extruded surfaces so textures never stretch or tile visibly.
  - Parameterize procedural gap/bevel widths **proportionally to cell/feature size** (never fixed UV constants that crush features into high-contrast stripes when density increases), and keep periodic boundary continuity along every wrapped texture axis so hard seams never appear.
  - Keep distinct surface classes (dressed vs. raw fractured, glossy vs. matte, steep vs. upward-facing) driven by slope/curvature masks and separate procedural generators rather than reusing one mismatched texture everywhere.
- **Linear texture scrolling and coordinate singularities in motion shaders**: never animate flowing surfaces by linearly scrolling a single noise field (reads as a conveyor belt) and never use `atan(y, x)` across a filled center (creates a radial pinch singularity). Use **dual-phase flow-map advection** along curved local tangents with obstacle deflection, crossing interference waves, and live 3D vertex motion.
- **Physical coherence and watertight boundaries (split-vertex displacement cracks)**: verify that functional assemblies make physical sense from every angle, match rim resolution/coordinates identically across adjacent boundary meshes, and **never displace split-normal geometry (like `BoxGeometry` or multi-patch grids) using face-normal conditions (`if (ny > 0.5)`) or per-face normal offsets**—split vertices sharing an edge will separate and rip open see-through slits along every seam. Always compute vertex displacement as a **pure function of spatial position `(x, y, z)`** (or smoothly taper normal displacement to `0` at patch boundaries) so every edge stays mathematically welded.
- **Inverted winding and UV axis assumptions**: verify outward triangle winding and normals immediately on custom procedural meshes (`LatheGeometry`, ribbons, extrusions, skirts) so surfaces are never backface-culled or lit upside-down; confirm each generator's exact angle/UV origin rather than guessing.
- **Buried, clipping, or floating placement**: always query the exact underlying surface height function when placing props or animated actors, and exclude occupied footprints (decks, channels, paths, frames) from procedural scatter so elements never poke through solid geometry.
- **Curve-index vs. world-space shader coordinates**: drive localized spatial transitions from world-space coordinates or true arc length, not raw polyline segment index `t`, which drifts when segment lengths vary.
- **Double-sided alpha-cutout normal flipping**: enabling `DoubleSide` on crossed alpha-cutout cards flips normals on backfaces, creating dark holes; disabling `receiveShadow` to hide that washes out shadow depth (`p10` too high). Instead, emit explicit front and back faces sharing upward/outward normals (`side: FrontSide`), keep shadow receiving active, and pair with subtle baked cavity AO.
- **Post-processing linear/sRGB mismatch and flat lighting**: when rendering through `EffectComposer` + `OutputPass` (tone-mapping + sRGB encode), ensure custom `ShaderMaterial`s output **linear radiance** so `OutputPass` does not double-gamma-brighten them. Pair scenes with a **procedural PMREM environment map**, directional warm/cool lighting contrast, soft shadow filtering, physically appropriate clearcoat/roughness on reflective surfaces, and clamped studio shadow masks on lit sides.
- **Z-fighting on coplanar overlays, walls, and decals — never introduce air gaps to silence it**: never stack coplanar faces at zero separation without either non-zero `polygonOffset` or clean structural embedding, and **never push adjoining parts apart into mid-air with visible gaps** just to clear a coplanar overlap warning. Instead, either fuse adjoining trim/channel segments into one unified `ExtrudeGeometry` profile or embed secondary pieces solidly into their host (`>= 6mm` overlap with strictly narrower non-coplanar side faces). Keep `camera.near` as large as the scene allows (`far / near < 5000`), avoid duplicate overlapping instances, and run `scripts/lint_zfighting.mjs` (static + zero-parallax depth-perturbation probe).
- **Draw-call and shader-program bloat**: batch repeating elements into shared `InstancedMesh`es or single-draw-call buffers from the start, and **never clone custom `onBeforeCompile` materials per animated entity** (compiles redundant GPU programs and inflates generation time); share one compiled material/program and update shared per-draw uniforms inside `mesh.onBeforeRender` with zero per-frame allocations.

### 5. Iterate

After each change: render both the hero camera and close-up macro inspection angles, run the full diagnostic suite (comparison, error decomposition, silhouette IoU, texture stats, 1:1 crops), run `scripts/lint_zfighting.mjs`, and measure performance. Correct the region with the largest low-frequency or structural error first. Record each iteration: the change, the scores before and after (MAE, low-freq MAE, SSIM, key IoUs), z-fighting lint status, and the performance values.

- If a change decreases the score or regresses a silhouette IoU, undo the regressing part immediately while keeping only verified gains.
- If a change puts the scene out of the performance budget, find a lower-cost solution before continuing.

### 6. Continue until complete

Continue until the diff heatmap and signed luminance map show no visible difference in any region and the scene is in the performance budget. Do not mistake diminishing returns from small parameter nudges for a hard ceiling.

If 3–5 consecutive iterations give little or no improvement while visible error remains, do not stop: switch to a structural redesign of the highest-error generator (better geometry, higher-frequency procedural textures, multi-layer volumetric clusters, world-space shaders, or re-verified camera/lighting) using the 1:1 crops and error decomposition. Then continue.

Stop before the target only when you reach the iteration limit.

### 7. Deliver

- the built scene
- the final render
- the diff heatmap
- the final performance values
- a list of the differences that stay, with the cause of each
