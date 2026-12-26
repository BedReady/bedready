// Does it fit on the bed?
//
// ── WHY THIS ISN'T ONE BOUNDING BOX ─────────────────────────────────────────────────────────────
// The preview mesh's `positions` are in PLATE-LAYOUT space (see lib/print-groups.ts), so one bounding
// box over the whole file measures the ARRANGEMENT, not the model. A four-plate project measures
// about two beds across, and the old check reported that as a model too big for the U1 — a real
// report read "This model is 454×516×49 mm" for a model that fits comfortably, the 49 mm being the
// only honest number in it.
//
// So the question "does it fit" has to be asked per plate, because a plate is what actually gets
// printed at one time. And inside a plate there are two different failures with two different fixes:
//
//   • a single part is bigger than the bed  → rescale or rotate it (nothing else helps)
//   • every part fits, but they're spread wider than the bed → rearrange them (the model is fine)
//
// Collapsing those into one "too big" message told people to rescale a model that didn't need it.

import { printGroups, type GroupableMesh } from "./print-groups";

/** The shape this needs from MeshData — narrowed so tests can build one by hand. */
export type FitMesh = GroupableMesh;

export type FitVerdict =
  /** One part is genuinely larger than the build volume. Dimensions are that part's. */
  | { kind: "part"; x: number; y: number; z: number }
  /** Every part fits; their layout doesn't. Dimensions are the plate's footprint. */
  | { kind: "layout"; x: number; y: number };

type Box = { x: number; y: number; z: number };
export type Extent = { min: [number, number, number]; max: [number, number, number] };
/** A part whose extent was measured before (mesh-prepare.ts) is not walked over again. */
type Measured = { positions: ArrayLike<number>; extent?: Extent | null };

/** Extent of a run of xyz triples. Null when there's nothing to measure. */
export function extentOf(positions: ArrayLike<number>): Extent | null {
  if (positions.length < 9) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

/** The extent of several things at once. */
export function extentOfAll(all: (Extent | null)[]): Extent | null {
  let out: Extent | null = null;
  for (const e of all) {
    if (!e) continue;
    out = out ? { min: out.min.map((v, i) => Math.min(v, e.min[i])) as Extent["min"], max: out.max.map((v, i) => Math.max(v, e.max[i])) as Extent["max"] } : e;
  }
  return out;
}

const sizeOf = (e: Extent): Box => ({ x: e.max[0] - e.min[0], y: e.max[1] - e.min[1], z: e.max[2] - e.min[2] });

/** First group that won't print, or null when everything fits. `tol` mm of slack matches the desktop
 *  app, which ignores the sub-millimetre overshoot that rounding and wall thickness produce. */
export function fitVerdict(mesh: FitMesh, maxXY: number, maxZ: number, tol = 1): FitVerdict | null {
  for (const group of printGroups(mesh)) {
    const extents = (group.parts as Measured[]).map((p) => p.extent ?? extentOf(p.positions));
    const boxes = extents.filter((e): e is Extent => e !== null).map(sizeOf);
    // A part over the limit is the model's problem, and it's the one worth naming first — a plate can
    // be both over-full AND hold an oversize part, and rescaling is the fix that has to happen.
    const tooBig = boxes.find((b) => b.x > maxXY + tol || b.y > maxXY + tol || b.z > maxZ + tol);
    if (tooBig) return { kind: "part", x: tooBig.x, y: tooBig.y, z: tooBig.z };

    // Footprint of everything on this plate. Height can't overflow from arrangement — parts sit side
    // by side on the bed, not stacked — so a z within limits above is the final word on z.
    const all = extentOfAll(extents);
    const spread = all && sizeOf(all);
    if (spread && (spread.x > maxXY + tol || spread.y > maxXY + tol)) {
      return { kind: "layout", x: spread.x, y: spread.y };
    }
  }
  return null;
}
