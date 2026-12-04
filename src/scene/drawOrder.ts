/**
 * renderOrder for the opaque backdrop: table, plate, terrain top, turf lip, soil skirt and roots.
 * three sorts opaque meshes front to back by object centre, and the centre of a mesh this large says
 * little about its pixels: the terrain drew before the houses, trees and castle standing on it, so its
 * covered pixels ran the full triplanar shader for nothing. Drawn after every other opaque mesh, early-Z
 * rejects them. The image is the same (opaque, depth-tested); measured 2026-12-04, GPU ms saved per
 * frame: orbit classic 0.50, modern 0.93, train 0.56; walk 0.34, 0.50, 0.10.
 */
export const BACKDROP_RENDER_ORDER = 1;
