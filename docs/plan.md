# Plan: the look system (atlas, layers, effects)

Goal: you describe a vibe (how things look in the game), and the agent builds it as **one effect file**
with few edits and few tokens. There are **no UI controls**: no new panel work, no panel test cases.
**No cost in the architecture**: everything resolves once during the build, and nothing runs in the frame loop.
Test for each step: does it make "vibe → one effect file → shot" cheaper or more reliable?

```mermaid
flowchart LR
  URL["?scene=train&effect=a,b"] --> Stack["layer stack<br/>atlas ← a ← b"]
  Atlas["src/look/atlas/*<br/>(defaults)"] --> Stack
  Stack -->|"look(id), once, at build"| Build["builders<br/>materials, passes, textures"]
  Stack -->|"{ id, effects } via postMessage"| Worker["texture worker<br/>(imports its own atlas area)"]
```

## Rules

- **Atlas** (`src/look/atlas/`): typed entries by id. Areas register on import; a worker imports only the areas it reads.
- **Names say what a thing is, not where it is**: `stone.mossyGrey` (material), `pbr.naturalStone` (texture), and one line for each place: `river.bankRock: { material }`.
- **Effects** (`src/look/effects/<name>.ts`): `export default { ... } satisfies Layer`. Later effects win for each key. Plain objects merge. Anything else replaces.
- **Effects import only types.** A runtime import from an effect splits app code out of the main chunk (measured: 400 kB). To wrap a default function, take it as the last argument (`base`).
- **No names of themes in code.** Lists come from the files (`import.meta.glob`). A search for an effect name must find only its own file.
- **Shader chunks**: a `#include "glsl.x"` line resolves against the atlas, so an effect replaces one stage, not a whole shader.
- **Proof for each step**: identical program sources (`scratch/look/program_sources.mjs`), identical texture bytes (`scratch/perf/texture_hashes.mjs`), a pixel diff (`scratch/perf/imgdiff.mjs`) whose residue is only moving state, and the main chunk size reported.


## History

Completed step log (steps 1–13): `docs/plan-log.md` (only read when looking up past design history).
