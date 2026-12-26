// What the page works out from a preview's triangles, done where the file is read: in the worker. On the page each of
// these walks over every triangle again, and with a big model the page stood still for it (Dec 2026). If it fails here,
// the page gets the triangles alone and works it out itself, as before: every field is optional for that reason.
import { detectColorBandsForMesh, type BandPlan } from "./color-bands";
import { extentOf, type Extent } from "./fit";
import { extractMeshFromBuffer, overhangReport, type MeshData, type OverhangReport } from "./paint";

export type PreparedMesh = Omit<MeshData, "parts"> & {
  parts: (MeshData["parts"][number] & { normals?: Float32Array; extent?: Extent | null })[];
  /** One per corner, like `positions`. */
  normals?: Float32Array;
  extent?: Extent | null;
  overhang?: OverhangReport;
  /** Only decides whether the page offers the swaps: the converter reads the file's bands itself. */
  bands?: BandPlan;
};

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
