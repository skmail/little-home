# Codebase Map (Agent Quick-Index)

Every `.ts` file in `src/` is modular (<1,000 lines). Jump directly to the right file instead of broad greps.

## Entry, Controls & Post
- `src/main.ts` — App bootstrap, renderer, composer, audio/music wiring, dev bridge.
- `src/post/gradePass.ts` — Cinematic grade `ShaderPass` + effect-added passes & look HMR.
- `src/ui/{hudIcons,hudPickers,cameraPresets,orbitSetup}.ts` — Floating HUD icons, scene/effect pickers, camera presets, OrbitControls setup.
- `src/firstPerson.ts` + `src/firstPerson/{colliderWorld,floraAndSplash}.ts` — First-person walk controller, collision world, foliage brush & wading splashes.
- `src/lens.ts` + `src/lensShaders.ts` — Depth-of-field / lens focus pass & CoC shaders.
- `src/waterPass.ts` / `src/waterSimPass.ts` — Water refraction/reflection and simulation passes.

## Scenes (`src/scene/scenes/`)
- `src/scene/buildScene.ts` — Shared scene assembly (plate, terrain, sky, lighting, river, architecture, vegetation, life, walk grid).
- `src/scene/scenes/{types,index}.ts` — `SceneDefinition` interface & dynamic `loadSceneDefinition(variant)` code-splitting registry.
- `src/scene/scenes/classicScene.ts` — Classic countryside village (`?scene=classic` / default; lazy-loads `farmyard` & `goldJar`).
- `src/scene/scenes/modernScene.ts` — Modern building + rocket tower (`?scene=modern`; HMR-enabled).
- `src/scene/scenes/trainScene.ts` — Elevated railway, mountain tunnel & steam train (`?scene=train`; HMR-enabled).

## Architecture (`src/scene/architecture/`)
- `src/scene/architecture.ts` — Thin orchestrator & HMR `hotSection` boundary; lazy-loads `classicBuildings.ts`.
- `src/scene/architecture/{materials,cottageParts,leafGeo,mergeStatic}.ts` — Shared stone/oak/window-glow materials, roofs/windows/doors/quoins/chimneys, static merger.
- `src/scene/architecture/{classicBuildings,mainCottage,frontCottage,watermill,stoneBridge,ruinedCastle}.ts` — Per-structure builders.

## World, Flora, Structures & Audio (`src/scene/`)
- `terrain.ts` + `src/scene/terrain/heightfield.ts` — Island topography, river/brook water levels, path masks, skirt/lip meshes.
- `river.ts` + `src/scene/river/waterfalls.ts` — River bed/water and volumetric 3D waterfall curtains, boil cushions & spray.
- `vegetation.ts` + `src/scene/vegetation/{treeGeos,groundFloraGeos,flowerGeos,groundFloraPlacement}.ts` — Tree/flora geometry builders & instanced placement (HMR-enabled).
- `textures.ts` + `src/scene/textures/{canvasUtils,masonryWoodTextures,foliageTextures}.ts` — Procedural canvas/PBR texture workers.
- `masonrySculpt.ts` + `src/scene/masonryBridge.ts` — Sculpted stone walls, roof slabs, and arch bridge geometry.
- `modernBuilding.ts` + `src/scene/modern/{modernMaterials,modernHelpers,modernLandscape}.ts` — Modern house, concrete weathering, green roofs, raven (HMR-enabled).
- `rocketTower.ts` + `src/scene/rocket/{rocketAssets,rocketFins,rocketExterior,rocketLandscape}.ts` + `rocketRoom.ts` — Rocket tower, fins, stairs, crag, bollards (HMR-enabled).
- `trainTrack.ts` + `src/scene/track/{trackCurve,trackMaterials,railwayProps}.ts` — Master railway curve, trestles, rails, signals & watchtowers (HMR-enabled).
- `steamTrain.ts` + `src/scene/train/{brushedPbr,wheelsAndBody,sculptedParts,locomotive,trainConsist}.ts` — Locomotive, tender, boxcar, Victorian coaches, steam & drive (HMR-enabled).
- `trainMountain.ts` — Sculpted mountain tunnel (HMR-enabled).
- `audio.ts` + `src/scene/audio/{villageVoices,trainAudio,walkerAudio}.ts` — Spatial Web Audio engine, village one-shots, train audio, walker foliage/wading audio.
- `life/index.ts` — Sheep (`sheep.ts`), birds (`birds.ts`), insects (`insects.ts`), smoke (`smoke.ts`), villager chair (`chair.ts`).
- `farmyard.ts` / `goldJar.ts` — Classic farmyard animals and buried gold jar prop (lazy-loaded, HMR-enabled).

## Look System (`src/look/`)
- `src/look/atlas/` — All look IDs (materials, lights, glow, sky, post). Grep `'area.'` here.
- `src/look/effects/` — Live `?effect=<name>` layer overrides.
- `src/look/glsl/grade/` — Grade shader stage chunks (minified at build time).
- `src/look/hot.ts` / `src/look/layer.ts` — In-place look HMR without reload.

## Dev & Hot Reload (`src/dev/`)
- `src/dev/hotSection.ts` — In-place section rebuilds (`architecture`, `river`, `vegetation`, `life`, `trainTrack`, `trainMountain`, `steamTrain`, `farmyard`, `goldJar`, `modernBuilding`, `rocketTower`).
- `src/dev/reloadState.ts` — Preserves camera, controlMode, orbit/walker pose, night blend, simTime, paused, wheelRotX, train drive, and sound across full Vite reloads.
- `src/dev/objectPicker.ts` + `src/dev/pickerHelpers.ts` — Dev marking & object picker tools.
- `src/dev/variants/` — Live game-bridge prop variants (`v1.ts`).
