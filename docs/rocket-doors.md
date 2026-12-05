# Plan: rocket tower doors open (modern scene, first person)

Agreed 2026-12-05 with the user:

- Input: look at a door from up close and click. A click opens it; another click closes it. No key.
- Behind each door: a shallow lit entry nook (about 1 m deep: floor, walls, the foot of a stair) that the walker can step into. Not a full interior (that is its own phase).
- All four hatch doors open: front entry (y 1.00), mid-right (2.42), upper-right (4.36), balcony (4.40). See `addHatchDoor` in `src/scene/rocketTower.ts`.

## Steps

- [x] 1. Front entry door: leaf on its own hinge pivot, an opening in the hull behind it, the lit nook, click to open and close, walker collision follows the door. Landed and shown to the user before step 2.
- [ ] 2. The other three hatches, on the same code, each with a nook that fits behind its landing.
- [ ] 3. Proof: closed and open shots at walking distance, walk-in probe, flicker probe, draw calls and triangles before → after.

## Round room (built 2026-12-05, `src/scene/rocketRoom.ts`) and a possible later step

- The room behind the front door becomes the round inside of the hull (walls follow the hull's inner skin, round floor and ceiling deck, the stair curves up along the wall), replacing the box nook.
- Build it self-contained: one group with its own origin, its own lamp shading and its own colliders, entered only through the doorway. Reason: the user may later want the inside bigger than the outside (an illusion). Then the room moves out of the hull to a hidden place, the doorway draws it through a stencil window, and the walker steps across in one frame. A self-contained room makes that a move, not a rebuild.
