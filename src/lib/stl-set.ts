// Several STLs, or a Printables ZIP of them, into ONE multicolour 3MF (Dev Hub item 3, 2026-12-03).
// Multicolour models are often published as one STL per colour, designed in the same coordinates so
// they fit together. This builds them into one object with a part per STL, each part on the slot the
// person picks, and hands the result to /convert's normal flow, which then retargets it for any printer.
// Built with the flat-plate writer (hueforge-3mf buildFlatU1_3mf: one object of parts, each part's
// extruder in model_settings), so the converter reads it as any multi-part U1 project.

import { boundedUnzipOrThrow } from "./convert";
import { parseStl } from "./stl";
import { buildFlatU1_3mf } from "./hueforge-3mf";
import type { Triangle } from "./hueforge";

export type StlPart = { name: string; bytes: Uint8Array };
export type Arrange = "keep" | "row";

/** At most this many parts (the bounded unzip caps the bytes). */
export const STL_SET_LIMITS = { files: 16 } as const;

/** The STLs inside a ZIP (a Printables download), in name order; images, PDFs and __MACOSX skipped. */
export function stlsFromZip(zip: Uint8Array): StlPart[] {
  // The converter's bounded unzip (inflation caps checked as it goes, not from the headers a hostile ZIP
  // can lie in), keeping only the STLs: images, PDFs and macOS's __MACOSX/._ copies are never inflated.
  const files = boundedUnzipOrThrow(zip, (name) => /\.stl$/i.test(name) && !/(^|\/)__MACOSX\//.test(name) && !/(^|\/)\._/.test(name));
  return Object.entries(files)
    .map(([path, bytes]) => ({ name: (path.split("/").pop() ?? path).replace(/\.stl$/i, ""), bytes }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

function trianglesOf(pos: Float32Array, dx: number, dy: number, dz: number): Triangle[] {
  const out: Triangle[] = [];
  for (let i = 0; i + 8 < pos.length; i += 9) {
    out.push([
      [pos[i] + dx, pos[i + 1] + dy, pos[i + 2] + dz],
      [pos[i + 3] + dx, pos[i + 4] + dy, pos[i + 5] + dz],
      [pos[i + 6] + dx, pos[i + 7] + dy, pos[i + 8] + dz],
    ]);
  }
  return out;
}

function bounds(pos: Float32Array): [number, number, number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  return [x0, y0, z0, x1, y1, z1];
}

/**
 * The parts as one U1 3MF. `slots`: the four filament colours; `heads`: each part's slot (0–3).
 * "keep": the parts keep their positions relative to each other (a set designed to fit together), the
 * whole set lifted to z 0. "row": each part on the bed on its own, side by side with 5 mm between.
 * Null when no part has geometry. `unreadable` collects the names of parts left out because their STL
 * could not be read, so the page can say so.
 */
export function stlSetTo3MF(parts: StlPart[], heads: number[], slots: string[], arrange: Arrange, name = "multicolor", unreadable: string[] = []): Uint8Array | null {
  const parsed = parts.map((p) => {
    try {
      return parseStl(p.bytes);
    } catch {
      return new Float32Array(0);
    }
  });
  parsed.forEach((pos, i) => { if (pos.length < 9) unreadable.push(parts[i].name); });
  const flat: { head: number; hex: string; triangles: Triangle[]; name: string }[] = [];
  if (arrange === "keep") {
    const b = parsed.filter((p) => p.length >= 9).map(bounds);
    if (!b.length) return null;
    const x0 = Math.min(...b.map((v) => v[0])), y0 = Math.min(...b.map((v) => v[1])), z0 = Math.min(...b.map((v) => v[2]));
    parsed.forEach((pos, i) => {
      if (pos.length < 9) return;
      const h = Math.max(0, Math.min(3, heads[i] ?? 0));
      flat.push({ head: h, hex: slots[h] ?? "#FFFFFF", triangles: trianglesOf(pos, -x0, -y0, -z0), name: parts[i].name });
    });
  } else {
    let x = 0;
    parsed.forEach((pos, i) => {
      if (pos.length < 9) return;
      const [bx0, by0, bz0, bx1] = bounds(pos);
      const h = Math.max(0, Math.min(3, heads[i] ?? 0));
      flat.push({ head: h, hex: slots[h] ?? "#FFFFFF", triangles: trianglesOf(pos, x - bx0, -by0, -bz0), name: parts[i].name });
      x += bx1 - bx0 + 5;
    });
  }
  if (!flat.length) return null;
  // An ordinary 0.2 mm print (the flat writer is shared with HueForge, which picks its own).
  return buildFlatU1_3mf({ parts: flat, filaments: slots.slice(0, 4), name, baseHead: flat[0].head, layerH: 0.2, firstLayerH: 0.2 });
}
