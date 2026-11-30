# Domain-Specific Procedural Patterns (Load Only When Relevant)

Concrete procedural-modeling and shader recipes organized by subject domain. Load only the sections that apply to the current reference image.

## Organic Figures & Creatures

- Sculpt continuous watertight meshes via a **3D Signed Distance Field (SDF) + smooth-min (`smin`) blending + Surface Nets / Marching Cubes**, followed by Taubin smoothing, 1-step exact surface projection, analytical SDF gradient normals, and per-vertex PBR coloring.
- Drive per-limb articulation (breathing, head-turn, walk stride) with a lightweight vertex-shader hook sharing **one compiled material/program** across all instances (updating shared uniforms in `mesh.onBeforeRender`).

## Architecture, Masonry & Timber

- Build stone walls, arches, bridges, and chimneys as **high-subdivision continuous displaced-masonry meshes** paired with hollow `ExtrudeGeometry` archways and real open interiors (paved floors, rubble, recessed embrasures)—never paste loose chamfered block instances onto a dark core box or plug hollow ruins with opaque dark slabs.
- In procedural masonry textures, express mortar gap and rounded-cobble bevel widths **proportionally to course/stone height** so increasing course density never collapses into high-contrast stripes; keep dressed-stone textures separate from high-contrast fractured-rock textures.
- Make procedural timber/plank textures vertically periodic (avoid hard ramps at `v = 0` that tile into horizontal bands).
- Model pitched shingled roofs as subdivided stepped slabs with low-profile vertex-displaced surface patina and attach any delicate surface micro-detail in the slab's own local coordinate frame (`y = +thickness / 2`).

## Terrain, Rock Formations & Foliage

- Carve angular boulders and cliffs via planar half-space cleavage (`createFracturedRockGeo`), keeping steep faces raw exposed mineral (`mossSlope >= 0.65`) and restricting top growth to upward shelves.
- Match terrain top-mesh and cutaway-skirt boundary resolutions and lock shared rim vertices identically so perimeter edges are 100% watertight.
- Build grass/reeds as slender multi-segment curved blades (`FrontSide`), flowers as cupped multi-petal 3D blossoms on curved stems (sharing identical wind parameters so blossoms never detach), and hanging vines as elongated tapering vertical strands rather than spherical clusters.
- Enclose pools or coves with continuous interlocking bank ledges rather than isolated rocks on bare sloped terrain.

## Liquids, Flowing Water & Hydrological Props

- Use **dual-phase flow-map advection** along curved local flow tangents with potential-flow deflection around obstacles, crossing capillary wavelets, live 3D vertex wave displacement, Beer-Lambert optical depth absorption, lacy multi-scale foam filaments, and watertight translucent end-caps at cutaway rims.
- Avoid linear single-texture scrolling (`fbm(p + vec2(0, -t))`) and polar `atan(y, x)` coordinates (which create a radial pinch singularity at the center).
- Ensure water-driven props (wheels, sluices, drains, fountains) have a visible, physically continuous inflow and outflow channel.
