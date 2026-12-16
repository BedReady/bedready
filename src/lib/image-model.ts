// Image → U1 multicolor panel (flat-panel MVP). Turns a photo/logo/artwork into a flat, printable
// multicolour plate: quantize to ≤4 colours, extrude a thin slab, and PAINT the top surface per colour
// using the same Bambu/Orca `paint_color` codec the converter already speaks. The emitted .3mf carries
// `filament_colour` in project_settings.config, so it flows straight into the existing pipeline:
// `extractMeshFromBuffer` (live preview) and `cleanThreeMF(file, "u1", {mode:"stamp"})` (U1 output).
//
// Pure + framework-free (no DOM, no three) so it unit-tests and runs in a Web Worker. The caller is
// responsible for turning a File/<img> into RGBA pixels at the target grid resolution (a canvas
// drawImage + getImageData in the page); this module takes it from pixels onward.
import { zipSync, strToU8 } from "fflate";
import { encodeSolidPaint } from "./paint";

export type Quantized = {
  palette: string[]; // ≤k hex colours, most-used first (index 0 = base / dominant)
  indices: Uint8Array; // one 0-based palette index per pixel (length = w*h)
  width: number;
  height: number;
};

export type PanelMesh = {
  positions: Float32Array; // 9 floats per triangle (v1.xyz v2.xyz v3.xyz), millimetres
  faceState: Uint8Array; // 0 = unpainted (base extruder); 1..k = painted with that slot
  palette: string[];
};

// ---------- colour quantization (weighted histogram, variance cut + k-means — deterministic) ----------

function hex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return ("#" + h(r) + h(g) + h(b)).toUpperCase();
}

/** One histogram cell: how many pixels fell in it, and their summed colour (so its mean is exact). */
type Bin = { n: number; r: number; g: number; b: number };

/**
 * Quantization of RGBA pixels to at most `k` distinct colours (k clamped to 1..4 for the U1).
 * `pixels` is RGBA (length w*h*4); fully-transparent pixels are ignored. Deterministic.
 *
 * Dec 2026 (bedready review): this was a median cut that split each box at its median PIXEL. A logo
 * of four flat colours, 49 % white, came out as red, white, near-white, white: the cut landed inside
 * the run of identical white pixels, so white got two slots, and the 11 % blue bar and the yellow
 * outline had none left and were averaged into their neighbours. Now:
 *   1. pixels go into a 32×32×32 histogram, each cell weighted by its pixel count;
 *   2. the box with the largest squared error is split, along its widest-variance axis, at the cut
 *      that minimises the two halves' error. A box of one cell is never split, so one colour can
 *      never be divided in two;
 *   3. a few weighted k-means passes refine the centres (smooth photos get better colours);
 *   4. centres that land on the same hex are merged, so the palette never repeats a colour and may
 *      be shorter than `k` when the image has fewer colours.
 */
export function quantize(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  k = 4,
  opts: { dither?: boolean } = {},
): Quantized {
  const K = Math.max(1, Math.min(4, k | 0));
  const n = width * height;
  // Each opaque pixel's histogram cell; -1 for transparent (treated as base, index 0).
  const pixelSample = new Int32Array(n).fill(-1);
  const cellOf = new Map<number, number>(); // 15-bit colour key → bin index
  const bins: Bin[] = [];
  for (let i = 0; i < n; i++) {
    if (pixels[i * 4 + 3] < 8) continue;
    const r = pixels[i * 4], g = pixels[i * 4 + 1], b = pixels[i * 4 + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let bi = cellOf.get(key);
    if (bi === undefined) { bi = bins.length; cellOf.set(key, bi); bins.push({ n: 0, r: 0, g: 0, b: 0 }); }
    const bin = bins[bi]!;
    bin.n++; bin.r += r; bin.g += g; bin.b += b;
    pixelSample[i] = bi;
  }
  if (bins.length === 0) {
    // Fully transparent image — one black slot, everything base.
    return { palette: ["#000000"], indices: new Uint8Array(n), width, height };
  }
  const mean = (bin: Bin, c: 0 | 1 | 2) => (c === 0 ? bin.r : c === 1 ? bin.g : bin.b) / bin.n;

  // ── 2. variance cut ──
  type Box = { bins: number[]; sse: number };
  /** Pixel count, and per channel the weighted sum and sum of squares of the cells' means. */
  const sums = (ids: number[]) => {
    let w = 0; const s = [0, 0, 0]; const s2 = [0, 0, 0];
    for (const id of ids) {
      const bin = bins[id]!;
      w += bin.n;
      for (const c of [0, 1, 2] as const) { const m = mean(bin, c); s[c]! += m * bin.n; s2[c]! += m * m * bin.n; }
    }
    return { w, s, s2 };
  };
  /** Squared error per channel of a set of cells around its own mean. */
  const variance = ({ w, s, s2 }: { w: number; s: number[]; s2: number[] }) => [0, 1, 2].map((c) => s2[c]! - (s[c]! * s[c]!) / w);
  const sseOf = (ids: number[]) => variance(sums(ids)).reduce((a, b) => a + b, 0);
  const all = bins.map((_, i) => i);
  const boxes: Box[] = [{ bins: all, sse: sseOf(all) }];
  while (boxes.length < K) {
    let target = -1;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i]!.bins.length < 2 || boxes[i]!.sse <= 0) continue;
      if (target < 0 || boxes[i]!.sse > boxes[target]!.sse) target = i;
    }
    if (target < 0) break; // every box is a single colour: nothing left to separate
    const box = boxes[target]!;
    const total = sums(box.bins);
    const v = variance(total);
    const axis = (v[0]! >= v[1]! && v[0]! >= v[2]! ? 0 : v[1]! >= v[2]! ? 1 : 2) as 0 | 1 | 2;
    const ids = [...box.bins].sort((p, q) => mean(bins[p]!, axis) - mean(bins[q]!, axis) || p - q);
    // Running sums along the sorted order give both halves' error at every cut in one pass.
    let best = 1, bestErr = Infinity;
    const left = { w: 0, s: [0, 0, 0], s2: [0, 0, 0] };
    for (let cut = 1; cut < ids.length; cut++) {
      const bin = bins[ids[cut - 1]!]!;
      left.w += bin.n;
      for (const c of [0, 1, 2] as const) { const m = mean(bin, c); left.s[c]! += m * bin.n; left.s2[c]! += m * m * bin.n; }
      const right = { w: total.w - left.w, s: total.s.map((x, c) => x - left.s[c]!), s2: total.s2.map((x, c) => x - left.s2[c]!) };
      const err = [...variance(left), ...variance(right)].reduce((a, b) => a + b, 0);
      if (err < bestErr) { bestErr = err; best = cut; }
    }
    const lo = ids.slice(0, best), hi = ids.slice(best);
    boxes.splice(target, 1, { bins: lo, sse: sseOf(lo) }, { bins: hi, sse: sseOf(hi) });
  }

  // ── 3. weighted k-means on the bins, seeded by the boxes ──
  let centres: [number, number, number][] = boxes.map((box) => {
    let w = 0, r = 0, g = 0, b = 0;
    for (const id of box.bins) { const bin = bins[id]!; w += bin.n; r += bin.r; g += bin.g; b += bin.b; }
    return [r / w, g / w, b / w];
  });
  const binCentre = new Int32Array(bins.length);
  const assign = () => {
    let moved = false;
    for (let i = 0; i < bins.length; i++) {
      const bin = bins[i]!;
      const r = bin.r / bin.n, g = bin.g / bin.n, b = bin.b / bin.n;
      let bc = 0, bd = Infinity;
      for (let c = 0; c < centres.length; c++) {
        const [cr, cg, cb] = centres[c]!;
        const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
        if (d < bd) { bd = d; bc = c; }
      }
      if (binCentre[i] !== bc) { binCentre[i] = bc; moved = true; }
    }
    return moved;
  };
  binCentre.fill(-1);
  for (let iter = 0; iter < 8; iter++) {
    if (!assign() && iter > 0) break;
    const acc = centres.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < bins.length; i++) {
      const bin = bins[i]!, a = acc[binCentre[i]!]!;
      a[0]! += bin.n; a[1]! += bin.r; a[2]! += bin.g; a[3]! += bin.b;
    }
    // A centre that lost every bin keeps its place; it is merged or dropped below.
    centres = centres.map((c, j) => { const a = acc[j]!; return a[0]! ? [a[1]! / a[0]!, a[2]! / a[0]!, a[3]! / a[0]!] : c; });
  }
  assign();

  // ── 4. one slot per distinct colour, most-used first ──
  const counts = centres.map(() => 0);
  for (let i = 0; i < bins.length; i++) counts[binCentre[i]!]! += bins[i]!.n;
  const slotOfHex = new Map<string, number>();
  const palette: string[] = [];
  const slotCount: number[] = [];
  const centreSlot = new Int32Array(centres.length).fill(-1);
  const byUse = centres.map((_, j) => j).filter((j) => counts[j]! > 0).sort((x, y) => counts[y]! - counts[x]! || x - y);
  for (const j of byUse) {
    const h = hex(...centres[j]!);
    let slot = slotOfHex.get(h);
    if (slot === undefined) { slot = palette.length; slotOfHex.set(h, slot); palette.push(h); slotCount.push(0); }
    centreSlot[j] = slot;
    slotCount[slot]! += counts[j]!;
  }

  const indices = new Uint8Array(n);
  if (!opts.dither) {
    for (let i = 0; i < n; i++) {
      const s = pixelSample[i]!;
      indices[i] = s < 0 ? 0 : centreSlot[binCentre[s]!]!;
    }
    return { palette, indices, width, height };
  }

  // Floyd–Steinberg dithering: map each pixel to the nearest palette colour and diffuse the residual
  // error to neighbours, so a photo's smooth gradients render as intermixed dots of the 4 filaments
  // (which the U1 prints beautifully) instead of flat posterized blocks. Deterministic scan order.
  const pal = palette.map((h): [number, number, number] => [
    parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16),
  ]);
  const nearest = (r: number, g: number, b: number): number => {
    let bi = 0, bd = Infinity;
    for (let p = 0; p < pal.length; p++) {
      const dr = r - pal[p][0], dg = g - pal[p][1], db = b - pal[p][2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bd) { bd = d; bi = p; }
    }
    return bi;
  };
  // Working float buffer (RGB) so diffused error accumulates at sub-8-bit precision.
  const buf = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { buf[i * 3] = pixels[i * 4]; buf[i * 3 + 1] = pixels[i * 4 + 1]; buf[i * 3 + 2] = pixels[i * 4 + 2]; }
  const add = (i: number, er: number, eg: number, eb: number, w: number) => {
    buf[i * 3] += (er * w) / 16; buf[i * 3 + 1] += (eg * w) / 16; buf[i * 3 + 2] += (eb * w) / 16;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (pixelSample[i] < 0) { indices[i] = 0; continue; } // transparent → base
      const r = buf[i * 3], g = buf[i * 3 + 1], b = buf[i * 3 + 2];
      const pi = nearest(r, g, b);
      indices[i] = pi;
      const er = r - pal[pi][0], eg = g - pal[pi][1], eb = b - pal[pi][2];
      if (x + 1 < width) add(i + 1, er, eg, eb, 7);
      if (y + 1 < height) {
        if (x > 0) add(i + width - 1, er, eg, eb, 3);
        add(i + width, er, eg, eb, 5);
        if (x + 1 < width) add(i + width + 1, er, eg, eb, 1);
      }
    }
  }
  return { palette, indices, width, height };
}

/**
 * Replace isolated specks with their neighbourhood's colour, in one pass. A cell that shares its
 * colour with none of its 8 neighbours takes the most common colour around it. At print size a cell
 * is a 0.4 mm dot, so a lone cell reads as noise, not detail. Anything with a same-coloured
 * neighbour survives, including one-cell-wide lines and their ends: a stricter rule (at most one
 * same-coloured neighbour) shortened every thin line by a cell at each end. Transparent cells
 * (index 0, the base) are treated like any other colour.
 */
export function despeckle(q: Quantized): Quantized {
  const { width: w, height: h, indices } = q;
  const out = new Uint8Array(indices);
  const k = q.palette.length;
  const count = new Int32Array(k);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      count.fill(0);
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          count[indices[yy * w + xx]]++;
        }
      }
      const me = indices[y * w + x];
      if (count[me] > 1) continue;
      let best = me;
      for (let p = 0; p < k; p++) if (count[p] > count[best]) best = p;
      out[y * w + x] = best;
    }
  }
  return { ...q, indices: out };
}

// ---------- geometry (flat painted panel) ----------

export type PanelOpts = {
  widthMM?: number; // longest side in mm (default 100); height derived from aspect ratio
  thicknessMM?: number; // total (base) plate thickness (default 2.4)
  reliefMM?: number; // if >0 (with `luma`), raise the top surface by brightness → a 3D relief
  luma?: Float32Array; // per-cell brightness 0..1 (length w*h), drives relief height
};

/**
 * Build a flat rectangular plate whose TOP surface is a grid painted per the quantized image (one filament
 * slot per cell). Walls + bottom are unpainted (base extruder). One quad (2 triangles) per image cell on
 * top; a single quad each for bottom and the four walls. Y is flipped so the print reads the same as the
 * source image viewed from above.
 */
export function buildPanelMesh(q: Quantized, opts: PanelOpts = {}): PanelMesh {
  const { width: w, height: h, indices, palette } = q;
  const longest = opts.widthMM && opts.widthMM > 0 ? opts.widthMM : 100;
  const T = opts.thicknessMM && opts.thicknessMM > 0 ? opts.thicknessMM : 2.4;
  // Scale so the LONGEST image side maps to `longest` mm; keep aspect ratio.
  const cell = longest / Math.max(w, h);
  const W = w * cell, H = h * cell;

  const pos: number[] = [];
  const state: number[] = [];
  const tri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    s: number,
  ) => {
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    state.push(s);
  };

  // ---- One watertight height-field, flat or relief ----
  // Until Nov 2026 the flat plate had per-cell top quads but a single quad per wall and for the
  // bottom, and the relief had per-segment skirts over a single bottom quad. Either way the long edges
  // met a row of short ones (T-junctions): a 10×8 panel had 40 edges not shared by exactly two faces,
  // which Orca reports as open edges and cannot repair on macOS. Now every boundary is split exactly
  // where the top grid is — walls per cell segment, the bottom as a fan to every boundary segment —
  // and a flat plate is the same construction with every corner at height T.
  const relief = opts.reliefMM && opts.reliefMM > 0 && opts.luma && opts.luma.length === w * h ? opts.reliefMM : 0;
  const luma = opts.luma;
  // Coordinates from integer grid positions, never accumulated, so shared vertices are bit-identical.
  const vx = (gx: number) => gx * cell;
  const vy = (gy: number) => (h - gy) * cell; // Y flip so image-top reads upright from above
  // Height at a grid corner = base T + relief × average brightness of the ≤4 cells touching it.
  // Shared corners → one height → the surface (and its walls) stays watertight.
  const cornerZ = (gx: number, gy: number): number => {
    if (!relief || !luma) return T;
    let sum = 0, c = 0;
    for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]] as const) {
      const cx = gx + dx, cy = gy + dy;
      if (cx >= 0 && cx < w && cy >= 0 && cy < h) { sum += luma[cy * w + cx]; c++; }
    }
    return T + relief * (c ? sum / c : 0);
  };
  // Top surface: 2 painted triangles per cell using its 4 corner heights.
  for (let gy = 0; gy < h; gy++) {
    for (let gx = 0; gx < w; gx++) {
      const slot = (indices[gy * w + gx] ?? 0) + 1; // 1-based filament slot
      const x0 = vx(gx), x1 = vx(gx + 1), yA = vy(gy), yB = vy(gy + 1);
      const z00 = cornerZ(gx, gy), z10 = cornerZ(gx + 1, gy), z11 = cornerZ(gx + 1, gy + 1), z01 = cornerZ(gx, gy + 1);
      // yB is BELOW yA (the Y flip), so this order is counter-clockwise from above: normal +Z.
      tri(x0, yA, z00, x1, yB, z11, x1, yA, z10, slot);
      tri(x0, yA, z00, x0, yB, z01, x1, yB, z11, slot);
    }
  }
  // Walls: per edge segment, connect the top profile down to z=0 (unpainted).
  for (let gx = 0; gx < w; gx++) {
    const x0 = vx(gx), x1 = vx(gx + 1);
    // image-top edge (gy=0)
    const yT = vy(0), zt0 = cornerZ(gx, 0), zt1 = cornerZ(gx + 1, 0);
    tri(x0, yT, zt0, x1, yT, zt1, x1, yT, 0, 0); tri(x0, yT, zt0, x1, yT, 0, x0, yT, 0, 0);
    // image-bottom edge (gy=h)
    const yB = vy(h), zb0 = cornerZ(gx, h), zb1 = cornerZ(gx + 1, h);
    tri(x0, yB, zb0, x1, yB, 0, x1, yB, zb1, 0); tri(x0, yB, zb0, x0, yB, 0, x1, yB, 0, 0);
  }
  for (let gy = 0; gy < h; gy++) {
    const yA = vy(gy), yB2 = vy(gy + 1);
    // left edge (gx=0)
    const zl0 = cornerZ(0, gy), zl1 = cornerZ(0, gy + 1);
    tri(0, yA, zl0, 0, yB2, 0, 0, yB2, zl1, 0); tri(0, yA, zl0, 0, yA, 0, 0, yB2, 0, 0);
    // right edge (gx=w)
    const zr0 = cornerZ(w, gy), zr1 = cornerZ(w, gy + 1);
    tri(W, yA, zr0, W, yB2, zr1, W, yB2, 0, 0); tri(W, yA, zr0, W, yB2, 0, W, yA, 0, 0);
  }
  // Bottom (z=0, normal −Z): a fan from the centre to every boundary segment, walking the outline
  // counter-clockwise seen from above, so each wall's bottom edge has exactly one partner.
  const ring: [number, number][] = [];
  for (let gx = 0; gx < w; gx++) ring.push([vx(gx), vy(h)]); // y = 0, left → right
  for (let gy = h; gy > 0; gy--) ring.push([vx(w), vy(gy)]); // x = W, bottom → top
  for (let gx = w; gx > 0; gx--) ring.push([vx(gx), vy(0)]); // y = H, right → left
  for (let gy = 0; gy < h; gy++) ring.push([vx(0), vy(gy)]); // x = 0, top → bottom
  const cx = W / 2, cy = H / 2;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
    tri(cx, cy, 0, bx, by, 0, ax, ay, 0, 0);
  }
  return { positions: Float32Array.from(pos), faceState: Uint8Array.from(state), palette };
}

// ---------- 3MF assembly (painted, pipeline-compatible) ----------

function fmt(n: number): string {
  const x = Number(n);
  return Number.isFinite(x) ? String(Math.round(x * 1e4) / 1e4) : "0";
}
function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** core-spec 3D/3dmodel.model with per-triangle paint_color (deduped vertices). */
function buildPaintedModelXml(pos: Float32Array, faceState: Uint8Array, name?: string): string {
  const verts: string[] = [];
  const tris: string[] = [];
  const index = new Map<string, number>();
  const idxOf = (x: number, y: number, z: number): number => {
    const key = `${fmt(x)},${fmt(y)},${fmt(z)}`;
    let id = index.get(key);
    if (id === undefined) {
      id = verts.length;
      index.set(key, id);
      verts.push(`<vertex x="${fmt(x)}" y="${fmt(y)}" z="${fmt(z)}"/>`);
    }
    return id;
  };
  const triCount = Math.floor(pos.length / 9);
  for (let i = 0; i < triCount; i++) {
    const o = i * 9;
    const a = idxOf(pos[o], pos[o + 1], pos[o + 2]);
    const b = idxOf(pos[o + 3], pos[o + 4], pos[o + 5]);
    const c = idxOf(pos[o + 6], pos[o + 7], pos[o + 8]);
    if (a === b || b === c || a === c) continue; // drop degenerate faces
    const s = faceState[i] ?? 0;
    const paint = s > 0 ? ` paint_color="${encodeSolidPaint(s)}"` : "";
    tris.push(`<triangle v1="${a}" v2="${b}" v3="${c}"${paint}/>`);
  }
  const title = name ? `<metadata name="Title">${xmlEscape(name)}</metadata>` : "";
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
    + title
    + '<resources><object id="1" type="model"><mesh>'
    + `<vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles>`
    + "</mesh></object></resources>"
    + '<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build></model>';
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?>\n'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
  + '<Default Extension="config" ContentType="application/xml"/>'
  + "</Types>";
const RELS = '<?xml version="1.0" encoding="UTF-8"?>\n'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rel-1" Target="/3D/3dmodel.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
  + "</Relationships>";

/**
 * Assemble a painted .3mf from a panel mesh. Carries `filament_colour` in project_settings.config so the
 * converter's palette reader picks up the exact colours. Returns the zipped bytes — feed to
 * `cleanThreeMF(new File([bytes], "image.3mf"), "u1", {mode:"stamp"})` for the U1-ready result.
 */
export function buildImage3MF(mesh: PanelMesh, name = "image"): Uint8Array {
  const projectSettings = JSON.stringify({
    filament_colour: mesh.palette,
    // A minimal, Orca-shaped hint set; the converter's stamp path fills in the real U1 profile.
    filament_type: mesh.palette.map(() => "PLA"),
    version: "1.0",
    from: "BedReady image studio",
  });
  return zipSync(
    {
      "[Content_Types].xml": strToU8(CONTENT_TYPES),
      "_rels/.rels": strToU8(RELS),
      "3D/3dmodel.model": strToU8(buildPaintedModelXml(mesh.positions, mesh.faceState, name)),
      "Metadata/project_settings.config": strToU8(projectSettings),
    },
    { level: 6 },
  );
}

/** Convenience: pixels → U1-panel .3mf bytes (quantize → mesh → 3MF). Caller supplies grid-res RGBA. */
export function imageTo3MF(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  opts: { colors?: number; widthMM?: number; thicknessMM?: number; name?: string } = {},
): { bytes: Uint8Array; palette: string[]; mesh: PanelMesh } {
  const q = quantize(pixels, width, height, opts.colors ?? 4);
  const mesh = buildPanelMesh(q, { widthMM: opts.widthMM, thicknessMM: opts.thicknessMM });
  const bytes = buildImage3MF(mesh, opts.name ?? "image");
  return { bytes, palette: q.palette, mesh };
}
