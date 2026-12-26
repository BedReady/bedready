// What the page works out from a preview's triangles, done where the file is read: in the worker. On the page each of
// these walks over every triangle again, and with a big model the page stood still for it (Dec 2026). If it fails here,
// the page gets the triangles alone and works it out itself, as before: every field is optional for that reason.
import { detectColorBandsForMesh, type BandPlan } from "./color-bands";
import { extractMeshFromBuffer, overhangReport, type MeshData, type OverhangReport } from "./paint";

export type Extent = { min: [number, number, number]; max: [number, number, number] };

export type PreparedMesh = Omit<MeshData, "parts"> & {
  parts: (MeshData["parts"][number] & { normals?: Float32Array; extent?: Extent | null })[];
  /** One per corner, like `positions`. */
  normals?: Float32Array;
  extent?: Extent | null;
  overhang?: OverhangReport;
  /** Only decides whether the page offers the swaps: the converter reads the file's bands itself. */
  bands?: BandPlan;
};

/** Extent of a run of xyz triples. Null when there's nothing to measure. */
export function extentOf(positions: ArrayLike<number>): Extent | null {
  if (positions.length < 9) return null;
  const min: Extent["min"] = [Infinity, Infinity, Infinity], max: Extent["max"] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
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

/**
 * The same mesh for fitVerdict, which only asks how far things reach: each measured part is stood in for by the corners
 * of its box, so nothing is walked over again. fit.ts stays as it is, because the extension carries a copy of it.
 */
export function boxesOnly(m: PreparedMesh): PreparedMesh {
  const corners = (e: Extent | null | undefined, positions: Float32Array) => (e ? Float32Array.of(...e.min, ...e.max, ...e.max) : positions);
  return { ...m, positions: corners(m.extent, m.positions), parts: m.parts.map((p) => ({ ...p, positions: corners(p.extent, p.positions) })) };
}

/** The direction each triangle faces, for its three corners: number for number what three's computeVertexNormals gives. */
export function flatNormals(positions: Float32Array): Float32Array {
  const out = new Float32Array(positions.length);
  for (let o = 0; o + 8 < positions.length; o += 9) {
    const bx = positions[o + 3], by = positions[o + 4], bz = positions[o + 5];
    const cx = positions[o + 6] - bx, cy = positions[o + 7] - by, cz = positions[o + 8] - bz;
    const ax = positions[o] - bx, ay = positions[o + 1] - by, az = positions[o + 2] - bz;
    // three stores the vector as 32-bit numbers before it scales it to length one.
    const x = Math.fround(cy * az - cz * ay), y = Math.fround(cz * ax - cx * az), z = Math.fround(cx * ay - cy * ax);
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    out[o] = out[o + 3] = out[o + 6] = x * scale;
    out[o + 1] = out[o + 4] = out[o + 7] = y * scale;
    out[o + 2] = out[o + 5] = out[o + 8] = z * scale;
  }
  return out;
}

export function prepareMesh(m: MeshData): PreparedMesh {
  if (m.skipped || m.positions.length < 9) return m;
  const normals = flatNormals(m.positions);
  let at = 0;
  const parts = m.parts.map((p) => {
    // Parts are views into the whole, one after the other (paint.ts): so are their normals.
    const from = at;
    at += p.positions.length;
    return { ...p, normals: normals.subarray(from, at), extent: extentOf(p.positions) };
  });
  return { ...m, parts, normals, extent: extentOf(m.positions), overhang: overhangReport(m.positions), bands: detectColorBandsForMesh(m, m.baseState) };
}

export function readPreview(buf: Uint8Array, maxFaces?: number, prepare = prepareMesh): PreparedMesh {
  const m = extractMeshFromBuffer(buf, maxFaces);
  try {
    return prepare(m);
  } catch {
    return m;
  }
}
