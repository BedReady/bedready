// Bambu/OrcaSlicer "paint_color" triangle-paint codec + mesh extraction.
// Codec verified by round-tripping all distinct codes in real files (0 failures).
import { readableEntries } from "./text-guard";
import { Inflate, Unzip, UnzipInflate, strFromU8, strToU8 } from "fflate";

/**
 * Unzip an untrusted archive, stopping once `maxTotal` bytes have REALLY been inflated, or once one
 * entry passes `maxEntry(name)`.
 *
 * unzipSync sizes its output from the zip header's declared size, which whoever made the file wrote,
 * and inflates the whole stream regardless: an entry declaring 16 bytes over 1 MB of compressed
 * zeros is 1 GB of work that passes any check on the header (2026-10-02 security review). Streaming
 * and counting what comes out bounds the work by the cap, whatever the headers say. safeUnzip and
 * the preview both read archives through this; makerrun runs both on its server too.
 */
/** The compressed size a ratio is measured against: the header's, never more than the whole archive. */
export function ratioBase(headerSize: number | undefined, archiveLength: number): number {
  return Math.max(1, Math.min(typeof headerSize === "number" && headerSize > 0 ? headerSize : archiveLength, archiveLength));
}

/** Has an entry, `inflated` bytes so far from `compressed`, expanded like a zip bomb? */
export function exceedsRatio(inflated: number, compressed: number, ratio: { max: number; minBytes: number }): boolean {
  return inflated > ratio.minBytes && inflated > ratio.max * compressed;
}

type ZipEntry = { name: string; method: number; compressed: number; size: number; offset: number; start: number };

/**
 * The entries as the zip's own directory (at its end) lists them, in file order; null when there is no
 * directory this can trust. The caller then streams the archive, and refuses it if a size is missing.
 *
 * Why not always stream: a zip written in one pass (Bambu Studio's newer exports) gives an entry's size
 * only AFTER its data, so a streaming reader has to look for the marker that follows, "PK\x07\x08". Those
 * four bytes also turn up inside compressed data by chance, about once in 4 GB. A real 7 MB file had them
 * in its geometry and stopped there with "unexpected EOF" (2026-12-22). The directory gives the true sizes.
 *
 * Nothing in it is trusted for a cap: boundedUnzip still counts what is inflated. Entries may not add up
 * to more than the archive, so a crafted directory cannot have the same bytes read over and over.
 */
export function zipDirectory(buf: Uint8Array): ZipEntry[] | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o: number) => dv.getUint16(o, true), u32 = (o: number) => dv.getUint32(o, true);
  const u64 = (o: number) => u32(o) + u32(o + 4) * 2 ** 32;
  // The end record is the last 22 bytes, or earlier when a comment (65,535 at most) or stray bytes follow it.
  // Like other zip tools, take the last one there is.
  let end = buf.length - 22;
  const stop = Math.max(0, end - 65535);
  while (end >= stop && !(u32(end) === 0x06054b50 && end + 22 + u16(end + 20) <= buf.length)) end--;
  if (end < stop) return null;
  let count = u16(end + 10), at = u32(end + 16);
  if (count === 0xffff || at === 0xffffffff) {
    if (end < 20 || u32(end - 20) !== 0x07064b50) return null;
    const z = u64(end - 12);
    if (z + 56 > buf.length || u32(z) !== 0x06064b50) return null;
    count = u64(z + 32);
    at = u64(z + 48);
  }
  const list: ZipEntry[] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32(at) !== 0x02014b50) return null;
    const nameLen = u16(at + 28), extraLen = u16(at + 30), extra = at + 46 + nameLen;
    const next = extra + extraLen + u16(at + 32);
    if (next > end) return null;
    let compressed = u32(at + 20), size = u32(at + 24), offset = u32(at + 42);
    // Zip64: the fields that did not fit are in extra field 1, in this order.
    if (compressed === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) {
      let x = extra;
      while (x + 4 <= extra + extraLen && u16(x) !== 1) x += 4 + u16(x + 2);
      const stop = x + 4 + (x + 4 <= extra + extraLen ? u16(x + 2) : 0);
      if (stop > extra + extraLen) return null;
      x += 4;
      const wide = () => { const v = x + 8 <= stop ? u64(x) : NaN; x += 8; return v; };
      if (size === 0xffffffff) size = wide();
      if (compressed === 0xffffffff) compressed = wide();
      if (offset === 0xffffffff) offset = wide();
      if (![size, compressed, offset].every(Number.isSafeInteger)) return null;
    }
    if (offset + 30 > buf.length || u32(offset) !== 0x04034b50) return null;
    const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
    total += compressed;
    if (start + compressed > buf.length || total > buf.length) return null;
    list.push({ name: strFromU8(buf.subarray(at + 46, extra), !(u16(at + 8) & 2048)), method: u16(at + 10), compressed, size, offset, start });
    at = next;
  }
  return list.sort((a, b) => a.offset - b.offset);
}

export function boundedUnzip(
  buf: Uint8Array,
  maxTotal: number,
  maxEntry: (name: string) => number = () => Infinity,
  /** Entries to inflate; the rest are skipped without decompressing. */
  keep: (name: string) => boolean = () => true,
  /**
   * Zip-bomb guard by compression ratio (2026-12 review): an entry is refused once it has inflated past
   * `minBytes` AND more than `max` times its compressed size. The compressed size is the header's, but
   * never more than the whole archive, so a lying header cannot buy a bomb room. Real .3mf entries
   * measured at most 12.1× (382 files, 1,462 entries over 1 MB); bombs run near 1000×.
   */
  ratio?: { max: number; minBytes: number },
): {
  out: Record<string, Uint8Array>; inflated: number; overflow: boolean; entryOverflow: { name: string; size: number } | null;
  /** What the headers of the entries seen claim, uninflated. For messages only: never trusted for a cap. */
  declared: number;
  ratioOverflow: { name: string; size: number; compressed: number } | null;
} {
  const out: Record<string, Uint8Array> = {};
  let inflated = 0;
  let overflow = false;
  let entryOverflow: { name: string; size: number } | null = null;
  let ratioOverflow: { name: string; size: number; compressed: number } | null = null;
  let declared = 0;
  let failure: Error | null = null;
  type Source = { name: string; size?: number; originalSize?: number; stop: () => void };
  /** Counts and collects one entry; null when it is not wanted. */
  const collect = (file: Source): ((err: Error | null, chunk: Uint8Array, final: boolean) => void) | null => {
    if (typeof file.originalSize === "number" && file.originalSize > 0 && keep(file.name)) declared += file.originalSize;
    if (overflow || entryOverflow || ratioOverflow || failure || !keep(file.name)) return null;
    const limit = maxEntry(file.name);
    const compressed = ratioBase(file.size, buf.length);
    const chunks: Uint8Array[] = [];
    let size = 0;
    return (err, chunk, final) => {
      if (err) {
        failure = err;
        return;
      }
      if (overflow || entryOverflow || ratioOverflow) return;
      size += chunk.length;
      inflated += chunk.length;
      if (ratio && exceedsRatio(size, compressed, ratio)) {
        ratioOverflow = { name: file.name, size, compressed };
        file.stop();
        return;
      }
      if (inflated > maxTotal || size > limit) {
        if (inflated > maxTotal) overflow = true;
        else entryOverflow = { name: file.name, size };
        file.stop();
        return;
      }
      chunks.push(chunk);
      if (final) {
        if (chunks.length === 1) out[file.name] = chunks[0];
        else {
          const all = new Uint8Array(size);
          let o = 0;
          for (const c of chunks) {
            all.set(c, o);
            o += c.length;
          }
          out[file.name] = all;
        }
      }
    };
  };
  // Fed in slices: inflate emits everything one push decodes as ONE chunk, so a single push of the
  // whole file would inflate the bomb before the count above ever saw it. Deflate expands at most
  // ~1032:1, so a slice this size can overshoot the cap by ~17 MB at worst.
  const SLICE = 16 * 1024;
  const stopped = () => overflow || !!entryOverflow || !!ratioOverflow || !!failure;
  const directory = zipDirectory(buf);
  if (directory) {
    for (const e of directory) {
      const on = collect({ name: e.name, size: e.compressed, originalSize: e.size, stop: () => {} });
      if (!on) continue;
      if (e.method !== 0 && e.method !== 8) throw new Error(`unknown compression type ${e.method}`);
      const data = buf.subarray(e.start, e.start + e.compressed);
      if (e.method === 0 || !data.length) {
        on(null, data.slice(), true);
        continue;
      }
      const inflate = new Inflate((chunk, final) => on(null, chunk, final));
      for (let o = 0; o < data.length && !stopped(); o += SLICE) inflate.push(data.subarray(o, o + SLICE), o + SLICE >= data.length);
    }
  } else {
    const uz = new Unzip((file) => {
      // No size up front: the reader would take the first marker in the data for the end, and an entry cut
      // short, or the next one swallowed, looks fine. Refused even when the entry is not wanted, because
      // the ones after it are found the same way.
      if (file.size === undefined) failure ??= new Error("zip has no usable directory, and an entry's size is only given after its data");
      const on = collect({ name: file.name, size: file.size, originalSize: file.originalSize, stop: () => file.terminate() });
      if (!on) return;
      file.ondata = on;
      file.start();
    });
    uz.register(UnzipInflate);
    for (let o = 0; o < buf.length && !overflow && !entryOverflow && !failure; o += SLICE) {
      uz.push(buf.subarray(o, o + SLICE), o + SLICE >= buf.length);
    }
  }
  if (failure) throw failure;
  return { out, inflated, overflow, entryOverflow, ratioOverflow, declared };
}

export function normalizeHex(h: string): string {
  const s = (h || "").replace("#", "");
  return s.length >= 6 ? "#" + s.slice(0, 6).toUpperCase() : "#FFFFFF";
}

// ---------- paint codec ----------

// The slicer (Orca/Bambu/Prusa, FacetsAnnotation::get_triangle_as_string) emits ONE hex digit per
// 4-bit nibble, LSB-first within the nibble, and PREPENDS each digit — so the string is the nibbles
// in reverse order, read right-to-left. Match that exactly (an earlier byte-pair version corrupted
// any code with an odd number of nibbles). Verified against the C++ in src/libslic3r/Model.cpp.
function hexToBits(h: string): number[] {
  const bits: number[] = [];
  for (let j = h.length - 1; j >= 0; j--) {
    const d = parseInt(h[j], 16);
    for (let b = 0; b < 4; b++) bits.push((d >> b) & 1);
  }
  return bits;
}
function bitsToHex(bits: number[]): string {
  let h = "";
  for (let i = 0; i < bits.length; i += 4) {
    let nib = 0;
    for (let b = 0; b < 4 && i + b < bits.length; b++) nib |= bits[i + b] << b;
    h = nib.toString(16).toUpperCase() + h; // prepend — first nibble ends up rightmost
  }
  return h;
}

// A leaf's state. 0–2 fit in two bits. From 3 up the two bits are 11 and (state − 3) follows in 4-bit
// chunks, where a chunk of 1111 means "15 more, and another chunk follows" (Orca/Bambu
// TriangleSelector::serialize / deserialize, Snapmaker/OrcaSlicer v2.4.1 src/libslic3r/TriangleSelector.cpp:
// `state = next_code + 15 * num + 3`). A single chunk, which is what this file used to write and
// read, holds states 3–17 only. State 18 then came out as 1111, which Orca reads as "continue", so it
// consumed the next triangle's bits; above 18 the value wrapped. A Full Spectrum file with 14+ mixes
// (4 heads + mixes > 17 states) crashed Snapmaker Orca on import (bedready.io feedback, 2026-11-30).

/** Append a leaf state to a bitstream, in the slicer's own encoding. */
function pushState(bits: number[], state: number): void {
  if (state < 3) {
    bits.push(state & 1, (state >> 1) & 1);
    return;
  }
  bits.push(1, 1);
  let n = state - 3;
  while (n >= 15) {
    bits.push(1, 1, 1, 1);
    n -= 15;
  }
  for (let i = 0; i < 4; i++) bits.push((n >> i) & 1);
}

/** Read a leaf state after its two low bits `lo`, with `rd(k)` reading k bits. */
function readState(lo: number, rd: (k: number) => number): number {
  if (lo !== 3) return lo;
  let chunk = rd(4), extra = 0;
  while (chunk === 15) {
    extra += 15;
    chunk = rd(4);
  }
  return chunk + extra + 3;
}

/** Encode a paint_color for a triangle painted uniformly with filament `state` (1-based, ≥1). */
export function encodeSolidPaint(state: number): string {
  const bits = [0, 0]; // ss=0 → not subdivided
  pushState(bits, state);
  while (bits.length % 4 !== 0) bits.push(0);
  return bitsToHex(bits);
}

// ---------- PrusaSlicer volumes ----------
// PrusaSlicer keeps an object's parts in one mesh: Slic3r_PE_model.config gives each a triangle range, a
// kind and maybe an extruder. Only a ModelPart is printed. Up to 0.6.22 every range became a painted
// solid: a hole was filled, and a modifier or a support blocker printed as plastic (Dec 2026 review, A5).

const ORCA_SUBTYPE: Record<string, string> = {
  ModelPart: "normal_part", NegativeVolume: "negative_part", ParameterModifier: "modifier_part",
  SupportBlocker: "support_blocker", SupportEnforcer: "support_enforcer",
};
type PrusaVolume = { first: number; last: number; subtype: string; extruder: number; meta: Record<string, string> };
type PrusaObject = { extruder: number; name: string; meta: Record<string, string>; vols: PrusaVolume[] };

function prusaObjects(entries: Record<string, Uint8Array>): Map<number, PrusaObject> {
  const objects = new Map<number, PrusaObject>();
  const cfg = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("slic3r_pe_model.config"));
  if (!cfg) return objects;
  const metaOf = (xml: string): Record<string, string> =>
    Object.fromEntries([...xml.matchAll(/<metadata\b[^>]*?\bkey="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const num = (v: string | undefined) => (/^\d+$/.test(v ?? "") ? parseInt(v!, 10) : 0);
  for (const om of strFromU8(cfg[1]).matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) {
    const own = metaOf(om[2].split("<volume")[0]);
    const vols = [...om[2].matchAll(/<volume firstid="(\d+)" lastid="(\d+)"[^>]*>([\s\S]*?)<\/volume>/g)].map((vm) => {
      const meta = metaOf(vm[3]);
      const kind = meta.volume_type ?? (meta.modifier === "1" ? "ParameterModifier" : "ModelPart"); // before 2.0: modifier="1"
      return { first: +vm[1], last: +vm[2], subtype: ORCA_SUBTYPE[kind] ?? "normal_part", extruder: num(meta.extruder), meta };
    });
    objects.set(+om[1], { extruder: num(own.extruder) || 1, name: own.name ?? "", meta: own, vols }); // 0 = the default, 1
  }
  return objects;
}

/** Does a PrusaSlicer project hold parts that are not printed (holes, modifiers, support blockers or enforcers)? */
export function hasPrusaPartKinds(entries: Record<string, Uint8Array>): boolean {
  return [...prusaObjects(entries).values()].some((o) => o.vols.some((v) => v.subtype !== "normal_part"));
}

/** Is a setting made on an object, a part or a modifier not carried by `settingsOf`? Only objects that
 *  are split into parts keep any (see applyPrusaVolumePaint). */
export function losesPrusaSettings(entries: Record<string, Uint8Array>, settingsOf: (meta: Record<string, string>) => Record<string, string>): boolean {
  const NOT_A_SETTING = /^(name|extruder|matrix|volume_type|modifier|source_.*)$/;
  const lost = (meta: Record<string, string>, kept: boolean) => Object.entries(meta).some(([k, v]) =>
    !NOT_A_SETTING.test(k) && !(/_extruder$/.test(k) && v === "0") && !(kept && Object.keys(settingsOf({ [k]: v })).length));
  return [...prusaObjects(entries).values()].some((o) => {
    const split = o.vols.some((v) => v.subtype !== "normal_part");
    return lost(o.meta, false) || o.vols.some((v) => /^(normal|modifier)_part$/.test(v.subtype) && lost(v.meta, split));
  });
}

/**
 * Translate PrusaSlicer's volumes for the rest of the pipeline (preview, reduce, convert). Each printed
 * triangle is painted with its part's filament. Parts that are not printed are left out, unless
 * `settingsOf` is given: then an object holding any becomes components, one mesh per part, described
 * in a new model_settings.config as Bambu Studio and Orca write it. `settingsOf` turns a volume's
 * PrusaSlicer settings into Orca's, for modifiers. Without Slic3r_PE_model.config, nothing changes.
 */
export function applyPrusaVolumePaint(
  entries: Record<string, Uint8Array>,
  settingsOf?: (meta: Record<string, string>) => Record<string, string>,
): Record<string, Uint8Array> {
  const objects = prusaObjects(entries);
  if (![...objects.values()].some((o) => o.vols.length)) return entries;
  // A lone entry whose id matches nothing describes the lone mesh, and only then: applied to every object
  // of a file with more, it cut or removed the others (#215 review; a file we saved for a Prusa lists
  // only its flattened objects).
  let meshes = 0;
  for (const [p, d] of Object.entries(entries)) if (p.toLowerCase().endsWith(".model")) meshes += strFromU8(d).split(/<mesh\b/).length - 1;
  const onlyObj = objects.size === 1 && meshes === 1 ? [...objects.values()][0] : null;
  const xmlAttr = (v: string) => v.replace(/&(?!\w+;|#)/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const partLists = new Map<string, string>(); // object id → its <object> in model_settings.config

  const out: Record<string, Uint8Array> = { ...entries };
  for (const [path, data] of Object.entries(entries)) {
    if (!path.toLowerCase().endsWith(".model")) continue;
    let changed = false;
    const source = strFromU8(data);
    let nextId = 1;
    for (const m of source.matchAll(/<object\b[^>]*?\bid="(\d+)"/g)) nextId = Math.max(nextId, +m[1] + 1);
    const xml = source.replace(/<object id="(\d+)"([^>]*)>([\s\S]*?)<\/object>/g, (block, oidStr: string, attrs: string, body: string) => {
      const info = objects.get(parseInt(oidStr, 10)) ?? onlyObj;
      if (!info || !info.vols.length || !/<triangle\b/.test(body)) return block;
      const volOf = (t: number) => info.vols.find((v) => t >= v.first && t <= v.last);
      const special = info.vols.some((v) => v.subtype !== "normal_part") && info.vols.some((v) => v.subtype === "normal_part");
      // A face painted by us would print over a modifier's filament, so there the parts name theirs instead.
      const split = special && !!settingsOf;
      const byPart = split && info.vols.some((v) => v.subtype === "modifier_part" && (v.extruder || /_extruder"/.test(JSON.stringify(v.meta))));
      const groups = new Map<PrusaVolume | undefined, string[]>();
      let t = -1;
      // Linear on purpose: `([^>]*?)\s*\/>` let both halves match whitespace, so a run of spaces with no
      // "/>" backtracked quadratically — a 903-byte file held the main thread 15 s (2026-10-02 review).
      const painted = block.replace(/<triangle\b([^>]*)\/>/g, (tri, rawAttrs: string) => {
        const a = rawAttrs.trimEnd();
        const v = volOf(++t);
        const printed = !v || v.subtype === "normal_part";
        let face = tri;
        if (!printed) face = `<triangle${a.replace(/\s(?:paint_color|slic3rpe:mmu_segmentation)="[^"]*"/g, "")}/>`;
        else if (!byPart && !/paint_color=|mmu_segmentation=/.test(a)) {
          // Paint every face with its exact filament (no reliance on an ambiguous "base" extruder).
          face = `<triangle${a} paint_color="${encodeSolidPaint(v?.extruder || info.extruder)}"/>`;
        }
        if (face !== tri) changed = true;
        if (special) {
          const g = groups.get(v);
          if (g) g.push(face); else groups.set(v, [face]);
        }
        return face;
      });
      if (!special) return painted;

      changed = true;
      const vertices = [...body.matchAll(/<vertex\b[^>]*\/>/g)].map((m) => m[0]);
      // One mesh from some of the triangles, with only the corners they use.
      const mesh = (faces: string[]) => {
        const at = new Map<string, number>();
        const triangles = faces.map((f) => f.replace(/\b(v[123])="(\d+)"/g, (_m, k: string, n: string) => {
          let i = at.get(n);
          if (i === undefined) at.set(n, (i = at.size));
          return `${k}="${i}"`;
        })).join("");
        return `<mesh><vertices>${[...at.keys()].map((n) => vertices[+n] ?? "").join("")}</vertices><triangles>${triangles}</triangles></mesh>`;
      };
      if (!split) {
        const faces = [...groups].filter(([v]) => !v || v.subtype === "normal_part").flatMap(([, f]) => f);
        return `<object id="${oidStr}"${attrs}>${mesh(faces)}</object>`;
      }
      const parts = [...groups].map(([v, faces]) => ({ v, faces, id: nextId++ }));
      const meta = (k: string, v: string | number) => `<metadata key="${k}" value="${xmlAttr(String(v))}"/>`;
      partLists.set(oidStr, `  <object id="${oidStr}">\n    ${meta("name", info.name || `object ${oidStr}`)}\n    ${meta("extruder", info.extruder)}\n${parts.map(({ v, id }) => {
        const kind = v?.subtype ?? "normal_part";
        const lines = [meta("name", v?.meta.name || `part ${id}`), meta("matrix", "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1")];
        // Only a part that names a filament of its own: a modifier without one keeps what it covers.
        if (v?.extruder && (kind === "normal_part" || kind === "modifier_part")) lines.push(meta("extruder", v.extruder));
        if (v && (kind === "normal_part" || kind === "modifier_part")) for (const [k, x] of Object.entries(settingsOf!(v.meta))) lines.push(meta(k, x));
        return `    <part id="${id}" subtype="${kind}">\n      ${lines.join("\n      ")}\n    </part>`;
      }).join("\n")}\n  </object>`);
      return parts.map((p) => `<object id="${p.id}" type="model">${mesh(p.faces)}</object>`).join("") +
        `<object id="${oidStr}"${attrs}><components>${parts.map((p) => `<component objectid="${p.id}"/>`).join("")}</components></object>`;
    });
    if (changed) out[path] = strToU8(xml);
    if (partLists.size && /<build\b/.test(xml)) out["Metadata/model_settings.config"] = strToU8(generateOrcaModelSettings(xml, partLists));
  }
  return out;
}

/** Orca/Bambu projects require a model_settings.config (plate + object assignments). Prusa files have
 *  none, so synthesize a minimal valid one from the .model's build items, or Orca falls back to
 *  geometry-only on load. `known` gives an object's own entry, by id, in place of the minimal one. */
export function generateOrcaModelSettings(mainModelXml: string, known?: Map<string, string>): string {
  const seen = new Map<string, number>();
  const items = [...mainModelXml.matchAll(/<item\b([^>]*?)\/>/g)]
    .map((m) => ({ id: /objectid="(\d+)"/.exec(m[1])?.[1], tr: /transform="([^"]*)"/.exec(m[1])?.[1] ?? "1 0 0 0 1 0 0 0 1 0 0 0" }))
    .filter((it): it is { id: string; tr: string } => !!it.id)
    .map((it) => { // the n-th item of an object is its instance n
      const n = seen.get(it.id) ?? 0;
      seen.set(it.id, n + 1);
      return { ...it, n };
    });
  if (!items.length) return "";
  const objs = [...seen.keys()].map((id) => known?.get(id) ?? `  <object id="${id}">\n    <metadata key="name" value="object ${id}"/>\n    <metadata key="extruder" value="1"/>\n  </object>`).join("\n");
  const insts = items.map((it) => `    <model_instance>\n      <metadata key="object_id" value="${it.id}"/>\n      <metadata key="instance_id" value="${it.n}"/>\n    </model_instance>`).join("\n");
  const asm = items.map((it) => `  <assemble_item object_id="${it.id}" instance_id="${it.n}" transform="${it.tr}" offset="0 0 0"/>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${objs}\n  <plate>\n    <metadata key="plater_id" value="1"/>\n    <metadata key="plater_name" value=""/>\n    <metadata key="locked" value="false"/>\n${insts}\n  </plate>\n  <assemble>\n${asm}\n  </assemble>\n</config>\n`;
}

/** Remap every leaf state in a paint_color code using stateMap, preserving structure. */
export function remapPaintCode(hex: string, stateMap: (s: number) => number): string {
  const bits = hexToBits(hex);
  let p = 0;
  const rd = (k: number) => {
    let n = 0;
    for (let i = 0; i < k; i++) n |= (bits[p++] || 0) << i;
    return n;
  };
  const out: number[] = [];
  (function tri() {
    const ss = rd(2);
    if (ss !== 0) {
      const side = rd(2);
      out.push(ss & 1, (ss >> 1) & 1, side & 1, (side >> 1) & 1);
      for (let c = 0; c < ss + 1; c++) tri();
      return;
    }
    const s = readState(rd(2), rd);
    out.push(0, 0);
    pushState(out, stateMap(s));
  })();
  // Per-triangle bitstreams are whole nibbles by construction (each node emits 4 or 8 bits); pad to a
  // nibble boundary defensively so bitsToHex never drops a partial group.
  while (out.length % 4 !== 0) out.push(0);
  return bitsToHex(out);
}

/** Representative (first-leaf) state of a paint code — used for the preview's per-face color. */
export function dominantState(hex: string): number {
  const bits = hexToBits(hex);
  let p = 0;
  const rd = (k: number) => {
    let n = 0;
    for (let i = 0; i < k; i++) n |= (bits[p++] || 0) << i;
    return n;
  };
  let st = 0;
  (function tri() {
    const ss = rd(2);
    if (ss) {
      rd(2);
      for (let c = 0; c < ss + 1; c++) tri();
    } else {
      const s = readState(rd(2), rd);
      if (st === 0) st = s;
    }
  })();
  return st;
}

// ---------- mesh extraction (for the colored preview) ----------

export type MeshData = {
  positions: Float32Array; // non-indexed: 9 floats (3 verts) per face (empty if skipped) — MILLIMETRES
  /** Millimetres per unit of the SOURCE file (`<model unit>`; 1 for the usual millimetre document).
   *  `positions` are already scaled by this. Anything computing a value in mm and writing it BACK
   *  into the original file — a bed-centering offset, say — has to divide by it first. */
  mmPerUnit: number;
  faceState: Uint8Array; // filament state per face (0 = base) (empty if skipped)
  palette: string[]; // filament colors, normalized
  usage: number[]; // surface area (mm²) per palette index (state-1); unpainted faces count for their part's extruder
  statesPresent: number[]; // distinct non-zero states actually used
  baseState: number;
  triangleCount: number; // total triangles in the model (set even when skipped)
  skipped: boolean; // true = too big even to sample; positions/faceState are empty
  sampled: boolean; // true = preview shows a representative subset (full model still converts)
  // One entry per placed part (build item). positions/faceState are zero-copy views into the
  // aggregate arrays above, so the UI can show one part at a time. Single-part files → one entry.
  parts: { name: string; objectId: number; positions: Float32Array; faceState: Uint8Array; triangleCount: number }[];
  // Plate grouping from model_settings (<plate> → object ids). Each entry indexes into `parts`.
  // Empty / single entry when the file isn't organised into multiple plates.
  plates: { name: string; partIndices: number[] }[];
};

/** Real bytes one preview may inflate. The same ceiling safeUnzip puts on a conversion. */
export const MAX_PREVIEW_INFLATED = 800 * 1024 * 1024;
/** The zip-bomb ratio guard every 3MF read uses (see boundedUnzip's `ratio`). */
export const ZIP_BOMB_RATIO = { max: 100, minBytes: 50 * 1024 * 1024 };
/** Triangles we actually render. Bigger models are SAMPLED down to this (every Nth triangle) so the
 *  preview shows the shape + colours without the full memory/parse cost — the full model still converts. */
export const PREVIEW_BUDGET = 2_000_000;
/** Component-graph nodes one preview may visit, across every pass and instance. See `walk`. */
export const MAX_WALK_VISITS = 2_000_000;
/** Above this, even decoding/parsing is impractical (huge XML string) — skip the preview entirely. */
export const HARD_CAP = 30_000_000;
export const DEFAULT_MAX_FACES = PREVIEW_BUDGET; // back-compat alias

const TRI_RE = /<triangle[ />]/g; // matches <triangle .../> but not the <triangles> container

// 3MF transforms are 12 numbers (a 4×3 affine, row-vector convention): a point [x y z 1] maps as
// x' = a·x + d·y + g·z + tx, etc. We carry them as 4×4 row-major matrices so nested
// build-item ∘ component transforms compose with a plain matrix multiply.
const IDENTITY4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function transform12to16(t: number[]): number[] {
  if (t.length < 12) return IDENTITY4.slice();
  // prettier-ignore
  return [t[0], t[1], t[2], 0, t[3], t[4], t[5], 0, t[6], t[7], t[8], 0, t[9], t[10], t[11], 1];
}
function matMul(A: number[], B: number[]): number[] {
  const R = new Array(16);
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += A[r * 4 + k] * B[k * 4 + c];
      R[r * 4 + c] = s;
    }
  return R;
}
const attr = (s: string, name: string) => s.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`))?.[1];

// 3MF's <model> carries a `unit`, and it is not always millimetres — the core spec allows micron,
// centimeter, inch, foot and meter, and CAD exporters use them. Nothing here read it, so every
// vertex was treated as millimetres and every number derived from geometry inherited the error:
// a 12×12×6 INCH box (305×305×152 mm, far past the U1's bed) measured "12×12×6" and was told it
// fit, while a 200 mm part written in microns measured 200000 and was told it was too big.
// Band z-values are worse still — buildBandSwapPlan compares them against the slicer's
// layer_height, which is millimetres, so a mismatched unit makes the pause layers meaningless.
//
// Normalising here fixes all of it at once: every consumer of MeshData is downstream of this.
// The spec's default when the attribute is absent is millimetre.
const UNIT_MM: Record<string, number> = {
  micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000,
};
/** Millimetres per unit of the document's declared `unit`. Unknown or absent → 1 (millimetre). */
export function unitScale(unit: string | undefined): number {
  return UNIT_MM[(unit ?? "").trim().toLowerCase()] ?? 1;
}
const stripSlash = (p: string) => p.replace(/^\//, "");

type GeomObject = { mesh?: string; triCount?: number; comps?: { path: string; objectid: number; transform: number[] }[] };

/** Parse geometry + per-face paint color from raw .3mf bytes. Synchronous + Worker-safe (no three).
 *  Walks the real 3MF object graph — build items → objects → (cross-file) components — composing
 *  each transform so multi-part assemblies and repeated instances land in their true positions.
 *  Counts triangles first; samples down to `maxFaces` for big models, skips above `hardCap`. */
/** PrusaSlicer "Full Spectrum" (ColorMix): read Prusa_Slicer_full_spectrum.json into a colour-by-state
 *  palette. Physical + virtual extruders each carry a target `color`; `id` (1-based) is the paint state.
 *  Returns palette[id-1] = colour, or null when the file isn't a full-spectrum project. */
export function paletteFromFullSpectrum(entries: Record<string, Uint8Array>): string[] | null {
  const ent = Object.entries(entries).find(([p]) => /full_spectrum\.json$/i.test(p));
  if (!ent) return null;
  try {
    const o = JSON.parse(strFromU8(ent[1])) as {
      physical_extruders?: { color?: string; id?: number }[];
      virtual_extruders?: { color?: string; id?: number }[];
    };
    const all = [...(o.physical_extruders ?? []), ...(o.virtual_extruders ?? [])].filter((e) => e.id && e.color);
    if (!all.length) return null;
    const maxId = Math.max(...all.map((e) => e.id!));
    const pal = new Array<string>(maxId).fill("#FFFFFF");
    for (const e of all) pal[e.id! - 1] = normalizeHex(e.color!);
    return pal;
  } catch {
    return null;
  }
}

/** The exact mix recipe for each virtual (mixed) colour in a Full Spectrum file: state id → its component
 *  base extruders (1-based) + ratios. Lets the converter reproduce the author's colours precisely instead
 *  of re-deriving an approximate mix. */
export function recipesFromFullSpectrum(entries: Record<string, Uint8Array>): Map<number, { extruder: number; ratio: number }[]> | null {
  const ent = Object.entries(entries).find(([p]) => /full_spectrum\.json$/i.test(p));
  if (!ent) return null;
  try {
    const o = JSON.parse(strFromU8(ent[1])) as { virtual_extruders?: { id?: number; components?: { extruder?: number; ratio?: number }[] }[] };
    const m = new Map<number, { extruder: number; ratio: number }[]>();
    for (const v of o.virtual_extruders ?? []) {
      if (!v.id || !Array.isArray(v.components)) continue;
      const comps = v.components.filter((c) => c.extruder && c.ratio != null).map((c) => ({ extruder: c.extruder!, ratio: c.ratio! }));
      if (comps.length) m.set(v.id, comps);
    }
    return m.size ? m : null;
  } catch {
    return null;
  }
}

export function extractMeshFromBuffer(buf: Uint8Array, maxFaces = PREVIEW_BUDGET, hardCap = HARD_CAP): MeshData {
  const unzipped = boundedUnzip(buf, MAX_PREVIEW_INFLATED, () => Infinity, () => true, ZIP_BOMB_RATIO);
  if (unzipped.overflow || unzipped.ratioOverflow || !readableEntries(unzipped.out)) {
    // Too big to inflate, or refused by the converter as broken, is nothing to preview: the same "skipped" answer as past hardCap.
    return { positions: new Float32Array(0), mmPerUnit: 1, faceState: new Uint8Array(0), palette: [], usage: [], statesPresent: [], baseState: 1, triangleCount: 0, skipped: true, sampled: false, parts: [], plates: [] };
  }
  const entries = applyPrusaVolumePaint(unzipped.out); // translate Prusa multi-volume → paint

  let palette: string[] = [];
  let prusaPalette: string[] = []; // fallback from Slic3r_PE.config (Prusa has no project_settings)
  let baseState = 1; // global fallback base extruder
  // model_settings carries the base (unpainted-face) colour + name per object, keyed by total face
  // count (object ids there don't reliably match the geometry ids across slicer versions).
  const faceCountToExtr = new Map<number, number>();
  const faceCountToName = new Map<number, string>();
  // Bambu/Orca "object" colouring assigns a filament per <part id="N"> in model_settings.config, and
  // that part id equals the geometry component's objectid — the robust key (face counts collide: one
  // object can hold several parts with identical face counts but different extruders). Leaf id → extruder.
  const idToExtr = new Map<number, number>();
  const plateDefs: { name: string; objectIds: number[] }[] = []; // model_settings <plate> → object ids
  // Each .model file gets its own object-id namespace (the production-extension p:path scheme).
  const files = new Map<string, Map<number, GeomObject>>();
  let buildPath = ""; // the .model that holds <build> (usually 3D/3dmodel.model)
  let mmPerUnit = 1; // set from that file's <model unit="…">; everything below emits millimetres
  const buildItems: { objectid: number; transform: number[] }[] = [];

  for (const [path, data] of Object.entries(entries)) {
    const lower = path.toLowerCase();
    const base = lower.split("/").pop() ?? "";
    if (base === "project_settings.config") {
      try {
        palette = (JSON.parse(strFromU8(data)).filament_colour ?? []).map(normalizeHex);
      } catch {
        /* ignore */
      }
    } else if (base === "slic3r_pe.config") {
      // PrusaSlicer files have no project_settings.config. Pull the palette from the INI config —
      // prefer extruder_colour when filament_colour is a single default (MMU paint references extruders).
      const text = strFromU8(data);
      const grab = (key: string): string[] => {
        const m = text.match(new RegExp(`^;?\\s*${key}\\s*=\\s*(.+)$`, "m"));
        return m ? m[1].trim().split(/[;,]/).map((s) => normalizeHex(s.trim())).filter(Boolean) : [];
      };
      const fc = grab("filament_colour");
      const ec = grab("extruder_colour");
      const distinct = (a: string[]) => new Set(a).size;
      prusaPalette = distinct(fc) >= 2 ? fc : distinct(ec) >= 2 ? ec : fc.length ? fc : ec;
    } else if (base === "slic3r_pe_model.config") {
      // PrusaSlicer: an unpainted face prints in its object's extruder (0 = default = 1), as the
      // converter's tallyPaintUsage counts it. Without this every unpainted face fell to extruder 1.
      const xml = strFromU8(data);
      for (const om of xml.matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) {
        const head = om[2].split("<volume")[0];
        const ex = parseInt(head.match(/key="extruder" value="(\d+)"/)?.[1] ?? "0", 10);
        if (!idToExtr.has(parseInt(om[1], 10))) idToExtr.set(parseInt(om[1], 10), ex > 0 ? ex : 1);
      }
    } else if (base === "model_settings.config") {
      const xml = strFromU8(data);
      const first = xml.match(/key="extruder" value="(\d+)"/);
      if (first) baseState = parseInt(first[1], 10);
      for (const om of xml.matchAll(/<object\b[^>]*>([\s\S]*?)<\/object>/g)) {
        const body = om[1];
        const ex = parseInt(body.match(/key="extruder" value="(\d+)"/)?.[1] ?? "0", 10);
        const fc = parseInt(body.match(/face_count="(\d+)"/)?.[1] ?? "0", 10); // object total (first match)
        const nm = body.match(/key="name" value="([^"]*)"/)?.[1];
        if (fc > 0) {
          if (ex > 0) faceCountToExtr.set(fc, ex);
          if (nm) faceCountToName.set(fc, nm);
        }
        // Per-part filament: <part id="N"> carries its own extruder and its id matches the geometry
        // component's objectid. A part without one inherits the object's extruder (else the base).
        for (const pm of body.matchAll(/<part\b([^>]*)>([\s\S]*?)<\/part>/g)) {
          const pid = parseInt(attr(pm[1], "id") ?? "-1", 10);
          if (pid < 0) continue;
          const pe = parseInt(pm[2].match(/key="extruder" value="(\d+)"/)?.[1] ?? "0", 10);
          idToExtr.set(pid, pe > 0 ? pe : ex > 0 ? ex : baseState);
        }
      }
      for (const pm of xml.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
        const body = pm[1];
        const name = body.match(/key="plater_name" value="([^"]*)"/)?.[1] ?? "";
        const objectIds = [...body.matchAll(/key="object_id" value="(\d+)"/g)].map((m) => parseInt(m[1], 10));
        if (objectIds.length) plateDefs.push({ name, objectIds });
      }
    } else if (lower.endsWith(".model")) {
      const xml = strFromU8(data);
      const objs = new Map<number, GeomObject>();
      for (const om of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
        const id = parseInt(attr(om[1], "id") ?? "-1", 10);
        if (id < 0) continue;
        const body = om[2];
        const meshM = body.match(/<mesh>([\s\S]*?)<\/mesh>/);
        if (meshM) {
          objs.set(id, { mesh: meshM[1] });
        } else {
          const comps: GeomObject["comps"] = [];
          for (const cm of body.matchAll(/<component\b([^>]*?)\/?>/g)) {
            const oid = parseInt(attr(cm[1], "objectid") ?? "-1", 10);
            if (oid < 0) continue;
            const cp = attr(cm[1], "path");
            const tStr = attr(cm[1], "transform");
            comps.push({
              path: cp ? stripSlash(cp) : stripSlash(path),
              objectid: oid,
              transform: transform12to16(tStr ? tStr.trim().split(/\s+/).map(Number) : []),
            });
          }
          objs.set(id, { comps });
        }
      }
      files.set(stripSlash(path), objs);
      if (/<build[\s>]/.test(xml)) {
        buildPath = stripSlash(path);
        // The document's unit lives on the <model> element of the file that carries <build>. Component
        // files are part of the same document and share it, so this is read once, not per file.
        mmPerUnit = unitScale(attr(xml.match(/<model\b[^>]*>/)?.[0] ?? "", "unit"));
        for (const im of xml.matchAll(/<item\b([^>]*?)\/?>/g)) {
          const oid = parseInt(attr(im[1], "objectid") ?? "-1", 10);
          if (oid < 0) continue;
          const tStr = attr(im[1], "transform");
          buildItems.push({ objectid: oid, transform: transform12to16(tStr ? tStr.trim().split(/\s+/).map(Number) : []) });
        }
      }
    }
  }

  const triCountOf = (node: GeomObject): number => {
    if (node.triCount == null) node.triCount = node.mesh ? (node.mesh.match(TRI_RE) || []).length : 0;
    return node.triCount;
  };
  // Walk the object graph from one root, applying composed transforms; calls onLeaf for each mesh.
  //
  // The depth guard stops cycles but not fan-out: objects that each reference the next one twice
  // double the work per level, so 22 levels in a 513-byte file took 41 s and 40 never finished
  // (2026-10-02 review). A budget on TOTAL visits bounds it; real projects visit thousands of nodes.
  let visits = 0;
  const walk = (path: string, oid: number, M: number[], depth: number, onLeaf: (node: GeomObject, M: number[], oid: number) => void) => {
    if (depth > 64) return; // cycle / runaway guard
    if (++visits > MAX_WALK_VISITS) throw new Error("model graph too large to preview");
    const node = files.get(path)?.get(oid);
    if (!node) return;
    if (node.mesh != null) { onLeaf(node, M, oid); return; }
    for (const c of node.comps ?? []) walk(c.path, c.objectid, matMul(c.transform, M), depth + 1, onLeaf);
  };

  if (palette.length === 0 && prusaPalette.length) palette = prusaPalette; // PrusaSlicer file
  // PrusaSlicer "Full Spectrum" (ColorMix): the real palette is 4 physical bases + N virtual (mixed)
  // colours, listed in Prusa_Slicer_full_spectrum.json. filament_colour only carries the 4 bases, so the
  // mixed states (5+) would render wrong — use the full-spectrum palette so all colours reflect.
  const fsPal = paletteFromFullSpectrum(entries);
  if (fsPal && fsPal.length > palette.length) palette = fsPal;

  // Roots: the build items. Fall back to every mesh object at identity if the build graph is empty.
  let roots = buildItems.map((it) => ({ path: buildPath, objectid: it.objectid, transform: it.transform }));
  if (roots.length === 0) {
    roots = [];
    for (const [path, objs] of files) for (const [id, node] of objs) if (node.mesh != null) roots.push({ path, objectid: id, transform: IDENTITY4.slice() });
  }

  // Pass 1: total triangle count (across instances) + per-root base extruder + name (by face count).
  let triangleCount = 0;
  const rootBase: number[] = [];
  const rootName: string[] = [];
  for (const r of roots) {
    let n = 0;
    walk(r.path, r.objectid, r.transform, 0, (node) => { n += triCountOf(node); });
    triangleCount += n;
    rootBase.push(faceCountToExtr.get(n) ?? baseState);
    rootName.push(faceCountToName.get(n) ?? "");
  }

  const empty = (skipped: boolean): MeshData => ({
    positions: new Float32Array(0),
    mmPerUnit,
    faceState: new Uint8Array(0),
    palette,
    usage: palette.map(() => 0),
    statesPresent: [],
    baseState,
    triangleCount,
    skipped,
    sampled: false,
    parts: [],
    plates: [],
  });
  if (triangleCount === 0) return empty(false);
  if (triangleCount > hardCap) return empty(true);

  // Sample down to the render budget for big models: keep every `stride`-th triangle. Thins only the
  // PREVIEW (shape + colour distribution stay representative); the full model still converts.
  const stride = triangleCount > maxFaces ? Math.ceil(triangleCount / maxFaces) : 1;
  const cap = stride === 1 ? triangleCount : Math.ceil(triangleCount / stride);
  const positions = new Float32Array(cap * 9);
  const faceState = new Uint8Array(cap);
  let vc = 0; // float cursor into positions
  let fc = 0; // face cursor
  let gtri = 0; // global triangle index across all leaves/instances (for stride sampling)

  // Pass 2: emit each mesh leaf, transformed to world space by its composed matrix.
  const emit = (seg: string, M: number[], baseExtr: number) => {
    const nv = (seg.match(/<vertex\b/g) || []).length;
    const vx = new Float32Array(nv * 3);
    let i = 0;
    for (const m of seg.matchAll(/<vertex[^>]*\/>/g)) {
      const tag = m[0];
      const x = +(tag.match(/x="([^"]+)"/)?.[1] ?? 0);
      const y = +(tag.match(/y="([^"]+)"/)?.[1] ?? 0);
      const z = +(tag.match(/z="([^"]+)"/)?.[1] ?? 0);
      // × mmPerUnit last: the scale is uniform, so scaling world space is the same as folding it
      // into M, and it correctly scales the translation terms (an offset is in the same unit).
      vx[i++] = (x * M[0] + y * M[4] + z * M[8] + M[12]) * mmPerUnit;
      vx[i++] = (x * M[1] + y * M[5] + z * M[9] + M[13]) * mmPerUnit;
      vx[i++] = (x * M[2] + y * M[6] + z * M[10] + M[14]) * mmPerUnit;
    }
    // Iterate lazily (don't materialize all matches — would OOM on huge meshes) and stride-sample.
    for (const m of seg.matchAll(/<triangle ([^>]*?)\/>/g)) {
      if (gtri++ % stride !== 0) continue; // sampled out
      const a = m[1];
      const v1 = +(a.match(/v1="(\d+)"/)?.[1] ?? 0);
      const v2 = +(a.match(/v2="(\d+)"/)?.[1] ?? 0);
      const v3 = +(a.match(/v3="(\d+)"/)?.[1] ?? 0);
      // Bambu/Orca use paint_color; PrusaSlicer uses (slic3rpe:)mmu_segmentation — same codec.
      const pc = a.match(/(?:paint_color|mmu_segmentation)="([0-9A-Fa-f]+)"/);
      faceState[fc++] = pc ? dominantState(pc[1]) : baseExtr;
      positions[vc++] = vx[v1 * 3]; positions[vc++] = vx[v1 * 3 + 1]; positions[vc++] = vx[v1 * 3 + 2];
      positions[vc++] = vx[v2 * 3]; positions[vc++] = vx[v2 * 3 + 1]; positions[vc++] = vx[v2 * 3 + 2];
      positions[vc++] = vx[v3 * 3]; positions[vc++] = vx[v3 * 3 + 1]; positions[vc++] = vx[v3 * 3 + 2];
    }
  };

  // Emit per root, recording each part's contiguous face range so the UI can show one at a time.
  const partRanges: { name: string; objectId: number; start: number }[] = [];
  roots.forEach((r, ri) => {
    partRanges.push({ name: rootName[ri], objectId: r.objectid, start: fc });
    walk(r.path, r.objectid, r.transform, 0, (node, M, leafOid) => emit(node.mesh as string, M, idToExtr.get(leafOid) ?? rootBase[ri]));
  });
  const parts = partRanges
    .map((pr, i) => {
      const end = i + 1 < partRanges.length ? partRanges[i + 1].start : fc;
      return {
        name: pr.name,
        objectId: pr.objectId,
        positions: positions.subarray(pr.start * 9, end * 9),
        faceState: faceState.subarray(pr.start, end),
        triangleCount: end - pr.start,
      };
    })
    .filter((p) => p.triangleCount > 0); // drop parts sampled entirely out on huge models

  // Group parts into plates (by object id from model_settings). Skip when there's only one plate.
  const plates = plateDefs
    .map((pd) => ({
      name: pd.name,
      partIndices: parts.map((p, i) => (pd.objectIds.includes(p.objectId) ? i : -1)).filter((i) => i >= 0),
    }))
    .filter((pl) => pl.partIndices.length > 0);

  // Usage = the surface AREA (mm², world space) each colour covers, matching the converter's
  // tallyPaintUsage. Counting faces let a big flat area (a few large triangles) look like the least used
  // colour, so colour reduction merged it away. On a sampled preview the areas are of the sampled faces,
  // which keeps the shares representative.
  const usage: number[] = palette.map(() => 0);
  const present = new Set<number>();
  for (let f = 0; f < fc; f++) {
    const s = faceState[f];
    if (s < 1) continue;
    const o = f * 9;
    const ux = positions[o + 3] - positions[o], uy = positions[o + 4] - positions[o + 1], uz = positions[o + 5] - positions[o + 2];
    const wx = positions[o + 6] - positions[o], wy = positions[o + 7] - positions[o + 1], wz = positions[o + 8] - positions[o + 2];
    const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
    usage[s - 1] = (usage[s - 1] ?? 0) + Math.sqrt(cx * cx + cy * cy + cz * cz) / 2;
    present.add(s);
  }

  return {
    positions: vc === positions.length ? positions : positions.subarray(0, vc),
    mmPerUnit,
    faceState: fc === faceState.length ? faceState : faceState.subarray(0, fc),
    palette,
    usage,
    statesPresent: [...present].sort((a, b) => a - b),
    baseState,
    triangleCount,
    skipped: false,
    sampled: stride > 1,
    parts,
    plates,
  };
}

/** Parse a .3mf File for the colored preview (back-compat; runs on the calling thread). */
export async function extractMesh(file: File, maxFaces?: number): Promise<MeshData> {
  return extractMeshFromBuffer(new Uint8Array(await file.arrayBuffer()), maxFaces);
}

export type OverhangReport = {
  overhangArea: number; // surface area (mm²) of unsupported steep downward faces
  totalArea: number; // total surface area sampled
  ratio: number; // overhangArea / totalArea (0..1)
  needsSupport: boolean; // ratio over the advisory cutoff → recommend supports
};

/**
 * Heuristic "does this model need supports?" check from the (possibly sampled) preview triangles —
 * for an advisory, not a slicer-accurate support generator. A face is a steep overhang when its
 * outward normal points downward more than `thresholdDeg` from vertical (normal.z < -sin(threshold)).
 * The default is 50°, not a slicer's conservative support-generation angle: FDM prints overhangs up to
 * ~45–50° cleanly (the "45° rule"), and consecutive layers self-support gentle slopes and curved
 * undersides — so a lower threshold cries wolf. Only genuinely steep, near-horizontal faces are counted.
 * Faces resting on the build plate (near min Z) are excluded — they sit on the bed, not in mid-air.
 * Area-weighted so a few big ceilings register while a sprinkle of tiny facets doesn't. 3MF winding is
 * CCW→outward, so the normal sign is meaningful. `needsSupport` trips only at ≥5% of surface area being
 * unsupported steep overhang, so a small overhang patch doesn't raise an alarm.
 */
export function overhangReport(positions: Float32Array, thresholdDeg = 50, cutoff = 0.05): OverhangReport {
  const nFaces = Math.floor(positions.length / 9);
  if (nFaces === 0) return { overhangArea: 0, totalArea: 0, ratio: 0, needsSupport: false };
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    const z = positions[i];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const bedEps = Math.max(0.4, (maxZ - minZ) * 0.01); // first-layer-ish band that's "on the bed"
  const sinT = Math.sin((thresholdDeg * Math.PI) / 180);
  let overhangArea = 0, totalArea = 0;
  for (let f = 0; f < nFaces; f++) {
    const o = f * 9;
    const ax = positions[o], ay = positions[o + 1], az = positions[o + 2];
    const bx = positions[o + 3], by = positions[o + 4], bz = positions[o + 5];
    const cx = positions[o + 6], cy = positions[o + 7], cz = positions[o + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len === 0) continue;
    totalArea += len / 2;
    if (nz / len >= -sinT) continue; // not a steep downward-facing overhang
    if (Math.max(az, bz, cz) <= minZ + bedEps) continue; // rests on the bed, not airborne
    overhangArea += len / 2;
  }
  const ratio = totalArea > 0 ? overhangArea / totalArea : 0;
  return { overhangArea, totalArea, ratio, needsSupport: ratio >= cutoff };
}
