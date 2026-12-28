// Conversion core — intentionally free of `three` so it bundles small for the browser extension.
// The three-dependent helpers (modelSizeMM, threeMFToSTL) live in ./convert-mesh.
import { dropHeightCode, hasStops, heightCodeAt, withoutHeightCode } from "./height-code";
import { freeTowerPlace, towerFits, towerRoom } from "./tower-place";
import { hasTower, plateStart, standsOnGrid, towerOfPlate } from "./plate-seat";
import { heightsForKept, ownLayerHeights, profileFirstLayer, profileTops, keptPlaces, layerHeightsByPlace, PLATE_HEIGHT_FILE } from "./plate-heights";
import { readableEntries } from "./text-guard";
import { zipSync, strToU8, strFromU8 } from "fflate";
import { U1, MACHINES, canTarget, configFamily, firstLayerFor, fitLayerHeight, layersOf, type Machine, type Flavour } from "./targets";
import { applyU1FilamentPreset, u1FilamentPreset, U1_FILAMENT_PRESETS } from "./u1-filament-presets";
import { bambuPresetName, emptyMissingNames, nameBambuFilaments, nameBambuProcess, setBambuLimits } from "./bambu-presets";
import { applyHighFlow, type HighFlowSlot } from "./u1-high-flow";

// A .3mf is an untrusted zip. Guard against decompression bombs / oversized input BEFORE inflating it
// into memory: cap the compressed input, and (via the filter, which sees each entry's uncompressed size
// from the zip header before decompressing) cap the total inflated size — skip + bail past the cap so a
// tiny hostile file can't OOM the tab or the extension's service worker. Reachable automatically through
// the extension's download interceptor, so this is a real safety boundary, not just a nicety.
const MAX_ZIP_COMPRESSED = 200 * 1024 * 1024; // 200 MB on disk
const MAX_ZIP_INFLATED = 800 * 1024 * 1024; // 800 MB decompressed (sum of entries)
/**
 * Why a .3mf was rejected, in a form the UI can translate and act on.
 *
 * These limits are real and stay — a browser tab cannot inflate a gigabyte, and the cap is also the
 * zip-bomb defence. But the reason used to be thrown as a bare English sentence that the convert page
 * discarded, so a legitimate 228 MB multi-plate model just produced "Couldn't read that 3MF." The
 * numbers travel with the error now so the page can say what actually happened and what to do.
 */
export type ThreeMFErrorCode = "too_large" | "expands_too_large" | "not_3mf" | "looks_like_zip_bomb" | "unclear_filaments" | "lost_parts" | "no_target" | "unclear_heights" | "already_sliced";

export class ThreeMFError extends Error {
  constructor(
    readonly code: ThreeMFErrorCode,
    /** Megabytes, rounded — what the file is, and what the limit is. */
    readonly sizeMB: number,
    readonly capMB: number,
  ) {
    super(code === "not_3mf" ? "not_3mf: no 3D model in this file" : code === "unclear_filaments" ? "unclear_filaments: cannot tell which temperature belongs to which filament" : code === "lost_parts" ? "lost_parts: the converted file would hold fewer objects than the original" : code === "no_target" ? "no_target: cannot convert for this printer yet" : code === "unclear_heights" ? "unclear_heights: cannot tell which layer heights belong to which object" : `${code}: ${sizeMB}MB exceeds ${capMB}MB`);
    this.name = "ThreeMFError";
  }
}

const MB = 1024 * 1024;

/** Entries we decode to a JS string (the rest — thumbnails — stay binary). */
const TEXT_ENTRY = /\.(model|config|xml|rels)$/i;
/** V8's hard maximum string length (2^29 - 24 chars). Decoding past this throws a RangeError. */
export const MAX_TEXT_ENTRY = 0x1fffffe8;

/** Would decoding this entry to a string blow V8's limit? Pure, so it's testable without a 512 MB fixture. */
export function textEntryTooLarge(path: string, byteLength: number): boolean {
  return TEXT_ENTRY.test(path) && byteLength > MAX_TEXT_ENTRY;
}

/** What the browsers throw when a text would be longer than a string can be: Chrome and Edge, Firefox, Safari. */
const TEXT_TOO_LONG = /invalid string length|allocation size overflow|^out of memory/i;

/** Runs a step that writes more text than it read. A result too long for a string is refused by name, as too large.
 *  `sizeOf` is the step's own estimate in characters; it can fall short, so the error's own text counts as well. */
export function sayTooLarge<T>(work: () => T, sizeOf: () => number = () => 0): T {
  try {
    return work();
  } catch (e) {
    const size = sizeOf();
    if (!(e instanceof Error) || e instanceof ThreeMFError) throw e;
    if (!TEXT_TOO_LONG.test(e.message) && !(e instanceof RangeError && size > MAX_TEXT_ENTRY)) throw e;
    const cap = Math.round(MAX_TEXT_ENTRY / MB);
    throw new ThreeMFError("expands_too_large", Math.max(cap + 1, Math.round(size / MB)), cap);
  }
}

export function safeUnzip(buf: Uint8Array): Record<string, Uint8Array> {
  if (buf.length > MAX_ZIP_COMPRESSED) {
    throw new ThreeMFError("too_large", Math.round(buf.length / MB), Math.round(MAX_ZIP_COMPRESSED / MB));
  }
  // ── COUNT WHAT IS INFLATED, NOT WHAT THE HEADER CLAIMS ──────────────────────────────────────────
  //
  // This used to add up each entry's `originalSize` from the zip header and let unzipSync inflate into
  // a buffer of that size. The header is written by whoever made the file, and fflate does not stop
  // at the end of a fixed output buffer: it decodes the whole stream and drops the overflow. So an
  // entry declaring 16 bytes over 1 MB of compressed zeros (1 GB real) passed the cap and burned 35 s
  // of CPU on the main thread; at the 200 MB compressed cap, hours (2026-10-02 security review).
  // makerrun runs this same function on its server.
  //
  // Streamed instead, counting the bytes actually produced. The moment the total passes the cap (or
  // one entry passes the V8 string ceiling below) inflation of that entry is terminated, so the work
  // is bounded by MAX_ZIP_INFLATED of real output whatever the headers say. Checked byte-identical to
  // unzipSync across 553 real .3mf files before it shipped.
  return boundedUnzipOrThrow(buf);
}

// ── A ZIP IS NOT A 3MF, AND NOT EVERYTHING NAMED .3mf IS A ZIP ─────────────────────────────────
//
// boundedUnzip streams with fflate's Unzip, which emits nothing for bytes that are not a zip: no
// entry, no error. So a text file renamed .3mf came back as {}, nothing downstream objected, and the
// converter wrote out an archive holding only the project_settings.config it had generated while the
// page said Done (2026-11-07 review). A zip with no model in it fared the same.
//
// The check lives in the 3MF readers, not in boundedUnzip: that is a generic bounded unzip, and other
// code borrows it for archives that are not 3MFs at all.

/** The model part every producer we read writes. */
const ROOT_MODEL = "3d/3dmodel.model";

/** Does this archive hold a 3MF model? 3D/3dmodel.model, or the start part _rels/.rels names. */
function hasModelPart(entries: Record<string, Uint8Array>): boolean {
  const names = new Set(Object.keys(entries).map((p) => p.toLowerCase()));
  if (names.has(ROOT_MODEL)) return true;
  const rels = Object.keys(entries).find((p) => p.toLowerCase() === "_rels/.rels");
  if (!rels) return false;
  for (const m of strFromU8(entries[rels]).matchAll(/Target="\/?([^"]+\.model)"/gi)) {
    if (names.has(m[1].toLowerCase())) return true;
  }
  return false;
}

/** safeUnzip for a file that must be a 3MF: ThreeMFError("not_3mf") when it is not a zip or holds no model. */
export function readThreeMF(buf: Uint8Array): Record<string, Uint8Array> {
  const entries = safeUnzip(buf);
  if (!hasModelPart(entries)) throw new ThreeMFError("not_3mf", Math.round(buf.length / MB), 0);
  return entries;
}

/**
 * The inflation half of safeUnzip, without the compressed-size cap: for plates.ts, which reads the
 * layout of an archive safeUnzip has already refused for its size. `keep` picks the entries to
 * inflate; the inflated-size caps hold for those whatever the zip headers claim.
 */
export function boundedUnzipOrThrow(buf: Uint8Array, keep?: (name: string) => boolean): Record<string, Uint8Array> {
  // Every entry is capped at MAX_TEXT_ENTRY (512 MB), not only the text ones a string must hold: a binary
  // entry had no cap but the 800 MB total (the largest real one measured is 118 MB). The ratio guard
  // refuses a bomb at 50 MB of work instead of 800 (2026-12 review; real entries are at most 12.1×).
  const { out, inflated, overflow, entryOverflow, ratioOverflow, declared } = boundedUnzip(buf, MAX_ZIP_INFLATED, () => MAX_TEXT_ENTRY, keep, ZIP_BOMB_RATIO);
  if (ratioOverflow) {
    throw new ThreeMFError("looks_like_zip_bomb", Math.round(ratioOverflow.size / MB), Math.round(ratioOverflow.compressed / MB));
  }
  if (overflow) {
    // Inflation stops just past the cap, so `inflated` reads as the cap itself ("800 MB, over the 800 MB
    // limit"). The page names the file's real size: the headers' total when it is larger. Message only.
    throw new ThreeMFError("expands_too_large", Math.round(Math.max(inflated, declared) / MB), Math.round(MAX_ZIP_INFLATED / MB));
  }
  if (entryOverflow) {
    throw new ThreeMFError("expands_too_large", Math.round(entryOverflow.size / MB), Math.round(MAX_TEXT_ENTRY / MB));
  }

  // A SINGLE entry can also be too big even when the total is under the cap. Every .model/.config is
  // decoded to a JS string, and V8 refuses beyond 2^29-24 chars (~512 MB) with
  // "Cannot create a string longer than 0x1fffffe8 characters" — a raw RangeError that reached the UI
  // as "Couldn't read that 3MF."
  //
  // Found by running 484 real .3mf files from a user's Downloads through this path: a 89 MB Luffy
  // model holds one 707 MB object_1.model, so it clears the 800 MB total cap and then dies on the
  // decode. Catch it here, where the size is known, rather than letting a V8 internal surface.
  for (const [path, data] of Object.entries(out)) {
    if (textEntryTooLarge(path, data.byteLength)) {
      throw new ThreeMFError("expands_too_large", Math.round(data.byteLength / MB), Math.round(MAX_TEXT_ENTRY / MB));
    }
  }
  // Damaged text is refused here, before any reader sees it (text-guard.ts).
  if (!readableEntries(out)) throw new ThreeMFError("not_3mf", Math.round(buf.length / MB), 0);
  return out;
}
// Cap the attacker-controlled filament-palette size before the mix-search paths (bestPhysicalSet / mix
// search are ~O(N⁴) in the colour count, which comes straight from the file). No real file has anywhere
// near this many spools; a larger count means a malformed/hostile file.
const MAX_COLORS = 64;
const tooManyColours = (n: number) => new Error(`This .3mf declares ${n} filament colours — too many to process (looks malformed).`);
// bestPhysicalSet's exhaustive drop is ~O(N⁵) (N rounds × N candidates × bestMix's O(N³) triples):
// 30 colours took 32 s on the main thread. Above this many survivors, drop by nearest-neighbour ΔE
// first (O(N²) a round) and leave the expensive mix test for the last few. Real palettes rarely
// exceed it, so their result is unchanged.
const EXHAUSTIVE_DROP_MAX = 8;
import { boundedUnzip, ZIP_BOMB_RATIO, remapPaintCode, dominantState, applyPrusaVolumePaint, hasPrusaPartKinds, losesPrusaSettings, generateOrcaModelSettings, extractMeshFromBuffer, paletteFromFullSpectrum, recipesFromFullSpectrum } from "./paint";
import { toPrusaProject, prusaToPrusa, prusaSettings, planColorMix, type PrusaBlend, type PrusaUntranslated } from "./prusa-project";
import { detectColorBandsForMesh, type BandPlan, type ColorBand } from "./color-bands";
import { insertSwapPausesPerPlate, followsChanges, buildBandSwapPlan, bandSpoolsStay, mergeOwnStops, mergeInsertedPauses, pausesOnChanges, bandNotes, N_PHYSICAL, singleNozzleColourChanges, layerReach, type OwnStops, type OwnStopsSource, type SwapInstruction } from "./swap-pauses";
import { plateColumns } from "./plate-grid";
import { excludedAreas, planCentring, reachesInto, type Box4, type Excluded } from "./bed-centring";
import { mixRgb } from "./filament-mixer";
import { serializeMixedDefs, MIXED_DITHERING_DEFAULTS, type MixedDef } from "./mixed-filament";

/** Snapmaker U1 build volume (mm). Kept for callers; sourced from the U1 machine definition. */
export const U1_BUILD_MM = U1.buildMM;
/** Snapmaker U1 max build height / Z (mm), from the U1 machine definition. */
export const U1_BUILD_Z_MM = U1.buildZMM;

/**
 * Each triangle's area (mm²) added to its colour: its dominant paint state, or `base` when unpainted
 * (base 0 = skip unpainted). Vertices and triangles scanned with indexOf (no regex over file text).
 */
function addPaintArea(meshXml: string, base: number, usage: number[]): void {
  // Hot loop over millions of triangles (Charizard: 3.6 M). Every search runs inside ONE tag (sliced
  // out first): an indexOf that is allowed to run past the tag scans the rest of the file for each
  // triangle that lacks the attribute, which is quadratic on a large unpainted mesh.
  const num = (tag: string, name: string, from = 0): [number, number] => {
    const k = tag.indexOf(name, from);
    if (k < 0) return [NaN, from];
    const q = k + name.length, e = tag.indexOf('"', q);
    return e < 0 ? [NaN, from] : [+tag.slice(q, e), e + 1];
  };
  let nv = 0;
  for (let i = meshXml.indexOf("<vertex "); i >= 0; i = meshXml.indexOf("<vertex ", i + 8)) nv++;
  const v = new Float64Array(nv * 3);
  let vi = 0;
  for (let i = meshXml.indexOf("<vertex "); i >= 0 && vi < v.length; i = meshXml.indexOf("<vertex ", i + 8)) {
    const close = meshXml.indexOf(">", i);
    if (close < 0) break;
    const tag = meshXml.slice(i, close);
    const [x, i1] = num(tag, 'x="'), [y, i2] = num(tag, 'y="', i1), [z] = num(tag, 'z="', i2);
    v[vi++] = x || 0; v[vi++] = y || 0; v[vi++] = z || 0;
  }
  for (let i = meshXml.indexOf("<triangle "); i >= 0; ) {
    const close = meshXml.indexOf(">", i);
    if (close < 0) break;
    const tag = meshXml.slice(i, close);
    let s = base;
    const pc = tag.indexOf('paint_color="'), mm = pc < 0 ? tag.indexOf('mmu_segmentation="') : -1;
    const at = pc >= 0 ? pc + 13 : mm >= 0 ? mm + 18 : -1;
    if (at >= 0) s = dominantState(tag.slice(at, tag.indexOf('"', at)));
    if (s >= 1 && s <= usage.length) {
      const [a1, j1] = num(tag, 'v1="'), [a2, j2] = num(tag, 'v2="', j1), [a3] = num(tag, 'v3="', j2);
      const p = 3 * a1, q = 3 * a2, r = 3 * a3;
      if (p >= 0 && q >= 0 && r >= 0 && Math.max(p, q, r) + 2 < v.length) {
        const ux = v[q] - v[p], uy = v[q + 1] - v[p + 1], uz = v[q + 2] - v[p + 2];
        const wx = v[r] - v[p], wy = v[r + 1] - v[p + 1], wz = v[r + 2] - v[p + 2];
        const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
        usage[s - 1] += Math.sqrt(cx * cx + cy * cy + cz * cz) / 2;
      }
    }
    i = meshXml.indexOf("<triangle ", close);
  }
}

/**
 * Painted-file usage per filament state, for colour reduction: the surface AREA each colour covers.
 * It was the number of painted triangles. A big flat area is a few large triangles and detail is many
 * small ones, so a dominant colour could count as the least used and merge away (the per-part form of
 * this bug lost a Lightbox Maker box's black body, 2026-11-30). Unpainted triangles count for their
 * part's extruder. Without model_settings (PrusaSlicer), painted triangles are counted by area alone.
 */
export function tallyPaintUsage(entries: Record<string, Uint8Array>, n: number): number[] {
  const usage = new Array<number>(n).fill(0);
  if (walkParts(entries, n, (mesh, ext) => addPaintArea(mesh, ext, usage)) && usage.some((u) => u > 0)) return usage;
  usage.fill(0);
  // PrusaSlicer: no model_settings, so an unpainted triangle prints in its object's extruder from
  // Slic3r_PE_model.config (0 there means the default, extruder 1). Per-volume colours were already
  // painted onto every triangle by applyPrusaVolumePaint. Matches Khayt (2026-12-01).
  // Object by object: each object's triangle indices start at 0 in its own vertex list. Measured over
  // the whole file (#157), objects after the first used the first object's vertices, so their areas
  // were wrong (Glory: a colour read 0.0% that covers 2.3%; the page, which reads per object, disagreed).
  const objExt = prusaObjectExtruders(entries);
  for (const [path, data] of Object.entries(entries)) {
    if (!path.toLowerCase().endsWith(".model")) continue;
    const xml = strFromU8(data);
    for (let a = xml.indexOf("<object "); a >= 0; a = xml.indexOf("<object ", a + 8)) {
      const b = xml.indexOf("</object>", a);
      const id = tagAttrs(xml.slice(a, xml.indexOf(">", a) + 1)).id ?? "";
      addPaintArea(xml.slice(a, b < 0 ? undefined : b), objExt ? objExt.get(id) ?? 1 : 0, usage);
      if (b < 0) break;
    }
  }
  return usage;
}

/** PrusaSlicer's per-object extruder (Slic3r_PE_model.config), 0/absent → 1; null without that file. */
function prusaObjectExtruders(entries: Record<string, Uint8Array>): Map<string, number> | null {
  const cfg = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("slic3r_pe_model.config"));
  if (!cfg) return null;
  const xml = strFromU8(cfg[1]);
  const out = new Map<string, number>();
  for (let a = xml.indexOf("<object "); a >= 0; a = xml.indexOf("<object ", a + 8)) {
    const b = xml.indexOf("</object>", a);
    const block = xml.slice(a, b < 0 ? undefined : b);
    const id = tagAttrs(block.slice(0, block.indexOf(">") + 1)).id;
    const head = block.indexOf("<volume") >= 0 ? block.slice(0, block.indexOf("<volume")) : block;
    const ext = parseInt(/key="extruder"\s+value="(\d+)"/.exec(head)?.[1] ?? "0", 10);
    if (id) out.set(id, ext > 0 ? ext : 1);
    if (b < 0) break;
  }
  return out;
}

// "Generic" (strip-vendor-lock) export: the members a clean core-spec 3MF keeps. Everything else
// (Metadata/*.config vendor slicer settings, .gcode, .ini, plate artifacts…) is dropped. Colours and
// painted segmentation live in the .model geometry, so they survive; only the vendor *config* goes.
// Mirrors the desktop app's normalize mode (lib/mf-convert.js): keep 3D/, _rels/, [Content_Types].xml,
// .model, .rels + any image (thumbnails / Auxiliaries).
const GENERIC_CORE = /(^3D\/|^_rels\/|\.rels$|\[Content_Types\]\.xml$|\.model$)/i;
const GENERIC_IMAGE = /\.(png|jpe?g)$/i;
function isGenericKeep(path: string): boolean {
  return GENERIC_CORE.test(path) || GENERIC_IMAGE.test(path);
}

/** Foreign machine/print junk to strip. Geometry + model/color config are kept. */
function isStrippable(path: string): boolean {
  const p = path.toLowerCase();
  const base = p.split("/").pop() ?? "";
  if (base === "slice_info.config") return true;
  if (base === "slic3r_pe.config") return true;
  if (base === "slic3r_pe_model.config") return true; // Prusa model config (read upfront, then dropped)
  if (base === "creality.config") return true; // Creality vendor marker — Snapmaker Orca ignores it
  if (base.endsWith(".ini") && p.includes("metadata/")) return true;
  if (/^metadata\/(plate|top|pick)_/.test(p)) return true;
  if (base.endsWith(".gcode") || base.endsWith(".gcode.md5")) return true;
  if (base === "model_settings.config.rels") return true; // names only that sliced G-code
  return false;
}

// ---------- color helpers ----------

/** Normalize a hex color to #RRGGBB (drops alpha). */
export function normalizeHex(h: string): string {
  const s = (h || "").replace("#", "");
  // Bambu writes a clear filament as #00000000: black RGB at zero alpha. Dropping the alpha turned it
  // into black filament (LayerHound side-by-side, 2026-11-26). Fully transparent reads as white, the
  // nearest opaque stand-in for clear.
  if (s.length === 8 && /^00$/i.test(s.slice(6))) return "#FFFFFF";
  if (s.length >= 6) return "#" + s.slice(0, 6).toUpperCase();
  return "#FFFFFF";
}
function hexToRgb(h: string): [number, number, number] {
  const s = normalizeHex(h).slice(1);
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

// Perceptual color: sRGB -> CIELAB, so "nearness" matches the human eye (not raw RGB).
function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}
function rgbToLab([r, g, b]: [number, number, number]): [number, number, number] {
  const R = srgbToLinear(r),
    G = srgbToLinear(g),
    B = srgbToLinear(b);
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X),
    fy = f(Y),
    fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
// Perceptual distance between two CIELAB colours via CIEDE2000 (ΔE00) — the modern standard. It fixes
// CIE76's (plain Euclidean) known non-uniformities: it down-weights differences in saturated regions,
// corrects the blue-hue rotation, and separately weights lightness/chroma/hue. Because our mix *prediction*
// already matches the slicer's pigment model (filament-mixer.ts), a better distance metric is the one
// remaining lever for choosing which mix / physical set best reproduces a target colour. kL=kC=kH=1.
function deltaE(a: [number, number, number], b: [number, number, number]): number {
  const [L1, a1, b1] = a;
  const [L2, a2, b2] = b;
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Cbar ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const hp = (y: number, x: number) => { let h = Math.atan2(y, x) / rad; if (h < 0) h += 360; return h; };
  const h1p = C1p === 0 ? 0 : hp(b1, a1p);
  const h2p = C2p === 0 ? 0 : hp(b2, a2p);
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * rad);
  const Lbarp = (L1 + L2) / 2;
  const Cbarp = (C1p + C2p) / 2;
  let hbarp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) / 2;
    else if (h1p + h2p < 360) hbarp = (h1p + h2p + 360) / 2;
    else hbarp = (h1p + h2p - 360) / 2;
  }
  const T =
    1 - 0.17 * Math.cos((hbarp - 30) * rad) + 0.24 * Math.cos(2 * hbarp * rad) +
    0.32 * Math.cos((3 * hbarp + 6) * rad) - 0.2 * Math.cos((4 * hbarp - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hbarp - 275) / 25) ** 2));
  const Cbarp7 = Cbarp ** 7;
  const Rc = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + 25 ** 7));
  const SL = 1 + (0.015 * (Lbarp - 50) ** 2) / Math.sqrt(20 + (Lbarp - 50) ** 2);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * rad) * Rc;
  const lTerm = dLp / SL;
  const cTerm = dCp / SC;
  const hTerm = dHp / SH;
  return Math.sqrt(lTerm ** 2 + cTerm ** 2 + hTerm ** 2 + RT * cTerm * hTerm);
}
function rgbHex([r, g, b]: [number, number, number]): string {
  return "#" + [r, g, b].map((v) => Math.round(v).toString(16).toUpperCase().padStart(2, "0")).join("");
}

/** Closest approximation of `targetHex` as a Snapmaker "Full Spectrum" pigment mix of the loaded base
 *  filaments (1-based `a`/`b` indices). Searches every base pair × ratio step + pure singles using the
 *  ported slicer mixer; `a === b` means a pure colour is closer than any mix (no mixing needed). */
export type MixMatch = { a: number; b: number; mixBPercent: number; hex: string; deltaE: number };
export function bestMix(targetHex: string, baseHexes: string[]): MixMatch {
  const tLab = rgbToLab(hexToRgb(targetHex));
  const bases = baseHexes.map((h) => hexToRgb(h));
  let best: MixMatch | null = null;
  const consider = (a: number, b: number, pct: number, rgb: [number, number, number]) => {
    const dE = deltaE(tLab, rgbToLab(rgb));
    if (!best || dE < best.deltaE) best = { a: a + 1, b: b + 1, mixBPercent: pct, hex: rgbHex(rgb), deltaE: dE };
  };
  for (let i = 0; i < bases.length; i++) {
    consider(i, i, 0, bases[i]); // pure single base
    // Orca's Match Mix uses a 15% Min Mix Ratio — a component below that = too-thin dither layers, so
    // we don't propose sub-15% blends (they'd merge to the dominant colour anyway).
    for (let j = i + 1; j < bases.length; j++)
      for (let pct = MIN_MIX_RATIO; pct <= 100 - MIN_MIX_RATIO; pct += 5) consider(i, j, pct, mixRgb(bases[i], bases[j], pct / 100));
  }
  return best!;
}

/** Snapmaker Orca's "Min Mix Ratio" default — a mixed region's minor component must be ≥ this %, or the
 *  alternating layers get too thin to print cleanly. We honour it in the mix search + near-pure merges. */
export const MIN_MIX_RATIO = 15;

/** Weighted 3-filament blend (approximation via sequential 2-way mixing), matching how the U1 layers
 *  a gradient mix. Weights are percentages (sum ~100), in the same order as the colours. */
function mix3(rgb: [number, number, number][], w: number[]): [number, number, number] {
  const wab = w[0] + w[1];
  const t1 = mixRgb(rgb[0], rgb[1], wab > 0 ? w[1] / wab : 0.5);
  return mixRgb(t1, rgb[2], (w[2] ?? 0) / 100);
}

/** Best mix of the base filaments as a 2- OR 3-component blend (1-based ids). Searches pure singles +
 *  pairs (fine) + triples (coarse), perceptual ΔE. A triple must beat the best 2-way by >1.5 ΔE to win
 *  (avoids needless 3-filament mixes). ids.length: 1 = pure, 2 = pair, 3 = triple (the U1's gradient
 *  form: g<ids>/w<weights>). Verified the 3-way encoding against a real Orca save. */
export type MixMulti = { ids: number[]; weights: number[]; hex: string; deltaE: number };
export function bestMixMulti(targetHex: string, baseHexes: string[]): MixMulti {
  const tLab = rgbToLab(hexToRgb(targetHex));
  const bases = baseHexes.map((h) => hexToRgb(h));
  const n = bases.length;
  let best: MixMulti | null = null;
  const consider = (ids: number[], weights: number[], rgb: [number, number, number], bias = 0) => {
    const dE = deltaE(tLab, rgbToLab(rgb));
    if (!best || dE + bias < best.deltaE) best = { ids: ids.map((x) => x + 1), weights, hex: rgbHex(rgb), deltaE: dE };
  };
  const MIN = MIN_MIX_RATIO; // 15% — no component below this (Orca Min Mix Ratio)
  for (let i = 0; i < n; i++) {
    consider([i], [100], bases[i]);
    for (let j = i + 1; j < n; j++)
      for (let p = MIN; p <= 100 - MIN; p += 5) consider([i, j], [100 - p, p], mixRgb(bases[i], bases[j], p / 100));
  }
  // Triples — coarse (5% steps), every component ≥ MIN. Bias +1.5 so a 3-way only wins if clearly
  // better than the best 2-way.
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      for (let k = j + 1; k < n; k++)
        for (let wa = MIN; wa <= 100 - 2 * MIN; wa += 5)
          for (let wb = MIN; wa + wb <= 100 - MIN; wb += 5) {
            const wc = 100 - wa - wb;
            if (wc < MIN) continue;
            consider([i, j, k], [wa, wb, wc], mix3([bases[i], bases[j], bases[k]], [wa, wb, wc]), 1.5);
          }
  return best!;
}

/**
 * Pick which colours load as the (up to 4) physical Full-Spectrum heads. A mix only *approximates* a
 * colour, so we keep the colours a mix can LEAST reproduce and virtualise the ones it can fake well:
 * greedily drop the colour the survivors mix most faithfully (lowest best-mix ΔE). ΔE dominates on
 * purpose — a colour no mix can fake (e.g. white, a pure primary) must stay physical even if it's
 * barely painted, because area doesn't make a wrong colour acceptable. `usage` only breaks perceptual
 * ties (drop the less-painted of two equally-mixable colours). `pinned` colours are always kept (e.g.
 * the unpainted base, which covers most of the model). Returns palette indices, most-used first.
 */
export function bestPhysicalSet(hexes: string[], usage: number[] = [], pinned: number[] = []): number[] {
  const all = [...hexes.keys()];
  if (all.length <= 4) return all.sort((a, b) => (usage[b] ?? 0) - (usage[a] ?? 0));
  const pin = new Set(pinned.filter((i) => i >= 0 && i < hexes.length));
  const keep = new Set<number>(all);
  const labs = hexes.map((h) => rgbToLab(hexToRgb(normalizeHex(h))));
  while (keep.size > EXHAUSTIVE_DROP_MAX) {
    // Cheap pass: the colour closest to another survivor is the one a mix fakes best.
    const idxs = [...keep].filter((c) => !pin.has(c));
    if (!idxs.length) break;
    const near = new Map<number, number>();
    for (const c of idxs) {
      let d = Infinity;
      for (const x of keep) if (x !== c) d = Math.min(d, deltaE(labs[c], labs[x]));
      near.set(c, d);
    }
    const minD = Math.min(...idxs.map((c) => near.get(c)!));
    const dropI = idxs
      .filter((c) => near.get(c)! <= minD + 1.5)
      .sort((a, b) => (usage[a] ?? 0) - (usage[b] ?? 0))[0];
    keep.delete(dropI);
  }
  while (keep.size > 4) {
    const idxs = [...keep].filter((c) => !pin.has(c));
    if (!idxs.length) break; // >4 pinned colours: nothing left we're allowed to drop
    const dE = new Map<number, number>();
    for (const c of idxs) {
      const others = [...keep].filter((x) => x !== c).map((x) => normalizeHex(hexes[x]));
      dE.set(c, bestMix(normalizeHex(hexes[c]), others).deltaE);
    }
    const minDE = Math.min(...idxs.map((c) => dE.get(c)!));
    const dropI = idxs
      .filter((c) => dE.get(c)! <= minDE + 1.5) // ~JND tie band
      .sort((a, b) => (usage[a] ?? 0) - (usage[b] ?? 0))[0];
    keep.delete(dropI);
  }
  return [...keep].sort((a, b) => (usage[b] ?? 0) - (usage[a] ?? 0)); // slot 1 = most-used primary
}

/**
 * Reduce N colors to `target` (4 unless the printer has another slot count), perceptually (CIELAB ΔE) and usage-aware: repeatedly take
 * the LEAST-used color and fold it into its nearest-looking neighbor, so dominant
 * colors are preserved and only minor/similar ones get merged. Falls back to
 * nearest-pair merging when no usage counts are available.
 *
 * `pinned` (palette indices) protects colours from being merged away — a pinned colour is never the
 * one removed, so a small-but-important accent (eyes, a logo) keeps its own slot. Capped implicitly at
 * 4 by the caller; if somehow >4 are pinned, the least-used pinned ones still merge so we reach 4.
 */
export function reduceColors(
  hexes: string[],
  usage?: number[],
  pinned?: number[],
  target = 4,
): { colors: string[]; map: number[] } {
  const pinSet = new Set(pinned ?? []);
  type G = { lab: [number, number, number]; members: number[]; rep: string; use: number; pin: boolean };
  const groups: G[] = hexes.map((h, i) => ({
    lab: rgbToLab(hexToRgb(h)),
    members: [i],
    rep: normalizeHex(h),
    use: usage?.[i] ?? 1,
    pin: pinSet.has(i),
  }));

  const want = Math.max(1, target);
  while (groups.length > want) {
    if (usage) {
      // remove the least-used UNPINNED colour; fold it into its nearest-looking neighbor.
      let li = -1;
      for (let i = 0; i < groups.length; i++) if (!groups[i].pin && (li < 0 || groups[i].use < groups[li].use)) li = i;
      if (li < 0) for (let i = 0; i < groups.length; i++) if (li < 0 || groups[i].use < groups[li].use) li = i; // more pins than slots: relax
      let ni = -1,
        nd = Infinity;
      for (let j = 0; j < groups.length; j++) {
        if (j === li) continue;
        const d = deltaE(groups[li].lab, groups[j].lab);
        if (d < nd) {
          nd = d;
          ni = j;
        }
      }
      groups[ni].members = groups[ni].members.concat(groups[li].members);
      groups[ni].use += groups[li].use;
      groups[ni].pin = groups[ni].pin || groups[li].pin;
      groups.splice(li, 1);
    } else {
      // nearest perceptual pair; remove the unpinned / less-membered one, keep the other's rep
      let bi = 0,
        bj = 1,
        bd = Infinity;
      for (let i = 0; i < groups.length; i++) {
        for (let j = i + 1; j < groups.length; j++) {
          const d = deltaE(groups[i].lab, groups[j].lab);
          if (d < bd) {
            bd = d;
            bi = i;
            bj = j;
          }
        }
      }
      const gi = groups[bi],
        gj = groups[bj];
      // remove gj when: gi is pinned-and-gj-isn't, or (same pin status) gj has ≤ members.
      const removeGj = (gi.pin && !gj.pin) || (gi.pin === gj.pin && gj.members.length <= gi.members.length);
      if (removeGj) {
        gi.members = gi.members.concat(gj.members);
        gi.pin = gi.pin || gj.pin;
        groups.splice(bj, 1);
      } else {
        gj.members = gj.members.concat(gi.members);
        gj.pin = gj.pin || gi.pin;
        groups.splice(bi, 1);
      }
    }
  }
  const map = new Array<number>(hexes.length);
  groups.forEach((g, gi) => g.members.forEach((m) => (map[m] = gi)));
  return { colors: groups.map((g) => normalizeHex(g.rep)), map };
}

// ── ONE SLOT REMAP FOR EVERY SLOT REFERENCE ─────────────────────────────────────────────────────
//
// When slots are merged, swapped or reordered, every place a file names a filament by number has to
// move with them. Only `key="extruder"` and the per-filament arrays used to: the process keys that pick
// a filament for a FEATURE were left behind, so swapping slots 1 and 3 moved the support material to
// slot 1 while support_interface_filament still said "3", and a 6→4 merge left "6" and "5" pointing past
// the last slot (2026-11-07 review). Per-object and per-part overrides of the same keys in
// model_settings.config were left behind too. Every path now goes through remapSlotRefs.

/** Process keys naming the filament that prints a feature: 1-based, "0" = auto (see the U1 sentinel guard). */
const FEATURE_FILAMENT_KEYS = [
  "wall_filament", "sparse_infill_filament", "solid_infill_filament", "support_filament",
  "support_interface_filament", "wipe_tower_filament",
];
/** OrcaSlicer 2.5's names for them: one for each kind of wall and surface. 0 is the object's own, 1 is a choice. */
const ORCA_FEATURE_FILAMENT_KEYS = [
  "outer_wall_filament_id", "inner_wall_filament_id", "sparse_infill_filament_id", "internal_solid_filament_id",
  "top_surface_filament_id", "bottom_surface_filament_id", "brim_filament_id",
];
const SLOT_KEYS = [...FEATURE_FILAMENT_KEYS, ...ORCA_FEATURE_FILAMENT_KEYS];
const SLOT_REF_XML = new RegExp(`(key="(extruder|${SLOT_KEYS.join("|")})"\\s+value=")(\\d+)(")`, "g");

/**
 * Old → new slot map. `slot[i]` is the new 0-based slot of source filament i, for object/part
 * `extruder` refs. `feature` (default: `slot`) is the same for the feature keys; it differs only in
 * Full Spectrum, where an object may print in a virtual mix but a feature needs a filament on a head.
 * `mixes`: numbers past the palette are the source's own virtual mixes, so they stay.
 */
type SlotRemap = { slot: number[]; feature?: number[]; mixes?: boolean };

/** Does the project define virtual mixes (Snapmaker Orca's Full Spectrum), numbered after its filaments? */
const hasMixes = (cfg: Record<string, unknown> | null) => !!String(cfg?.mixed_filament_definitions ?? "").trim();

/** A number past the palette prints with filament 1 in Bambu Studio and OrcaSlicer (clamp_exturder_to_default,
 *  custom_tool_changes), so it goes where filament 1 went. */
function remapSlotNumber(n: number, map: number[], mixes = false): number {
  if (n < 1) return n; // 0 (auto) stays 0
  const to = map[n - 1] ?? (mixes ? null : map[0]);
  return to != null ? to + 1 : n;
}

/**
 * Move every slot reference by one map: `extruder` and the feature keys in a model_settings.config
 * (XML text in, text out), or the feature keys of a parsed project config (mutated and returned).
 */
function remapSlotRefs(target: string, r: SlotRemap): string;
function remapSlotRefs(target: Record<string, unknown>, r: SlotRemap): Record<string, unknown>;
function remapSlotRefs(target: string | Record<string, unknown>, r: SlotRemap): string | Record<string, unknown> {
  const feature = r.feature ?? r.slot;
  if (typeof target === "string") {
    return target.replace(SLOT_REF_XML, (_m, a, key, n, c) => `${a}${remapSlotNumber(parseInt(n, 10), key === "extruder" ? r.slot : feature, r.mixes)}${c}`);
  }
  for (const k of SLOT_KEYS) {
    if (!(k in target)) continue;
    target[k] = mapVal(target[k], null, (v) => {
      if (!/^\s*\d+\s*$/.test(String(v))) return v;
      const n = remapSlotNumber(parseInt(String(v), 10), feature, r.mixes);
      return typeof v === "number" ? n : String(n);
    });
  }
  return target;
}

/**
 * The same move for custom_gcode_per_layer.xml: a type="2" layer changes to filament `extruder` at that
 * height. Left behind, a swap of slots 1 and 2 printed both bands in the wrong colour, and a 6→4 merge
 * asked for filaments 5 and 6. `colours` (new slots) relabels each change; omit it to keep the file's own.
 * A type="0" layer is a manual spool change on `extruder`: it moves too, and keeps the new spool's colour.
 * Other layer types are pauses and G-code, which change no filament.
 */
function remapToolChanges(xml: string, r: SlotRemap, colours?: string[]): string {
  return xml.replace(LAYER_TAG, (tag) => {
    const type = /\btype="([02])"/.exec(tag)?.[1];
    if (!type) return tag;
    let slot = 0;
    const moved = tag.replace(/(\bextruder=")(\d+)(")/, (_m, a, n, c) => {
      slot = remapSlotNumber(parseInt(n, 10), r.feature ?? r.slot, r.mixes); // a change needs a filament on a head
      return `${a}${slot}${c}`;
    });
    const colour = type === "2" && slot >= 1 ? colours?.[slot - 1] : undefined;
    return colour ? moved.replace(/(\bcolor=")[^"]*(")/, `$1${colour}$2`) : moved;
  });
}

const RANGE_SLOT_REF = new RegExp(`(<option\\s+opt_key="(extruder|${SLOT_KEYS.join("|")})"\\s*>\\s*)(\\d+)`, "g");

/** The same move for layer_config_ranges.xml, whose height ranges can each name their own filament. */
function remapRangeSlots(xml: string, r: SlotRemap): string {
  return xml.replace(RANGE_SLOT_REF, (_m, a, key, n) => `${a}${remapSlotNumber(parseInt(n, 10), key === "extruder" ? r.slot : r.feature ?? r.slot, r.mixes)}`);
}

// Per-filament lists whose name does not start with "filament_". A list is NOT per-filament for being as
// long as the palette: a bed's four corners, a machine limit's two modes and an H2D's per-nozzle speeds
// match by accident, and a merge used to cut the bed of a four-colour file to a single point (review,
// 2026-12-22). Measured on 379 real projects: each of these tracks the filament count.
const PER_FILAMENT_KEYS = new Set([
  "activate_air_filtration", "activate_air_filtration_during_print", "activate_air_filtration_on_completion",
  "activate_chamber_layer", "activate_chamber_temp_control", "adaptive_pressure_advance",
  "adaptive_pressure_advance_bridges", "adaptive_pressure_advance_model",
  "adaptive_pressure_advance_overhangs", "additional_cooling_fan_speed", "additional_fan_full_speed_layer",
  "bed_temperature_difference", "chamber_minimal_temperature", "chamber_temperature", "chamber_temperatures",
  "circle_compensation_speed", "close_additional_fan_first_x_layers", "close_fan_the_first_x_layers",
  "close_optional_fan_first_x_layers", "compatible_process_expression_group",
  "complete_print_exhaust_fan_speed", "cool_cds_fan_start_at_height", "cool_plate_temp",
  "cool_plate_temp_initial_layer", "cool_special_cds_fan_speed", "cooling_perimeter_transition_distance",
  "cooling_slowdown_logic", "counter_coef_1", "counter_coef_2", "counter_coef_3", "counter_limit_max",
  "counter_limit_min", "customized_plate_temp", "customized_plate_temp_initial_layer",
  "default_filament_colour", "diameter_limit", "dont_slow_down_outer_wall", "during_print_exhaust_fan_speed",
  "effect_plate_temp", "effect_plate_temp_initial_layer", "enable_overhang_bridge_fan",
  "enable_pressure_advance", "enable_special_area_additional_cooling_fan", "eng_plate_temp",
  "eng_plate_temp_initial_layer", "epoxy_resin_plate_temp", "epoxy_resin_plate_temp_initial_layer",
  "fan_cooling_layer_time", "fan_max_speed", "fan_min_speed", "fins_extrude_safe_temp",
  "first_x_layer_fan_speed", "first_x_layer_optional_fan_speed", "first_x_layer_part_fan_speed",
  "full_fan_speed_layer", "graphic_effect_plate_temp", "graphic_effect_plate_temp_initial_layer",
  "hole_coef_1", "hole_coef_2", "hole_coef_3", "hole_limit_max", "hole_limit_min", "hot_plate_temp",
  "hot_plate_temp_initial_layer", "idle_temperature", "initial_layer_fan_speed", "impact_strength_z", "internal_bridge_fan_speed",
  "ironing_fan_speed", "long_retractions_when_ec", "material_flow_dependent_temperature",
  "max_temperature_drop_when_ec", "min_temperature_when_ec", "no_slow_down_for_cooling_on_outwalls",
  "nozzle_temperature", "nozzle_temperature_initial_layer", "nozzle_temperature_range_high",
  "nozzle_temperature_range_low", "optional_cooling_fan_speed", "optional_fan_full_speed_layer",
  "overhang_fan_speed", "overhang_fan_threshold", "overhang_threshold_participating_cooling",
  "override_process_overhang_speed", "pellet_flow_coefficient", "pre_start_fan_time", "pressure_advance",
  "reduce_fan_stop_start_freq", "required_nozzle_HRC", "retraction_distances_when_ec",
  "slow_down_for_layer_cooling", "slow_down_layer_time", "slow_down_min_speed", "supertack_plate_temp",
  "supertack_plate_temp_initial_layer", "support_material_interface_fan_speed", "temperature_vitrification",
  "textured_cool_plate_temp", "textured_cool_plate_temp_initial_layer", "textured_plate_temp",
  "textured_plate_temp_initial_layer", "volumetric_speed_coefficients",
  "bridge_fan_speed", "cooling", // the old names of two of them: see OLD_LIST_NAMES
]);
const isPerFilament = (k: string) => k.startsWith("filament_") || PER_FILAMENT_KEYS.has(k);

/**
 * Which source filament each output slot takes its settings from. A merged slot shows ONE member's
 * colour, and must take that member's type and temperatures too: the first member used to win, so a
 * slot showing white printed with green's settings. Falls back to the first member when no member has
 * the slot's colour (a colour picked in the UI); -1 for an empty slot.
 */
function slotSources(assign: number[], slotCount: number, srcColours: unknown[], slotColours: string[]): number[] {
  return Array.from({ length: slotCount }, (_, s) => {
    const members = assign.flatMap((a, i) => (a === s ? [i] : []));
    const want = slotColours[s] ? normalizeHex(slotColours[s]) : "";
    return members.find((i) => want && typeof srcColours[i] === "string" && normalizeHex(srcColours[i] as string) === want) ?? members[0] ?? -1;
  });
}

// ---------- filament preset naming ----------
// Which NAME each slot's filament preset carries. It changes no print setting — it decides which
// library preset Snapmaker Orca resolves the slot to, and model repositories can require projects to
// declare Generic or vendor presets rather than another printer's brand.
//
//   "source"    — keep whatever the author's file declared, falling back to Generic (the default,
//                 and what every conversion did before this option existed).
//   "generic"   — Generic <type>, the universally-resolvable name.
//   "snapmaker" — Snapmaker <type> where such a preset actually exists, else Generic <type>.
export type FilamentBrand = "source" | "generic" | "snapmaker";

// Materials Snapmaker ships a plainly-named preset for, taken from the U1's own filament catalogue
// (`public/orca-filaments/manifest.json`) rather than assumed. It is hardcoded because the converter
// runs offline in the browser and the extension, and `orca-filaments.test.mts` asserts it still
// matches the catalogue — so this list cannot drift from reality without a test failing.
//
// PA and PC are deliberately absent: the catalogue has "Snapmaker PA-CF" but no "Snapmaker PA", and
// nothing for PC. Naming a preset that does not exist is worse than naming a Generic one that does.
const SNAPMAKER_PRESET_TYPES = new Set(["PLA", "PETG", "ABS", "ASA", "PET", "PVA", "TPU"]);

/** The filament preset name for one slot under the chosen brand mode. */
export function filamentPresetId(type: string, brand: FilamentBrand = "source", sourceId?: string): string {
  const t = type || "PLA";
  if (brand === "snapmaker") return SNAPMAKER_PRESET_TYPES.has(t) ? `Snapmaker ${t}` : `Generic ${t}`;
  if (brand === "generic") return `Generic ${t}`;
  return sourceId ?? `Generic ${t}`;
}

/** The U1 and its nozzle variants: the machines built from `u1-profile.json`, which is Generic ABS per slot. */
function isU1Reference(machine: Machine): boolean {
  return machine.id === U1.id || machine.id.startsWith(`${U1.id}-`);
}

// ---------- PrusaSlicer process settings (stamp mode for a Prusa source) ----------
// A PrusaSlicer project has no project_settings.config to preserve, so it took the stamp: the U1
// reference's process wholesale. The creator's 0.15 mm layers, 3 walls, 6/4 shells and aligned infill
// became 0.20 / 2 / 5/3 / grid (LayerHound side-by-side, 2026-11-26: the T-rex). These are the
// settings a creator tunes per model, and Slic3r_PE.config carries them in its own names. Machine,
// G-code, speeds and limits stay the U1's; only the keys below come across.
const PRUSA_PROCESS_KEYS: [prusa: string, orca: string][] = [
  ["layer_height", "layer_height"],
  ["first_layer_height", "initial_layer_print_height"],
  ["perimeters", "wall_loops"],
  ["top_solid_layers", "top_shell_layers"],
  ["bottom_solid_layers", "bottom_shell_layers"],
  ["fill_density", "sparse_infill_density"],
  ["skirts", "skirt_loops"],
  ["support_material", "enable_support"],
  ["support_material_buildplate_only", "support_on_build_plate_only"],
];
// PrusaSlicer pattern names → Orca's. Same name where both have it; anything unlisted is left at the U1's.
const PRUSA_INFILL: Record<string, string> = Object.fromEntries(
  ["rectilinear", "alignedrectilinear", "grid", "triangles", "cubic", "line", "concentric", "honeycomb", "3dhoneycomb", "gyroid",
    "hilbertcurve", "archimedeanchords", "octagramspiral", "adaptivecubic", "supportcubic", "lightning"].map((n) => [n, n]).concat([["stars", "tri-hexagon"]]),
);
const PRUSA_SURFACE: Record<string, string> = {
  monotonic: "monotonic", monotoniclines: "monotonicline", rectilinear: "rectilinear", alignedrectilinear: "alignedrectilinear",
  concentric: "concentric", hilbertcurve: "hilbertcurve", archimedeanchords: "archimedeanchords", octagramspiral: "octagramspiral",
};
const PRUSA_SEAM: Record<string, string> = { aligned: "aligned", nearest: "nearest", random: "random", rear: "back" };
// Which plate-temperature keys the current plate reads.
const PLATE_TEMP_KEY: Record<string, string> = {
  "Textured PEI Plate": "textured_plate_temp", "Cool Plate": "cool_plate_temp", "Engineering Plate": "eng_plate_temp",
  "High Temp Plate": "hot_plate_temp", "Smooth PEI Plate": "hot_plate_temp", "Graphic Effect Plate": "textured_plate_temp",
};
// The same in Bambu Studio, which has one more.
const BAMBU_PLATE_TEMP_KEY: Record<string, string> = { ...PLATE_TEMP_KEY, "Supertack Plate": "supertack_plate_temp" };

/** A PrusaSlicer part's or modifier's own settings, in Orca's names. Settings Orca keeps per object
 *  (layer height, skirts, supports) are not a part's to set. Feature filaments: 0 means the default. */
export function orcaPartSettings(meta: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["perimeters", "top_solid_layers", "bottom_solid_layers", "fill_density"]) {
    const v = meta[k], to = PRUSA_PROCESS_KEYS.find(([p]) => p === k)![1];
    if (v && (k === "fill_density" ? /^\d+(\.\d+)?%$/ : /^\d+$/).test(v)) out[to] = v;
  }
  const named: [string, string, Record<string, string>][] = [
    ["fill_pattern", "sparse_infill_pattern", PRUSA_INFILL], ["top_fill_pattern", "top_surface_pattern", PRUSA_SURFACE],
    ["bottom_fill_pattern", "bottom_surface_pattern", PRUSA_SURFACE], ["seam_position", "seam_position", PRUSA_SEAM],
  ];
  for (const [k, to, map] of named) if (map[meta[k] ?? ""]) out[to] = map[meta[k]];
  for (const [k, to] of [["perimeter_extruder", "wall_filament"], ["infill_extruder", "sparse_infill_filament"], ["solid_infill_extruder", "solid_infill_filament"]])
    if (/^[1-9]\d*$/.test(meta[k] ?? "")) out[to] = meta[k];
  return out;
}

export type SourceProcess = { ini: string; slotSrc: number[] };

/**
 * Carry a PrusaSlicer project's process settings onto a stamped U1 config, in place. `slotSrc[s]` is the
 * source extruder that U1 slot s prints (-1 = none), for the per-filament temperatures. Each key taken
 * is declared in different_settings_to_system, because the stamp names a Snapmaker system preset and
 * Orca rebuilds a named preset on import, re-applying only the listed differences (see withMixes).
 * Returns the Orca keys that changed.
 */
function applySourceProcess(cfg: Record<string, unknown>, src: SourceProcess): string[] {
  const { ini, slotSrc } = src;
  const printKeys: string[] = [];
  const filKeys: Set<string>[] = [0, 1, 2, 3].map(() => new Set());
  const set = (k: string, v: string) => {
    if (!(k in cfg) || String(cfg[k]) === v) return;
    cfg[k] = v;
    printKeys.push(k);
  };
  const num = (v: string | null) => (v != null && /^\d+(\.\d+)?$/.test(v.trim()) ? v.trim() : null);
  const minL = parseFloat(String((cfg.min_layer_height as unknown[] | undefined)?.[0] ?? "0"));
  const maxL = parseFloat(String((cfg.max_layer_height as unknown[] | undefined)?.[0] ?? "99"));
  for (const [pk, ok] of PRUSA_PROCESS_KEYS) {
    let v = iniValue(ini, pk);
    if (v == null) continue;
    if (ok === "sparse_infill_density") {
      if (!/^\d+(\.\d+)?%$/.test(v)) continue;
    } else if (ok === "layer_height" || ok === "initial_layer_print_height") {
      // A percentage (of the nozzle) or a height the target nozzle cannot lay down stays the U1's.
      const n = num(v);
      if (!n || +n < minL || +n > maxL) continue;
      v = n;
    } else if (!num(v)) continue;
    set(ok, v);
  }
  const fill = PRUSA_INFILL[iniValue(ini, "fill_pattern") ?? ""];
  if (fill) set("sparse_infill_pattern", fill);
  const top = PRUSA_SURFACE[iniValue(ini, "top_fill_pattern") ?? ""];
  if (top) set("top_surface_pattern", top);
  const bottom = PRUSA_SURFACE[iniValue(ini, "bottom_fill_pattern") ?? ""];
  if (bottom) set("bottom_surface_pattern", bottom);
  const seam = PRUSA_SEAM[iniValue(ini, "seam_position") ?? ""];
  if (seam) set("seam_position", seam);
  // Supports: style organic is Orca's tree; auto vs manual is whether the overhang angle decides.
  const style = iniValue(ini, "support_material_style");
  const auto = iniValue(ini, "support_material_auto");
  if (style || auto) set("support_type", `${style === "organic" ? "tree" : "normal"}(${auto === "0" ? "manual" : "auto"})`);
  const angle = num(iniValue(ini, "support_material_threshold"));
  if (angle && +angle > 0) set("support_threshold_angle", angle);

  // Temperatures, one per source extruder → the slot that prints it, within the U1's declared range.
  const list = (k: string) => (iniValue(ini, k) ?? "").split(/[,;]/).map((x) => x.trim());
  const plate = PLATE_TEMP_KEY[String(cfg.curr_bed_type ?? "")];
  for (const [pk, ok] of [
    ["temperature", "nozzle_temperature"], ["first_layer_temperature", "nozzle_temperature_initial_layer"],
    ["bed_temperature", plate], ["first_layer_bed_temperature", plate && `${plate}_initial_layer`],
  ] as const) {
    if (!ok || !Array.isArray(cfg[ok])) continue;
    const vals = list(pk);
    const arr = cfg[ok] as unknown[];
    for (let s = 0; s < 4; s++) {
      const i = slotSrc[s];
      const v = i >= 0 ? num(vals[i] ?? null) : null;
      if (!v || +v <= 0) continue;
      // The U1's ceiling, not the slot's material range: a PrusaSlicer PLA at 250 °C was cut to 240.
      const hi = ok.startsWith("nozzle") ? U1_NOZZLE_ENVELOPE.high : NaN;
      const val = Number.isFinite(hi) && +v > hi ? String(hi) : v;
      if (String(arr[s]) === val) continue;
      arr[s] = val;
      filKeys[s].add(ok);
    }
  }

  const changed = [...printKeys, ...new Set(filKeys.flatMap((k) => [...k]))];
  if (changed.length) {
    // [print, ...filaments, printer]: declare each change against the preset it belongs to.
    const filCount = Array.isArray(cfg.filament_colour) ? (cfg.filament_colour as unknown[]).length : 4;
    const prev = Array.isArray(cfg.different_settings_to_system) ? (cfg.different_settings_to_system as string[]) : [];
    const dss = Array.from({ length: filCount + 2 }, (_, i) => prev[i] ?? "");
    const add = (i: number, keys: Iterable<string>) => {
      dss[i] = [...new Set([...dss[i].split(";").filter(Boolean), ...keys])].sort().join(";");
    };
    add(0, printKeys);
    for (let s = 0; s < 4 && s < filCount; s++) add(s + 1, filKeys[s]);
    cfg.different_settings_to_system = dss;
  }
  return changed;
}

// ---------- purge matrix, sized to the filaments the file actually has ----------
// flush_volumes_matrix is n×n for n filaments (flush_volumes_vector 2n). Snapmaker Orca 2.4.x reads a
// wrong-sized one without complaint, but upstream OrcaSlicer 2.5.1 refuses the file: "Flush volumes
// matrix do not match to the correct size!" (2026-11-30, every U1 conversion: the U1 reference carries
// a 7×7 from a Full Spectrum export, and a preserved source keeps its own m×m). A missing one
// segfaults Snapmaker Orca 2.4.1 (#147). So the file always gets exactly n×n:
//   - the diagonal is 0;
//   - a pair of filaments that both came from the source keeps the source's own purge volume;
//   - any other pair takes the U1 reference's, else 280, which Orca writes for an untuned pair.
const DEFAULT_FLUSH = "280";
function squareOf(v: unknown): { n: number; get: (i: number, j: number) => string } | null {
  if (!Array.isArray(v) || !v.length) return null;
  const n = Math.round(Math.sqrt(v.length));
  if (n * n !== v.length) return null;
  return { n, get: (i, j) => String(v[i * n + j]) };
}
/**
 * Resize out's purge matrix and vector to its filament count. `fromSource[i]` is the source filament
 * that output filament i came from (-1: none, e.g. a stamp slot); `src` is the source config.
 */
function fitFlushMatrix(out: Record<string, unknown>, ref: Record<string, unknown>, fromSource: number[], src?: Record<string, unknown>): void {
  const n = Array.isArray(out.filament_colour) ? (out.filament_colour as unknown[]).length : 0;
  if (!n) return;
  const srcM = src ? squareOf(src.flush_volumes_matrix) : null;
  const refM = squareOf(ref.flush_volumes_matrix);
  const m: string[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) { m.push("0"); continue; }
      const a = fromSource[i] ?? -1, b = fromSource[j] ?? -1;
      if (srcM && a >= 0 && b >= 0 && a < srcM.n && b < srcM.n && a !== b) m.push(srcM.get(a, b));
      else if (refM && i < refM.n && j < refM.n) m.push(refM.get(i, j));
      else m.push(DEFAULT_FLUSH);
    }
  }
  out.flush_volumes_matrix = m;
  const refV = Array.isArray(ref.flush_volumes_vector) ? (ref.flush_volumes_vector as unknown[]).map(String) : [];
  out.flush_volumes_vector = Array.from({ length: 2 * n }, (_, k) => refV[k] ?? "140");
}

/**
 * How a purge matrix is laid out: `tables` squares of `size` × `size`, or null when its length says neither.
 * Its size need not be the filament count. Snapmaker's four-headed U1 has one table, and files BedReady
 * saved before 0.6.22 hold a 7 × 7 one for four filaments. Bambu Studio takes the number of tables from
 * flush_multiplier and reads the pairs a bigger or smaller table does hold (PresetBundle.cpp,
 * update_multi_material_filament_presets), and so do we; a layout that fits the filaments exactly goes first.
 */
function flushLayout(length: number, count: number, multiplier: unknown, nozzles: number): { tables: number; size: number } | null {
  const layouts = [...(Array.isArray(multiplier) && multiplier.length ? [multiplier.length] : []), ...(nozzles === 2 ? [2] : []), 1]
    .map((tables) => ({ tables, size: Math.sqrt(length / tables) }))
    .filter((l) => Number.isInteger(l.size));
  return layouts.find((l) => l.size === count) ?? layouts[0] ?? null;
}

/**
 * Fit the purge volumes of a retarget to its slots and to the TARGET's nozzles, in place: `from[s]` is the
 * source filament in slot s (-1: none), `kept[s]` whether the slot still shows that filament's colour. The
 * matrix is one [from][to] square per nozzle. Returns false when the file had one that cannot be read.
 *
 * The slicer divides the matrix by the printer's nozzles and does not check it (prepare_flush_matrices). A
 * P1S's single square on an H2D gave each nozzle half of it, and the rest was read from past its end. An
 * H2D's two on a P1S gave the left nozzle's volumes for filaments that printed on the right one, and the
 * support filament was chosen from both read as one wider square (2026-12-22). Going to one nozzle, a pair
 * keeps the larger of its volumes, and a nozzle the source did not have gets the last square there is.
 *
 * Filaments that moved take their volumes along: in the old order, black → white could get white → black's
 * small purge. A slot whose colour was changed, a pair the file does not know, a matrix that cannot be read
 * and a 0 between two filaments not known to be the same colour and material get at least the slicers' own default: too much purge costs a little
 * filament, too little mixes two.
 */
function fitFlushVolumes(
  o: Record<string, unknown>,
  src: { colours: string[]; types: string[]; nozzles: number },
  from: number[],
  kept: boolean[],
  nozzles: number,
): boolean {
  const n = from.length, matrix = o.flush_volumes_matrix;
  const has = Array.isArray(matrix) && matrix.length > 0;
  if (!n) {
    delete o.flush_volumes_matrix; // no filaments named: the slicer makes its own table
    return true;
  }
  const layout = has ? flushLayout(matrix.length, src.colours.length, o.flush_multiplier, src.nozzles) : null;
  const tables = layout?.tables ?? 1;
  if (has) {
    const volume = (table: number, a: number, b: number): string => {
      if (!layout || a < 0 || b < 0 || a >= layout.size || b >= layout.size || a === b) return DEFAULT_FLUSH;
      const v = String(matrix[(table * layout.size + a) * layout.size + b]);
      const same = normalizeHex(src.colours[a] ?? "") === normalizeHex(src.colours[b] ?? "") && !!src.types[a] && src.types[a] === src.types[b];
      return Number(v) > 0 || (same && Number(v) === 0) ? v : DEFAULT_FLUSH;
    };
    const m: string[] = [];
    for (let z = 0; z < nozzles; z++) {
      const read = nozzles === 1 ? Array.from({ length: tables }, (_, k) => k) : [Math.min(z, tables - 1)];
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const v = read.map((k) => volume(k, from[i], from[j])).reduce((x, y) => (Number(y) > Number(x) ? y : x));
          m.push(i === j ? "0" : kept[i] && kept[j] ? v : String(Math.max(Number(v), Number(DEFAULT_FLUSH))));
        }
      }
    }
    o.flush_volumes_matrix = m;
  }
  // One per nozzle, the larger of the nozzles it stands for. An entry past the source's nozzles means nothing.
  for (const k of ["flush_multiplier", "flush_multiplier_fast"]) {
    const v = o[k];
    // Bambu Studio counts the squares by the entries here (update_multi_material_filament_presets), so two
    // nozzles need two, also where the file has a single value or, for the first key, none (its default is 1).
    if (!Array.isArray(v)) {
      const one = v ?? (k === "flush_multiplier" && has ? "1" : undefined);
      if (nozzles > 1 && one !== undefined) o[k] = Array<string>(nozzles).fill(String(one));
      continue;
    }
    if (!v.length || v.length === nozzles) continue;
    const real = v.slice(0, tables);
    o[k] = nozzles === 1
      ? [real.reduce((x, y) => (Number(y) > Number(x) ? y : x))]
      : Array.from({ length: nozzles }, (_, z) => real[Math.min(z, real.length - 1)]);
  }
  const vec = o.flush_volumes_vector;
  if (Array.isArray(vec) && vec.length) o.flush_volumes_vector = from.flatMap((a) => [0, 1].map((x) => String((a >= 0 ? vec[2 * a + x] : null) ?? "140")));
  return !has || !!layout;
}

// ---------- a U1 file that declares nothing ----------
// different_settings_to_system tells Orca which values to keep over the named system presets. Upstream
// OrcaSlicer 2.5.1 reads a file where it is absent or all '' as fully custom: it keeps 2.4.2's start
// G-code, cannot parse it (chamber_cooling_mode exists only in Snapmaker Orca: "Parsing error at line
// 10: Not a variable name", exit 156) and does not slice. One declared key is enough to make it rebuild
// from its bundled U1 profile instead, and then it slices (found by the Khayt Electron lane, 2026-11-30).
// Stamp mode declared nothing. So a file that declares nothing now declares EVERY key except
// the machine G-code and nozzle type, in every entry (Orca ignores a key outside an entry's preset
// type). Snapmaker Orca then keeps every value as written. Measured on a stamped Business Card on 2.4.2:
// all 598 settings in the G-code footer are identical except this list. Both slicers still take the four
// keys from their own U1 profile, and for Snapmaker Orca that profile is what we write.
const NEVER_DECLARED = new Set([
  "machine_start_gcode", "change_filament_gcode", "machine_end_gcode", "nozzle_type",
  "different_settings_to_system", "inherits", "inherits_group", "from", "version", "name",
  "print_settings_id", "printer_settings_id", "filament_settings_id", "compatible_printers", "compatible_prints",
]);
function declaresAnything(cfg: Record<string, unknown>): boolean {
  const d = cfg.different_settings_to_system;
  return Array.isArray(d) && d.some((x) => String(x ?? "").trim());
}
function declareWhenNothingIs(cfg: Record<string, unknown>): void {
  if (declaresAnything(cfg)) return;
  const n = Array.isArray(cfg.filament_colour) ? (cfg.filament_colour as unknown[]).length : 0;
  const keys = Object.keys(cfg).filter((k) => !NEVER_DECLARED.has(k)).sort().join(";");
  cfg.different_settings_to_system = Array.from({ length: n + 2 }, () => keys);
}

/** Build a complete U1 project_settings.config from the bundled profile + given colors/types. */
function buildU1Config(colors: string[], types: string[], hasVLH = false, diff?: DiffReport, machine: Machine = U1, brand: FilamentBrand = "source", source?: SourceProcess): string {
  const cfg = JSON.parse(JSON.stringify(machine.profile)) as Record<string, unknown[]>;
  const baseId = (cfg.filament_settings_id?.[0] as string) ?? "Generic PLA";

  const colour: string[] = [];
  const type: string[] = [];
  const sid: string[] = [];
  for (let i = 0; i < 4; i++) {
    colour.push(normalizeHex(colors[i] ?? (cfg.filament_colour[i] as string) ?? "#FFFFFF"));
    // A slot the source says nothing about takes the print's first material, not the reference's.
    // The reference's is ABS (see u1-filament-presets.ts), so a one-colour PLA print used to open
    // with three "Generic ABS" slots beside it.
    const known = types[i] ?? types[0];
    const t = known ?? (cfg.filament_type[i] as string) ?? "PLA";
    type.push(t);
    // Stamp mode has no author preset to fall back on, so "source" keeps the reference profile's own
    // name — the behaviour every stamp produced before brand modes existed.
    sid.push(
      brand === "source"
        ? (known ? baseId.replace(/^Generic\s+\S+/, `Generic ${t}`) : (cfg.filament_settings_id[i] as string))
        : filamentPresetId(t, brand),
    );
  }
  cfg.filament_colour = colour;
  cfg.filament_type = type;
  cfg.filament_settings_id = sid;
  // Renaming a slot is not enough: the reference's temperatures, bed, cooling and flow are ABS's, and
  // a slot now called "Generic PLA" printed at 270 °C on a 90 °C bed. Each slot takes its material's
  // values. Only on the U1 and its nozzle variants (`u1-0.6` …), which share its reference; these are
  // the 0.4 mm presets, so a variant keeps the reference's own nozzle scaling and nothing finer.
  if (isU1Reference(machine)) for (let i = 0; i < 4; i++) applyU1FilamentPreset(cfg, i, type[i]);
  // After the material presets (the creator's temperatures win over the preset's), before the VLH
  // guard (which must still have the last word on supports and the prime tower).
  if (source && isU1Reference(machine)) {
    const keys = applySourceProcess(cfg as Record<string, unknown>, source);
    if (diff) diff.sourceProcess = keys;
    // The creator's temperatures are kept (up to the U1 ceiling), so declare the U1's envelope as each
    // slot's range, as preserve does: a material's narrow range would put a kept 250 °C PLA outside it.
    applyNozzleEnvelope(cfg as Record<string, unknown>);
  }
  if (hasVLH) applyVlhGuard(cfg as Record<string, unknown>, diff);
  fitFlushMatrix(cfg as Record<string, unknown>, machine.profile as Record<string, unknown>, []);
  return JSON.stringify(cfg);
}

// Keys whose VALUE must come from the U1 reference (hardware identity / machine / G-code).
// Everything else preserves the source file's process intent in "preserve" mode.
const U1_IDENTITY_KEYS = new Set([
  "printable_area", "printable_height", "bed_exclude_area", "bed_custom_model", "bed_custom_texture",
  "extruder_offset", "extruder_clearance_height_to_lid", "extruder_clearance_height_to_rod",
  "extruder_clearance_radius", "single_extruder_multi_material", "single_extruder_multi_material_priming",
  "gcode_flavor", "emit_machine_limits_to_gcode", "before_layer_change_gcode", "layer_change_gcode",
  "change_filament_gcode", "change_extrusion_role_gcode", "time_lapse_gcode", "printing_by_object_gcode",
  "template_custom_gcode", "version", "name",
  // Which printers the PROCESS preset may run on. A Bambu source names its own machines here ("Bambu Lab
  // X1 Carbon 0.4 nozzle", …), and Snapmaker Orca refuses to slice a process that is not compatible with
  // the printer: the CLI stops with "process not compatible with printer", exit 239 (LayerHound
  // side-by-side, 2026-11-26). The reference names the target, nozzle variant included.
  "print_compatible_printers", "upward_compatible_machine",
  // The extruder's retraction and wipe. In Orca these are printer (extruder) settings, describing the
  // SOURCE machine's hot end and drive, not the creator's tuning of the model: a Bambu A1 file
  // converted for a 0.6 U1 retracted 0.8 mm instead of the 0.6 preset's 1.4 (Dev Hub, 2026-11-26).
  // A creator's own tuning lives in the filament overrides (filament_retraction_length,
  // filament_wipe_distance, …), which are per-filament keys and still come across.
  "retraction_length", "wipe_distance", "retraction_minimum_travel",
]);
function isU1IdentityKey(k: string): boolean {
  if (k.startsWith("machine_")) return true; // limits, machine G-code, tool-change times
  if (k.startsWith("printer_")) return true; // printer_model / _settings_id / _variant / _structure …
  // Nozzle hardware (diameter, type, volume…) is machine identity. The creator's chosen TEMPERATURE
  // is not — that's a filament decision worth preserving, so it stays (clamped, see U1_CLAMP_KEYS).
  // But `nozzle_temperature_range_high` / `_range_low` describe what the MACHINE can do, and they're
  // what a validator reads. Preserving those meant the output declared the source printer's safe
  // range, so a too-hot preserved temp looked in-range to anything downstream.
  if (k.startsWith("nozzle_temperature_range")) return true;
  if (k.startsWith("nozzle_") && !k.startsWith("nozzle_temperature")) return true;
  return U1_IDENTITY_KEYS.has(k);
}

// How the U1 parks the heads that are not printing. A single-nozzle source (Bambu X1C/A1, a Prusa MK4)
// has no idle heads, so its 0 / -5 are not a choice about them, they are its slicer's defaults. Kept,
// they left the U1's three parked heads hot (ooze_prevention 0) and its preheat off. Snapmaker's own
// tool change (2.4.1) sets the next head with M104 and relies on that preheat to have it ready. A
// multi-nozzle source made a real choice for its own idle heads, so preserve mode keeps it.
const U1_IDLE_KEYS = ["ooze_prevention", "standby_temperature_delta", "idle_temperature"] as const;
function sourceNozzleCount(src: Record<string, unknown>): number {
  const d = src.nozzle_diameter;
  return Array.isArray(d) ? d.length : d == null ? 0 : 1;
}
function applyU1IdleHeads(out: Record<string, unknown>, src: Record<string, unknown>, u1: Record<string, unknown>): void {
  if (sourceNozzleCount(src) > 1) return;
  for (const k of U1_IDLE_KEYS) {
    if (!(k in u1)) continue;
    const ref = u1[k], cur = out[k];
    // idle_temperature is one per filament, and Full Spectrum can keep more than four: same length as
    // the output's own list, each entry the reference's.
    out[k] = Array.isArray(ref) && Array.isArray(cur) ? cur.map((_, i) => ref[i] ?? ref[0]) : JSON.parse(JSON.stringify(ref));
  }
}

// The U1 has 4 heads AND 4 filament slots, so its reference profile's 4-long arrays are of two kinds.
// These are per EXTRUDER (Orca's printer-preset extruder options): they stay one per head however
// many filaments a file declares. Nozzle and extruder_offset keys are identity and excluded already.
const PER_EXTRUDER_KEYS = new Set([
  "extruder_colour", "deretraction_speed", "long_retractions_when_cut",
  "max_layer_height", "min_layer_height", "retract_before_wipe", "retract_length_toolchange",
  "retract_lift_above", "retract_lift_below", "retract_lift_enforce", "retract_restart_extra",
  "retract_restart_extra_toolchange", "retract_when_changing_layer", "retraction_distances_when_cut",
  "retraction_length", "retraction_minimum_travel", "retraction_speed", "travel_slope", "wipe",
  "wipe_distance", "z_hop", "z_hop_types", "z_hop_when_prime",
]);
/** A per-FILAMENT key: one entry per filament in the reference's 4-slot shape, not identity, not per extruder. */
function isPerFilamentKey(k: string, ref: unknown): boolean {
  return Array.isArray(ref) && ref.length === 4 && !isU1IdentityKey(k) && !PER_EXTRUDER_KEYS.has(k);
}

// ---------- library filament presets (brand "source" on the U1) ----------
// Brand "source" kept the author's preset NAME, and on a Bambu file that names a Bambu preset ("Bambu
// PLA Matte @BBL X1C") which Snapmaker Orca's U1 library does not have (LayerHound side-by-side,
// 2026-11-26, report item 5). The slot then has no parent in the U1 library. So a foreign name becomes
// the U1 library's own "Generic <type>", and only the name changes.
//
// The values stay the creator's, and that needs care: Orca rebuilds a NAMED library preset on import
// and re-applies only the keys listed in different_settings_to_system. Every per-filament value that
// differs from Generic <type> (the reference's value, or U1_FILAMENT_PRESETS[type] where it has one)
// is therefore declared against that filament, or the import would replace the creator's temperatures
// and flow with the preset's.
// The slot's colour and type are set by the converter; the rest are the preset's own identity (its
// library id and vendor), which the rename hands to Generic <type> by NOT declaring them.
const SLOT_NAME_KEYS = new Set(["filament_colour", "filament_type", "filament_settings_id", "filament_ids", "filament_vendor"]);
/** A preset name that belongs to another printer's library: "… @BBL X1C", "… @Creality K2", not "… @U1". */
function isForeignPresetName(id: unknown): boolean {
  return typeof id === "string" && id.includes("@") && !/@U1\b/.test(id);
}
function applyLibraryFilamentPresets(out: Record<string, unknown>, u1: Record<string, unknown>): number {
  const ids = out.filament_settings_id as string[] | undefined;
  const types = out.filament_type as string[] | undefined;
  if (!Array.isArray(ids) || !Array.isArray(types)) return 0;
  const n = ids.length;
  const prev = Array.isArray(out.different_settings_to_system) ? (out.different_settings_to_system as string[]) : [];
  const dss = Array.from({ length: n + 2 }, (_, i) => (prev.length === n + 2 ? prev[i] ?? "" : ""));
  let renamed = 0;
  for (let s = 0; s < n; s++) {
    const t = String(types[s] ?? "").trim().toUpperCase();
    const preset = U1_FILAMENT_PRESETS[t];
    if (!isForeignPresetName(ids[s]) || !preset) continue; // a type the library has no Generic for keeps its name
    const differs: string[] = [];
    for (const [k, ref] of Object.entries(u1)) {
      if (SLOT_NAME_KEYS.has(k) || !isPerFilamentKey(k, ref)) continue;
      const v = out[k];
      if (!Array.isArray(v) || s >= v.length) continue;
      const want = preset[k] ?? (ref as unknown[])[0];
      if (String(v[s]) !== String(want)) differs.push(k);
    }
    ids[s] = `Generic ${t}`;
    dss[s + 1] = [...new Set([...dss[s + 1].split(";").filter(Boolean), ...differs])].sort().join(";");
    renamed++;
  }
  if (renamed) out.different_settings_to_system = dss;
  return renamed;
}

/** Map a source per-filament array (length = source filament count) to exactly 4 U1 slots. `sources` from slotSources. */
function mapTo4<T>(arr: T[], sources: number[], u1Arr: T[]): T[] {
  const out: T[] = [];
  for (let s = 0; s < 4; s++) {
    const i = sources[s] ?? -1;
    out.push(i >= 0 && i < arr.length ? arr[i] : (arr[0] ?? u1Arr[s] ?? u1Arr[0]));
  }
  return out;
}

// ---------- U1 output-safety guards (preserve mode only) ----------
// In "preserve" mode we keep the creator's process settings, but several source values are unsafe
// or invalid on the U1. These guards (key sets ported from thadius83/bambu-to-snapmaker-u1) make the
// preserved output actually slice + print correctly. Stamp mode uses the U1 profile wholesale, so it
// needs none of this.

// Speeds/accels capped at the U1 reference ceiling — a fast Bambu profile would otherwise emit motion
// the U1 can't sustain. Clamped element-wise for per-extruder arrays.
const U1_CLAMP_KEYS = new Set([
  "outer_wall_speed", "inner_wall_speed", "sparse_infill_speed", "internal_solid_infill_speed",
  "top_surface_speed", "gap_infill_speed", "travel_speed", "initial_layer_speed",
  "initial_layer_infill_speed", "initial_layer_travel_speed", "overhang_1_4_speed",
  "overhang_2_4_speed", "overhang_3_4_speed", "overhang_4_4_speed", "bridge_speed",
  "support_speed", "support_interface_speed", "default_acceleration", "outer_wall_acceleration",
  "inner_wall_acceleration", "sparse_infill_acceleration", "top_surface_acceleration",
  "initial_layer_acceleration", "travel_acceleration", "bridge_acceleration",
  // Hot-end temperature. Preserve mode carries the creator's temps over verbatim, and a project
  // sliced for ABS/ASA/PC on a machine with a hotter hot end routinely specifies 290–300 °C — which
  // then rode through into a file claiming to be U1-ready. See U1_CLAMP_AGAINST for the ceiling used.
  "nozzle_temperature", "nozzle_temperature_initial_layer",
]);
// Most clamped keys are capped at the U1 reference's value for the SAME key. Temperature can't be:
// the reference's `nozzle_temperature` (270) is just whatever filament the reference profile happened
// to use, not a limit — clamping to it would wrongly cool a legitimate 275 °C PETG setting. Cap
// against the profile's declared range ceiling instead, which is the one value that actually means
// "don't go above this".
//
// Deliberately no LOWER clamp: `nozzle_temperature_range_low` (240) is likewise filament-specific,
// and a source printing PLA at 190 °C is correct, not out of range.
// What the U1's nozzle can do, as Snapmaker's own presets declare it: the lowest range floor and the
// highest range ceiling across the reference profile and every U1 material preset (PLA 190…PA-CF 300).
// The reference alone says 240–280 because its slots are Generic ABS, so it clamped Snapmaker's own
// PA-CF default (290 °C) to 280, and wrote 240–280 as the declared range of a PLA slot (2026-12-01).
// Preserve and Full Spectrum write this envelope as each slot's declared range (the creator's preserved
// temperature then always sits inside it), and every nozzle clamp caps at its ceiling.
export const U1_NOZZLE_ENVELOPE: { low: number; high: number } = (() => {
  const ref = U1.profile as Record<string, unknown>;
  const lows = [parseFloat(String((ref.nozzle_temperature_range_low as unknown[] | undefined)?.[0] ?? "NaN"))];
  const highs = [parseFloat(String((ref.nozzle_temperature_range_high as unknown[] | undefined)?.[0] ?? "NaN"))];
  for (const p of Object.values(U1_FILAMENT_PRESETS)) {
    lows.push(parseFloat(p.nozzle_temperature_range_low ?? "NaN"));
    highs.push(parseFloat(p.nozzle_temperature_range_high ?? "NaN"));
  }
  return { low: Math.min(...lows.filter(Number.isFinite)), high: Math.max(...highs.filter(Number.isFinite)) };
})();
/** Set each slot's declared nozzle range to the U1 envelope. */
function applyNozzleEnvelope(out: Record<string, unknown>): void {
  const n = Array.isArray(out.filament_colour) ? (out.filament_colour as unknown[]).length : 0;
  if (!n) return;
  out.nozzle_temperature_range_low = Array.from({ length: n }, () => String(U1_NOZZLE_ENVELOPE.low));
  out.nozzle_temperature_range_high = Array.from({ length: n }, () => String(U1_NOZZLE_ENVELOPE.high));
}
const U1_CLAMP_AGAINST: Record<string, string> = {
  nozzle_temperature: "nozzle_temperature_range_high",
  nozzle_temperature_initial_layer: "nozzle_temperature_range_high",
};
// Bambu uses "0" as an auto-sentinel for these filament-slot keys; Orca needs an explicit slot.
const U1_FILAMENT_SLOT_SENTINEL_KEYS = new Set(FEATURE_FILAMENT_KEYS);
// Bambu uses -1 as an inherit/auto sentinel for these; Orca needs a real value.
const U1_NEGATIVE_SENTINEL_KEYS = new Set([
  "raft_first_layer_expansion", "tree_support_wall_count", "prime_tower_lift_height",
]);
// Prime/wipe-tower stability: always take these from the tested U1 reference (e.g. rib wall type)
// even in preserve mode — tower shift/collapse is the #1 officially-documented U1 multicolour failure.
const U1_TOWER_SAFETY_KEYS = new Set(["wipe_tower_wall_type", "prime_tower_brim_width"]);

const refAt = (ref: unknown, i: number): unknown =>
  Array.isArray(ref) ? (ref[i] ?? ref[0]) : ref;
/** Map a scalar-or-array value element-wise against a scalar-or-array reference. */
function mapVal(v: unknown, ref: unknown, fn: (val: unknown, r: unknown) => unknown): unknown {
  return Array.isArray(v) ? v.map((x, i) => fn(x, refAt(ref, i))) : fn(v, refAt(ref, 0));
}
function clampNum(v: unknown, ref: unknown): unknown {
  const n = parseFloat(String(v)), c = parseFloat(String(ref));
  // c <= 0 is an auto/match sentinel in Orca (e.g. overhang speeds), not a real ceiling — don't clamp to it.
  if (!Number.isFinite(n) || !Number.isFinite(c) || c <= 0 || n <= c) return v;
  return typeof v === "string" ? String(c) : c; // preserve the source's JSON type
}
/** Largest numeric element (for reporting an array clamp by its worst-case value). */
function maxNum(v: unknown): number {
  const nums = (Array.isArray(v) ? v : [v]).map((x) => parseFloat(String(x))).filter(Number.isFinite);
  return nums.length ? Math.max(...nums) : NaN;
}

/** Apply the U1 output-safety guards to a preserved config in place. `u1` is the reference profile. */
/** A plain-language record of what the conversion changed — surfaced to the user for trust. */
export type DiffReport = {
  mode: "preserve" | "stamp";
  printerFrom: string | null; // source printer/profile name, if any
  printerTo: string; // U1 profile we targeted
  clamped: { key: string; from: string; to: string }[]; // speeds/accels capped to U1 limits
  sentinelFixed: string[]; // Bambu auto-sentinels (0 / -1 / 0-width / enum) normalised
  towerSafety: string[]; // creator's tower keys overridden with U1-safe values
  droppedForeignKeys: number; // foreign-only profile keys removed
  antiClobber: boolean; // inherits_group blanked / print_settings_id suffixed
  vlhGuard: boolean; // variable-layer-height present → prime tower off / tree→normal supports
  vlhDropped: boolean; // vlhGuard "keep-prime-tower": the variable layer heights were removed instead
  bedShift: { dx: number; dy: number } | null; // model nudged off the U1's excluded bed border
  prusaPaint: boolean; // PrusaSlicer slic3rpe: paint attributes renamed to Orca's paint_* names
  foreignNative: boolean; // foreign producer (Prusa/Creality/…) rewritten so Orca loads it as native
  fullSpectrumMixes: number; // count of Full Spectrum mixed-filament definitions written (0 = off)
  nozzleFit: { key: string; from: string; to: string }[]; // extrusion widths / layer heights refitted to the target nozzle
  highFlow: HighFlowSlot[] | null; // per slot, the High Flow preset it was given (null when High Flow is off)
  untestedProfile: boolean; // target profile is derived, not a real export anyone has printed from
  keptAllColours: number; // >4 pass-through: filaments written out untouched (0 = not this mode)
  filamentBrand: FilamentBrand | null; // relabelled the filament presets (null = kept the author's)
  sourceProcess?: string[]; // PrusaSlicer source: the Orca process/temperature keys taken from its Slic3r_PE.config
  libraryFilaments?: number; // brand "source": slots whose foreign preset name became the U1 library's Generic <type>
  editableText?: number; // Bambu text parts given Orca's editable-text config (slic3rpe:text)
  centred?: boolean; // the plates moved to the middle of the U1's bed
  replated?: number; // build items moved so each keeps its place on its plate on a different-size bed
  recentred?: { dx: number; dy: number }; // a one-plate layout from a bigger bed moved, as one block, onto the U1 bed
};

// ---------- nozzle fit (preserve + Full Spectrum modes) ----------
// `nozzle_diameter` is identity, so a converted file always DECLARES the target's nozzle. Extrusion
// widths and layer heights are process settings, so in preserve mode they arrive from the source — and
// nothing until now reconciled the two. A 0.6-nozzle source converted for a 0.4 U1 produced a file
// claiming a 0.4 nozzle while asking for 0.63 mm extrusions, silently, and that has been true for every
// mismatched source since launch. It became visible while adding U1 nozzle variants, where the mismatch
// is the normal case rather than the unusual one.
//
// The fix is the same rule in both directions: scale the source's nozzle-dependent values by
// target/source, then hold layer height inside the band the reference profile itself declares (20%–80%
// of nozzle — 0.08/0.32 on the 0.4 reference). A matched nozzle changes nothing.
const NOZZLE_FIT_KEYS = new Set([
  "line_width", "initial_layer_line_width", "inner_wall_line_width", "outer_wall_line_width",
  "internal_solid_infill_line_width", "sparse_infill_line_width", "support_line_width",
  "top_surface_line_width", "layer_height", "initial_layer_print_height",
]);
// Machine limits, not preferences: they describe what the installed nozzle can extrude, so they come
// from the target reference rather than the source, whatever the source believed.
const NOZZLE_LIMIT_KEYS = ["max_layer_height", "min_layer_height"];

/** Nozzle diameter declared by a config, or NaN. Per-extruder arrays are uniform on the U1. */
function nozzleOf(cfg: Record<string, unknown> | undefined): number {
  const v = cfg?.nozzle_diameter;
  return parseFloat(String(Array.isArray(v) ? v[0] : v));
}

/**
 * Refit preserved extrusion widths and layer heights from the source's nozzle to the target's, in
 * place. No-op when the two match (the overwhelmingly common case) or when either is unknown.
 */
function applyNozzleFit(
  out: Record<string, unknown>,
  src: Record<string, unknown>,
  ref: Record<string, unknown>,
  diff?: DiffReport,
): void {
  const tgt = nozzleOf(ref), from = nozzleOf(src);
  if (!Number.isFinite(tgt) || !Number.isFinite(from) || tgt <= 0 || from <= 0) return;
  for (const k of NOZZLE_LIMIT_KEYS) if (k in ref) out[k] = ref[k];
  if (Math.abs(tgt - from) < 0.001) return;

  const ratio = tgt / from;
  for (const k of NOZZLE_FIT_KEYS) {
    const v = out[k];
    if (v === undefined || Array.isArray(v)) continue;
    const s = String(v);
    if (s.includes("%")) continue; // already nozzle-relative
    const n = parseFloat(s);
    if (!Number.isFinite(n) || n <= 0) continue;
    let next = Math.round(n * ratio * 100) / 100;
    // Layer height has a floor and a ceiling the extrusion widths don't: too thin won't bond, too thick
    // won't fit under the nozzle. Both bounds are the reference profile's own declared ratios.
    if (k === "layer_height" || k === "initial_layer_print_height") next = fitLayerHeight(n, from, tgt);
    if (next === n) continue;
    out[k] = typeof v === "string" ? String(next) : next;
    diff?.nozzleFit.push({ key: k, from: s, to: String(next) });
  }
}

// PrusaSlicer stores paint data under slic3rpe:* attributes; OrcaSlicer reads the same byte-for-byte
// values under paint_* names (verified against both slicers' Format/3mf source — for ≤16 colours the
// encoding is identical, so translation is a pure attribute rename, no value transform). The unused
// xmlns:slic3rpe namespace decl is harmless to leave behind.
const PRUSA_PAINT_RENAMES: [RegExp, string][] = [
  [/\bslic3rpe:mmu_segmentation=/g, "paint_color="],
  [/\bslic3rpe:custom_supports=/g, "paint_supports="],
  [/\bslic3rpe:custom_seam=/g, "paint_seam="],
  [/\bslic3rpe:fuzzy_skin=/g, "paint_fuzzy_skin="],
];
function renamePrusaPaint(xml: string): string {
  let out = xml;
  for (const [re, to] of PRUSA_PAINT_RENAMES) out = out.replace(re, to);
  // Drop the Prusa namespace decl + any residual slic3rpe:* attrs — their presence makes Orca treat
  // the file as a foreign (Prusa) 3mf and load "geometry only".
  out = out.replace(/\s+xmlns:slic3rpe="[^"]*"/g, "").replace(/\s+slic3rpe:[\w-]+="[^"]*"/g, "");
  return out;
}

// Snapmaker Orca (like mainline OrcaSlicer/Bambu Studio) only fully imports a .3mf — colours, painted
// segmentation, plate/object assignments — when the producer string starts with an accepted prefix
// (its `m_is_bbl_3mf` whitelist). Foreign producers ("PrusaSlicer-2.x", "Creality_Print V6…", Cura,
// etc.) flip that flag false and the file loads "geometry data only" with all colour data dropped.
// Rewriting the <metadata name="Application"> value to an OrcaSlicer- string makes the converted file
// be trusted as a native project. Verified against OrcaSlicer/CrealityPrint Format/bbs_3mf.cpp.
const ORCA_GENERATOR = "OrcaSlicer-2.1.1";
// Snapmaker Orca 2.4 signs its own saves `Snapmaker_Orca-2.4.0`, with an underscore. Without that
// spelling here, a file that had already been through Snapmaker Orca got its producer rewritten.
const TRUSTED_GENERATORS = /^(BambuStudio-|OrcaSlicer-|SnapmakerOrca-|Snapmaker_Orca-)/;
function applicationValue(xml: string): string | null {
  const m = /<metadata\s+name="Application"[^>]*>([^<]*)<\/metadata>/.exec(xml);
  return m ? m[1].trim() : null;
}
/** True if a .model's producer string would make Snapmaker Orca load geometry-only. */
function needsGeneratorFix(xml: string): boolean {
  const app = applicationValue(xml);
  return app !== null && !TRUSTED_GENERATORS.test(app);
}
// Bambu Studio's own whitelist is narrower: it reads a project's settings only when the producer is
// "BambuStudio-…". A U1 or Orca project retargeted for a Bambu printer said "OrcaSlicer-2.1.1", so Bambu
// Studio ignored its whole project config (printer, process, filaments: the CLI showed "current printer ,
// current process " and refused it as "process not compatible with printer", 2026-12-03). An older
// version string, so the app does not warn the file comes from a newer release.
const BAMBU_GENERATOR = "BambuStudio-02.01.01.52";
function forceBambuGenerator(xml: string): string {
  if (applicationValue(xml) === null) {
    // No producer at all (the image tools' flat plate): Bambu Studio treats that as foreign too.
    return xml.replace(/(<model\b[^>]*>)/, `$1<metadata name="Application">${BAMBU_GENERATOR}</metadata>`);
  }
  return xml.replace(/(<metadata\s+name="Application"[^>]*>)[^<]*(<\/metadata>)/g, (_m, open, close) => `${open}${BAMBU_GENERATOR}${close}`);
}
/** A root model whose producer Bambu Studio would not trust, or that names none (it would drop the project's settings). */
function needsBambuGenerator(xml: string): boolean {
  const app = applicationValue(xml);
  return app === null || !/^BambuStudio-/.test(app);
}
/**
 * Orca gives some line widths as a percentage of the nozzle ("100%"); Bambu Studio reads the same keys
 * in millimetres and refused "skeleton_infill_line_width: too large line width 100" (a U1 file
 * retargeted for an X1C, 2026-12-03). Each percentage becomes millimetres of the target nozzle.
 */
export function lineWidthsToMm(o: Record<string, unknown>, nozzle: number): string[] {
  const changed: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (!k.endsWith("_line_width") && k !== "line_width") continue;
    const conv = (x: unknown) => {
      const m = /^\s*(-?\d+(?:\.\d+)?)\s*%\s*$/.exec(String(x));
      return m ? String(Math.round((parseFloat(m[1]) / 100) * nozzle * 1000) / 1000) : x;
    };
    const next = Array.isArray(v) ? v.map(conv) : conv(v);
    if (JSON.stringify(next) !== JSON.stringify(v)) {
      o[k] = next;
      changed.push(k);
    }
  }
  return changed;
}
/**
 * OrcaSlicer's words for settings Bambu Studio has too (s_keys_map_* in both PrintConfig.cpp: OrcaSlicer 2.5.4, Bambu
 * Studio 2.9.2). Studio puts its default in the place of a word it doesn't know, and says so in a notice.
 */
const ORCA_WORDS: Record<string, Record<string, string>> = (() => {
  const pattern = { rectilinear: "zig-zag", "lateral-lattice": "2dlattice" }; // the same pattern under another name
  return {
    sparse_infill_pattern: pattern, top_surface_pattern: pattern, bottom_surface_pattern: pattern,
    internal_solid_infill_pattern: pattern, ironing_pattern: pattern, support_ironing_pattern: pattern,
    // Both read the on/off setting this once was as 1 = ensure_all = enabled and 0 = ensure_moderate = partial.
    ensure_vertical_shell_thickness: { none: "disabled", ensure_moderate: "partial", ensure_all: "enabled" },
    support_style: { organic: "tree_organic" },
    brim_type: { painted: "brim_ears" },
  };
})();
/** And those Studio has nothing for, with the nearest it has. The person is told (warnClosest). */
const ORCA_CLOSEST: Record<string, Record<string, string>> = (() => {
  const solid = { contourconcentric: "concentric", spiralinset: "concentric", onewayrectilinear: "zig-zag", wave: "zig-zag", wavezigzag: "zig-zag", auto: "zig-zag", same: "zig-zag" };
  return {
    sparse_infill_pattern: { ...solid, quartercubic: "cubic", "lateral-honeycomb": "2dlattice", tpmsd: "gyroid", tpmsfk: "gyroid" },
    top_surface_pattern: solid, bottom_surface_pattern: solid, internal_solid_infill_pattern: solid, ironing_pattern: solid, support_ironing_pattern: solid,
    ensure_vertical_shell_thickness: { ensure_critical_only: "partial" },
    support_interface_pattern: { spiralinset: "concentric" },
    seam_position: { aligned_back: "back" },
    fuzzy_skin: { hole: "none" }, // Studio's others would roughen the outside too
    fuzzy_skin_noise_type: { ripple: "classic" },
    brim_type: { leading_edge_only: "outer_only" },
  };
})();
/** Settings with another name. Studio has one filament for all walls and one for all solid layers: the side that shows decides. */
const ORCA_NAMES: Record<string, string> = {
  outer_wall_filament_id: "wall_filament", sparse_infill_filament_id: "sparse_infill_filament", top_surface_filament_id: "solid_infill_filament",
  lateral_lattice_angle_1: "sparse_infill_lattice_angle_1", lateral_lattice_angle_2: "sparse_infill_lattice_angle_2",
};
/** The hidden sides, and the visible one each follows from then on. */
const ORCA_HIDDEN: Record<string, string> = {
  inner_wall_filament_id: "outer_wall_filament_id", internal_solid_filament_id: "top_surface_filament_id", bottom_surface_filament_id: "top_surface_filament_id",
};
const orcaNamesDiffer = (get: (k: string) => unknown): boolean =>
  Object.entries(ORCA_HIDDEN).some(([k, shown]) => get(k) != null && Number(get(k)) !== Number(get(shown) ?? 0));

/** One value in Studio's words. `ears`: in OrcaSlicer "brim_ears" places them itself; in Studio they are the painted ones. */
function bambuWord(key: string, value: string, ears: boolean): { value: string; closest: boolean } {
  const near = ears && key === "brim_type" && value === "brim_ears" ? "auto_brim" : ORCA_CLOSEST[key]?.[value];
  return near ? { value: near, closest: true } : { value: ORCA_WORDS[key]?.[value] ?? value, closest: false };
}

/** A parsed project config in Studio's words, in place. Returns whether something only has a near match. */
function bambuWords(o: Record<string, unknown>, ears: boolean): boolean {
  let closest = orcaNamesDiffer((k) => o[k]);
  for (const k of new Set([...Object.keys(ORCA_WORDS), ...Object.keys(ORCA_CLOSEST)]))
    if (o[k] != null) o[k] = mapVal(o[k], null, (v) => {
      const w = bambuWord(k, String(v), ears);
      closest ||= w.closest;
      return w.value === String(v) ? v : w.value;
    });
  for (const [from, to] of Object.entries(ORCA_NAMES)) if (o[from] != null) { o[to] = o[from]; delete o[from]; }
  for (const k of Object.keys(ORCA_HIDDEN)) delete o[k];
  if (Array.isArray(o.different_settings_to_system))
    o.different_settings_to_system = o.different_settings_to_system.map((v) => [...new Set(String(v ?? "").split(";").filter((k) => !(k in ORCA_HIDDEN)).map((k) => ORCA_NAMES[k] ?? k))].join(";"));
  return closest;
}

/** The same for the settings of objects, parts and height ranges: <metadata key value/> and <option opt_key>value</option>. */
function bambuWordsXml(xml: string, ears: boolean): { xml: string; closest: boolean } {
  let closest = false;
  const one = (whole: string, a: string, key: string, b: string, value: string, c: string) => {
    if (key in ORCA_HIDDEN) return "";
    const w = bambuWord(key, value, ears);
    closest ||= w.closest;
    return w.value === value && !(key in ORCA_NAMES) ? whole : `${a}${ORCA_NAMES[key] ?? key}${b}${w.value}${c}`;
  };
  const out = xml.replace(/<(object|part|range)\b[^>]*>[\s\S]*?(?=<\/(?:object|part|range)>|<part\b)/g, (block) => {
    const at = new Map([...block.matchAll(/key="([^"]+)"(?:\s+value="|\s*>\s*)([^"<]*)/g)].map((m) => [m[1], m[2]]));
    closest ||= orcaNamesDiffer((k) => at.get(k));
    return block
      .replace(/(<metadata key=")([^"]+)(" value=")([^"]*)("\/>)/g, one)
      .replace(/(<option\s+opt_key=")([^"]+)("\s*>)([^<]*)(<\/option>)/g, one);
  });
  return { xml: out, closest };
}

/**
 * The other way round: Bambu Studio's words for OrcaSlicer and what is built on it (the same lists in Snapmaker Orca 2.4.3,
 * Creality Print 7.3.3 and ElegooSlicer 1.5.3). They read "zig-zag" themselves. Creality Print still says "zig-zag" and
 * doesn't know "rectilinear".
 */
const PATTERN_KEYS = ["sparse_infill_pattern", "top_surface_pattern", "bottom_surface_pattern", "internal_solid_infill_pattern", "ironing_pattern", "support_ironing_pattern"];
const STUDIO_WORDS: Record<string, Record<string, string>> = {
  ...Object.fromEntries(PATTERN_KEYS.map((k) => [k, { "2dlattice": "lateral-lattice", globalmonotonicline: "monotonicline", ironingarchimedeanspiral: "concentric" }])),
  ensure_vertical_shell_thickness: { disabled: "none", partial: "ensure_moderate", enabled: "ensure_all" },
  support_style: { tree_organic: "organic" },
};
const STUDIO_NAMES: Record<string, string> = { sparse_infill_lattice_angle_1: "lateral_lattice_angle_1", sparse_infill_lattice_angle_2: "lateral_lattice_angle_2" };
/** The file's settings in those words, project and objects alike. A file without any keeps its bytes. */
function orcaWords(entries: Record<string, Uint8Array>, machine: Machine | undefined): Record<string, Uint8Array> {
  const main = Object.entries(entries).find(([p]) => /^\/?3D\/3dmodel\.model$/i.test(p))?.[1];
  const ears = !!main && orcaEars(strFromU8(main)), creality = machine?.vendor === "Creality";
  const word = (k: string, v: string) => (k === "brim_type" && v === "brim_ears" && !ears ? "painted" : creality && v === "rectilinear" && PATTERN_KEYS.includes(k) ? "zig-zag" : STUDIO_WORDS[k]?.[v] ?? v);
  const out = { ...entries };
  for (const [path, data] of Object.entries(entries)) {
    const base = (path.split("/").pop() ?? "").toLowerCase();
    if (base === "project_settings.config") {
      let o: Record<string, unknown>;
      try { o = parseProjectConfig(data); } catch { continue; }
      const before = JSON.stringify(o);
      for (const k of [...Object.keys(STUDIO_WORDS), "brim_type"]) if (o[k] != null) o[k] = mapVal(o[k], null, (v) => (typeof v === "string" ? word(k, v) : v));
      for (const [from, to] of Object.entries(STUDIO_NAMES)) if (o[from] != null) { o[to] ??= o[from]; delete o[from]; }
      if (Array.isArray(o.different_settings_to_system))
        o.different_settings_to_system = o.different_settings_to_system.map((v) => (typeof v === "string" ? v.split(";").map((k) => STUDIO_NAMES[k] ?? k).join(";") : v));
      if (JSON.stringify(o) !== before) out[path] = strToU8(JSON.stringify(o, null, 4));
    } else if (base === "model_settings.config" || base === "layer_config_ranges.xml") {
      const src = strFromU8(data), one = (_: string, a: string, k: string, b: string, v: string, c: string) => `${a}${STUDIO_NAMES[k] ?? k}${b}${word(k, v)}${c}`;
      const xml = src
        .replace(/(<metadata key=")([^"]+)(" value=")([^"]*)(")/g, one)
        .replace(/(<option\s+opt_key=")([^"]+)("\s*>)([^<]*)(<\/option>)/g, one);
      if (xml !== src) out[path] = strToU8(xml);
    }
  }
  return out;
}

/** Every target takes this, in mm. A project can name 2.85 mm filament (Bambu's TPU for the H3C, older printers). */
const FILAMENT_DIAMETER = "1.75";
const isThick = (mm: unknown): boolean => Number(mm) > 2.4;
/**
 * What was measured or tuned with the thick filament, with OrcaSlicer's and Bambu Studio's own defaults. Its numbers don't hold
 * for thin filament: too much plastic, or faster than it melts.
 */
const THICK_TUNED: Record<string, string> = {
  filament_diameter: FILAMENT_DIAMETER, filament_flow_ratio: "1", filament_max_volumetric_speed: "2", filament_adaptive_volumetric_speed: "0",
  enable_pressure_advance: "0", pressure_advance: "0.02", adaptive_pressure_advance: "0", adaptive_pressure_advance_overhangs: "0", adaptive_pressure_advance_bridges: "0",
  filament_multitool_ramming_flow: "2", filament_multitool_ramming_volume: "0", filament_ramming_volumetric_speed: "-1", filament_flush_volumetric_speed: "0",
};
/**
 * The project with 1.75 mm filament in the slots that name a thicker one: for the U1 with Snapmaker's values for that
 * material, for others with the slicer's defaults. The person is told (warnThickFilament). `thick`: was there any?
 */
function thinFilaments(entries: Record<string, Uint8Array>, machine: Machine): { entries: Record<string, Uint8Array>; thick: boolean } {
  const out = { ...entries };
  let thick = false;
  for (const [path, data] of Object.entries(entries)) {
    const base = (path.split("/").pop() ?? "").toLowerCase();
    if (base === "slic3r_pe.config") { // its filament settings aren't carried over
      const mm = /^;?\s*filament_diameter\s*=\s*(.+)$/m.exec(strFromU8(data))?.[1];
      if (mm?.split(",").some(isThick)) thick = true;
    }
    if (base !== "project_settings.config" && !/^filament_settings_\d+\.config$/.test(base)) continue;
    let o: Record<string, unknown>;
    try { o = JSON.parse(strFromU8(data)) as Record<string, unknown>; } catch { continue; }
    const mm = Array.isArray(o.filament_diameter) ? o.filament_diameter : o.filament_diameter == null ? [] : [o.filament_diameter];
    const names = Array.isArray(o.filament_settings_id) ? o.filament_settings_id.map(String) : [];
    if (base !== "project_settings.config") {
      if (mm.some(isThick)) { delete out[path]; thick = true; } // the maker's own preset for it
      continue;
    }
    const types = Array.isArray(o.filament_type) ? o.filament_type.map(String) : [];
    const n = Math.max(Array.isArray(o.filament_colour) ? o.filament_colour.length : 0, names.length, types.length, 1);
    const self = Array.isArray(o.filament_self_index) ? o.filament_self_index.map((v) => Number(v) - 1) : [];
    // Which filament an entry of a list belongs to; -1 when that can't be told.
    const owner = (i: number, len: number) => (len === n ? i : len === self.length ? self[i] : len % n === 0 ? Math.floor(i / (len / n)) : -1);
    // A short project may name the preset only: "Bambu TPU 75A(2.85mm) @BBL H3C".
    const slots = new Set(mm.length ? mm.flatMap((v, i) => (isThick(v) ? [owner(i, mm.length)] : [])) : names.flatMap((v, i) => (/\b2\.85\s*mm\b/i.test(v) ? [i] : [])));
    if (!slots.size) continue;
    thick = true;
    const value = (k: string, slot: number) => (isU1Reference(machine) ? u1FilamentPreset(types[slot])?.[k] ?? [machine.profile?.[k]].flat()[0] : undefined) ?? THICK_TUNED[k];
    const changed: string[] = [];
    for (const k of Object.keys(THICK_TUNED)) {
      const v = o[k];
      if (v == null) continue;
      changed.push(k);
      o[k] = Array.isArray(v) ? v.map((x, i) => { const s = owner(i, v.length); return s < 0 || slots.has(-1) || slots.has(s) ? value(k, Math.max(s, 0)) : x; }) : value(k, 0);
    }
    // The H3C's hotend for it: no printer that takes 1.75 mm has one.
    if (Array.isArray(o.filament_extruder_variant)) o.filament_extruder_variant = o.filament_extruder_variant.map((v) => String(v).replace(/\bTPU285$/, "Standard"));
    // [process, one per filament, printer]: what the slicer must keep over a preset of the same name.
    const diffs = o.different_settings_to_system;
    if (Array.isArray(diffs)) o.different_settings_to_system = diffs.map((v, i) => (i > 0 && i <= n && slots.has(i - 1) ? [...new Set([...String(v ?? "").split(";"), ...changed])].filter(Boolean).join(";") : v));
    out[path] = strToU8(JSON.stringify(o, null, 4));
  }
  return { entries: out, thick };
}

/** Patterns Bambu Studio accepts at 100% sparse infill (its top_surface_pattern list, PrintConfig.cpp 2.9.2). */
const BAMBU_SOLID_PATTERNS = new Set(["concentric", "zig-zag", "monotonic", "monotonicline", "globalmonotonicline", "alignedrectilinear", "hilbertcurve", "archimedeanchords", "octagramspiral"]);
/** Bambu Studio 2.4 and later print every wall/infill in the filament the PROJECT names here; 0 is each object's own. */
const BAMBU_FEATURE_FILAMENT_KEYS = ["wall_filament", "sparse_infill_filament", "solid_infill_filament"];
/**
 * What an Orca-family config needs to mean the same thing in Bambu Studio (U1 or Orca files retargeted
 * for a Bambu printer; each found by Bambu Studio 2.9.2's CLI refusing or misreading a real file,
 * 2026-12-03): percentage line widths → mm; the U1's ooze prevention off (a single nozzle
 * refuses it with a prime tower); a 100% infill pattern Bambu rejects
 * ("cubic doesn't work at 100% density": lithophanes, full colour) → zig-zag, its rectilinear.
 * `fromBambu`: the source is Bambu Studio's own (namesFeatureFilaments).
 */
export function bambuCompat(o: Record<string, unknown>, nozzle: number, fromBambu: boolean): string[] {
  const changed = lineWidthsToMm(o, nozzle);
  if (!fromBambu) {
    // The U1 keeps its idle heads warm (ooze_prevention 1); a single-nozzle Bambu refuses it with a
    // prime tower: "Ooze prevention is currently not supported with the prime tower enabled".
    if (o.ooze_prevention != null && !/^(0|false)$/i.test(String(o.ooze_prevention))) { o.ooze_prevention = "0"; changed.push("ooze_prevention"); }
  }
  if (/^\s*100(\.0+)?\s*%?\s*$/.test(String(o.sparse_infill_density ?? "")) && o.sparse_infill_pattern != null && !BAMBU_SOLID_PATTERNS.has(String(o.sparse_infill_pattern))) {
    o.sparse_infill_pattern = "zig-zag";
    changed.push("sparse_infill_pattern");
  }
  return changed;
}
/** OrcaSlicer's own mark, however its attributes are quoted or ordered. */
const ORCA_TAG = /<metadata\b[^>]*?\sname\s*=\s*["']OrcaSlicer["']/;
/** Does "brim_ears" mean OrcaSlicer's own here? Not after "BambuStudio-" with its four-part version and no OrcaSlicer mark. */
const orcaEars = (mainXml: string): boolean => ORCA_TAG.test(mainXml) || !/^BambuStudio-\d\d\.\d\d\.\d\d\.\d\d$/.test(applicationValue(mainXml) ?? "");
/**
 * Does a filament this PROJECT names for walls or infill count? Only in Bambu Studio 2.4.0 and later. Before that, and in
 * Snapmaker Orca (2.4.3 sliced) and OrcaSlicer up to 2.3, the object's own filament goes first and the project's is not
 * used: it says 1 by default, or whatever slot filament 1 was moved to. Kept, Bambu Studio 2.9 printed all in one filament.
 * An object or part that names one is a choice in all of them, 1 included (sliced), so those are never touched.
 *
 * OrcaSlicer signs "BambuStudio-…" too: with its own three-part version (2.3.0) up to 2.3.1 at least, then with an OrcaSlicer
 * tag beside it. And a file we converted for another make keeps the signature, so the printer has to be a Bambu as well.
 */
export function namesFeatureFilaments(mainXml: string, printerModel: string | undefined): boolean {
  const v = /^BambuStudio-(\d\d)\.(\d\d)\.\d\d\.\d\d$/.exec(applicationValue(mainXml) ?? "");
  return !!v && (+v[1] > 2 || (+v[1] === 2 && +v[2] >= 4)) && /^Bambu Lab/.test(printerModel ?? "") && !ORCA_TAG.test(mainXml);
}
/** bambuCompat for model_settings.config's per-object/per-part <metadata key value> overrides. */
function bambuCompatSettingsXml(xml: string, nozzle: number, fromBambu: boolean): string {
  return xml.replace(/<(object|part)\b[^>]*>[\s\S]*?(?=<\/(?:object|part)>|<part\b)/g, (block) => {
    const o: Record<string, unknown> = {};
    for (const m of block.matchAll(/<metadata key="([^"]+)" value="([^"]*)"\/>/g)) o[m[1]] = m[2];
    const before = JSON.stringify(o);
    bambuCompat(o, nozzle, fromBambu);
    if (JSON.stringify(o) === before) return block;
    return block.replace(/(<metadata key="([^"]+)" value=")([^"]*)("\/>)/g, (m, a, k, _v, z) => (k in o ? `${a}${String(o[k])}${z}` : m));
  });
}
function forceOrcaGenerator(xml: string): string {
  return xml.replace(
    /(<metadata\s+name="Application"[^>]*>)[^<]*(<\/metadata>)/g,
    (_m, open, close) => `${open}${ORCA_GENERATOR}${close}`,
  );
}

// ---------- editable text (Bambu text_info → Orca's slic3rpe:text) ----------
// Bambu Studio keeps a text part's parameters in model_settings.config as <text_info …/> on the part.
// OrcaSlicer and Snapmaker Orca read that element and DISCARD it: the import body is commented out
// under "TODO: Orca: support legacy text info" (src/libslic3r/Format/bbs_3mf.cpp,
// _handle_start_text_info_item, in Snapmaker/OrcaSlicer v2.4.1 and upstream main, 2026-11-30). So a
// Bambu text arrived as a plain mesh part, whoever converted it (Turki, 2026-11-30).
//
// Orca's own text is the pair it writes after a part's metadata (same file, same function family):
//   <slic3rpe:shape scale depth use_surface transform/>   the emboss: depth, surface, the fix matrix
//   <slic3rpe:text text style_name font_descriptor … line_height …/>   the text and its font
// With them, Orca loads the part as an editable text volume; proved by its CLI re-export writing
// them back. text_info stays: Bambu Studio still reads it, and Orca ignores it whichever comes first.
// Ours go AFTER it, so Orca's "both found" warning (which only fires when the new form comes first)
// never fires.
//
// `transform` is what Orca writes itself (create_fix): a translation to the centre of the part's
// mesh, in the mesh's own coordinates. The mesh lives in the object file the main model's
// <component objectid="<part id>"> points at; found with indexOf, not a regex over the file
// (regex-on-file-text blows up on crafted input, see the memory "regex on file text").
const ORCA_TEXT_TAG = "slic3rpe:text";

/** Attributes of one small XML start tag. Only ever given a single tag, never a whole file. */
function tagAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) out[m[1]] = m[2];
  return out;
}

/** One <layer …> of custom_gcode_per_layer.xml. A quoted value may hold ">". */
const LAYER_TAG = /<layer\b(?:"[^"]*"|[^"<>])*>/g;
/** The text from the first place `mark` stands. */
const fromFirst = (xml: string, mark: string): string => {
  const i = xml.indexOf(mark);
  return i < 0 ? "" : xml.slice(i);
};

/** Where each `<object id=…>` of a text begins, looked up once: a plate of 10,000 objects asks for every one. Forgotten when this run ends. */
const objectIndexes = new Map<string, Map<string, number>>();
function objectIndex(xml: string): Map<string, number> {
  let at = objectIndexes.get(xml);
  if (!at) {
    if (!objectIndexes.size) queueMicrotask(() => objectIndexes.clear());
    at = new Map();
    for (let i = xml.indexOf("<object id="); i >= 0; i = xml.indexOf("<object id=", i + 1)) {
      const q = xml[i + 11], end = xml.indexOf(q, i + 12);
      if ((q !== '"' && q !== "'") || end < 0) continue;
      const key = xml.slice(i + 11, end);
      if (!at.has(key)) at.set(key, i);
    }
    objectIndexes.set(xml, at);
  }
  return at;
}
/** The text between `<object id="id"` and its `</object>`. */
function objectById(xml: string, id: string): string | null {
  const at = objectIndex(xml), start = at.get(`"${id}`) ?? at.get(`'${id}`);
  if (start === undefined) return null;
  const end = xml.indexOf("</object>", start);
  return xml.slice(start, end < 0 ? undefined : end);
}

/** Centre of a mesh's bounding box, scanning `<vertex x= y= z=` with indexOf. */
function meshCentre(objectXml: string): [number, number, number] | null {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let i = 0, n = 0;
  for (;;) {
    i = objectXml.indexOf("<vertex", i);
    if (i < 0) break;
    const close = objectXml.indexOf(">", i);
    if (close < 0) break;
    const a = tagAttrs(objectXml.slice(i, close + 1));
    const v = [parseFloat(a.x), parseFloat(a.y), parseFloat(a.z)];
    if (v.every(Number.isFinite)) {
      for (let k = 0; k < 3; k++) { if (v[k] < lo[k]) lo[k] = v[k]; if (v[k] > hi[k]) hi[k] = v[k]; }
      n++;
    }
    i = close + 1;
  }
  return n ? [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as [number, number, number] : null;
}

/** Where a model_settings object's part keeps its mesh: the component's object file, else the main model. */
function partMeshXml(entries: Record<string, Uint8Array>, mainXml: string, objectId: string, partId: string): string | null {
  const obj = objectById(mainXml, objectId);
  let file = mainXml;
  if (obj) {
    const j = obj.indexOf(`objectid="${partId}"`);
    if (j >= 0) {
      const s0 = obj.lastIndexOf("<component", j), s1 = obj.indexOf(">", j);
      const a = tagAttrs(obj.slice(s0, s1 + 1));
      const path = (a["p:path"] ?? a.path ?? "").replace(/^\//, "");
      if (path) {
        const key = Object.keys(entries).find((k) => k.replace(/^\//, "").toLowerCase() === path.toLowerCase());
        if (key) file = strFromU8(entries[key]);
      }
    }
  }
  return objectById(file, partId);
}

const fmt = (x: number) => String(Math.round(x * 1e6) / 1e6);

/** One part's Orca text pair, from its Bambu text_info attributes. */
function orcaTextPair(info: Record<string, string>, centre: [number, number, number] | null): string {
  const surface = parseInt(info.surface_type ?? info.is_surface_text ?? "0", 10) || 0;
  const shape = [
    `<slic3rpe:shape scale="1"`,
    `depth="${info.thickness ?? "1"}"`,
    surface ? `use_surface="1"` : "",
    `transform="1 0 0 0 1 0 0 0 1 ${(centre ?? [0, 0, 0]).map(fmt).join(" ")}"`,
    "/>",
  ].filter(Boolean).join(" ");
  const font = info.font_name ?? "";
  const boldness = parseFloat(info.boldness ?? "0"), skew = parseFloat(info.skew ?? "0");
  const text = [
    `<${ORCA_TEXT_TAG} text="${info.text ?? ""}"`, // already XML-escaped in the source attribute
    `style_name="${info.style_name ?? ""}"`,
    `font_descriptor="${font}" font_descriptor_type="undefined"`,
    `line_height="${info.font_size ?? "10"}"`,
    Math.abs(boldness) > 1e-6 ? `boldness="${info.boldness}"` : "",
    Math.abs(skew) > 1e-6 ? `skew="${info.skew}"` : "",
    surface === 3 ? `per_glyph="1"` : "", // Bambu's per-character surface text
    `horizontal="center" vertical="middle"`,
    font ? `family="${font}"` : "",
    info.italic === "1" ? `style="italic"` : "",
    info.bold === "1" ? `weight="bold"` : "",
    "/>",
  ].filter(Boolean).join(" ");
  return `${shape}\n      ${text}`;
}

/**
 * Give every Bambu text part in a model_settings.config Orca's editable-text pair (see above). Parts
 * that already carry slic3rpe:text are left alone. Returns the new XML and how many parts gained it.
 */
export function addOrcaEditableText(settingsXml: string, entries: Record<string, Uint8Array>): { xml: string; count: number } {
  if (!settingsXml.includes("<text_info")) return { xml: settingsXml, count: 0 };
  const mainKey = Object.keys(entries).find((k) => /(^|\/)3dmodel\.model$/i.test(k));
  const mainXml = mainKey ? strFromU8(entries[mainKey]) : "";
  let out = "", i = 0, count = 0, objectId = "";
  for (;;) {
    const t = settingsXml.indexOf("<text_info", i);
    if (t < 0) break;
    const tEnd = settingsXml.indexOf(">", t);
    if (tEnd < 0) break;
    // The part and object this text_info sits in.
    const partStart = settingsXml.lastIndexOf("<part ", t);
    const objStart = settingsXml.lastIndexOf("<object ", t);
    const partEnd = settingsXml.indexOf("</part>", t);
    const partTag = partStart >= 0 ? settingsXml.slice(partStart, settingsXml.indexOf(">", partStart) + 1) : "";
    objectId = objStart >= 0 ? tagAttrs(settingsXml.slice(objStart, settingsXml.indexOf(">", objStart) + 1)).id ?? "" : "";
    const partId = tagAttrs(partTag).id ?? "";
    const already = partEnd >= 0 && settingsXml.slice(partStart, partEnd).includes(`<${ORCA_TEXT_TAG}`);
    out += settingsXml.slice(i, tEnd + 1);
    if (!already && partId) {
      const mesh = mainXml ? partMeshXml(entries, mainXml, objectId, partId) : null;
      out += "\n      " + orcaTextPair(tagAttrs(settingsXml.slice(t, tEnd + 1)), mesh ? meshCentre(mesh) : null);
      count++;
    }
    i = tEnd + 1;
  }
  return { xml: out + settingsXml.slice(i), count };
}

/** Parse the filament palette from a PrusaSlicer Slic3r_PE.config (INI; keys are `; key = a;b;c`).
 *  Prusa files carry no project_settings.config, so this is where their colours/types come from. */
function readPrusaPalette(entries: Record<string, Uint8Array>): { colours: string[]; types: string[] } | null {
  for (const [path, data] of Object.entries(entries)) {
    if ((path.split("/").pop() ?? "").toLowerCase() !== "slic3r_pe.config") continue;
    const text = strFromU8(data);
    const grab = (key: string): string[] => {
      const m = text.match(new RegExp(`^;?\\s*${key}\\s*=\\s*(.+)$`, "m"));
      return m ? m[1].trim().split(/[;,]/).map((s) => s.trim()).filter(Boolean) : [];
    };
    // PrusaSlicer MMU painting references EXTRUDERS, so the true per-color palette is often in
    // extruder_colour — filament_colour may be left at a single default (e.g. all #FF8000). Use
    // whichever has real variety.
    const fc = grab("filament_colour").map(normalizeHex);
    const ec = grab("extruder_colour").map(normalizeHex);
    const distinct = (a: string[]) => new Set(a).size;
    const colours = distinct(fc) >= 2 ? fc : distinct(ec) >= 2 ? ec : fc.length ? fc : ec;
    if (colours.length) return { colours, types: grab("filament_type") };
  }
  return null;
}

/** True if any .model carries PrusaSlicer paint attributes (slic3rpe:*). */
function hasPrusaPaint(entries: Record<string, Uint8Array>): boolean {
  for (const [path, data] of Object.entries(entries)) {
    if (path.toLowerCase().endsWith(".model") && strFromU8(data).includes("slic3rpe:")) return true;
  }
  return false;
}

/** First corner of a printable_area list, e.g. "0.5x1" → [0.5, 1]; defaults to [0,0]. */
export function bedOrigin(area: unknown): [number, number] {
  const c = String((Array.isArray(area) ? area[0] : "") ?? "").split("x").map(Number);
  return [Number.isFinite(c[0]) ? c[0] : 0, Number.isFinite(c[1]) ? c[1] : 0];
}

// ---------- multi-plate layouts on a different bed size ----------
// Bambu Studio and Orca store every build item in ONE coordinate space, with plate k drawn at an origin
// the slicer computes from the BED SIZE: column/row × (bed × 1.2), in a grid of ceil-ish(sqrt(plates))
// columns (Snapmaker/OrcaSlicer v2.4.1 src/slic3r/GUI/PartPlate.cpp: compute_shape_position,
// plate_stride_x/y with LOGICAL_PART_PLATE_GAP = 1/5; PartPlate.hpp compute_colum_count). An item's
// place ON its plate is its global position minus that origin. Converting a 256 mm Bambu file for the
// 270 mm U1 moved every origin after the first by 16.8 mm per column or row, so each later plate's
// parts slid against its bed and its wipe tower. Business Card BC001's plate 4 then failed to slice:
// "gcode path conflicts found between WipeTower and BCNFC (1).stl" (2026-11-30). Bambu slices it fine.
// The fix moves each item by how much its plate's origin moves, so it keeps its place on the plate.

/** Width and depth of a printable_area polygon ("0x0", "256x0", …), or null. */
export function bedSize(area: unknown): [number, number] | null {
  if (!Array.isArray(area) || area.length < 3) return null;
  const pts = area.map((p) => String(p).split("x").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
  if (pts.length < 3) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
}

/** The plates of a model_settings.config: plater_id and its build items as "objectid#instance". */
function parsePlates(settingsXml: string): { id: number; inst: string[] }[] {
  const plates: { id: number; inst: string[] }[] = [];
  let i = 0;
  for (;;) {
    const a = settingsXml.indexOf("<plate>", i);
    if (a < 0) break;
    const b = settingsXml.indexOf("</plate>", a);
    if (b < 0) break;
    const block = settingsXml.slice(a, b);
    const id = parseInt(/key="plater_id"\s+value="(\d+)"/.exec(block)?.[1] ?? "", 10);
    const inst: string[] = [];
    for (const m of block.matchAll(/<model_instance>([\s\S]*?)<\/model_instance>/g)) {
      const o = /key="object_id"\s+value="(\d+)"/.exec(m[1])?.[1];
      const n = /key="instance_id"\s+value="(\d+)"/.exec(m[1])?.[1] ?? "0";
      if (o) inst.push(`${o}#${n}`);
    }
    if (Number.isFinite(id)) plates.push({ id, inst });
    i = b + 8;
  }
  return plates;
}

/** Change a build item's transform in place. An item without one stands at the origin. */
function moveItem(tag: string, f: (v: string[]) => void): string {
  const at = /\btransform="/.test(tag) ? tag : tag.replace(/\s*\/?>$/, (end) => ` transform="1 0 0 0 1 0 0 0 1 0 0 0"${end}`);
  return at.replace(/(\btransform=")([^"]+)(")/, (m, a, t, c) => {
    const v = t.trim().split(/\s+/);
    if (v.length < 12) return m;
    f(v);
    return `${a}${v.join(" ")}${c}`;
  });
}
/** Move a main model's <build> items by layoutOnBed's shifts (the n-th item of an object is its instance n). */
function replateBuildItems(xml: string, shifts: Map<string, [number, number]>): { xml: string; moved: number } {
  if (!shifts.size) return { xml, moved: 0 };
  const seen = new Map<string, number>();
  let moved = 0;
  const out = xml.replace(/<item\b[^>]*>/g, (tag) => {
    const id = /\bobjectid="(\d+)"/.exec(tag)?.[1];
    if (!id) return tag;
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    const d = shifts.get(`${id}#${n}`);
    if (!d) return tag;
    return moveItem(tag, (v) => {
      v[9] = fmt(parseFloat(v[9]) + d[0]);
      v[10] = fmt(parseFloat(v[10]) + d[1]);
      moved++;
    });
  });
  return { xml: out, moved };
}

/** Shift every build-item placement by (dx,dy) — the translation is the last 3 values of an
 *  `<item transform>`. Skips multi-plate layouts (coords > 400mm). Returns whether it changed anything. */
// ---------- a one-plate layout from a bigger bed ----------
// A PrusaSlicer project laid out on a Prusa XL (360 mm) or a Bambu H2D (350 mm) keeps its positions, so
// parts land partly or fully off the U1's 270 mm bed: they hang off the plate in Snapmaker Orca, and
// upstream OrcaSlicer 2.5.1 refuses the file (CLI_OBJECTS_PARTLY_INSIDE / CLI_NO_SUITABLE_OBJECTS: the
// articulated T-rex reached y = 308, the dragon 286; 2026-11-30). When the whole arrangement fits on
// the bed, it moves as ONE block to the bed's centre, so the parts keep their places relative to each
// other. Only a file that doesn't say which bed it was laid out on: with a known one, see layoutOnBed.

type M12 = number[];
const IDENTITY: M12 = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
function parseM12(t: string | undefined): M12 {
  const v = (t ?? "").trim().split(/\s+/).map(Number);
  return v.length >= 12 && v.every(Number.isFinite) ? v.slice(0, 12) : IDENTITY;
}
/** 3MF row-vector transform: p' = p · M (translation in m[9..11]). */
function applyM12(m: M12, x: number, y: number, z: number): [number, number, number] {
  return [x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]];
}
/** Each `<vertex x= y= z=` of a mesh, scanned with indexOf (no regex over file text). */
function eachVertex(xml: string, f: (x: number, y: number, z: number) => void): void {
  let i = 0;
  for (;;) {
    i = xml.indexOf("<vertex", i);
    if (i < 0) return;
    const close = xml.indexOf(">", i);
    if (close < 0) return;
    const a = tagAttrs(xml.slice(i, close + 1));
    const x = parseFloat(a.x), y = parseFloat(a.y), z = parseFloat(a.z);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) f(x, y, z);
    i = close + 1;
  }
}
type ItemBox = { key: string; box: [number, number, number, number]; z: [number, number]; strips?: Box4[] };
/**
 * A shape seen from above as boxes side by side: its convex outline in strips of a few mm. They cover all of it, and
 * leave out the corners of its box that a round or slanted part doesn't reach.
 */
export function outlineStrips(points: [number, number][], strips = 64): Box4[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const side = (list: [number, number][]) => {
    const h: [number, number][] = [];
    for (const p of list) {
      while (h.length > 1) {
        const a = h[h.length - 2], b = h[h.length - 1];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        h.pop();
      }
      h.push(p);
    }
    return h.slice(0, -1);
  };
  const hull = pts.length > 1 ? [...side(pts), ...side(pts.reverse())] : pts;
  if (!hull.length) return [];
  const ys = hull.map((p) => p[1]), y0 = Math.min(...ys), step = (Math.max(...ys) - y0) / strips;
  return Array.from({ length: step ? strips : 1 }, (_, i): Box4 => {
    const a = y0 + i * step, b = i === strips - 1 ? Math.max(...ys) : a + step, xs: number[] = [];
    hull.forEach((p, k) => {
      const q = hull[(k + 1) % hull.length];
      if (p[1] >= a && p[1] <= b) xs.push(p[0]);
      for (const y of [a, b]) if (p[1] !== q[1] && (p[1] - y) * (q[1] - y) <= 0) xs.push(p[0] + ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]));
    });
    return [Math.min(...xs), a, Math.max(...xs), b];
  });
}
/** Per object of a Slic3r_PE_model.config: its volumes' triangle ranges and how many settings it has. */
type PrusaParts = Map<string, { vols: { first: number; last: number; model: boolean }[]; settings: number }>;
/**
 * XY box of each printable build item's mesh as placed, components resolved (one level, as Bambu,
 * Orca and PrusaSlicer write them), keyed "objectid#n" like replateBuildItems. `all`: also the items that aren't printed, and an item whose mesh
 * can't be read whole is left out instead of measured in part. `outline`: with each item's outlineStrips.
 * `pick`: only the objects, and of each only the parts, it says yes to.
 */
function itemBoxes(entries: Record<string, Uint8Array>, mainXml: string, prusa?: PrusaParts, all = false, outline = false, pick?: (object: string, part?: string) => boolean): ItemBox[] {
  const b = mainXml.indexOf("<build"), e = mainXml.indexOf("</build>", b);
  if (b < 0 || e < 0) return [];
  const files = new Map<string, string>();
  const fileText = (path: string): string | null => {
    const want = path.replace(/^\//, "").toLowerCase();
    if (!files.has(want)) {
      const key = Object.keys(entries).find((k) => k.replace(/^\//, "").toLowerCase() === want);
      files.set(want, key ? strFromU8(entries[key]) : "");
    }
    return files.get(want) || null;
  };
  // Per object: its vertices in object space (components applied), cached across instances.
  const local = new Map<string, number[]>(), partly = new Set<string>();
  const verticesOf = (id: string): number[] => {
    const hit = local.get(id);
    if (hit) return hit;
    const out: number[] = [];
    const obj = objectById(mainXml, id);
    if (obj) {
      if (obj.includes("<mesh")) {
        // A hole, modifier or support blocker prints nothing: only the model parts' corners count.
        const vols = prusa?.get(id)?.vols ?? [];
        let keep: Set<number> | null = null;
        if (vols.some((v) => !v.model)) {
          keep = new Set();
          let t = 0;
          for (const m of obj.matchAll(/<triangle\b[^>]*>/g)) {
            if (vols.some((v) => v.model && t >= v.first && t <= v.last)) for (const v of m[0].matchAll(/\bv[123]="(\d+)"/g)) keep.add(+v[1]);
            t++;
          }
        }
        let n = 0;
        eachVertex(obj, (x, y, z) => { if (!keep || keep.has(n)) out.push(x, y, z); n++; });
      }
      let i = 0;
      for (;;) {
        i = obj.indexOf("<component", i);
        if (i < 0) break;
        const close = obj.indexOf(">", i);
        if (close < 0) break;
        const a = tagAttrs(obj.slice(i, close + 1));
        i = close + 1;
        if (pick && a.objectid && !pick(id, a.objectid)) continue;
        const path = a["p:path"] ?? a.path;
        const src = path ? fileText(path) : mainXml;
        const part = src && a.objectid ? objectById(src, a.objectid) : null;
        if (a.objectid && (!part || part.includes("<component"))) partly.add(id);
        if (!part) continue;
        const m = parseM12(a.transform);
        eachVertex(part, (x, y, z) => out.push(...applyM12(m, x, y, z)));
      }
    }
    local.set(id, out);
    return out;
  };
  const out: ItemBox[] = [];
  const seen = new Map<string, number>();
  const build = mainXml.slice(b, e);
  let i = 0;
  for (;;) {
    i = build.indexOf("<item", i);
    if (i < 0) break;
    const close = build.indexOf(">", i);
    if (close < 0) break;
    const a = tagAttrs(build.slice(i, close + 1));
    i = close + 1;
    if (!a.objectid) continue;
    // Counted like replateBuildItems: the n-th <item> of an object is its instance n, printable or not.
    const n = seen.get(a.objectid) ?? 0;
    seen.set(a.objectid, n + 1);
    if ((a.printable === "0" && !all) || (pick && !pick(a.objectid))) continue;
    const m = parseM12(a.transform), v = verticesOf(a.objectid);
    if (all && partly.has(a.objectid)) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const seenFrom: [number, number][] = [];
    for (let k = 0; k < v.length; k += 3) {
      const [x, y, z] = applyM12(m, v[k], v[k + 1], v[k + 2]);
      if (outline) seenFrom.push([x, y]);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    if (Number.isFinite(x0)) out.push({ key: `${a.objectid}#${n}`, box: [x0, y0, x1, y1], z: [z0, z1], ...(outline ? { strips: outlineStrips(seenFrom) } : {}) });
  }
  return out;
}

/**
 * The objects (by place in the build, 1-based) whose layer-height profile doesn't end at the object's top. Bambu Studio, OrcaSlicer and
 * Snapmaker Orca leave such a profile out (update_layer_height_profile, 0.001 mm) and print the project's layers. An object
 * that can't be measured isn't named. `by`: how far off (mm) counts.
 */
function profilesOffTheTop(entries: Record<string, Uint8Array>, by = 1e-3): Set<number> {
  const off = new Set<number>(), tops = profileTops(entries);
  const main = tops.size ? Object.entries(entries).find(([p, d]) => p.toLowerCase().endsWith(".model") && strFromU8(d).includes("<build")) : undefined;
  const xml = main ? strFromU8(main[1]) : "";
  if (!xml || /<model\b[^>]*\bunit="(?!millimeter")/i.test(xml.slice(0, 4096))) return off;
  const order = [...new Set([...xml.slice(xml.indexOf("<build")).matchAll(/<item\b[^>]*\bobjectid="(\d+)"/g)].map((m) => m[1]))];
  // Modifiers, negative volumes and support blockers don't count towards an object's height there.
  const other = new Set<string>(), settings = Object.entries(entries).find(([p]) => /(^|\/)model_settings\.config$/i.test(p));
  for (const [, id, body] of (settings ? strFromU8(settings[1]) : "").matchAll(/<object\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/object>/g))
    for (const [tag] of body.matchAll(/<part\b[^>]*>/g)) {
      const a = tagAttrs(tag);
      if (a.subtype && a.subtype !== "normal_part") other.add(`${id}/${a.id}`);
    }
  const ids = new Set([...tops.keys()].map((place) => order[place - 1]));
  const boxes = new Map(itemBoxes(entries, xml, undefined, true, false, (id, part) => (part ? !other.has(`${id}/${part}`) : ids.has(id))).map((b) => [b.key, b.z]));
  for (const [place, top] of tops) {
    const z = boxes.get(`${order[place - 1]}#0`);
    // One above the bed is put on it only when it is a single part (ModelObject::ensure_on_bed); one built from parts
    // stays there, and its top above the bed is its height. A profile that ends at either counts as fitting.
    if (z && Math.min(Math.abs(z[1] - Math.max(z[0], 0) - top), Math.abs(z[1] - top)) > by) off.add(place);
  }
  return off;
}

/**
 * The project without the layer-height profiles the slicers leave out: what filament swaps are planned with. An object whose
 * profile doesn't fit prints even layers; planned as uneven, its pauses came a layer early (sliced 2026-12-24). One within a
 * hair of the slicers' own limit stays uneven, which is never late.
 */
function withFittingHeights(entries: Record<string, Uint8Array>): Record<string, Uint8Array> {
  const root = Object.entries(entries).find(([p]) => /^\/?3D\/3dmodel\.model$/i.test(p))?.[1], out = { ...entries };
  const files = Object.keys(entries).filter((p) => /(^|\/)layer_heights_profile\.txt$/i.test(p));
  for (const p of files) out[p] = strToU8((root && layerHeightsByPlace(strFromU8(entries[p]), strFromU8(root))) ?? strFromU8(entries[p]));
  const off = files.length ? profilesOffTheTop(out, 2e-3) : new Set<number>();
  if (!off.size) return entries;
  for (const p of files) out[p] = strToU8(strFromU8(out[p]).split("\n").filter((line) => !off.has(Number(/^object_id=(\d+)\|/.exec(line)?.[1]))).join("\n"));
  return out;
}

/** The XY box around a set of boxes, or null. */
function unionBox(boxes: [number, number, number, number][]): [number, number, number, number] | null {
  if (!boxes.length) return null;
  return [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
}

const PRUSA_TOWER = "Metadata/Prusa_Slicer_wipe_tower_information.xml";
/** Room kept for the purge tower: PrusaSlicer's 60 mm default width, and as deep. */
const TOWER = 60, TOWER_GAP = 10, TOWER_EDGE = 5;

/**
 * Where things land when PrusaSlicer opens a file that carries no settings. It centres everything on
 * the bed as one block (Plater.cpp load_files), and puts the purge tower at (180, 140) when the file
 * gives no place for it (Format/3mf.cpp): on an XL that is inside a centred model, and the sliced paths
 * collide (2.9.7, 2026-12-22). So write the tower beside the block, on its roomiest side.
 *
 * Returns what the person has to be told, each only when it applies to this file:
 *   Arrange  the block is several plates, or wider than the bed;
 *   Tower    no side has room for the purge tower, so it stays at (180, 140);
 *   Sunk     a model reaches below the bed: without settings PrusaSlicer lifts it (ensure_on_bed(false));
 *   Heights  PrusaSlicer will ask whether the objects are one (FileReader.cpp looks_like_multipart_object);
 *            yes makes them one object with filaments 1, 2, 3 ….
 */
function placeForPrusa(out: Record<string, Uint8Array>, machine: Machine, plates: number, colours: number): PrusaNote[] {
  const main = Object.keys(out).find((p) => p.toLowerCase() === "3d/3dmodel.model");
  if (!main) return [];
  const xml = strFromU8(out[main]);
  const parts = prusaParts(out);
  const items = itemBoxes(out, xml, parts);
  const all = unionBox(items.map((b) => b.box));
  if (!all) return [];
  const { x: W, y: D } = machine.bed;
  const w = all[2] - all[0], d = all[3] - all[1];
  const notes: PrusaNote[] = [];
  const arrange = plates > 1 || (items.length > 1 && (w > W || d > D));
  if (arrange) notes.push("warnPrusaArrange");
  if (machine.toolheads > 1) {
    const need = TOWER + TOWER_GAP + TOWER_EDGE;
    const side = (W - w) / 2, front = (D - d) / 2;
    const right = [(W + w) / 2 + TOWER_GAP, (D - TOWER) / 2], back = [(W - TOWER) / 2, (D + d) / 2 + TOWER_GAP];
    const at = arrange || Math.max(side, front) < need ? null : side >= front ? right : back;
    if (at) out[PRUSA_TOWER] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<wipe_tower_information bed_idx="0" position_x="${+at[0].toFixed(2)}" position_y="${+at[1].toFixed(2)}" rotation_deg="0"/>\n`);
    else if (colours > 1) notes.push("warnPrusaTower");
  }
  if (items.some((i) => i.z[0] < -0.05)) notes.push("warnPrusaSunk");

  // PrusaSlicer's own test, object by object: it gives up at the first one with parts or settings.
  const objects = [...new Map(items.map((i) => [i.key.split("#")[0], i] as const).reverse()).entries()].reverse();
  for (const [n, [id, i]] of objects.entries()) {
    const p = parts?.get(id);
    const volumes = p?.vols.length || (objectById(xml, id)?.match(/<component\b/g)?.length ?? 1);
    if (objects.length < 2 || volumes > 1 || (p?.settings ?? 0) > 1) break;
    const f = objects[0][1], eps = 1e-4;
    if (n && i.box[0] <= f.box[2] + eps && i.box[2] >= f.box[0] - eps && i.box[1] <= f.box[3] + eps && i.box[3] >= f.box[1] - eps && i.z[0] <= f.z[1] + eps && i.z[1] >= f.z[0] - eps) {
      notes.push("warnPrusaHeights");
      break;
    }
  }
  return notes;
}

function prusaParts(entries: Record<string, Uint8Array>): PrusaParts | undefined {
  const e = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("slic3r_pe_model.config"));
  if (!e) return undefined;
  const out: PrusaParts = new Map();
  for (const m of strFromU8(e[1]).matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) {
    const vols = [...m[2].matchAll(/<volume firstid="(\d+)" lastid="(\d+)"[^>]*>([\s\S]*?)<\/volume>/g)].map((v) => ({
      first: +v[1], last: +v[2],
      model: !/key="modifier" value="1"/.test(v[3]) && (/key="volume_type" value="(\w+)"/.exec(v[3])?.[1] ?? "ModelPart") === "ModelPart",
    }));
    const settings = [...m[2].split("<volume")[0].matchAll(/type="object" key="(\w+)"/g)].filter((k) => k[1] !== "name").length;
    out.set(m[1], { vols, settings });
  }
  return out;
}
/**
 * The extra shift that brings a one-plate arrangement (after the `dx`/`dy` already planned) onto a bed
 * of `area`, centred, or null when it is already on the bed or cannot fit in either direction.
 */
export function recentreShift(bounds: [number, number, number, number] | null, area: unknown, dx: number, dy: number): [number, number] | null {
  const size = bedSize(area);
  if (!bounds || !size) return null;
  const [ox, oy] = bedOrigin(area), [W, D] = size, tol = 0.01;
  const x0 = bounds[0] + dx, y0 = bounds[1] + dy, x1 = bounds[2] + dx, y1 = bounds[3] + dy;
  if (x0 >= ox - tol && x1 <= ox + W + tol && y0 >= oy - tol && y1 <= oy + D + tol) return null;
  if (x1 - x0 > W + tol || y1 - y0 > D + tol) return null; // does not fit: leave it for the user to arrange
  const ex = +(ox + W / 2 - (x0 + x1) / 2).toFixed(3), ey = +(oy + D / 2 - (y0 + y1) / 2).toFixed(3);
  return [ex, ey];
}

// ---------- a project on another printer's bed ----------
// Each plate goes to the middle of the new bed with its prime tower, the parts as the maker laid them out
// (bed-centring.ts, Khayt's rule). One that doesn't fit in the middle and would be off the bed moves onto it as
// one block when it fits that way; one that doesn't fit at all stays off it, and the page says so.

/** Is a box on a bed of `area` (within 0.01 mm)? */
function onBed(box: [number, number, number, number], area: unknown): boolean {
  const size = bedSize(area);
  if (!size) return true;
  const [ox, oy] = bedOrigin(area), tol = 0.01;
  return box[0] >= ox - tol && box[2] <= ox + size[0] + tol && box[1] >= oy - tol && box[3] <= oy + size[1] + tol;
}

export type BedLayout = {
  /** Per build item ("objectid#n"), the XY move to apply to its transform, in the file's own unit. */
  shifts: Map<string, [number, number]>;
  /** Plates moved to the middle; onto the bed as one block; left off it; that couldn't be measured. */
  centred: number[];
  block: number[];
  off: number[];
  unread: number[];
  /** New per-plate prime tower corners (plate-local), when any tower moved; null otherwise. */
  tower: { x: number[]; y: number[] } | null;
  /** Each plate's parts on the new bed: null when unknown, an endless box for an empty plate. */
  parts: (Box | null)[];
  /** Plate numbers whose parts and tower no longer stand to each other as the maker had them. */
  apart: Set<number>;
  /** Whether a tower on a plate that prints went to a free corner of its own: always said. */
  cornered: boolean;
};

/**
 * A Bambu/Orca project's prime tower: per-plate left-front corners (wipe_tower_x/_y, plate-local, one
 * per plate) and its width. Null when the tower is off or the keys are missing.
 */
/** `known`: how many places the file itself gave, when x and y were filled up since. */
export type PrimeTower = { x: number[]; y: number[]; width: number; known?: number };
export function primeTowerOf(o: Record<string, unknown>): PrimeTower | null {
  const on = String(o.enable_prime_tower ?? "1");
  if (on === "0" || on === "false") return null;
  const nums = (v: unknown) => (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => parseFloat(String(x)));
  const x = nums(o.wipe_tower_x), y = nums(o.wipe_tower_y);
  const width = parseFloat(String(o.prime_tower_width ?? "35"));
  if (!x.length || x.length !== y.length || !x.every(Number.isFinite) || !y.every(Number.isFinite) || !Number.isFinite(width)) return null;
  return { x, y, width };
}

// The tower's footprint: its width square (Bambu's own default leaves that much room: y = 220 on a
// 256 mm bed for a 35 mm tower; the real depth depends on the purge volume), plus PAD for its brim
// (prime_tower_brim_width 3) and the skirt around it (skirt_distance 2 + a line). A tower 2 mm from
// the edge put the skirt at x = -3.4, and Bambu Studio's G-code check refused the plate (error_code
// 4: an extrusion more than 2 mm off the bed; A1 mini golden case, 2026-12-01).
const PAD = 8;
const BRIM = 5; // the U1 profile's prime_tower_brim_width, which every U1 file gets (U1_TOWER_SAFETY_KEYS)

/**
 * Where a prime tower goes when its own spot is off the bed: the first corner, PAD in from the edges,
 * whose footprint (plus PAD) is clear of `parts` (plate-local), Bambu's own default (back-left) first.
 * The back-left corner when none is clear.
 */
export function towerCorner(parts: Box | null, area: unknown, width: number, excluded: Excluded[] = []): [number, number] {
  const size = bedSize(area) ?? [0, 0];
  const [ox, oy] = bedOrigin(area), tw = width + 1;
  const left = ox + PAD, right = ox + size[0] - tw - PAD, front = oy + PAD, back = oy + size[1] - tw - PAD;
  const corners: [number, number][] = [[left, back], [right, back], [left, front], [right, front]];
  const c = corners.find((at) => towerIsClear(at, parts, width) && !onExcluded(at, excluded, width)) ?? corners[0];
  return [+c[0].toFixed(3), +c[1].toFixed(3)];
}
type Box = [number, number, number, number];
/** Whether a tower with its corner at `c` stays clear of `parts`, brim and skirt included. */
const towerIsClear = (c: [number, number], parts: Box | null, width: number) =>
  !parts || c[0] + width + 1 + PAD <= parts[0] || c[0] - PAD >= parts[2] || c[1] + width + 1 + PAD <= parts[1] || c[1] - PAD >= parts[3];
/** Whether a tower with its corner at `c` reaches into a place the bed can't be printed on. */
const onExcluded = (c: [number, number], excluded: Excluded[], width: number) =>
  excluded.some((e) => reachesInto(e, [c[0] - PAD, c[1] - PAD, c[0] + width + 1 + PAD, c[1] + width + 1 + PAD]));
/**
 * Where the tower that prints stands on each plate, and whether the person should check it. `made`: the project's
 * tower, at the places it has on the new bed; null when it has none of its own (switched off, or no place given),
 * and then the settings' one place is kept on a plate where it is clear of the parts, else a free corner.
 * `parts`: each plate's parts on the new bed, null when nobody can say. The maker may well have set the tower
 * between the parts, so it is only checked against them where it prints wider than theirs, or `apart` (the parts
 * moved without it).
 */
export function placeTower(prints: PrimeTower, made: PrimeTower | null, parts: (Box | null)[], area: unknown, apart: (plate: number) => boolean = () => false): { x: number[]; y: number[]; check: boolean } {
  let check = false;
  if (made) {
    // Fewer places than plates with parts: where the others' towers stood, nobody can say.
    if (parts.some((box, i) => i >= (made.known ?? made.x.length) && (!box || Number.isFinite(box[0])))) check = true;
    made.x.forEach((x, i) => {
      const at: [number, number] = [x, made.y[i]], box = parts[i] ?? null, w = prints.width;
      if (!onBed([x - BRIM, at[1] - BRIM, x + w + BRIM, at[1] + w + BRIM], area)) check = true;
      if (!towerIsClear(at, box, w) && (apart(i + 1) || (w > made.width && towerIsClear(at, box, made.width)))) check = true;
    });
    return { x: made.x, y: made.y, check };
  }
  const spots = (parts.length ? parts : [null]).map((box): [number, number] => {
    const own: [number, number] = [prints.x[0], prints.y[0]];
    if (!box) check = true;
    if (towerIsClear(own, box, prints.width)) return own;
    const c = towerCorner(box, area, prints.width);
    if (towerIsClear(c, box, prints.width)) return c;
    check = true;
    return own;
  });
  return { x: spots.map((s) => s[0]), y: spots.map((s) => s[1]), check };
}

const UNIT_MM: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const NOTHING: Box = [Infinity, Infinity, -Infinity, -Infinity];

/**
 * Where each plate of a project goes on another printer's bed. `cfg`: the settings the new file prints with, its
 * printable_area the new bed's. `tower`: the project's own places, on its own bed. Null when nothing moves: the same
 * bed, or one the file doesn't give.
 */
export function layoutOnBed(
  entries: Record<string, Uint8Array>,
  mainXml: string,
  settingsXml: string | null,
  from: unknown,
  cfg: Record<string, unknown>,
  { tower = null, excluded = [], bambu = false }: { tower?: PrimeTower | null; excluded?: Excluded[]; bambu?: boolean } = {},
): BedLayout | null {
  const area = cfg.printable_area, src = bedSize(from), dst = bedSize(area), unit = UNIT_MM[(/<model\b[^>]*\bunit="([^"]+)"/i.exec(mainXml)?.[1] ?? "millimeter").toLowerCase()];
  const set = { ...cfg, ...(tower ? { wipe_tower_x: tower.x.map(String), wipe_tower_y: tower.y.map(String) } : { enable_prime_tower: "0" }) };
  if (!src || !dst || !planCentring({ cfg: set, from, boxes: [] })) return null;
  const [ox, oy] = bedOrigin(from);

  const listed = settingsXml ? parsePlates(settingsXml) : [];
  // One plate is the first, whatever number it carries: the slicer numbers it 1.
  const plates = listed.length > 1 ? listed.map((p) => ({ k: Math.max(0, p.id - 1), inst: p.inst })) : [{ k: 0, inst: listed[0]?.inst ?? [] }];
  const count = Math.max(plates.length, ...plates.map((p) => p.k + 1)), cols = plateColumns(count);
  const origin = (bed: [number, number], k: number) => [(k % cols) * 1.2 * Math.trunc(bed[0]), -Math.floor(k / cols) * 1.2 * Math.trunc(bed[1])];
  const plateOf = new Map(plates.flatMap((p) => p.inst.map((key) => [key, p.k] as const)));

  // A unit nobody knows: nothing can be placed, and the page says so.
  if (!unit) return { shifts: new Map(), centred: [], block: [], off: [], unread: plates.map((p) => p.k + 1), tower: null, parts: Array.from({ length: count }, () => null), apart: new Set(), cornered: false };
  // Every item: its plate, where it stands, and what it takes (measured only when somebody has to know).
  let sizes: Map<string, Box> | null = null;
  const sizeOf = (key: string): Box | undefined =>
    (sizes ??= new Map(itemBoxes(entries, mainXml, undefined, true).map((i) => [i.key, i.box.map((v) => v * unit) as Box]))).get(key);
  const onABed = (b: Box) => Array.from({ length: count }, (_, k) => origin(src, k))
    .some(([x, y]) => b[0] <= ox + src[0] + x && b[2] >= ox + x && b[1] <= oy + src[1] + y && b[3] >= oy + y);
  const seen = new Map<string, number>(), parked: Box4[] = [];
  const a = mainXml.indexOf("<build"), items = (a < 0 ? "" : mainXml.slice(a)).match(/<item\b[^>]*>/g) ?? [];
  const all = items.flatMap((tag) => {
    const t = tagAttrs(tag), id = t.objectid;
    if (!id) return [];
    const nth = seen.get(id) ?? 0, key = `${id}#${nth}`, m = parseM12(t.transform), x = m[9] * unit, y = m[10] * unit;
    seen.set(id, nth + 1);
    const k = plateOf.get(key)
      ?? Math.min(count - 1, Math.max(0, Math.min(cols - 1, Math.floor((x - ox) / (1.2 * src[0])))) + cols * Math.max(0, Math.floor((oy + src[1] - y) / (1.2 * src[1]))));
    // Parked: beside every plate, whatever a list says, because the slicers go by where a part lies. It isn't printed,
    // so it holds no plate back and stays beside them. One that can't be measured is trusted to its list.
    let aside = false;
    if (!plateOf.has(key) || !onABed([x, y, x, y])) {
      const box = sizeOf(key);
      aside = !onABed(box ?? [x, y, x, y]) && !(plateOf.has(key) && !box);
      if (aside) parked.push(box ?? [x - src[0], y - src[1], x + src[0], y + src[1]]);
    }
    return [{ key, k, aside, off: t.printable === "0" }];
  });
  /** Each part's box on its own plate, or null when one can't be measured. */
  const partsOf = (k: number): Box4[] | null => {
    const mine = all.filter((i) => i.k === k && !i.off && !i.aside).map((i) => sizeOf(i.key)), [x, y] = origin(src, k);
    return mine.some((b) => !b) ? null : (mine as Box[]).map((b) => [b[0] - x, b[1] - y, b[2] - x, b[3] - y]);
  };
  const ask = (boxes: (Box4 | [] | null)[], pieces?: Box4[][]) => planCentring({ cfg: set, from, excluded, bambu, boxes, parked, block: true, pieces })!;
  // Measured only when it matters: on a bigger bed every plate fits, whatever is on it.
  let boxes: (Box4 | [] | null)[] = Array.from({ length: count }, () => null);
  let plan = ask(boxes);
  if (plan.why.some(Boolean) || primeTowerOf(cfg)) {
    const pieces = boxes.map((_, k) => partsOf(k));
    plan = ask((boxes = pieces.map((p) => p && (unionBox(p) ?? []))), pieces.map((p) => p ?? []));
    // Off the bed by its parts' boxes: a round or slanted part may still clear a corner that can't be printed on.
    const off = (k: number) => !!plan.why[k] && !!pieces[k]?.length;
    if ((excluded.length || (area as unknown[]).length > 4) && pieces.some((_, k) => off(k))) {
      const strips = new Map(itemBoxes(entries, mainXml, undefined, true, true).map((i) => [i.key, i.strips!]));
      plan = ask(boxes, pieces.map((p, k) => (!off(k) ? p ?? [] : all.filter((i) => i.k === k && !i.off && !i.aside).flatMap((i) => {
        const [x, y] = origin(src, k);
        return strips.get(i.key)!.map((b): Box4 => [b[0] * unit - x, b[1] * unit - y, b[2] * unit - x, b[3] * unit - y]);
      }))));
    }
  }

  const shifts = new Map<string, [number, number]>();
  for (const { key, k, aside } of all) {
    const was = origin(src, k), now = origin(dst, k);
    const d = [0, 1].map((i) => (aside ? plan.parked![i] : now[i] - was[i] + plan.shifts[k][i]) / unit) as [number, number];
    if (d[0] || d[1]) shifts.set(key, d);
  }
  const parts = boxes.map((b, k): Box | null => (!b ? null : !b.length ? NOTHING : [b[0] + plan.shifts[k][0], b[1] + plan.shifts[k][1], b[2] + plan.shifts[k][0], b[3] + plan.shifts[k][1]]));
  // A tower that didn't go with its parts: the first corner clear of them, when it stands off the bed now, or where they moved to.
  const apart = new Set<number>();
  let at = plan.tower, cornered = false;
  if (tower) parts.forEach((box, k) => {
    if (!box || plan.carried![k]) return;
    if (plan.moved[k]) apart.add(k + 1);
    const c: [number, number] = [(at ?? tower).x[k] ?? tower.x[0], (at ?? tower).y[k] ?? tower.y[0]], w = tower.width + 1 + PAD;
    const corner = towerCorner(box, area, tower.width, excluded);
    if (onBed([c[0] - PAD, c[1] - PAD, c[0] + w, c[1] + w], area) && !onExcluded(c, excluded, tower.width)
      && !(plan.moved[k] && !towerIsClear(c, box, tower.width) && towerIsClear(corner, box, tower.width) && !onExcluded(corner, excluded, tower.width))) return;
    at ??= { x: parts.map((_, i) => tower.x[i] ?? tower.x[0]), y: parts.map((_, i) => tower.y[i] ?? tower.y[0]) };
    [at.x[k], at.y[k]] = corner;
    apart.add(k + 1);
    if (Number.isFinite(box[0])) cornered = true;
  });
  const used = (f: (k: number) => unknown) => boxes.flatMap((_, k) => (all.some((i) => i.k === k && !i.aside) && f(k) ? [k + 1] : []));
  return {
    shifts, tower: at, parts, apart, cornered,
    centred: used((k) => plan.moved[k] && !plan.block![k]),
    block: used((k) => plan.block![k]),
    off: used((k) => ["object", "tower", "beside"].includes(plan.why[k])),
    unread: used((k) => plan.why[k] === "unread"),
  };
}

/**
 * A one-plate file that doesn't say which bed it was laid out on: its parts, already moving by `by`, go onto the new
 * bed as one block when they would lie off it (`mayMove`), and a tower whose place is off it to a corner clear of them.
 */
function onUnknownBed(bounds: Box | null, area: unknown, tower: PrimeTower | null, by: [number, number], mayMove: boolean) {
  const r = mayMove ? recentreShift(bounds, area, by[0], by[1]) : null;
  const shift: [number, number] = r ? [+(by[0] + r[0]).toFixed(3), +(by[1] + r[1]).toFixed(3)] : by;
  const parts: Box | null = bounds && [bounds[0] + shift[0], bounds[1] + shift[1], bounds[2] + shift[0], bounds[3] + shift[1]];
  let at: { x: number[]; y: number[] } | null = null;
  if (tower) {
    const w = tower.width + 1 + PAD, x = tower.x[0], y = tower.y[0];
    if (!onBed([x - PAD, y - PAD, x + w, y + w], area)) {
      const c = towerCorner(parts, area, tower.width);
      at = { x: [c[0], ...tower.x.slice(1)], y: [c[1], ...tower.y.slice(1)] };
    }
  }
  return { shift, moved: !!r, parts, tower: at };
}

/** Whether a part, moved by dx and dy, lies over the bed's edge in a project that keeps its layout: one made for this bed, or for one it doesn't
 *  name (then as one plate). A part wholly beside its plate is parked, or on another of PrusaSlicer's beds. */
function overTheEdge(boxes: ItemBox[], settingsXml: string | null, area: unknown, [dx, dy]: [number, number]): boolean {
  const [w, d] = bedSize(area) ?? [0, 0], [ox, oy] = bedOrigin(area), listed = settingsXml ? parsePlates(settingsXml) : [];
  const count = Math.max(1, ...(listed.length > 1 ? listed.map((p) => p.id) : [])), cols = plateColumns(count);
  const plateOf = new Map(listed.length > 1 ? listed.flatMap((p) => p.inst.map((key) => [key, Math.max(0, p.id - 1)] as const)) : []);
  return boxes.some(({ key, box: b }) => {
    const k = plateOf.get(key) ?? 0, x = dx - (k % cols) * 1.2 * Math.trunc(w), y = dy + Math.floor(k / cols) * 1.2 * Math.trunc(d);
    const at: Box = [b[0] + x, b[1] + y, b[2] + x, b[3] + y];
    return !onBed(at, area) && at[0] < ox + w && at[2] > ox && at[1] < oy + d && at[3] > oy;
  });
}

/**
 * A place for the prime tower on every plate (tower-place.ts says why). `given`: the project's own places on this bed; one that
 * fits stays, and `apart` names the plates whose models moved without it. `shifts`: how far each item goes, in the file's own
 * unit; `sameGrid`: whether the file's plates stand where this bed's do once that is done. `at`: null when nothing changes: every
 * given place stays, or no plate has room and the file gives none, as before. `full`: a plate with models has no room.
 * `unread`: a plate's models couldn't be measured, so a tower placed there stands in a corner unchecked.
 */
function placesForTower(entries: Record<string, Uint8Array>, mainXml: string, settingsXml: string | null, area: unknown, excluded: Excluded[], cfg: Record<string, unknown>, bambu: boolean, shifts: Map<string, [number, number]>, sameGrid: boolean, given: { x: number[]; y: number[] } | null = null, apart: Set<number> = new Set()): { at: { x: number[]; y: number[] } | null; full: boolean; unread: boolean } {
  const listed = settingsXml ? parsePlates(settingsXml) : [], count = Math.max(1, ...(listed.length > 1 ? listed.map((p) => p.id) : []));
  const unit = UNIT_MM[(/<model\b[^>]*\bunit="([^"]+)"/i.exec(mainXml.slice(0, 4096))?.[1] ?? "millimeter").toLowerCase()];
  const items = itemBoxes(entries, mainXml, undefined, true), printed = (mainXml.slice(mainXml.indexOf("<build")).match(/<item\b[^>]*\bobjectid=/g) ?? []).length;
  const unread = !unit || !sameGrid || items.length < printed;
  const bed = bedSize(area)!, [ox, oy] = bedOrigin(area), cols = plateColumns(count);
  // A brim the maker asked for stands out all round.
  const brim = /^outer/.test(String(cfg.brim_type ?? "")) ? Math.max(0, parseFloat(String(cfg.brim_width)) || 0) : 0;
  const boxes = unread ? [] : items.map(({ key, box }): Box => {
    const [dx, dy] = shifts.get(key) ?? [0, 0];
    return [(box[0] + dx) * unit - brim, (box[1] + dy) * unit - brim, (box[2] + dx) * unit + brim, (box[3] + dy) * unit + brim];
  });
  const heights = items.map((i) => (i.z[1] - i.z[0]) * (unit ?? 1)).filter(Number.isFinite);
  const layers = [cfg.layer_height, ...[...(settingsXml ?? "").matchAll(/key="layer_height"\s+value="([^"]+)"/g)].map((m) => m[1])].map((v) => parseFloat(String(v))).filter((v) => v > 0);
  const layer = layers.length ? layers.reduce((a, b) => Math.min(a, b)) : 0.2, tallest = heights.reduce((a, b) => Math.max(a, b), 0);
  let full = false, any = false;
  const spots = Array.from({ length: count }, (_, k): [number, number] => {
    // Where the slicers draw plate k; a model belongs to the plate it lies on, whatever a list says.
    const px = (k % cols) * 1.2 * Math.trunc(bed[0]), py = -Math.floor(k / cols) * 1.2 * Math.trunc(bed[1]);
    const mine: Box[] = [];
    let height = unread ? tallest : 0; // a taller plate has a wider tower
    boxes.forEach((b, i) => {
      const at: Box = [b[0] - px, b[1] - py, b[2] - px, b[3] - py];
      if (!(at[2] > ox && at[0] < ox + bed[0] && at[3] > oy && at[1] < oy + bed[1])) return;
      mine.push(at);
      height = Math.max(height, (items[i].z[1] - items[i].z[0]) * unit || tallest);
    });
    const room = towerRoom(cfg, (cfg.filament_colour as unknown[]).length, layer, height, bambu);
    const own: [number, number] | null = given && [given.x[k] ?? given.x[0], given.y[k] ?? given.y[0]];
    if (own && towerFits(own, area, excluded, room, apart.has(k + 1) ? mine : [])) return own;
    const c = freeTowerPlace(mine, area, excluded, room);
    if (c) { any = true; return c; }
    if (mine.length || unread) full = true;
    if (own) return own;
    return [15, 220]; // the slicers' own default: what they take when a file gives none
  });
  return { at: any ? { x: spots.map((s) => s[0]), y: spots.map((s) => s[1]) } : null, full, unread };
}

/** What the page says about a layout. */
const layoutNotes = (l: BedLayout | null): RetargetNote[] => (!l ? [] : [
  ...(l.block.length ? ["warnPlateMoved" as const] : []), ...(l.off.length ? ["warnPlateOff" as const] : []), ...(l.unread.length ? ["warnPlateUnread" as const] : []),
]);

function shiftBuildItems(xml: string, dx: number, dy: number): { xml: string; applied: boolean } {
  if (!dx && !dy) return { xml, applied: false };
  let max = 0;
  for (const m of xml.matchAll(/transform="([^"]+)"/g)) {
    const v = m[1].trim().split(/\s+/).map(Number);
    if (v.length >= 12) max = Math.max(max, Math.abs(v[9]), Math.abs(v[10]));
  }
  if (max > 400) return { xml, applied: false }; // looks like a multi-plate arrangement — don't touch
  let applied = false;
  const out = xml.replace(/<item\b[^>]*>/g, (tag) => moveItem(tag, (v) => {
    v[9] = String(parseFloat(v[9]) + dx);
    v[10] = String(parseFloat(v[10]) + dy);
    applied = true;
  }));
  return { xml: out, applied };
}

/** Variable layer height breaks the prime tower + tree supports in Orca — disable/downgrade so it
 *  slices. Applied in both build paths when layer_config_ranges.xml / layer_heights_profile.txt exist. */
/** Pin process keys in different_settings_to_system[0] so Orca KEEPS our overrides on import instead of
 *  rebuilding the named system preset and reverting them. Merges with any existing diffs. Without this, a
 *  file whose list is empty (or omits the key) silently loses e.g. tower-off — Orca re-adds the prime
 *  tower, and its travels string all over the print. Format: a (filament_count+2) array; index 0 = the
 *  print-preset diffs (verified against a real Orca save). */
function pinProcessKeys(out: Record<string, unknown>, keys: string[]): void {
  if (!keys.length) return;
  const filCount = Array.isArray(out.filament_colour) ? (out.filament_colour as unknown[]).length : 4;
  const prev = Array.isArray(out.different_settings_to_system) ? (out.different_settings_to_system as string[]) : [];
  const merged = [...new Set([...(prev[0] ?? "").split(";").filter(Boolean), ...keys])].sort();
  const dss = new Array<string>(Math.max(filCount + 2, prev.length)).fill("");
  for (let i = 1; i < prev.length; i++) dss[i] = prev[i] ?? ""; // keep any per-filament diffs the source declared
  dss[0] = merged.join(";");
  out.different_settings_to_system = dss;
}

/** layer_config_ranges.xml without its per-range layer heights: each range keeps its other options
 *  (the extruder a colour swap needs) and prints at the object's own layer height. */
export function dropRangeLayerHeights(xml: string): string {
  return xml.replace(/[ \t]*<option\s+opt_key="layer_height"\s*>[^<]*<\/option>[ \t]*\r?\n?/g, "");
}

function applyVlhGuard(out: Record<string, unknown>, diff?: DiffReport): void {
  const pins: string[] = [];
  if (String(out.enable_prime_tower) !== "0") {
    out.enable_prime_tower = "0";
    pins.push("enable_prime_tower");
  }
  if (typeof out.support_type === "string" && out.support_type.startsWith("tree")) {
    out.support_type = out.support_type.replace(/^tree/, "normal"); // keep the (auto)/(manual) suffix
    pins.push("support_type");
  }
  if (pins.length) {
    pinProcessKeys(out, pins); // else Orca reverts tower-off on import → tower + stringing
    if (diff) diff.vlhGuard = true;
  }
}

function applyU1Safety(out: Record<string, unknown>, u1: Record<string, unknown>, diff?: DiffReport): void {
  const changed = (prev: string, k: string) => prev !== JSON.stringify(out[k]);

  // Tower stability — known-safe values from the U1 reference (rib wall etc.). Record only when we
  // actually overrode a different value the creator had set.
  for (const k of U1_TOWER_SAFETY_KEYS) {
    if (!(k in u1)) continue;
    const had = k in out, prev = JSON.stringify(out[k]);
    out[k] = u1[k];
    if (diff && had && changed(prev, k)) diff.towerSafety.push(k);
  }
  // Filament-slot "0" auto-sentinel -> reference slot.
  for (const k of U1_FILAMENT_SLOT_SENTINEL_KEYS) {
    if (!(k in out) || !(k in u1)) continue;
    const prev = JSON.stringify(out[k]);
    out[k] = mapVal(out[k], u1[k], (val, r) => (String(val) === "0" ? r : val));
    if (diff && changed(prev, k)) diff.sentinelFixed.push(k);
  }
  // Zero line_width -> reference line_width.
  for (const k of Object.keys(out)) {
    if ((k !== "line_width" && !k.endsWith("_line_width")) || u1[k] == null) continue;
    const prev = JSON.stringify(out[k]);
    out[k] = mapVal(out[k], u1[k], (val, r) => (parseFloat(String(val)) === 0 ? r : val));
    if (diff && changed(prev, k)) diff.sentinelFixed.push(k);
  }
  // -1 inherit-sentinel -> reference value.
  for (const k of U1_NEGATIVE_SENTINEL_KEYS) {
    if (!(k in out) || !(k in u1)) continue;
    const prev = JSON.stringify(out[k]);
    out[k] = mapVal(out[k], u1[k], (val, r) => (parseFloat(String(val)) === -1 ? r : val));
    if (diff && changed(prev, k)) diff.sentinelFixed.push(k);
  }
  // Clamp speeds/accels/temps to U1 ceilings. Most keys cap against the reference's value for the
  // same key; temperature caps against the declared range ceiling (see U1_CLAMP_AGAINST).
  for (const k of U1_CLAMP_KEYS) {
    const ceilKey = U1_CLAMP_AGAINST[k] ?? k;
    if (!(k in out) || !(ceilKey in u1)) continue;
    const prevVal = out[k], prev = JSON.stringify(prevVal);
    out[k] = mapVal(out[k], k in U1_CLAMP_AGAINST ? String(U1_NOZZLE_ENVELOPE.high) : u1[ceilKey], clampNum);
    if (diff && changed(prev, k)) diff.clamped.push({ key: k, from: String(maxNum(prevVal)), to: String(maxNum(out[k])) });
  }
  // Stop Orca silently replacing our preserved settings with a same-named library profile.
  let clobber = false;
  if ("inherits_group" in out) {
    out.inherits_group = Array.isArray(out.inherits_group) ? (out.inherits_group as unknown[]).map(() => "") : "";
    clobber = true;
  }
  if (typeof out.print_settings_id === "string" && !out.print_settings_id.endsWith(" (converted)")) {
    out.print_settings_id = out.print_settings_id + " (converted)";
    clobber = true;
  }
  if (diff) diff.antiClobber = clobber;
}

// ── BAMBU STUDIO 2.x FILAMENT VARIANTS ──────────────────────────────────────────────────────────
// A filament preset there holds one value per extruder variant ("Direct Drive Standard", "Direct Drive
// High Flow", "Bowden Standard"…), and a project lists them all, filament after filament:
// `filament_self_index` ["1","1","2","2"] says which filament each entry belongs to and
// `filament_extruder_variant` names it. Read by slot, PLA/PETG/TPU/PLA at 220/245/230/220 came out as
// 220/220/245/245, and slot 2 got filament 1's High Flow limit (review, 2026-12-22; 88 of 463 real files
// have the layout). A converted file is for a standard direct-drive hot end, so each filament keeps that
// entry. A layout that cannot be read is never guessed at: see assertFilamentLayout.
// Keys: filament_options_with_variant in Bambu Studio's and OrcaSlicer's PrintConfig.cpp, together. By
// name and not by length: flush_volumes_vector is two per filament and has the same length by accident.
const FILAMENT_VARIANT_KEYS = [
  "activate_air_filtration", "activate_air_filtration_during_print", "activate_air_filtration_on_completion",
  "adaptive_pressure_advance", "adaptive_pressure_advance_bridges", "adaptive_pressure_advance_model",
  "adaptive_pressure_advance_overhangs", "additional_cooling_fan_speed", "complete_print_exhaust_fan_speed",
  "during_print_exhaust_fan_speed", "enable_pressure_advance", "fan_max_speed", "fan_min_speed",
  "filament_adaptive_volumetric_speed", "filament_bridge_speed", "filament_cooling_before_tower",
  "filament_deretraction_speed", "filament_enable_overhang_speed", "filament_extruder_id", "filament_extruder_variant",
  "filament_flow_ratio", "filament_flush_temp", "filament_flush_temp_fast", "filament_flush_volumetric_speed",
  "filament_ironing_flow", "filament_ironing_inset", "filament_ironing_spacing", "filament_ironing_speed",
  "filament_long_retractions_when_cut", "filament_max_external_volumetric_speed",
  "filament_max_volumetric_speed", "filament_minimal_purge_on_wipe_tower", "filament_multitool_ramming",
  "filament_multitool_ramming_flow", "filament_multitool_ramming_volume", "filament_overhang_1_4_speed",
  "filament_overhang_2_4_speed", "filament_overhang_3_4_speed", "filament_overhang_4_4_speed",
  "filament_overhang_totally_speed", "filament_pre_cooling_temperature", "filament_pre_cooling_temperature_nc",
  "filament_preheat_temperature_delta", "filament_ramming_travel_time", "filament_ramming_travel_time_nc",
  "filament_ramming_volumetric_speed", "filament_ramming_volumetric_speed_nc", "filament_retract_after_wipe",
  "filament_retract_before_wipe", "filament_retract_length_nc", "filament_retract_length_toolchange",
  "filament_retract_lift_above", "filament_retract_lift_below", "filament_retract_lift_enforce",
  "filament_retract_restart_extra", "filament_retract_restart_extra_toolchange",
  "filament_retract_when_changing_layer", "filament_retraction_distances_when_cut",
  "filament_retraction_length", "filament_retraction_minimum_travel", "filament_retraction_speed",
  "filament_wipe", "filament_wipe_distance", "filament_z_hop", "filament_z_hop_types",
  "long_retractions_when_ec", "nozzle_temperature", "nozzle_temperature_initial_layer",
  "nozzle_temperature_range_high", "nozzle_temperature_range_low", "override_process_overhang_speed",
  "pressure_advance", "retraction_distances_when_ec", "slow_down_min_speed", "volumetric_speed_coefficients",
];
const DIRECT_STANDARD = "Direct Drive Standard";

/**
 * For each filament, the index of its entry in the per-variant lists. Null when the lists hold one entry
 * per filament already (every file before Bambu Studio 2.x); "unclear" when they do not, and the file's
 * own fields do not say which entry is whose.
 */
function filamentVariantPicks(o: Record<string, unknown>): number[] | null | "unclear" {
  const n = Array.isArray(o.filament_colour) ? (o.filament_colour as unknown[]).length : 0;
  if (!n) return null;
  const lists = FILAMENT_VARIANT_KEYS.map((k) => o[k]).filter((v): v is unknown[] => Array.isArray(v) && v.length > n);
  const self = Array.isArray(o.filament_self_index) ? (o.filament_self_index as unknown[]).map(Number) : [];
  if (self.length <= n) {
    // No map. Harmless when every entry is the same; otherwise nothing says whose the extra ones are.
    return lists.some((v) => v.some((x) => String(x) !== String(v[0]))) ? "unclear" : null;
  }
  const variants = Array.isArray(o.filament_extruder_variant) ? (o.filament_extruder_variant as unknown[]).map(String) : [];
  if (lists.some((v) => v.length !== self.length) || self.some((f) => !Number.isInteger(f) || f < 1 || f > n)) return "unclear";
  const picks: number[] = [];
  for (let f = 1; f <= n; f++) {
    const own = self.flatMap((x, i) => (x === f ? [i] : []));
    const standard = own.filter((i) => variants[i] === DIRECT_STANDARD);
    if (own.length === 1) picks.push(own[0]);
    // A row that is there twice, the same in every list, is one.
    else if (standard.length && variants.length === self.length && lists.every((v) => standard.every((i) => String(v[i]) === String(v[standard[0]])))) picks.push(standard[0]);
    else return "unclear";
  }
  return picks;
}

/** Collapse Bambu's per-variant filament lists to one entry per filament, in place. Returns `o`. */
function collapseFilamentVariants(o: Record<string, unknown>): Record<string, unknown> {
  const picks = filamentVariantPicks(o);
  if (!Array.isArray(picks)) return o;
  const total = (o.filament_self_index as unknown[]).length;
  for (const k of FILAMENT_VARIANT_KEYS) {
    const v = o[k];
    if (Array.isArray(v) && v.length === total) o[k] = picks.map((i) => v[i]);
  }
  o.filament_self_index = picks.map((_, i) => String(i + 1));
  // A filament's only entry can be another hot end's. Every target prints with a standard one, and its preset is found by that name.
  if (Array.isArray(o.filament_extruder_variant)) o.filament_extruder_variant = picks.map(() => DIRECT_STANDARD);
  return o;
}

/**
 * Whether Bambu Studio takes the settings of a project with these filaments. Since 2.9.2 its window opens one as bare
 * geometry (no printer, colors or settings) unless `filament_self_index` and `filament_extruder_variant` are equally long and
 * cover every filament; a list the file leaves out counts as one entry (check_project_config, PresetBundle.cpp at v02.09.02.65).
 * Projects by Bambu Studio 1.x and Snapmaker Orca have neither. Its command line looks only at files that name `extruder_variant_list`.
 */
export function filamentListsCover(o: Record<string, unknown>): boolean {
  const len = (k: string, without: number) => (Array.isArray(o[k]) ? (o[k] as unknown[]).length : without);
  const entries = len("filament_extruder_variant", 1);
  return entries === len("filament_self_index", 1) && entries >= len("filament_colour", 0);
}

/** Give a project whose lists hold one entry per filament the two that say so, as Bambu Studio 2.x saves them: a standard hot end's. */
function nameFilamentEntries(o: Record<string, unknown>): void {
  if (filamentListsCover(o)) return;
  // A project that names no colors: as many as it has names, or types, for.
  const n = Math.max(1, ...["filament_colour", "filament_type", "filament_settings_id"].map((k) => (Array.isArray(o[k]) ? (o[k] as unknown[]).length : 0)));
  o.filament_extruder_variant = Array<string>(n).fill(DIRECT_STANDARD);
  o.filament_self_index = Array.from({ length: n }, (_, i) => String(i + 1));
}

// Read by filament number and without a look at the length (Bambu Studio 2.9.2.65: _make_wipe_tower, set_toolchange and
// is_enable_overhang_speed), with its own defaults. Its window fills them from its default filament; its command line doesn't, and
// from filament 2 on works out the purge tower with whatever is in memory: refused, or never done, and not every time. The last two
// say whether a filament slows down on overhangs by its own numbers: no, unless the file says so.
const LISTS_PER_FILAMENT: Record<string, string> = {
  filament_prime_volume: "45", filament_prime_volume_nc: "60", filament_change_length: "10", filament_change_length_nc: "10",
  filament_adhesiveness_category: "0", override_process_overhang_speed: "0", filament_enable_overhang_speed: "1",
};
// The old names of lists with one entry per filament, all that handle_legacy renames as a file loads. The names are read in the
// order of the alphabet: the one value of prime_volume, then of wiping_volume, stands where the whole list was. The new names win
// for the other two.
const OLD_LIST_NAMES: [old: string, now: string][] = [
  ["wiping_volume", "filament_prime_volume"], ["prime_volume", "filament_prime_volume"], ["bridge_fan_speed", "overhang_fan_speed"], ["cooling", "slow_down_for_layer_cooling"],
];

/**
 * Give each filament one entry in those: what is there stays, and a missing one is what the window takes for a filament of your
 * own. Written as text, the only kind Studio takes from a list. `ofBambu`: the file is a Bambu Lab printer's.
 */
function fillFilamentLists(o: Record<string, unknown>, ofBambu: boolean): void {
  const n = Math.max(1, Array.isArray(o.filament_colour) ? o.filament_colour.length : 0);
  const entries = (k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]) : [o[k]]).slice(0, n).map((x) => (x == null || x === "" ? null : typeof x === "boolean" ? (x ? "1" : "0") : String(x)));
  const fill = (k: string, from = k, none?: string) => {
    const list = entries(from), first = list.find((x) => x !== null) ?? none;
    if (first !== undefined) o[k] = Array.from({ length: n }, (_, i) => list[i] ?? first);
  };
  // OrcaSlicer 2.5 writes both prime volumes, and for another make's printer goes by the old one: the list is then its default.
  let chosen = ofBambu;
  for (const [old, now] of OLD_LIST_NAMES) {
    const wins = now === "filament_prime_volume" && !chosen;
    if (entries(old).some((x) => x !== null) && (wins || entries(now).every((x) => x === null))) { fill(now, old); if (wins) chosen = true; }
    delete o[old];
  }
  if (n > 1) for (const [k, none] of Object.entries(LISTS_PER_FILAMENT)) fill(k, k, none);
}

/** Stop a conversion that would have to guess a filament's temperature or flow limit. */
function assertFilamentLayout(entries: Record<string, Uint8Array>): void {
  const data = Object.entries(entries).find(([p]) => (p.split("/").pop() ?? "").toLowerCase() === "project_settings.config")?.[1];
  if (!data) return;
  let o: Record<string, unknown>;
  try {
    o = parseProjectConfig(data); // Snapmaker Orca's own layout is resolved here first
  } catch {
    return; // not JSON: handled where it is read
  }
  if (filamentVariantPicks(o) === "unclear") throw new ThreeMFError("unclear_filaments", 0, 0);
}

// ── SNAPMAKER ORCA 2.4 FLOW VARIANTS ────────────────────────────────────────────────────────────
// 2.4 added the High Flow hot end by storing a filament's standard AND high-flow values side by side:
// `filament_flow_step_size` says how many entries each filament owns and `filament_flow_support` names
// each entry, so a 4-slot SnapSpeed file carries filament_max_volumetric_speed ["20","40"] ×4, eight
// entries. Every reader here indexes those keys by slot, which took slot 1's value from slot 0's
// HIGH-FLOW entry (40 mm³/s and pressure advance on, for a standard hot end). Measured 2026-11-02 on a
// real 2.4.0 export (linea_duo.3mf, preserve mode). A process preset does the same per key under
// `process_flow_support`. Converted files are standard flow, so each list collapses to its standard
// entry, the way Snapmaker Orca itself falls back when a variant is not declared (PrintConfig.cpp
// get_config_idx, v2.4.1). Key lists: filament_flow_variant_options / process_flow_variant_options.
const FILAMENT_FLOW_VARIANT_KEYS = [
  "filament_flow_ratio", "enable_pressure_advance", "pressure_advance", "nozzle_temperature_initial_layer",
  "nozzle_temperature", "filament_max_volumetric_speed", "fan_min_speed", "fan_max_speed",
  "additional_cooling_fan_speed", "filament_retraction_length", "filament_retraction_speed",
  "filament_deretraction_speed", "filament_z_hop_types", "filament_wipe_distance",
  "filament_retract_length_toolchange", "filament_multitool_ramming", "filament_multitool_ramming_volume",
  "filament_multitool_ramming_flow", "filament_minimal_purge_on_wipe_tower",
];
const PROCESS_FLOW_VARIANT_KEYS = [
  "outer_wall_speed", "inner_wall_speed", "sparse_infill_speed", "internal_solid_infill_speed",
  "top_surface_speed", "gap_infill_speed", "bridge_speed", "internal_bridge_speed", "ironing_speed",
  "small_perimeter_speed", "small_perimeter_threshold", "support_speed", "support_interface_speed",
  "initial_layer_speed", "initial_layer_infill_speed", "initial_layer_travel_speed", "travel_speed",
  "slow_down_layers", "overhang_1_4_speed", "overhang_2_4_speed", "overhang_3_4_speed", "overhang_4_4_speed",
  "enable_overhang_speed", "slowdown_for_curled_perimeters", "default_acceleration",
  "outer_wall_acceleration", "inner_wall_acceleration", "top_surface_acceleration",
  "initial_layer_acceleration", "bridge_acceleration", "travel_acceleration", "sparse_infill_acceleration",
  "internal_solid_infill_acceleration", "accel_to_decel_enable", "accel_to_decel_factor", "default_jerk",
  "outer_wall_jerk", "inner_wall_jerk", "infill_jerk", "top_surface_jerk", "initial_layer_jerk",
  "travel_jerk", "default_junction_deviation", "max_volumetric_extrusion_rate_slope",
  "max_volumetric_extrusion_rate_slope_segment_length", "extrusion_rate_smoothing_external_perimeter_only",
];
const STANDARD_FLOW = "standard";

/** Collapse a source config's flow-variant lists to their standard entries, in place. Returns `o`. */
export function collapseFlowVariants(o: Record<string, unknown>): Record<string, unknown> {
  const steps = Array.isArray(o.filament_flow_step_size) ? (o.filament_flow_step_size as unknown[]) : [];
  const sizes = steps.map((s) => Math.max(1, parseInt(String(s), 10) || 1));
  if (sizes.some((n) => n > 1)) {
    const total = sizes.reduce((a, b) => a + b, 0);
    const support = Array.isArray(o.filament_flow_support) ? (o.filament_flow_support as unknown[]).map(String) : [];
    // Per filament, the index of its standard entry: the first one when standard is not declared.
    const picks: number[] = [];
    let start = 0;
    for (const n of sizes) {
      const at = support.slice(start, start + n).indexOf(STANDARD_FLOW);
      picks.push(start + Math.max(0, at));
      start += n;
    }
    for (const k of FILAMENT_FLOW_VARIANT_KEYS) {
      const v = o[k];
      if (Array.isArray(v) && v.length === total) o[k] = picks.map((i) => v[i]);
    }
    o.filament_flow_step_size = sizes.map(() => "1");
    o.filament_flow_support = sizes.map(() => STANDARD_FLOW);
  }
  const proc = Array.isArray(o.process_flow_support) ? (o.process_flow_support as unknown[]).map(String) : [];
  if (proc.length > 1) {
    const at = Math.max(0, proc.indexOf(STANDARD_FLOW));
    for (const k of PROCESS_FLOW_VARIANT_KEYS) {
      const v = o[k];
      if (Array.isArray(v) && v.length === proc.length) o[k] = [v[at]];
    }
    o.process_flow_support = [STANDARD_FLOW];
  }
  // What the file was sliced FOR. The values above are now standard, so the file must say so.
  for (const k of ["filament_volume_type", "nozzle_volume_type"]) {
    const v = o[k];
    if (Array.isArray(v)) o[k] = v.map(() => STANDARD_FLOW);
  }
  return o;
}

/** A source project_settings.config, parsed and collapsed to one standard entry per filament. Throws on
 *  bad JSON. */
function parseProjectConfig(data: Uint8Array): Record<string, unknown> {
  return collapseFilamentVariants(collapseFlowVariants(JSON.parse(strFromU8(data)) as Record<string, unknown>));
}

// ── A COMPACT CONFIG NAMES ITS MATERIAL ONLY IN THE PRESET ──────────────────────────────────────
// Bambu Studio often saves a project_settings.config holding only the keys that differ from the
// system preset: no filament_type, no temperatures, just filament_settings_id "Bambu PLA Basic @BBL A1".
// Every missing key then fell through to the U1 reference, which is Snapmaker's Generic ABS, and a PLA
// keychain from MakerWorld converted to ABS at 270 °C nozzle / 90 °C bed under a preset still named
// "Bambu PLA Basic" (measured 2026-11-01 on Keychain+S.3mf, both modes). The material is read back
// from the preset name, and the keys the source left out take that material's U1 preset.

/** Material tokens, most specific first, so "PETG-CF" wins over "PETG" and "PCTG" over "PC". */
const PRESET_MATERIALS = ["PETG-CF", "PETG-GF", "PLA-CF", "PA-CF", "PCTG", "PETG", "PLA", "ABS", "ASA", "TPU", "PVA", "BVOH", "HIPS", "PET", "PC", "PA"];

/** The material a preset NAME declares ("Bambu PLA Basic @BBL A1" → "PLA"), or undefined. */
export function materialFromPresetName(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const n = name.toUpperCase();
  return PRESET_MATERIALS.find((m) => new RegExp(`(^|[^A-Z0-9])${m.replace("-", "\\-")}([^A-Z0-9]|$)`).test(n));
}

/** filament_type per filament, read back from filament_settings_id wherever the config left it out. */
export function sourceFilamentTypes(o: Record<string, unknown>): string[] {
  const types = Array.isArray(o.filament_type) ? (o.filament_type as unknown[]) : [];
  const ids = Array.isArray(o.filament_settings_id) ? (o.filament_settings_id as unknown[]) : [];
  const n = Math.max(types.length, types.length ? 0 : ids.length);
  return Array.from({ length: n }, (_, i) => {
    const t = types[i];
    return typeof t === "string" && t.trim() ? t : materialFromPresetName(ids[i]) ?? "";
  }).map((t, i, all) => t || all.find(Boolean) || "");
}

/**
 * Give each slot its material's U1 preset for every per-slot key the SOURCE did not carry. The declared
 * nozzle range is left alone: in preserve mode it describes the U1 hardware and is the temperature-clamp
 * ceiling, and a material's narrower range would cap a creator's deliberate 275 °C (see convert.test).
 */
const PRESET_FILL_SKIP = new Set(["nozzle_temperature_range_high", "nozzle_temperature_range_low"]);
function fillMissingFromPreset(out: Record<string, unknown>, src: Record<string, unknown>, machine: Machine): void {
  if (!isU1Reference(machine)) return;
  const types = (out.filament_type as string[] | undefined) ?? [];
  types.forEach((t, slot) => {
    for (const [k, v] of Object.entries(u1FilamentPreset(t) ?? {})) {
      const arr = out[k];
      if (!(k in src) && !PRESET_FILL_SKIP.has(k) && Array.isArray(arr) && slot < arr.length) arr[slot] = v;
    }
  });
}

/**
 * Identity-swap builder ("preserve" mode): keep the creator's process settings (layer height,
 * walls, infill, speeds, temps…) from the source, but take hardware identity (printer/nozzle/
 * machine/G-code/build-volume) from the U1 reference, drop foreign-only keys, and normalise every
 * per-filament array to the U1's 4 toolheads. `assign` maps source filament index → slot 0..3.
 */
function buildPreservedConfig(
  src: Record<string, unknown>,
  colors: string[],
  types: string[],
  assign: number[],
  diff?: DiffReport,
  hasVLH = false,
  machine: Machine = U1,
  brand: FilamentBrand = "source",
): string {
  const u1 = JSON.parse(JSON.stringify(machine.profile)) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (diff) diff.droppedForeignKeys = Object.keys(src).filter((k) => !(k in u1)).length;
  // The source's own feature-filament picks follow their filaments to the new slots. Remapped on a
  // copy of the source, before the reference fills in, so a reference value is never renumbered.
  src = remapSlotRefs({ ...src }, { slot: assign, mixes: hasMixes(src) });
  const sources = slotSources(assign, 4, Array.isArray(src.filament_colour) ? src.filament_colour : [], colors);

  // Start from the U1 key universe (this drops any foreign-only keys the source carried).
  for (const k of Object.keys(u1)) {
    if (isU1IdentityKey(k)) out[k] = u1[k];
    else if (k in src) out[k] = src[k];
    else out[k] = u1[k];
  }

  // Normalise per-filament PROCESS arrays (4-long in the U1 ref) to 4 slots, preserving source values.
  for (const k of Object.keys(u1)) {
    if (isU1IdentityKey(k)) continue;
    const uv = u1[k];
    if (Array.isArray(uv) && uv.length === 4) {
      const sv = out[k];
      out[k] = Array.isArray(sv) ? mapTo4(sv as unknown[], sources, uv as unknown[]) : uv;
    }
  }

  // Lock in the chosen 4 slot colours/types (already reduced to <=4 by the caller).
  const baseId = (Array.isArray(u1.filament_settings_id) ? (u1.filament_settings_id[0] as string) : "") || "Generic PLA";
  // The source's own types, mapped to slots. NOT out.filament_type: when the source has none, that is the
  // reference's ABS, which is how a PLA file became ABS.
  const srcTypesAll = sourceFilamentTypes(src);
  const prevType = srcTypesAll.length ? mapTo4(srcTypesAll, sources, ["PLA", "PLA", "PLA", "PLA"]) as string[] : undefined;
  const prevSid = out.filament_settings_id as string[] | undefined;
  out.filament_colour = [0, 1, 2, 3].map((s) => normalizeHex(colors[s] ?? "#FFFFFF"));
  out.filament_type = [0, 1, 2, 3].map((s) => types[s] ?? prevType?.[s] ?? "PLA");
  out.filament_settings_id = [0, 1, 2, 3].map((s) => {
    const t = (out.filament_type as string[])[s];
    return filamentPresetId(t, brand, prevSid?.[s] ?? baseId.replace(/^Generic\s+\S+/, `Generic ${t}`));
  });
  fillMissingFromPreset(out, src, machine);
  applyU1IdleHeads(out, src, u1);
  applyU1Safety(out, u1, diff);
  applyNozzleFit(out, src, u1, diff);
  if (hasVLH) applyVlhGuard(out, diff);
  applyNozzleEnvelope(out);
  fitFlushMatrix(out, u1, sources, src);
  // Last: the declared differences are measured against the final values.
  if (brand === "source" && isU1Reference(machine)) {
    const n = applyLibraryFilamentPresets(out, u1);
    if (diff && n) diff.libraryFilaments = n;
  }
  return JSON.stringify(out);
}

/**
 * Full Spectrum builder. The kept filament list = the 4 physical (heads) + the genuine-mix virtuals,
 * selected from the source by `keptOld` (new filament index → source filament index). Per-filament
 * source arrays (length = source filament count) are reindexed to the kept set so everything lines up;
 * filaments 5+ are realised as dithered mixes via mixed_filament_definitions (added by the caller).
 */
function buildFullSpectrumConfig(
  src: Record<string, unknown>,
  keptOld: number[], // new 0-based filament index → source 0-based index
  srcCount: number, // source filament count (to detect per-filament arrays)
  keptHex: string[] | undefined, // actual hex loaded on each head (UI override), aligned to keptOld
  diff?: DiffReport,
  hasVLH = false,
  machine: Machine = U1,
  brand: FilamentBrand = "source",
  remap?: SlotRemap, // source filament → new filament, for the feature-filament keys (none = identity)
): string {
  const u1 = JSON.parse(JSON.stringify(machine.profile)) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (diff) diff.droppedForeignKeys = Object.keys(src).filter((k) => !(k in u1)).length;
  if (remap) src = remapSlotRefs({ ...src }, remap);
  for (const k of Object.keys(u1)) {
    if (isU1IdentityKey(k)) out[k] = u1[k];
    else if (k in src) out[k] = src[k];
    else out[k] = u1[k];
  }
  // Reindex every source per-filament array (length === srcCount) to the kept set.
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (Array.isArray(v) && v.length === srcCount && !isU1IdentityKey(k)) {
      out[k] = keptOld.map((oldI) => v[oldI] ?? v[0]);
    }
  }
  // Every OTHER per-filament array still has the reference's 4 entries: the keys a compact config
  // leaves out, and any the source wrote at another length. Keep-all-colours with 6 filaments wrote 95
  // of them 4 long (2026-11-07 review). Each slot takes the source's own value where it has one, else
  // the reference's, which the material preset below then corrects for that slot's material.
  // The declared nozzle range is identity (always the reference's) but still one entry per filament.
  const refFilled: [string, number][] = []; // source keys whose slot came from the reference
  for (const k of Object.keys(out)) {
    const ref = u1[k], v = out[k];
    const range = k.startsWith("nozzle_temperature_range") && Array.isArray(ref) && ref.length === 4;
    if (!(isPerFilamentKey(k, ref) || range) || !Array.isArray(v) || v.length === keptOld.length) continue;
    const sv = !range && Array.isArray(src[k]) ? (src[k] as unknown[]) : null;
    out[k] = keptOld.map((oldI, j) => {
      if (sv && oldI < sv.length) return sv[oldI];
      if (sv) refFilled.push([k, j]);
      return (ref as unknown[])[j] ?? (ref as unknown[])[0];
    });
  }
  const srcColours = (src.filament_colour as string[]) ?? [];
  const srcTypes = sourceFilamentTypes(src);
  const baseId = (Array.isArray(u1.filament_settings_id) ? (u1.filament_settings_id[0] as string) : "") || "Generic PLA";
  const srcSid = Array.isArray(src.filament_settings_id) ? (src.filament_settings_id as string[]) : [];
  out.filament_colour = keptOld.map((i, k) => normalizeHex(keptHex?.[k] || srcColours[i] || "#FFFFFF"));
  out.filament_type = keptOld.map((i) => srcTypes[i] || "PLA");
  out.filament_settings_id = keptOld.map((i) =>
    filamentPresetId(srcTypes[i] || "PLA", brand, srcSid[i] ?? baseId.replace(/^Generic\s+\S+/, `Generic ${srcTypes[i] || "PLA"}`)),
  );
  fillMissingFromPreset(out, src, machine);
  if (isU1Reference(machine)) {
    for (const [k, j] of refFilled) {
      const v = u1FilamentPreset((out.filament_type as string[])[j])?.[k];
      if (v !== undefined && !PRESET_FILL_SKIP.has(k)) (out[k] as unknown[])[j] = v;
    }
  }
  applyU1IdleHeads(out, src, u1);
  applyU1Safety(out, u1, diff);
  applyNozzleFit(out, src, u1, diff);
  if (hasVLH) applyVlhGuard(out, diff);
  applyNozzleEnvelope(out);
  fitFlushMatrix(out, u1, keptOld, src);
  // Last: the declared differences are measured against the final values.
  if (brand === "source" && isU1Reference(machine)) {
    const n = applyLibraryFilamentPresets(out, u1);
    if (diff && n) diff.libraryFilaments = n;
  }
  return JSON.stringify(out);
}

// ---------- analysis (for the color picker UI) ----------

export type Encoding = "simple" | "object" | "painted" | "by-layer";
export type Analysis = {
  colors: string[];
  types: string[];
  painted: boolean;
  maxSlot: number;
  encoding: Encoding;
  usage: number[]; // per-color printed volume (mm³) of the parts each extruder prints; part counts when volume cannot be measured
  variableLayers: boolean; // file carries adaptive/variable layer height (layer_config_ranges/heights_profile)
  bandPlan?: BandPlan; // painted files only: vertical colour-banding analysis (manual filament-swap candidacy)
  fullSpectrumFile?: boolean; // a PrusaSlicer ColorMix file: first 4 palette entries are the physical bases
  flavour?: Flavour; // source slicer 3MF dialect (bambu/orca/prusa/generic) — drives retarget grouping
  prusaModel?: string; // the printer_model a PrusaSlicer project was made for, when its settings are that printer's
  swapsWithheld?: true; // they would, but for its wall, infill or support filaments (byLayerColors), or swapBlock
  swapBlock?: SwapBlock; // no swap by height can be planned for it, painted or not
  features?: number[]; // painted: the filaments objects name for walls and infill, and those of supports (bandSpoolsStay)
  swapPauses?: true; // more than four colors, changed by height: pauses can keep them all (U1)
  stops?: true; // the project pauses, or changes color or filament, at a height
  heightCode?: { heights: number[]; model?: string }; // raw G-code at a height, and the printer model it was written for: any other loses it
  ownStops?: OwnStopsSource; // painted files: pauses and colour changes by height the project has itself
  prusaStale?: boolean; // a PrusaSlicer project whose settings are not the printer's it names (prusaSettings)
};

/** The plate numbers a model_settings.config names, in its order. */
const plateNumbers = (modelSettings: string) => [...modelSettings.matchAll(/key="plater_id"\s+value="(\d+)"/g)].map((m) => Number(m[1]));

/** A project's own stops by height, less the raw G-code a move to the U1 removes, and the layers it was made with. */
function ownStopsOf(entries: Record<string, Uint8Array>): OwnStopsSource {
  const find = (re: RegExp) => Object.entries(entries).find(([p]) => re.test(p))?.[1];
  const file = find(/(^|\/)custom_gcode_per_layer\.xml$/i);
  let xml = !file ? "" : projectPrinterModel(entries) === MACHINES.u1.printerModel ? strFromU8(file) : withoutHeightCode(strFromU8(file)).xml;
  if (!/<layer\b/.test(xml)) xml = "";
  const settings = find(/model_settings\.config$/i);
  let nozzle = NaN, cfg: Record<string, unknown> | undefined;
  try {
    cfg = parseProjectConfig(find(/project_settings\.config$/i)!);
    nozzle = nozzleOf(cfg);
  } catch {
    /* no readable settings: the converter falls back the same way */
  }
  const fit = withFittingHeights(entries), asIs = ownLayerHeights(fit), flat = ownLayerHeights(fit, true), profileFirst = profileFirstLayer(fit);
  return { xml, plates: settings ? plateNumbers(strFromU8(settings)) : [], ...(cfg ? layersOf(cfg) : { noSettings: true }), ...(Number.isFinite(nozzle) ? { nozzle } : {}), ...(profileFirst ? { profileFirst } : {}), ...(asIs !== undefined || flat !== undefined ? { uneven: { asIs, flat } } : {}) };
}

/** Count how often each slot index (1-based) is referenced by object extruder metadata. */
function tallyUsageByCount(entries: Record<string, Uint8Array>, n: number): number[] {
  const usage = new Array<number>(n).fill(0);
  for (const [path, data] of Object.entries(entries)) {
    if (!path.toLowerCase().endsWith(".config")) continue;
    for (const m of strFromU8(data).matchAll(/key="extruder"\s+value="(\d+)"/g)) {
      const v = parseInt(m[1], 10);
      if (v >= 1 && v <= n) usage[v - 1] += 1;
    }
  }
  return usage;
}

// ---------- colour usage by material, not by part count ----------
// When a file has more colours than the printer has slots, reduceColors merges the LEAST-used one into
// its nearest-looking neighbour. "Used" was the number of parts naming that extruder. A Lightbox Maker
// box (MakerWorld, 2026-11-30) has its picture as 237 small parts in 4 colours and its whole black body
// as 4 big parts, so black counted as the least used. It merged into the picture's dark brown, and the
// body, which blocks the light, printed in the face's filament. Usage is now the VOLUME of the parts
// each colour prints: a part's own extruder, else its object's. Counts remain the fallback when the
// file has no Bambu/Orca model_settings parts to measure.

/** Volume (mm³) of a 3MF mesh object, from its vertices and triangles, scanned with indexOf. */
export function meshVolume(objectXml: string): number {
  const v: number[] = [];
  let i = 0;
  for (;;) {
    i = objectXml.indexOf("<vertex", i);
    if (i < 0) break;
    const close = objectXml.indexOf(">", i);
    if (close < 0) break;
    const a = tagAttrs(objectXml.slice(i, close + 1));
    v.push(parseFloat(a.x) || 0, parseFloat(a.y) || 0, parseFloat(a.z) || 0);
    i = close + 1;
  }
  let vol = 0;
  i = 0;
  for (;;) {
    i = objectXml.indexOf("<triangle", i);
    if (i < 0) break;
    const close = objectXml.indexOf(">", i);
    if (close < 0) break;
    const a = tagAttrs(objectXml.slice(i, close + 1));
    const p = 3 * parseInt(a.v1, 10), q = 3 * parseInt(a.v2, 10), r = 3 * parseInt(a.v3, 10);
    if (p >= 0 && q >= 0 && r >= 0 && Math.max(p, q, r) + 2 < v.length) {
      // signed tetrahedron with the origin: p · (q × r) / 6
      vol += (v[p] * (v[q + 1] * v[r + 2] - v[q + 2] * v[r + 1])
        - v[p + 1] * (v[q] * v[r + 2] - v[q + 2] * v[r])
        + v[p + 2] * (v[q] * v[r + 1] - v[q + 1] * v[r])) / 6;
    }
    i = close + 1;
  }
  return Math.abs(vol);
}

/**
 * Walk every printable part named in model_settings.config, calling `visit(meshXml, extruder)` with the
 * part's mesh object and its extruder (the part's own, else its object's). Modifiers and negative parts
 * are skipped; an object without a <part> list is visited as its mesh, or each of its components. Each
 * model file is decoded once and its objects indexed once: a Lightbox box has 242 parts in one 24 MB
 * object file, and decoding it per part took 1.6 s. Returns false when there is no model_settings to walk.
 */
function walkParts(entries: Record<string, Uint8Array>, n: number, visit: (meshXml: string, extruder: number) => void): boolean {
  const ms = Object.entries(entries).find(([p]) => (p.split("/").pop() ?? "").toLowerCase() === "model_settings.config");
  const main = Object.entries(entries).find(([p]) => p.replace(/^\//, "").toLowerCase() === "3d/3dmodel.model");
  if (!ms || !main) return false;
  const settings = strFromU8(ms[1]), mainXml = strFromU8(main[1]);
  const files = new Map<string, { xml: string; at: Map<string, number> }>();
  const fileOf = (path: string) => {
    const want = path.replace(/^\//, "").toLowerCase();
    let f = files.get(want);
    if (!f) {
      const key = want === "3d/3dmodel.model" ? main[0] : Object.keys(entries).find((k) => k.replace(/^\//, "").toLowerCase() === want);
      const xml = key ? (key === main[0] ? mainXml : strFromU8(entries[key])) : "";
      const at = new Map<string, number>();
      for (let k = xml.indexOf("<object "); k >= 0; k = xml.indexOf("<object ", k + 8)) {
        const id = tagAttrs(xml.slice(k, xml.indexOf(">", k) + 1)).id;
        if (id && !at.has(id)) at.set(id, k);
      }
      f = { xml, at };
      files.set(want, f);
    }
    return f;
  };
  const objectXml = (path: string, id: string): string | null => {
    const f = fileOf(path), k = f.at.get(id);
    if (k === undefined) return null;
    const e = f.xml.indexOf("</object>", k);
    return f.xml.slice(k, e < 0 ? undefined : e);
  };
  // A main-model object's components: part (component objectid) → the file holding its mesh.
  const partFile = new Map<string, string>();
  const partPath = (objectId: string, partId: string): string => {
    if (!partFile.has(`${objectId}/`)) { // first part of this object: read its component list once
      partFile.set(`${objectId}/`, "");
      const obj = objectXml("3D/3dmodel.model", objectId) ?? "";
      for (let k = obj.indexOf("<component"); k >= 0; k = obj.indexOf("<component", k + 10)) {
        const a = tagAttrs(obj.slice(k, obj.indexOf(">", k) + 1));
        if (a.objectid) partFile.set(`${objectId}/${a.objectid}`, a["p:path"] ?? a.path ?? "3D/3dmodel.model");
      }
    }
    return partFile.get(`${objectId}/${partId}`) ?? "3D/3dmodel.model";
  };
  let i = 0;
  for (;;) {
    const a = settings.indexOf("<object ", i);
    if (a < 0) break;
    const b = settings.indexOf("</object>", a);
    if (b < 0) break;
    const block = settings.slice(a, b);
    i = b + 9;
    const objectId = tagAttrs(block.slice(0, block.indexOf(">") + 1)).id;
    const firstPart = block.indexOf("<part ");
    const head = firstPart < 0 ? block : block.slice(0, firstPart);
    const objExt = parseInt(/key="extruder"\s+value="(\d+)"/.exec(head)?.[1] ?? "1", 10) || 1;
    if (!objectId) continue;
    if (firstPart < 0) {
      // No <part> list: the object prints as one piece, its own mesh or its components'.
      if (objExt < 1 || objExt > n) continue;
      const obj = objectXml("3D/3dmodel.model", objectId);
      if (obj?.includes("<mesh")) visit(obj, objExt);
      else if (obj) {
        for (let k = obj.indexOf("<component"); k >= 0; k = obj.indexOf("<component", k + 10)) {
          const ca = tagAttrs(obj.slice(k, obj.indexOf(">", k) + 1));
          const mesh = ca.objectid ? objectXml(partPath(objectId, ca.objectid), ca.objectid) : null;
          if (mesh) visit(mesh, objExt);
        }
      }
      continue;
    }
    let j = firstPart;
    while (j >= 0) {
      const end = block.indexOf("</part>", j);
      const part = block.slice(j, end < 0 ? undefined : end);
      j = end < 0 ? -1 : block.indexOf("<part ", end);
      const pa = tagAttrs(part.slice(0, part.indexOf(">") + 1));
      if ((pa.subtype ?? "normal_part") !== "normal_part") continue; // modifiers, negative parts print nothing
      const ext = parseInt(/key="extruder"\s+value="(\d+)"/.exec(part)?.[1] ?? "", 10) || objExt;
      if (ext < 1 || ext > n || !pa.id) continue;
      const mesh = objectXml(partPath(objectId, pa.id), pa.id);
      if (mesh) visit(mesh, ext);
    }
  }
  return true;
}

/** Per slot (1-based extruder), the volume of the model parts it prints; null when nothing measured. */
function tallyUsageByVolume(entries: Record<string, Uint8Array>, n: number): number[] | null {
  const usage = new Array<number>(n).fill(0);
  let measured = 0;
  walkParts(entries, n, (mesh, ext) => {
    const vol = meshVolume(mesh);
    if (vol > 0) { usage[ext - 1] += vol; measured++; }
  });
  return measured ? usage : null;
}

/** Per-slot usage for colour reduction: printed volume when the file lets us measure it, else part counts. */
function tallyUsage(entries: Record<string, Uint8Array>, n: number): number[] {
  return tallyUsageByVolume(entries, n) ?? tallyUsageByCount(entries, n);
}

/** The filaments a project names by height: `changes` by color changes, `followed` those in blocks the slicers follow, `ranges` by height ranges. */
function heightSlots(entries: Record<string, Uint8Array>): { changes: Set<number>; followed: Set<number>; ranges: Set<number> } {
  const changes = new Set<number>(), followed = new Set<number>(), ranges = new Set<number>();
  for (const [path, data] of Object.entries(entries)) {
    const base = path.toLowerCase().split("/").pop();
    if (base === "custom_gcode_per_layer.xml") {
      const xml = strFromU8(data), blocks = xml.match(/<plate>[\s\S]*?<\/plate>/g) ?? [xml];
      for (const block of blocks)
        for (const [tag] of block.matchAll(LAYER_TAG)) {
          const slot = /\btype="2"/.test(tag) ? parseInt(/\bextruder="(\d+)"/.exec(tag)?.[1] ?? "", 10) : NaN;
          if (Number.isNaN(slot)) continue;
          changes.add(slot);
          if (followsChanges(block)) followed.add(slot);
        }
    }
    if (base === "layer_config_ranges.xml")
      for (const m of strFromU8(data).matchAll(RANGE_SLOT_REF)) ranges.add(parseInt(m[3], 10));
  }
  return { changes, followed, ranges };
}

/** The filaments the parts print with from the bed: a part's own, else its object's, else 1. */
function baseSlots(entries: Record<string, Uint8Array>): Set<number> {
  const slots = new Set<number>();
  const own = (xml: string) => Number(/key="extruder"\s+value="(\d+)"/.exec(xml)?.[1]) || 0;
  for (const [path, data] of Object.entries(entries)) {
    if (path.toLowerCase().split("/").pop() !== "model_settings.config") continue;
    for (const [object] of strFromU8(data).matchAll(/<object\b[\s\S]*?<\/object>/g)) {
      const parts = object.match(/<part\b[\s\S]*?<\/part>/g) ?? [], all = own(object.split(/<part\b/)[0]) || 1;
      for (const slot of parts.length ? parts.map((p) => own(p) || all) : [all]) slots.add(slot);
    }
  }
  return slots.size ? slots : slots.add(1);
}

/** The filaments named for walls, infill and surfaces (by the project, where 0 and 1 mean the part's own, or by objects), and for supports
 *  that print: an object's own settings replace the project's. With the switch off, enforced layers still print supports and a raft
 *  prints in their filament; painted enforcers alone print none. Height ranges name none: both slicers ignore filaments and
 *  the support switch there, though not the infill density (Snapmaker Orca 2.4.3 and OrcaSlicer 2.5.4, painted, sliced 2026-12-24). */
function featureSlots(entries: Record<string, Uint8Array>): { project: Set<number>; objects: Set<number>; support: Set<number> } {
  const project = new Set<number>(), objects = new Set<number>(), support = new Set<number>(), key = /^(?:\w+_)?(wall|infill|surface|support|support_interface)_filament(?:_id)?$/;
  const on = (v: unknown) => /^(1|true)$/i.test(String(v)), named = new Map<string, number>(), listed: string[] = [];
  const above0 = (v: unknown) => Number(Array.isArray(v) ? v[0] : v) > 0;
  const prints = (get: (k: string) => unknown) => on(get("enable_support")) || above0(get("enforce_support_layers")) || above0(get("raft_layers"));
  let settings: Record<string, unknown> = {};
  for (const [path, data] of Object.entries(entries)) {
    const base = path.toLowerCase().split("/").pop();
    if (base === "model_settings.config") listed.push(...(strFromU8(data).match(/<object\b[\s\S]*?<\/object>/g) ?? []));
    if (base !== "project_settings.config") continue;
    try {
      const cfg = parseProjectConfig(data);
      settings = cfg;
      for (const [k, v] of Object.entries(cfg)) {
        const of = key.exec(k)?.[1], slot = Number(v);
        if (!of) continue;
        if (of.startsWith("support")) { if (slot > 0) named.set(k, slot); }
        else if (slot > 1) project.add(slot);
      }
    } catch {
      /* unreadable settings: said elsewhere */
    }
  }
  if (prints((k) => settings[k])) for (const slot of named.values()) support.add(slot);
  for (const xml of listed) {
    const own = [...xml.matchAll(/key="(\w+)"\s+value="([^"]*)"/g)].map((m) => [m[1], m[2]] as const), kept = new Map(named);
    for (const [k, v] of own) {
      const of = key.exec(k)?.[1], slot = Number(v);
      if (!of) continue;
      if (of.startsWith("support")) kept.set(k, slot);
      else if (slot > 0) objects.add(slot);
    }
    if (prints((k) => own.find(([key]) => key === k)?.[1] ?? settings[k])) for (const slot of kept.values()) if (slot > 0) support.add(slot);
  }
  return { project, objects, support };
}

export type SwapBlock = "sequence" | "raft";
/**
 * Why no filament swap by height can be planned for a project, whatever its colors. Sliced 2026-12-24, Snapmaker Orca 2.4.3 and OrcaSlicer 2.5.4:
 *  - object by object, on any of its plates: both leave every pause out, with one object too, and the fifth color prints from the old spool;
 *  - on a raft: a pause's height counts from the bed and the painted colors from the object, which the raft lifts, so the pause comes early.
 * A plate's own print sequence replaces the project's, and an object's own raft too.
 */
export function swapBlock(entries: Record<string, Uint8Array>): SwapBlock | undefined {
  const cfg = outCfgOf(entries) ?? {}, xml = Object.entries(entries).filter(([p]) => /(^|\/)model_settings\.config$/i.test(p)).map(([, d]) => strFromU8(d)).join("");
  const own = (tag: string, key: string) => (xml.match(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>|<${tag} [\\s\\S]*?</${tag}>`, "g")) ?? []).map((b) => new RegExp(`key="${key}"\\s+value="([^"]*)"`).exec(b)?.[1]);
  const any = (tag: string, key: string, is: (v: unknown) => boolean) => { const all = own(tag, key); return (all.length ? all : [undefined]).some((v) => is(v ?? cfg[key])); };
  if (any("plate", "print_sequence", (v) => /object/i.test(String(v)))) return "sequence";
  return any("object", "raft_layers", (v) => Number(Array.isArray(v) ? v[0] : v) > 0) ? "raft" : undefined;
}

/** The project's settings among these files, if any. */
function outCfgOf(files: Record<string, Uint8Array>): Record<string, unknown> | undefined {
  const data = Object.entries(files).find(([p]) => /(^|\/)project_settings\.config$/i.test(p))?.[1];
  try {
    return data && parseProjectConfig(data);
  } catch {
    return undefined;
  }
}

const several = (...slots: Iterable<number>[]) => new Set(slots.flatMap((s) => [...s]).filter((s) => s > 0)).size > 1;

/**
 * Color changes by height, sliced 2026-12-23 in Snapmaker Orca 2.4.3 and OrcaSlicer 2.5.4. `made`: the changes they make. None
 * unless the whole model prints with one filament (they look plate by plate, this at the whole project), but a pause runs all
 * the same. `pauses`: whether filament-swap pauses can keep every color: more than four in use, those past the fourth by
 * height only (a whole part on filament 5 would print from the spool filament 1 is on). `withheld`: they could, but for
 * - walls or infill in another filament: OrcaSlicer ignores the changes, for a project's setting Snapmaker Orca doesn't;
 * - supports with a filament of their own, which they keep to the top, on a head that gets another spool;
 * - nothing on head 1: Snapmaker Orca ignores the changes.
 */
function byLayerColors(entries: Record<string, Uint8Array>, parts: Set<number>): { made: Set<number>; pauses: boolean; withheld: boolean } {
  const { followed, ranges } = heightSlots(entries), base = baseSlots(entries), { project, objects, support } = featureSlots(entries);
  if (several(base, ranges)) return { made: new Set(), pauses: false, withheld: false };
  const used = [...new Set([...followed, ...base])], head = (slot: number) => (slot - 1) % N_PHYSICAL;
  const fits = followed.size > 0 && Math.max(0, ...parts) <= N_PHYSICAL && used.length > N_PHYSICAL;
  const ignored = several(base, objects);
  const safe = !swapBlock(entries) && !ignored && !several(base, project) && used.some((s) => head(s) === 0) && ![...support].some((own) => used.some((s) => s !== own && head(s) === head(own)));
  return { made: ignored ? new Set() : followed, pauses: fits && safe, withheld: fits && !safe };
}

/** The filaments whose spools a band swap must leave on. Paint wins over the project's wall and infill filaments, but not
 *  everywhere over an object's own (Snapmaker Orca 2.4.3, sliced 2026-12-23). */
function paintedFeatures(entries: Record<string, Uint8Array>): number[] {
  const { objects, support } = featureSlots(entries);
  return [...new Set([...objects, ...support])];
}

export async function analyzeThreeMF(file: File): Promise<Analysis> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const read = readThreeMF(buf);
  const entries = sayTooLarge(() => applyPrusaVolumePaint(read));
  let colors: string[] = [];
  let types: string[] = [];
  let painted = false;
  let maxSlot = 0;
  let variableLayers = false;
  const partSlots = new Set<number>();
  for (const [path, data] of Object.entries(entries)) {
    const lower = path.toLowerCase();
    const base = lower.split("/").pop() ?? "";
    if (base === "layer_config_ranges.xml" || base === "layer_heights_profile.txt") variableLayers = true;
    if (base === "project_settings.config") {
      try {
        const o = parseProjectConfig(data);
        colors = (Array.isArray(o.filament_colour) ? o.filament_colour : []) as string[];
        types = sourceFilamentTypes(o);
      } catch {
        /* ignore */
      }
    }
    // Painted via Bambu/Orca paint_color OR PrusaSlicer's slic3rpe:mmu_segmentation (same data).
    if (lower.endsWith(".model") && !painted && /paint_color|slic3rpe:mmu_segmentation/.test(strFromU8(data))) painted = true;
    if (lower.endsWith(".config")) {
      for (const m of strFromU8(data).matchAll(/key="extruder"\s+value="(\d+)"/g)) {
        const v = parseInt(m[1], 10);
        partSlots.add(v);
        if (v > maxSlot) maxSlot = v;
      }
    }
  }
  // Prusa files carry no project_settings.config — take the palette from Slic3r_PE.config.
  if (!colors.length) {
    const pp = readPrusaPalette(entries);
    if (pp) {
      colors = pp.colours;
      types = pp.types;
    }
  }
  // PrusaSlicer "Full Spectrum" (ColorMix): the true palette is the 4 bases + N mixed colours from
  // Prusa_Slicer_full_spectrum.json — filament_colour only lists the 4 bases, so use the fuller one.
  const fsPal = paletteFromFullSpectrum(entries);
  const fullSpectrumFile = !!fsPal;
  if (fsPal && fsPal.length > colors.length) colors = fsPal;
  // A slicer's filament list is often padded past the slots the model actually uses (extra AMS spools,
  // sometimes a repeated colour), which inflates the colour count and can wrongly push a file past the
  // U1's 4 slots. For non-painted files the geometry references slots 1..maxSlot, so drop any trailing
  // palette entries beyond that. (Painted files count used colours from the mesh; FS palettes stay intact.)
  // Heights name filaments too: a part on filament 1 whose other colors come by height is not a one-color file.
  const byHeight = heightSlots(entries);
  const byLayer = byLayerColors(entries, partSlots), blocked = swapBlock(entries);
  const lastSlot = Math.max(maxSlot, ...byHeight.ranges, ...byLayer.made);
  if (!painted && !fullSpectrumFile && maxSlot >= 1 && lastSlot < colors.length) {
    colors = colors.slice(0, lastSlot);
    types = types.slice(0, lastSlot);
  }
  if (colors.length > MAX_COLORS) throw tooManyColours(colors.length);
  let encoding: Encoding = "simple";
  if (colors.length > 4) encoding = painted ? "painted" : maxSlot > 4 ? "object" : "by-layer";

  // Painted, multicolour files: is it cleanly VERTICALLY colour-banded (every layer ~one colour)? If so
  // it's a candidate for exact printing via a few manual filament-swap pauses instead of Full Spectrum.
  // Skip the mesh parse for non-painted / single-colour files (nothing to band) — and it's guarded: a
  // too-big-to-sample mesh yields no positions, so detectColorBands simply reports not-banded.
  // Skip for big files: this runs on the MAIN thread, so a full mesh parse (e.g. a 150MB model) would
  // freeze the UI and make picking a file feel stuck. Consumers that need bands (the convert page) already
  // recompute them off-thread from the worker mesh, so this is a cheap extra only worth it for small files.
  let bandPlan: BandPlan | undefined;
  if (painted && colors.length > 1 && buf.length < 8_000_000) {
    try {
      const mesh = extractMeshFromBuffer(buf);
      if (mesh.positions.length > 0) bandPlan = detectColorBandsForMesh(mesh, mesh.baseState);
    } catch {
      /* band detection is best-effort — never block analysis on it */
    }
  }

  const prusa = prusaSettings(entries);
  const ownStops = ownStopsOf(entries), features = paintedFeatures(entries);
  const code = heightCodeAt(entries, strFromU8), model = projectPrinterModel(entries) ?? prusaPrinterModel(entries);
  return {
    colors: colors.map(normalizeHex),
    types,
    painted,
    maxSlot,
    encoding,
    usage: tallyUsage(entries, colors.length),
    variableLayers,
    bandPlan,
    fullSpectrumFile,
    flavour: detectFlavour(entries),
    ...(prusa ? (prusa.own ? { prusaModel: prusa.model } : { prusaStale: true }) : {}), ...(blocked ? { swapBlock: blocked } : {}), ...(painted && ownStops ? { ownStops } : {}), ...(!painted && byLayer.pauses ? { swapPauses: true as const } : {}), ...(!painted && byLayer.withheld ? { swapsWithheld: true as const } : {}), ...(painted && features.length ? { features } : {}), ...(hasStops(entries, strFromU8) ? { stops: true as const } : {}),
    ...(code.length ? { heightCode: { heights: code, ...(model ? { model } : {}) } } : {}) };
}

/** Coarse material family — used to flag prime/wipe-tower adhesion risk between mixed filaments. */
function materialFamily(t: string): string {
  const s = (t || "").toUpperCase();
  if (s.includes("TPU") || s.includes("TPE")) return "TPU";
  if (s.includes("PETG") || s.includes("PCTG")) return "PETG";
  if (s.includes("ASA")) return "ASA";
  if (s.includes("ABS")) return "ABS";
  if (s.includes("PLA")) return "PLA";
  if (s.includes("NYLON") || /\bPA\b|PAHT|PA6|PA12/.test(s)) return "NYLON";
  return s || "PLA";
}

// A message KEY plus its params, not a finished sentence. This module has no access to the request
// locale, so building English here made every converter advisory English in all 7 locales — the page
// around them was translated and these were not. The render site resolves `key` against the
// `convert` namespace.
/** Messages about opening a file saved for a Prusa (CleanResult.prusaNotes), shared by the page and the extension. */
export type PrusaNote = "warnPrusaPickFirst" | "warnPrusaStale" | "warnPrusaArrange" | "warnPrusaTower" | "warnPrusaSunk" | "warnPrusaHeights";

/** Messages about a file saved for another printer model (CleanResult.retargetNotes); each takes {printer}. */
export type RetargetNote = "warnPurgeReset" | "warnStandardFlow" | "warnFilamentCode" | "warnPickFilament" | "warnPresetValues" | "warnTowerCheck" | "warnTowerNoRoom" | "warnStopsMayGo" | "warnRespool" | "warnLayersMayGo" | "warnLayersGo" | "warnPlateMoved" | "warnPlateOff" | "warnPlateUnread" | "warnClosest" | "warnThickFilament" | "warnNoProfile";

export type ConvertWarning = {
  level: "warn" | "info";
  key: string;
  params?: Record<string, string | number>;
};

/**
 * The canonical ENGLISH rendering of a ConvertWarning.
 *
 * The website resolves warning keys through next-intl and never calls this. It exists for the
 * browser extension, which has no i18n runtime and is English-only — keeping the wording here means
 * the two surfaces can't drift, and the extension no longer has to regex-match on prose to identify
 * a warning (it matches on `key`).
 */
export function warningTextEn(w: ConvertWarning): string {
  const p = w.params ?? {};
  switch (w.key) {
    case "warnMixedFilaments":
      return `This file mixes ${p.families} filaments. On the U1's prime/wipe tower these can fail to bond to each other (e.g. PLA won't stick to PETG → "spaghetti"). In Orca, set the prime tower's filament to your main material instead of "Default".`;
    case "warnPrusaPickFirst":
      return `Choose your ${p.printer} and filament in PrusaSlicer first, then use File > Open Project for this file. Don't drag it in or double-click it: the purge tower can end up inside the model. It uses the profiles you chose: spool colors and print settings aren't in the file.`;
    case "warnPrusaArrange":
      return "These models come from more than one plate or a bigger bed, and PrusaSlicer opens them as one block. Press Arrange there before you slice.";
    case "warnPrusaStale":
      return "The printer settings in this file are incomplete or belong to another printer, as in files BedReady saved for a Prusa before 0.6.22, so they are left out. Convert the original file again if you have it.";
    case "warnPrusaTower":
      return "There's no clear room for the purge tower beside these models. In PrusaSlicer, move it off them before you slice.";
    case "warnPrusaSunk":
      return "Some models reach below the bed. PrusaSlicer lifts them onto it, so the hidden part prints too. Lower them again there before you slice.";
    case "warnPrusaHeights":
      return "If PrusaSlicer asks about objects at multiple heights, answer No.";
    case "warnPurgeReset":
      return "The purge table in this file couldn't be read, so every color change uses the standard amount. Recalculate the flushing volumes in your slicer before you print.";
    case "warnStandardFlow":
      return `This file was set for a High Flow nozzle. It's now set for a standard one. If your ${p.printer} has a High Flow nozzle, choose it in your slicer.`;
    case "warnFilamentCode":
      return `Your own filament or process G-code was written for another printer, so it was removed. Add it again in your slicer if your ${p.printer} understands it.`;
    case "warnPickFilament":
      return "Choose your filament again in the slicer, so its fan and filter settings are right for this printer.";
    case "warnPresetValues":
      return `For settings the creator hadn't changed, the file now uses Bambu's own nozzle and bed temperatures, flow and speeds for the ${p.printer}. They can differ from the original.`;
    case "warnTowerCheck":
      return "The prime tower may stand on the model or off the plate. Check where it stands in your slicer before you print.";
    case "warnTowerNoRoom":
      return "At least one plate has no free room for the prime tower. If it prints in several filaments, move the prime tower or the models in your slicer before you slice.";
    case "warnNoProfile":
      return "This file doesn't name a print profile. In Bambu Studio, choose one for your printer before you slice.";
    case "warnStopsMayGo":
      return "Some slicers drop pauses and color changes from this file. Check the layer slider before you print.";
    case "warnLayersMayGo":
      return "OrcaSlicer may drop this file's uneven layer heights. Open it in Snapmaker Orca to keep them.";
    case "warnLayersGo":
      return "The uneven layer heights of at least one model don't fit its size, so your slicer prints it with even layers. Set them again in your slicer if you want them.";
    case "warnPlateMoved":
      return `A plate's layout didn't fit in the middle of the ${p.printer}'s bed, so we moved it as a whole to where it fits. Check it before you print.`;
    case "warnPlateOff":
      return `We couldn't place a plate on the ${p.printer}'s bed. Check it in your slicer before you print, and rearrange or scale its models.`;
    case "warnPlateUnread":
      return `We couldn't measure every model, so a plate may not be in the middle of the ${p.printer}'s bed. Check the plates before you print.`;
    case "warnClosest":
      return "Your slicer doesn't have every setting this file uses, such as an infill pattern or a seam, so the closest one is set. Check them before you slice.";
    case "warnThickFilament":
      return `This file was made for 2.85 mm filament, and the ${p.printer} takes 1.75 mm. We set 1.75 mm and removed the flow and speed values tuned for the thick one. Choose your own filament in your slicer before you slice.`;
    case "warnRespool":
      return "Before you print each plate, put the first four spools back on their heads.";
    case "warnHeightCode":
      return `Printer commands (G-code) at ${p.heights} mm were written for another printer, so they were removed. A calibration test, such as a pressure advance pattern, doesn't work without them. Make it again in your slicer for your ${p.printer}.`;
    case "warnPartKinds":
      return "This file type can't hold PrusaSlicer's negative volumes, modifiers, support blockers or enforcers, so they're left out. Holes cut by a negative volume print solid. Add them again in your slicer.";
    case "warnPartSettings":
      return "Some settings on modifiers, parts or objects weren't carried over. Check them in your slicer.";
    case "warnPaintedEdits":
      return `Colors are painted onto the mesh. After converting, don't use "Split to objects/parts" or the Cut tool in Orca — those drop painted colors.`;
    case "warnOverFourByLayer":
      return `${p.count} colors — more than the U1's 4 slots. Turn on the M600 spool-swap pauses below to keep all ${p.count}; leave them off and the least-used colors merge into their nearest match.`;
    case "warnOverFourMerge":
      return `${p.count} colors — more than the U1's 4 slots. Turn on Full Spectrum below to keep all ${p.count}, reproduced by mixing your 4 filaments; leave it off and the least-used colors merge into their nearest match.`;
    case "warnOverhangYes":
      return `Steep overhangs detected (~${p.percent}% of the surface). Supports are recommended — the converter keeps your source file's support setting, so if it didn't already have them, turn Supports on in Snapmaker Orca before slicing.`;
    case "warnOverhangNo":
      return `No significant overhangs detected — this model likely prints without supports. The converter keeps whatever support setting your source file had.`;
    case "warnTooBig":
      return `This model is ${p.x}×${p.y}×${p.z} mm — larger than the ${p.printer ?? "Snapmaker U1"}'s ${p.bedX ?? p.maxXY}×${p.bedY ?? p.maxXY}×${p.maxZ} mm build volume. It may not fit; rotate or rescale in your slicer.`;
    default:
      return w.key;
  }
}

/** Warning keys meaning "you have more than 4 colours and some will be merged". */
export const OVER_FOUR_KEYS = ["warnOverFourByLayer", "warnOverFourMerge"];

/**
 * Pre-conversion advisories for the user (computed from the analysis, before they download):
 * prime/wipe-tower material-adhesion risk, painted-color edit fragility, and >4-colour handling.
 * Evidence-backed by the converter research (tower collapse is the #1 documented U1 failure;
 * paint is lost by Orca's split/cut).
 */
export function convertWarnings(a: Analysis, usedColors?: number): ConvertWarning[] {
  const out: ConvertWarning[] = [];
  // For painted files, prefer the count of colours actually used (the filament list can carry
  // extra, unpainted spools). By-layer/object-assigned counts come from the filament list.
  const colorCount = a.painted && typeof usedColors === "number" ? usedColors : a.colors.length;
  const fams = [...new Set(a.types.filter(Boolean).map(materialFamily))];
  if (fams.length > 1)
    out.push({ level: "warn", key: "warnMixedFilaments", params: { families: fams.join(" + ") } });
  if (a.painted) out.push({ level: "info", key: "warnPaintedEdits" });
  if (colorCount > 4)
    out.push({
      level: "info",
      // by-layer files can keep every colour via M600 pauses, so they get a different sentence.
      key: a.swapPauses ? "warnOverFourByLayer" : "warnOverFourMerge",
      params: { count: colorCount },
    });
  return out;
}

/** What slicer/printer profile (if any) is baked into a .3mf — used to flag foreign uploads. */
export type ProfileInfo = {
  hasProfile: boolean; // carries a slicer profile (project/Slic3r config) at all
  brand: string | null; // "Bambu", "Prusa", "Snapmaker"… inferred from the printer
  printer: string | null; // raw printer name from the profile, e.g. "Bambu Lab X1 Carbon"
  isU1: boolean; // the embedded profile already targets the Snapmaker U1
  foreign: boolean; // has a profile, but it's for a non-U1 printer → suggest the converter
};

/** Map a printer/profile string to a known brand. null if unrecognized. */
function brandFromText(s: string): string | null {
  const t = s.toLowerCase();
  if (/snapmaker|\bu1\b/.test(t)) return "Snapmaker";
  if (/bambu|\bx1\b|\bp1[ps]?\b|\ba1\b|\bh2d\b/.test(t)) return "Bambu";
  // MK4S, MK4IS, MINIIS and COREONE — Prusa's CURRENT models — all failed the previous form,
  // because `\bmk[234]\b` needs a word boundary straight after the digit and "MK4S" has none.
  // Found by building a real PrusaSlicer .3mf and reading what came back, not by inspection.
  if (/prusa|slic3r|\bmk[234](\.\d)?(i?s)?\b|\bmini(\+|is)?\b|\bxl\b|core\s*one/.test(t)) return "Prusa";
  if (/creality|ender|\bk1\b|\bk2\b/.test(t)) return "Creality";
  if (/elegoo|neptune|centauri/.test(t)) return "Elegoo";
  if (/anycubic|kobra/.test(t)) return "Anycubic";
  if (/qidi/.test(t)) return "Qidi";
  if (/voron/.test(t)) return "Voron";
  return null;
}

/**
 * One key out of a PrusaSlicer `Slic3r_PE.config`, which is an INI written as a comment block.
 *
 * ── WHY THIS IS NOT `ini.match(/printer_model\s*=\s*(.+)/i)` ────────────────────────────────────
 *
 * That is what it was, and every Prusa file in the library's `samples/` came back wrong. Both keys
 * this reads have a DECOY that sorts ahead of them in the file, and an unanchored search takes the
 * first hit:
 *
 *   line  34  ; compatible_printers_condition_cummulative = "printer_model=~/(COREONE_INDX8T|…
 *   line 241  ; printer_model = COREONE_INDX8T                          ← the actual key
 *
 *   line 237  ; physical_printer_settings_id =                          ← contains the key as a
 *   line 243  ; printer_settings_id = Prusa CORE One INDX 8T HF0.4 nozzle  substring, and is EMPTY
 *
 * So `printer_model` returned three hundred characters of slicer compatibility expression, and that
 * is the string `detectProfile` reported as the printer.
 *
 * `printer_settings_id` failed differently and worse: `\s` matches a newline, so on the empty
 * `physical_` line `\s*` swallowed the line break and `(.+)` captured the NEXT line — the brand
 * fallback resolved to the literal text `"; post_process ="`.
 *
 * Hence all four of: anchored to a line start; an optional `;` because PrusaSlicer comments the block
 * out; `[ \t]` rather than `\s` throughout, so no part of the pattern can cross a line break; and
 * `(\S.*)` rather than `(.+)`, so an empty value is simply no match. Nothing but a `;` and spaces may
 * sit between the line start and the key, which is what stops `physical_printer_settings_id`
 * counting as `printer_settings_id` — it is the substring match that made the decoy reachable.
 *
 * The anchored form already existed further down this file, in the code that WRITES this key
 * (`/^(;?\s*printer_model\s*=).*$/im`). Only the reader never got it.
 */
export function iniValue(ini: string, key: string): string | null {
  const m = ini.match(new RegExp(`^[ \\t]*;?[ \\t]*${key}[ \\t]*=[ \\t]*(\\S.*)$`, "im"));
  return m ? m[1].trim() : null;
}

/**
 * Inspect a .3mf for a baked-in slicer profile and decide whether it targets the U1.
 * Cheap (just unzips + reads the config text); safe to run on file-select. Non-3mf
 * or unreadable files return an empty (no-profile) result.
 */
export async function detectProfile(file: File): Promise<ProfileInfo> {
  const empty: ProfileInfo = {
    hasProfile: false,
    brand: null,
    printer: null,
    isU1: false,
    foreign: false,
  };
  if (!file.name.toLowerCase().endsWith(".3mf")) return empty;

  try {
    const entries = safeUnzip(new Uint8Array(await file.arrayBuffer()));
    let printer: string | null = null;
    let brandHint: string | null = null;
    let hasProfile = false;

    for (const [path, data] of Object.entries(entries)) {
      const base = (path.split("/").pop() ?? "").toLowerCase();
      // PrusaSlicer config is an INI file — its presence alone signals a Prusa profile.
      if (base === "slic3r_pe.config") {
        hasProfile = true;
        const ini = strFromU8(data);
        if (!printer) printer = iniValue(ini, "printer_model");
        // printer_model is a bare code ("MK4S", "COREONE"); printer_settings_id spells the vendor out
        // ("Original Prusa MK4S 0.4 nozzle"). Keeping it means the brand survives even for a model
        // this code has never heard of, which is the whole point of not being tied to one printer.
        if (!brandHint) brandHint = iniValue(ini, "printer_settings_id");
      }
      // Bambu/Orca/Snapmaker-Orca all use project_settings.config (JSON).
      if (base === "project_settings.config") {
        hasProfile = true;
        try {
          const o = parseProjectConfig(data);
          printer =
            (o.printer_model as string) ||
            (o.printer_settings_id as string) ||
            (Array.isArray(o.print_compatible_printers)
              ? (o.print_compatible_printers[0] as string)
              : null) ||
            printer;
        } catch {
          /* ignore malformed config */
        }
      }
    }

    if (!hasProfile) return empty;
    // Model first — it is the more specific string — then the vendor-spelling fallback.
    const brand = (printer ? brandFromText(printer) : null) ?? (brandHint ? brandFromText(brandHint) : null);
    const isU1 = brand === "Snapmaker" || /\bu1\b/i.test(printer ?? "");
    return { hasProfile, brand, printer, isU1, foreign: !isU1 };
  } catch {
    return empty;
  }
}

// "u1" (default, full profile stamp/preserve), "current" (strip profile for your slicer), "generic"
// (strip vendor lock → core-spec 3MF), or a specific target-printer id from the registry (retarget).
export type CleanTarget =
  | "u1"
  | "current"
  | "generic"
  | "bambu-x1c"
  | "bambu-p1s"
  | "bambu-a1"
  | "bambu-a1-mini"
  | "bambu-p2s"
  | "anycubic-kobra-s1"
  | "anycubic-kobra-3"
  | "creality-hi"
  | "elegoo-centauri-carbon-canvas"
  | "bambu-a1-no-ams"
  | "creality-ender-3-v3"
  | "bambu-h2d"
  | "prusa-mk4s"
  | "prusa-mk4-mmu3"
  | "prusa-mk4s-mmu3"
  | "prusa-core-one-indx-8t"
  | "prusa-core-one-indx-4t"
  | "prusa-xl-5t"
  | "prusa-xl-2t"
  | "creality-k2";

/** Manual override from the color picker: the 4 final slot colors + old->slot(0..3) assignment.
 *  `mode` (u1 target only): "preserve" keeps the creator's print settings and swaps only printer
 *  identity (default); "stamp" replaces everything with the bundled tested U1 profile. */
export type CleanOpts = {
  /** Tests and slicer cases only: convert for a printer that is not on offer (targets.ts, canTarget). */
  notOnOffer?: boolean;
  slots?: string[];
  assign?: number[];
  /** Prusa CORE One INDX: recreate colours no loaded spool matches as FullSpectrum blends. */
  colorMix?: boolean;
  /** Which of `slots` hold a real spool, for colorMix. The preview passes the same mask it planned with. */
  loadedSlots?: boolean[];
  mode?: "preserve" | "stamp";
  // For by-layer files with >4 colours: keep ALL colours via M600 spool-swap pauses (experimental)
  // instead of merging down to 4. Ignored unless the file has a per-layer colour sequence.
  swapPauses?: boolean;
  // Painted files with >4 colours: keep the 4 most-used as physical filaments and render the rest as
  // Snapmaker "Full Spectrum" mixes of those 4 (experimental). Applies to painted OR object-encoded
  // (per-part `key="extruder"`) files with >4 colours; ignored otherwise.
  fullSpectrum?: boolean;
  // Painted files that are cleanly VERTICALLY colour-banded: print every colour EXACTLY by mapping colours
  // to the 4 heads and inserting M600 filament-swap pauses for any beyond 4 (experimental). Ignored unless
  // painted AND detectColorBands reports the model is banded.
  bandSwap?: boolean;
  // Full Spectrum: source filament indices (0-based) to use as the 4 physical heads. Defaults to the
  // 4 most-used colours. Lets the UI let the user pick which colours load physically.
  physical?: number[];
  // Full Spectrum (CUSTOM palette): 4 hex colours of the user's OWN loaded filaments (e.g. CMYK), NOT
  // from the model. When set (with fullSpectrum), EVERY painted colour is reproduced as a mix of these
  // 4 — works at any colour count (incl. ≤4). Stamps the U1 profile with these 4 as filament_colour.
  customPhysical?: string[];
  // Full Spectrum: manual mix overrides, keyed by source colour index (0-based). a/b are 1-based into
  // the 4 physical; a === b means "use that pure physical". Anything not overridden uses bestMix.
  mixes?: Record<number, { a: number; b: number; mixBPercent: number }>;
  // Full Spectrum: "Subdivide Mix Layer" (dithering_local_z_mode). Default ON — the U1 splits each layer
  // into thinner sub-layers inside mixed areas for smoother blends (esp. on top surfaces), at the cost
  // of more toolchanges/time/purge. Set false to turn it off (fewer swaps, faster; coarser mixes).
  subdivide?: boolean;
  // Full Spectrum: dither layer height (mm) for the mixed/virtual colours. 0 or undefined = "Auto"
  // (Orca picks within 0.04–0.16mm — the verified default). A positive value forces every mixed-colour
  // dither band to that height: smaller = smoother blend but slower; larger = faster but more banding.
  mixedLayerHeight?: number;
  // Full Spectrum: the hex actually loaded on each of the 4 physical heads, aligned to `physical`.
  // Overrides the model's colour for that main so you can map to filaments you have but the model doesn't.
  physicalHex?: string[];
  // Variable layer height: by default, when a file has adaptive layers we disable the prime tower and
  // downgrade tree→normal supports, because Snapmaker Orca errors on VLH + prime tower / tree supports.
  // Set true to SKIP that guard and keep the creator's prime tower + supports (advanced: only if your
  // Orca build slices VLH + a prime tower, or you'll fix supports yourself). The VLH profile itself is
  // preserved either way.
  keepPrimeTowerVlh?: boolean;
  // What gives way when a file has variable layer height, since Orca slices a prime tower only when
  // every object shares one layer height. "keep-layers" (default) is the guard above: tower off.
  // "keep-prime-tower" keeps the creator's tower and supports and removes the variable heights
  // instead (layer_heights_profile.txt, and the layer_height lines of layer_config_ranges.xml — the
  // ranges themselves stay, because HueForge and by-height colour files use them for filament swaps).
  // The same key as Khayt's lib/hueforge.js. Takes precedence over keepPrimeTowerVlh.
  vlhGuard?: "keep-layers" | "keep-prime-tower";
  // Target printer to convert for. Defaults to the Snapmaker U1 (the only validated machine today).
  machine?: Machine;
  // >4 colours: write EVERY filament through untouched instead of merging to 4 / mixing / swap-pausing,
  // and let Snapmaker Orca ask which head each one loads on. Takes precedence over the other >4 modes
  // when set. Ignored for ≤4-colour files and for non-U1 targets.
  keepAllColours?: boolean;
  // Which NAME the output's filament presets carry. Changes no print setting — it decides which library
  // preset Orca resolves each slot to, and some model repositories require Generic or vendor presets
  // rather than another printer's brand. Defaults to keeping the author's.
  filamentBrand?: FilamentBrand;
  // U1 at 0.4 mm only: add Snapmaker's High Flow values beside the standard ones, for each slot whose
  // material has a Snapmaker High Flow preset (see u1-high-flow.ts). Ignored for any other target.
  highFlow?: boolean;
};

export type CleanResult = {
  blob: Blob;
  removed: string[];
  kept: number;
  colorsKept: number;
  colorsTotal: number;
  over4: boolean;
  reduced: boolean;
  painted: boolean;
  manual: boolean;
  preserved: boolean; // true = kept the creator's settings (identity-swap); false = stamped U1 profile
  swaps: SwapInstruction[]; // M600 spool-swap plan, when swap-pauses were inserted (else empty)
  diff: DiffReport | null; // what the conversion changed (U1 target only; null for import/STL)
  /** Saved for PrusaSlicer without printer, filament or print settings: the person has to choose their
   *  printer and filament there before opening it, or it slices with whatever was selected. */
  prusaPickFirst?: boolean;
  /** What to tell the person about opening it in PrusaSlicer, in order; warnPrusaPickFirst takes {printer}. */
  prusaNotes?: PrusaNote[];
  /** Saved for another printer model: settings that had to change, for the person to check. */
  retargetNotes?: RetargetNote[];
  /** Saved for another printer model: the heights (mm) where raw G-code was taken out (warnHeightCode takes {heights}). */
  heightCode?: number[];
  /** Band swap on a file with pauses or colour changes of its own: what became of them. */
  ownStops?: OwnStops;
  /** Bambu/Orca → PrusaSlicer project only: what the source carried that the project could not. */
  untranslated?: PrusaUntranslated[];
};

// ---------- source flavour detection + retarget (non-U1 target printers) ----------

/** Which slicer 3MF dialect a source file is in — mirrors the app's detectFlavour. */
function detectFlavour(entries: Record<string, Uint8Array>): Flavour {
  const names = Object.keys(entries);
  if (names.some((p) => /project_settings\.config$/i.test(p))) {
    // Bambu vs Orca share the config family; slice_info's header hints at Orca.
    const si = Object.entries(entries).find(([p]) => /slice_info\.config$/i.test(p));
    return si && /orca/i.test(strFromU8(si[1])) ? "orca" : "bambu";
  }
  if (names.some((p) => /slic3r_pe\.config$/i.test(p))) return "prusa";
  return "generic";
}

/** Rectangle printable_area polygon derived from a bed size (fallback when the target carries no exact one). */
function bedRect(bed: { x: number; y: number }): string[] {
  return ["0x0", `${bed.x}x0`, `${bed.x}x${bed.y}`, `0x${bed.y}`];
}

// ── WHICH PRINTER A SAME-FAMILY RETARGET NAMES ──────────────────────────────────────────────────
//
// A Bambu/Orca project carries its whole printer preset: start/end G-code, filament-change G-code,
// G-code flavour, the bed's excluded corner, machine limits, inherits_group. A retarget used to
// rewrite only printer_model and printer_settings_id, so an X1C file "for a K2" still started with the
// X1C's M620 AMS sequence in Marlin flavour, kept the X1C's excluded bed corner, and named a preset
// ("Creality K2 Plus") that does not exist (2026-11-07 review, repro r1).
//
// What we do instead, on the printer side only (process and filament settings are the creator's and
// stay):
//   · Name the target's real SYSTEM printer preset — only the exact name targets.ts carries, read from
//     the slicer's own bundle — with a blank printer entry in inherits_group (it IS the system preset)
//     and a blank printer entry in different_settings_to_system (the source's printer edits were
//     against another machine). Orca rebuilds a named system preset and re-applies only the listed
//     differences (the same mechanism the Full Spectrum overrides rely on, see withMixes), so the
//     target's own G-code, limits and bed come back.
//   · Drop every source printer-preset key we do not set ourselves, so that whichever way the slicer
//     resolves the preset, it can never print the SOURCE machine's G-code on the target. A missing key
//     takes the target preset's value (or the slicer default); a carried one is wrong by construction.
//   · Without a known preset name, printer_settings_id and printer_variant are removed rather than
//     guessed: a made-up name resolves to nothing.
// Key list: Bambu Studio's BBL machine presets (fdm_machine_common → … → "Bambu Lab X1 Carbon 0.4
// nozzle"), plus the Orca-only printer keys, plus anything machine_* / printer_* / non-filament *_gcode.
const KEPT_PRINTER_KEYS = new Set(["printer_model", "printer_settings_id", "printer_variant", "nozzle_diameter", "printable_area", "printable_height", "printer_technology"]);
const PRINTER_PRESET_KEYS = new Set([
  "auxiliary_fan", "bed_exclude_area", "bed_custom_model", "bed_custom_texture", "best_object_pos", "cooling_filter_enabled",
  "default_filament_profile", "default_nozzle_volume_type", "default_print_profile", "deretraction_speed",
  "enable_long_retraction_when_cut", "enable_pre_heating", "extruder_clearance_dist_to_rod",
  "extruder_clearance_height_to_lid", "extruder_clearance_height_to_rod", "extruder_clearance_max_radius",
  "extruder_clearance_radius", "extruder_colour", "extruder_height_gap", "extruder_max_nozzle_count", "extruder_offset",
  "extruder_printable_area", "extruder_printable_height", "extruder_type", "extruder_variant_list", "fan_direction",
  "farthest_point_timelapse", "gcode_flavor", "grab_length", "group_algo_with_time", "head_wrap_detect_zone",
  "hotend_cooling_rate", "hotend_heating_rate", "long_retractions_when_cut", "master_extruder_id", "max_layer_height",
  "min_layer_height", "nozzle_flush_dataset", "nozzle_height", "nozzle_type", "nozzle_volume", "nozzle_hrc",
  "physical_extruder_map", "print_in_clockwise", "retract_before_wipe", "retract_length_toolchange",
  "retract_lift_above", "retract_lift_below", "retract_lift_enforce", "retract_restart_extra",
  "retract_restart_extra_toolchange", "retract_when_changing_layer", "retraction_distances_when_cut",
  "retraction_length", "retraction_minimum_travel", "retraction_speed", "scan_first_layer", "silent_mode",
  "single_extruder_multi_material", "support_air_filtration", "support_chamber_temp_control", "support_cooling_filter",
  "support_fast_purge_mode", "support_object_skip_flush", "travel_slope", "upward_compatible_machine", "wipe",
  "wipe_distance", "wrapping_exclude_area", "z_hop", "z_hop_types", "z_hop_when_prime", "z_offset", "thumbnails", "thumbnails_format",
  "use_firmware_retraction", "use_relative_e_distances", "emit_machine_limits_to_gcode", "disable_m73",
  "manual_filament_change", "host_type", "print_host", "printhost_apikey", "bbl_use_printhost",
]);
function isPrinterPresetKey(k: string): boolean {
  if (KEPT_PRINTER_KEYS.has(k)) return false;
  if (PRINTER_PRESET_KEYS.has(k) || k.startsWith("machine_") || k.startsWith("printer_")) return true;
  return k.endsWith("_gcode") && !k.startsWith("filament_"); // filament start/end G-code is the filament's
}

/** Point a Bambu/Orca project_settings.config at the target's own printer preset, in place (see above). */
export function retargetPrinterIdentity(o: Record<string, unknown>, machine: Machine): void {
  for (const k of Object.keys(o)) if (isPrinterPresetKey(k)) delete o[k];
  if (machine.printerModel) o.printer_model = machine.printerModel;
  else delete o.printer_model;
  if (machine.printerSettingsId) o.printer_settings_id = machine.printerSettingsId;
  else delete o.printer_settings_id;
  if (machine.printerVariant) o.printer_variant = machine.printerVariant;
  else delete o.printer_variant;
  // The process preset's printer list names the SOURCE machines; a slicer that checks it refuses the
  // file on the target (Snapmaker Orca: "process not compatible with printer"). Name the target's own
  // preset, or drop the list when we do not know that name.
  if (machine.printerSettingsId) o.print_compatible_printers = [machine.printerSettingsId];
  else delete o.print_compatible_printers;
  // [print, ...filaments, printer]: the printer entry is the last one in both lists. A slicer reads it at the
  // number of filaments + 1, so a longer list is cut there: a filament's parent in that place would keep the
  // slicer from filling in the target's own preset, machine G-code included.
  delete o.inherits; // the parent of one preset; a project has the list
  const n = [o.filament_colour, o.filament_settings_id, o.filament_type].reduce<number>((m, v) => m || (Array.isArray(v) ? v.length : 0), 0);
  for (const k of ["inherits_group", "different_settings_to_system"]) {
    const v = o[k];
    if (Array.isArray(v) && v.length) o[k] = [...(n && v.length > n + 2 ? v.slice(0, n + 1) : v.slice(0, -1)), ""];
  }
}

// ---------- G-code that belongs to another printer ----------
// Filament (and Orca process) presets carry G-code of their own, written for one printer's firmware: a P1S
// filament sets a chamber target and a fan the U1 numbers differently (M142, M106 P3), a Creality one sets
// the nozzle temperature itself. It used to come along as the creator's setting, and for the U1 it was even
// declared as changed, so Snapmaker Orca kept it over its own preset (2026-12-22, 0.6.27 and before).
// When the printer MODEL changes, every *_gcode value is the target's or blank, by its name's ending so that a
// key we have never seen is covered too. No source code is ever declared; filament start and end code is declared
// WITH that new value, because the presets are still found by the source's names: OrcaSlicer fills in whatever is
// not declared from the preset of that name, and put the P1S's code straight back (sliced 2026-12-22).
// For the same model it is the owner's: untouched.
const isGcodeKey = (k: string) => k.endsWith("_gcode") && k !== "emit_machine_limits_to_gcode"; // that one is an on/off setting
const hasCode = (v: unknown) => (Array.isArray(v) ? v : [v]).some((x) => String(x ?? "").split("\n").some((l) => l.replace(/;.*/, "").trim()));
const declaredKeys = (cfg: Record<string, unknown>): string[] =>
  Array.isArray(cfg.different_settings_to_system) ? cfg.different_settings_to_system.flatMap((x) => String(x ?? "").split(";")) : [];

/** The printer model a Bambu- or Orca-family project was saved for. */
function projectPrinterModel(entries: Record<string, Uint8Array>): string | undefined {
  const e = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("project_settings.config"));
  try {
    return e && String((JSON.parse(strFromU8(e[1])) as Record<string, unknown>).printer_model ?? "");
  } catch {
    return undefined;
  }
}

/** The same for a PrusaSlicer project. */
function prusaPrinterModel(entries: Record<string, Uint8Array>): string | undefined {
  const e = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("slic3r_pe.config"));
  return e && /^;?\s*printer_model\s*=\s*(\S.*?)\s*$/m.exec(strFromU8(e[1]))?.[1];
}

/** Whether someone wrote filament or process G-code of their own: declared as changed, and not empty. */
function hasOwnGcode(cfg: Record<string, unknown> | null): boolean {
  return !!cfg && declaredKeys(cfg).some((k) => /^(filament|process)_/.test(k) && isGcodeKey(k) && hasCode(cfg[k]));
}

/** Take every G-code key off the list of values the slicer keeps over its own presets, in place. */
function undeclareGcode(cfg: Record<string, unknown>): void {
  const d = cfg.different_settings_to_system;
  if (Array.isArray(d)) cfg.different_settings_to_system = d.map((x) => String(x ?? "").split(";").filter((k) => k && !isGcodeKey(k)).join(";"));
}

/** Have the slicer keep filament start and end code as written here, per filament; other G-code keys come off the list. */
const FILAMENT_CODE = ["filament_start_gcode", "filament_end_gcode"];
function declareFilamentGcode(cfg: Record<string, unknown>, named: boolean[] = []): void {
  undeclareGcode(cfg);
  if (named.length && named.every(Boolean)) return;
  const n = [cfg.filament_colour, cfg.filament_settings_id, cfg.filament_type].reduce<number>((m, v) => m || (Array.isArray(v) ? v.length : 0), 0);
  if (!n) return; // the list goes by filament: without a count there is no place to write it
  const list = Array.isArray(cfg.different_settings_to_system) ? cfg.different_settings_to_system.map((x) => String(x ?? "")) : [];
  // [print, one per filament, printer]. A short one that has a printer entry keeps it last.
  const printer = list.length > 2 && list.length < n + 2 ? list.pop()! : "";
  while (list.length < n + 2) list.push("");
  if (printer) list[n + 1] = printer;
  for (let i = 1; i <= n; i++) if (!named[i - 1]) list[i] = [list[i], ...FILAMENT_CODE].filter(Boolean).join(";");
  cfg.different_settings_to_system = list;
}

/**
 * Filament G-code from the target's own preset for that slot, or blank; other filament and process code goes.
 * `named`: the file names the target's own preset for that slot, so its slicer fills the code in, if it isn't declared.
 */
function targetFilamentGcode(cfg: Record<string, unknown>, own: (slot: number) => Record<string, unknown> | null, named: boolean[] = []): void {
  for (const k of new Set([...FILAMENT_CODE, ...Object.keys(cfg).filter(isGcodeKey)])) {
    const list = Array.isArray(cfg.filament_colour) ? cfg.filament_colour : cfg[k]; // some projects name no colour
    if (FILAMENT_CODE.includes(k)) {
      if (list !== undefined) cfg[k] = Array.from({ length: Array.isArray(list) ? list.length : 1 }, (_, i) => String(own(i)?.[k] ?? ""));
    } else if (/^(filament|process)_/.test(k)) delete cfg[k];
  }
  declareFilamentGcode(cfg, named);
  if (named.length && named.every(Boolean)) for (const k of FILAMENT_CODE) delete cfg[k];
}

/** A preset saved inside the project (Metadata/filament_settings_1.config …) for another model: null = leave it out. */
const EMBEDDED_PRESET = /^(filament|process|machine)_settings_\d+\.config$/;
function embeddedPresetForTarget(base: string, data: Uint8Array, bambu?: string): Uint8Array | null {
  if (base.startsWith("machine_")) return null; // the source printer itself
  try {
    const o = JSON.parse(strFromU8(data)) as Record<string, unknown>;
    const keys = Object.keys(o).filter(isGcodeKey);
    const parent = bambu && bambuPresetName(base.startsWith("filament_") ? "filament" : "process", o.inherits, bambu);
    if (parent) {
      o.inherits = parent; // and that one's code
      for (const k of keys) delete o[k];
      return strToU8(JSON.stringify(o));
    }
    if (!keys.length) return data;
    for (const k of keys) o[k] = Array.isArray(o[k]) ? (o[k] as unknown[]).map(() => "") : "";
    return strToU8(JSON.stringify(o));
  } catch {
    return null; // not one we can read, so not one we can vouch for
  }
}

/** How many build items place an object that has a mesh, its own or a component's. */
export function countPlacedObjects(entries: Record<string, Uint8Array>): number {
  const norm = (p: string) => p.replace(/^\//, "").toLowerCase();
  const solid = new Map<string, true | string[]>(); // "file#id" → has triangles, or the "file#id"s it is made of
  const items: string[] = [];
  for (const [path, data] of Object.entries(entries)) {
    if (!path.toLowerCase().endsWith(".model")) continue;
    const xml = strFromU8(data), file = norm(path);
    let end = 0;
    for (let a = xml.indexOf("<object "); a >= 0; a = xml.indexOf("<object ", end)) {
      end = xml.indexOf("</object>", a);
      if (end < 0) end = xml.length;
      const key = `${file}#${tagAttrs(xml.slice(a, xml.indexOf(">", a) + 1)).id}`;
      let t = xml.indexOf("<triangle", a);
      if (t >= 0 && xml[t + 9] === "s") t = xml.indexOf("<triangle", t + 9); // past <triangles>
      if (t >= 0 && t < end) { solid.set(key, true); continue; }
      const refs = [...xml.slice(a, end).matchAll(/<component\b[^>]*>/g)].map((m) => tagAttrs(m[0]));
      solid.set(key, refs.map((r) => `${norm(r["p:path"] ?? r.path ?? file)}#${r.objectid}`));
    }
    const build = xml.indexOf("<build", end);
    if (build >= 0) for (const m of xml.slice(build).matchAll(/<item\b[^>]*>/g)) items.push(`${file}#${tagAttrs(m[0]).objectid}`);
  }
  const has = (key: string, depth = 0): boolean => {
    const s = solid.get(key);
    return s === true || (!!s && depth < 8 && s.some((k) => has(k, depth + 1)));
  };
  return items.filter((k) => has(k)).length;
}

/** Zip a converted project, unless an object of the original is missing from it: a model must never lose
 *  a part without a word (#215 review). */
function packThreeMF(out: Record<string, Uint8Array>, raw: Record<string, Uint8Array>): Uint8Array {
  if (countPlacedObjects(out) < countPlacedObjects(raw)) throw new ThreeMFError("lost_parts", 0, 0);
  return zipSync(out, { level: 6 });
}

/** "Generic / strip vendor lock" export: keep geometry + rels + content-types + thumbnails, drop every
 *  vendor slicer config. Colours/painting live in the .model, so they survive. Shared by the "generic"
 *  target and by a cross-family retarget (where rewriting metadata can't produce a coherent file). */
function stripToGeneric(entries: Record<string, Uint8Array>, raw: Record<string, Uint8Array>): CleanResult {
  const out: Record<string, Uint8Array> = {};
  const removed: string[] = [];
  for (const [path, data] of Object.entries(entries)) {
    if (isGenericKeep(path)) out[path] = data;
    else removed.push(path);
  }
  const zipped = packThreeMF(out, raw);
  return {
    blob: new Blob([zipped.buffer as ArrayBuffer], { type: "model/3mf" }),
    removed,
    kept: Object.keys(out).length,
    colorsKept: 0,
    colorsTotal: 0,
    over4: false,
    reduced: false,
    painted: false,
    manual: false,
    preserved: false,
    swaps: [],
    diff: null,
    ...(hasPrusaPartKinds(raw) ? { untranslated: ["part_kinds" as const] } : {}),
  };
}

/**
 * Retarget a 3MF to a specific non-U1 printer. Decision (ported from the app's convert()):
 *   • SAME config family (source flavour and target flavour both map to the same family via
 *     configFamily) → REPROFILE: rewrite the vendor config's printer_model / printer_settings_id /
 *     printable_area / printable_height / nozzle to the target, and remap colours to the target's slot
 *     count when the source has more colours (or the UI supplied a slot assignment).
 *   • DIFFERENT families (e.g. Bambu → Prusa) → fall back to a clean Generic 3MF (the same output the
 *     "generic" target produces) so cross-ecosystem still yields an openable file with colours intact.
 * `entries` have PrusaSlicer's per-part colours painted onto the faces (applyPrusaVolumePaint), which is
 * what counting colours needs; `raw` is the file as it came, which Prusa → Prusa keeps.
 * The U1's Full Spectrum / M600 / band-swap features are NOT applied here — those are U1 hardware-only.
 */
function retargetThreeMF(entries: Record<string, Uint8Array>, raw: Record<string, Uint8Array>, machine: Machine, opts?: CleanOpts): CleanResult {
  const srcFlavour = detectFlavour(entries);
  const srcFamily = configFamily(srcFlavour);
  const tgtFamily = configFamily(machine.flavour);
  const reprofile = srcFamily !== "generic" && srcFamily === tgtFamily;
  // Bambu/Orca → Prusa is the one cross-family pair with a coherent target: a PrusaSlicer project
  // with the painting remapped onto the target's tools (prusa-project.ts). Every other cross-family
  // pair (or an unrecognised source) → clean Generic 3MF; there's no coherent metadata rewrite.
  // Only for a machine whose exact PrusaSlicer preset name is known: the project names that preset,
  // and a guessed name resolves to nothing. Every Prusa entry in targets.ts now carries one.
  const toPrusa = srcFamily === "bbl" && tgtFamily === "prusa" && !!machine.printerSettingsId;
  if (!reprofile && !toPrusa) return stripToGeneric(entries, raw);

  // Read the source palette (Bambu/Orca JSON project settings, else a Prusa Slic3r_PE.config).
  let srcColours: string[] = [];
  let srcTypes: string[] = [];
  let srcArea: unknown = null;
  let srcTower: PrimeTower | null = null, srcSet: Record<string, unknown> = {};
  for (const [path, data] of Object.entries(entries)) {
    if ((path.split("/").pop() ?? "").toLowerCase() === "project_settings.config") {
      try {
        const o = parseProjectConfig(data);
        srcArea = o.printable_area;
        srcSet = o;
        srcTower = primeTowerOf(o);
        srcColours = (Array.isArray(o.filament_colour) ? o.filament_colour : []) as string[];
        srcTypes = sourceFilamentTypes(o);
      } catch {
        /* ignore malformed config */
      }
    }
  }
  if (!srcColours.length) {
    const pp = readPrusaPalette(entries);
    if (pp) {
      srcColours = pp.colours;
      srcTypes = pp.types;
    }
  }
  const colorsTotal = srcColours.length;
  if (colorsTotal > MAX_COLORS) throw tooManyColours(colorsTotal);
  const slots = Math.max(1, machine.toolheads);

  // Colour → slot map. Manual assignment from the UI wins; otherwise reduce only when the source has more
  // colours than the target's slots. ≤slots with no manual reorder ⇒ colours preserved exactly (map null).
  let map: number[] | null = null;
  let useColours = srcColours;
  let useTypes = srcTypes;
  const manual = Boolean(opts?.slots && opts.slots.length > 0 && opts.assign);
  if (manual) {
    map = opts!.assign!;
    useColours = opts!.slots!.slice(0, slots).map(normalizeHex);
  } else if (colorsTotal > slots) {
    const r = reduceColors(srcColours, tallyUsage(entries, colorsTotal), undefined, slots);
    // One group per target slot; the clamp is belt and braces.
    map = r.map.map((g) => Math.min(g, slots - 1));
    useColours = r.colors.slice(0, slots).map(normalizeHex);
  }
  // One nozzle (an Ender, an A1 without AMS): a file that changes filament by height keeps its colours as
  // colour-change pauses (singleNozzleColourChanges); slot 1 starts with the bottom object's colour.
  const perLayer = slots === 1 && !manual
    ? Object.entries(entries).find(([p]) => (p.split("/").pop() ?? "").toLowerCase() === "custom_gcode_per_layer.xml")
    : undefined;
  const byHeight = !!perLayer && [...strFromU8(perLayer[1]).matchAll(LAYER_TAG)].some(([tag]) => /\btype="2"/.test(tag));
  let swaps: SwapInstruction[] = [];
  let singleXml: string | null = null;
  if (byHeight && perLayer) {
    const ms = Object.entries(entries).find(([p]) => (p.split("/").pop() ?? "").toLowerCase() === "model_settings.config");
    const first = ms ? parseInt(/key="extruder"\s+value="(\d+)"/.exec(fromFirst(strFromU8(ms[1]), "<object"))?.[1] ?? "1", 10) : 1;
    const firstSlot = first >= 1 && first <= colorsTotal ? first : 1;
    const r = singleNozzleColourChanges(strFromU8(perLayer[1]), srcColours.map(normalizeHex), firstSlot);
    singleXml = r.xml;
    swaps = r.instructions;
    map = srcColours.map(() => 0);
    useColours = [normalizeHex(srcColours[firstSlot - 1] ?? srcColours[0] ?? "#FFFFFF")];
  }
  // Each slot's settings come from the source filament whose colour it shows (see slotSources).
  const sources = map ? slotSources(map, slots, srcColours, useColours) : null;
  if (sources) useTypes = useColours.map((_, s) => (sources[s] >= 0 ? srcTypes[sources[s]] ?? "PLA" : "PLA"));
  const reduced = !!map && (colorsTotal > slots || !map.every((a, i) => a === i));
  // Colours edited in the UI without moving any slot. `reduced` stays false (nothing to reindex), and
  // these used to be dropped on the floor: the file came out in its original colours.
  const recoloured =
    !reduced && manual && useColours.slice(0, colorsTotal).some((c, i) => c !== normalizeHex(srcColours[i] ?? ""));

  if (toPrusa) {
    const colours = (map ? useColours : srcColours).map(normalizeHex);
    // ColorMix: colours the planner blends point at virtual extruders; every other colour keeps the
    // slot the user (or the reducer) assigned it. Same planner the converter's preview uses.
    let projectMap = map;
    let blends: PrusaBlend[] = [];
    if (opts?.colorMix && machine.prusaColorMix && srcColours.length) {
      const plan = planColorMix(srcColours.map(normalizeHex), colours, slots, opts.loadedSlots);
      if (plan.blends.length) {
        blends = plan.blends;
        projectMap = srcColours.map((_, i) => (plan.map[i] >= slots ? plan.map[i] : map ? map[i] : Math.min(i, slots - 1)));
      }
    }
    const project = toPrusaProject(entries, machine, { map: projectMap, blends, colours });
    const ms = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("model_settings.config"));
    const plates = ms ? parsePlates(strFromU8(ms[1])).filter((p) => p.inst.length).length : 1;
    const notes = placeForPrusa(project.out, machine, plates, Math.min(colorsTotal, slots));
    const zippedProject = packThreeMF(project.out, raw);
    return {
      blob: new Blob([zippedProject.buffer as ArrayBuffer], { type: "model/3mf" }),
      removed: project.removed,
      kept: Object.keys(project.out).length,
      colorsKept: Math.min(colours.length || colorsTotal, slots),
      colorsTotal,
      over4: colorsTotal > 4,
      reduced,
      painted: project.painted,
      manual,
      preserved: false,
      // One-tool Prusa (an MK4S without MMU): the colour changes PrusaSlicer will stop at, for the page.
      swaps: slots === 1
        ? project.perHeight.map((c, i, all) => ({
            z: c.z, toolhead: 1, fromSlot: 1, toSlot: 1,
            fromColour: i ? all[i - 1].colour : useColours[0] ?? "", toColour: c.colour,
            label: `Z ${c.z.toFixed(2)} mm: change to ${c.colour || "the next filament"}`,
          }))
        : [],
      diff: null,
      untranslated: project.untranslated,
      prusaPickFirst: true,
      prusaNotes: ["warnPrusaPickFirst", ...notes],
    };
  }

  if (srcFamily === "prusa") {
    // The same printer with no filament moved: nothing in its settings is wrong, so they all stay, with
    // any colour edited on the page. Another printer, or filaments moved to other tools: see prusaToPrusa.
    const settings = prusaSettings(raw);
    const same = !!machine.printerModel && !!settings?.own && settings.model === machine.printerModel && !reduced;
    let kept: Record<string, Uint8Array> = raw;
    let dropped: string[] = [];
    let notes: PrusaNote[] = [];
    if (same && recoloured) {
      const list = srcColours.map((c, i) => useColours[i] ?? normalizeHex(c)).join(";");
      kept = Object.fromEntries(Object.entries(raw).map(([p, d]) => [p, p.toLowerCase().endsWith("slic3r_pe.config")
        ? strToU8(strFromU8(d).replace(/^(;?\s*(?:extruder|filament)_colour\s*=).*$/gim, `$1 ${list}`))
        : d]));
    } else if (!same) {
      ({ out: kept, removed: dropped } = prusaToPrusa(raw, machine, reduced ? map : null));
      notes = ["warnPrusaPickFirst", ...(settings && !settings.own ? ["warnPrusaStale" as const] : []), ...placeForPrusa(kept, machine, 1, Math.min(colorsTotal, slots))];
    }
    const zippedPrusa = packThreeMF(kept, raw);
    return {
      blob: new Blob([zippedPrusa.buffer as ArrayBuffer], { type: "model/3mf" }),
      removed: dropped,
      kept: Object.keys(kept).length,
      colorsKept: Math.min(colorsTotal, slots),
      colorsTotal,
      over4: colorsTotal > 4,
      reduced,
      painted: Object.entries(raw).some(([p, d]) => p.toLowerCase().endsWith(".model") && /slic3rpe:mmu_segmentation|paint_color/.test(strFromU8(d))),
      manual,
      preserved: same,
      swaps: [],
      diff: null,
      ...(same ? {} : { prusaPickFirst: true, prusaNotes: notes }),
    };
  }

  // One entry per filament, its standard hot end's, for every target. Bambu Studio finds a filament's entries through
  // filament_self_index only in a project that names extruder_variant_list, a printer key that does not come along: it read
  // the lists by slot, and gave filament 2 the High Flow values of filament 1 (load_config_file_config, PresetBundle.cpp).
  assertFilamentLayout(entries);

  const nozzleStr = String(machine.nozzle ?? 0.4);
  const printableArea = machine.printableArea ?? bedRect(machine.bed);
  const printableHeight = machine.printableHeight ?? String(machine.bed.z);
  const retargetMs = Object.entries(entries).find(([p]) => (p.split("/").pop() ?? "").toLowerCase() === "model_settings.config");
  const retargetMain = Object.entries(entries).find(([p]) => p.replace(/^\//, "").toLowerCase() === "3d/3dmodel.model");
  const srcFromBambu = !!retargetMain && namesFeatureFilaments(strFromU8(retargetMain[1]), projectPrinterModel(entries));
  const ears = !!retargetMain && orcaEars(strFromU8(retargetMain[1]));
  let closest = false;
  // Each plate goes to the middle of the target's bed, as the maker laid it out (layoutOnBed).
  const onTarget = { ...srcSet, printable_area: printableArea, filament_colour: useColours };
  const layout = retargetMain
    ? layoutOnBed(entries, strFromU8(retargetMain[1]), retargetMs ? strFromU8(retargetMs[1]) : null, srcArea, onTarget, { tower: srcTower, excluded: machine.excluded, bambu: machine.flavour === "bambu" })
    : null;
  const plateShifts = layout?.shifts ?? new Map<string, [number, number]>();
  let newTower = layout?.tower ?? null, offBed = false;
  if (retargetMain && !bedSize(srcArea) && (retargetMs ? parsePlates(strFromU8(retargetMs[1])).length : 0) < 2) {
    const boxes = itemBoxes(entries, strFromU8(retargetMain[1]));
    const o = onUnknownBed(unionBox(boxes.map((i) => i.box)), printableArea, srcTower, [0, 0], true);
    if (o.moved) for (const i of boxes) plateShifts.set(i.key, o.shift);
    newTower = o.tower;
    offBed = overTheEdge(boxes, null, printableArea, o.shift);
  }

  // A project that prints a tower: a place on every plate, whole on this bed.
  const towerOn = useColours.length > 1 && !["0", "false"].includes(String(srcSet.enable_prime_tower ?? "0"));
  const placed = towerOn && retargetMain
    ? placesForTower(entries, strFromU8(retargetMain[1]), retargetMs ? strFromU8(retargetMs[1]) : null, printableArea, machine.excluded ?? [], onTarget, machine.flavour === "bambu", plateShifts,
      !!bedSize(srcArea) || (retargetMs ? parsePlates(strFromU8(retargetMs[1])).length : 0) < 2, newTower ?? srcTower, layout?.apart)
    : null;
  const moved = !!newTower;
  if (placed?.at) newTower = placed.at;

  // Paint-code remap (painted files, only when reducing/reordering): source state → target slot (1-based).
  const stateMap = reduced && map ? (s: number) => (s === 0 ? 0 : s >= 1 && s <= colorsTotal ? map![s - 1] + 1 : s) : null;

  // A plate's own filament → nozzle list (an H2D's): gone on a one-nozzle target when it names a second
  // nozzle, and moved with the filaments otherwise.
  const nozzles = machine.nozzles ?? 1;
  const oneNozzle = nozzles === 1;
  const plateNozzles = (xml: string) =>
    xml.replace(/[ \t]*<metadata key="filament_maps" value="([^"]*)"\s*\/>[ \t]*\r?\n?/g, (line, v: string) => {
      const list = v.trim().split(/\s+/);
      if (oneNozzle) return list.some((x) => x !== "1") ? "" : line;
      if (!(reduced && map) || list.length !== colorsTotal) return line;
      return line.replace(`"${v}"`, `"${sources!.slice(0, useColours.length).map((oi) => (oi >= 0 ? list[oi] : "1")).join(" ")}"`);
    });

  const out: Record<string, Uint8Array> = {};
  const removed: string[] = [];
  const retargetNotes: RetargetNote[] = [...layoutNotes(layout), ...(offBed ? ["warnPlateOff" as const] : [])];
  if (srcTower && useColours.length > 1 && (layout ? layout.cornered || placeTower(srcTower, { ...srcTower, ...(layout.tower ?? {}), known: srcTower.x.length }, layout.parts, printableArea, (n) => layout.apart.has(n)).check : moved)) retargetNotes.push("warnTowerCheck");
  // Printed one object at a time, a plate has no tower.
  if (placed && String(srcSet.print_sequence) !== "by object") {
    if (placed.full && !srcTower) retargetNotes.push("warnTowerNoRoom");
    else if ((placed.full || (placed.unread && placed.at)) && !retargetNotes.includes("warnTowerCheck")) retargetNotes.push("warnTowerCheck");
  }
  const srcModel = projectPrinterModel(entries);
  const bambuMachine = `${machine.printerModel} ${machine.nozzle ?? "0.4"} nozzle`;
  const fromBambuPrinter = machine.flavour === "bambu" && /^Bambu Lab/.test(srcModel ?? "");
  for (const [path, data] of Object.entries(entries)) {
    const lower = path.toLowerCase();
    const base = lower.split("/").pop() ?? "";

    if (base === "project_settings.config") {
      // Bambu/Orca JSON: rewrite printer identity + (optionally) the reduced palette.
      let o: Record<string, unknown>;
      try {
        o = parseProjectConfig(data);
      } catch {
        out[path] = data;
        continue;
      }
      // parseProjectConfig has already put the standard hot end's name here.
      const flow = (JSON.parse(strFromU8(data)) as Record<string, unknown>).nozzle_volume_type;
      const newModel = srcModel !== machine.printerModel;
      // As the file has them, before the list is padded and the nozzle is the target's.
      const changes = o.different_settings_to_system, listed = Array.isArray(changes) && Array.isArray(o.filament_settings_id) && changes.length === o.filament_settings_id.length + 2;
      const srcNozzle = Array.isArray(o.nozzle_diameter) ? Number(o.nozzle_diameter[0]) || undefined : undefined;
      if (Array.isArray(flow) && flow.some((v) => /high.?flow/i.test(String(v)))) retargetNotes.push("warnStandardFlow");
      const purge = { colours: srcColours, types: Array.isArray(o.filament_type) ? o.filament_type.map(String) : [], nozzles: Array.isArray(o.nozzle_diameter) ? o.nozzle_diameter.length : 1 };
      if (newModel && hasOwnGcode(o)) retargetNotes.push("warnFilamentCode");
      retargetPrinterIdentity(o, machine);
      // Bambu Studio's "automatic" tower brim. Snapmaker Orca's command line refuses it (exit 238), so no
      // other make's slicer is asked to read it: the 3 mm they all start from.
      if (machine.flavour !== "bambu" && Number(o.prime_tower_brim_width) < 0) o.prime_tower_brim_width = "3";
      // One entry per hotend of the TARGET: its length is how many the slicer thinks the printer has.
      o.nozzle_diameter = Array<string>(nozzles).fill(nozzleStr);
      o.printable_area = printableArea.slice();
      o.printable_height = printableHeight;
      if (newTower) {
        o.wipe_tower_x = newTower.x.map(fmt);
        o.wipe_tower_y = newTower.y.map(fmt);
      }
      if (machine.flavour === "bambu") {
        if (machine.printerSettingsId) setBambuLimits(o, machine.printerSettingsId);
        // Before the slots move below: a 1 nobody chose must not follow filament 1. OrcaSlicer 2.5's own names are a choice.
        if (!srcFromBambu) for (const k of BAMBU_FEATURE_FILAMENT_KEYS) if (k in o) o[k] = "0";
        if (bambuWords(o, ears)) closest = true;
        bambuCompat(o, Number(machine.nozzle ?? 0.4), srcFromBambu);
        // Another make's process name says "@" and its printer.
        if (!/^Bambu Lab/.test(srcModel ?? "") && typeof o.print_settings_id === "string" && !/@BBL\b/.test(o.print_settings_id)) o.print_settings_id = o.print_settings_id.replace(/(\S)\s*@.*$/s, "$1");
      }
      let readable = true;
      if (reduced && map) {
        const from = sources!.slice(0, useColours.length);
        // Reindex every source per-filament array into the reduced slot set,
        // then lock the reduced colours/types.
        for (const k of Object.keys(o)) {
          const v = o[k];
          if (Array.isArray(v) && v.length === colorsTotal && isPerFilament(k)) {
            o[k] = from.map((oi) => (oi >= 0 ? v[oi] : v[0]));
          }
        }
        // [process, one per filament, printer]: which values the slicer keeps over each slot's named preset.
        for (const k of ["different_settings_to_system", "inherits_group"]) {
          const v = o[k];
          // The printer's is blank (retargetPrinterIdentity). A shorter list is read as if blanks followed.
          if (Array.isArray(v) && v.length) o[k] = [v[0], ...from.map((oi) => (oi >= 0 ? (v[oi + 1] ?? "") : "")), ""];
        }
        // Reindexed with the rest just above; it numbers the slots, so it starts over.
        if (Array.isArray(o.filament_self_index)) o.filament_self_index = useColours.map((_, i) => String(i + 1));
        remapSlotRefs(o, { slot: map });
        readable = fitFlushVolumes(o, purge, from, from.map((oi, s) => oi >= 0 && normalizeHex(srcColours[oi]) === normalizeHex(useColours[s])), nozzles);
        o.filament_colour = useColours.slice();
        o.filament_type = useTypes.slice();
      } else if (recoloured) {
        const now = srcColours.map((c, i) => useColours[i] ?? normalizeHex(c));
        readable = fitFlushVolumes(o, purge, now.map((_, i) => i), now.map((c, i) => normalizeHex(c) === normalizeHex(srcColours[i])), nozzles);
        o.filament_colour = now;
      } else {
        const same = Array.from({ length: colorsTotal }, (_, i) => i);
        readable = fitFlushVolumes(o, purge, same, same.map(() => true), nozzles);
      }
      // What each of the target's nozzles is, in the words Bambu Studio and OrcaSlicer read (collapseFlowVariants
      // writes Snapmaker's). The values are the standard hot end's.
      if (Array.isArray(o.nozzle_volume_type)) o.nozzle_volume_type = Array<string>(nozzles).fill("Standard");
      // Bambu Studio picks the speed lists by this one first (get_extruder_nozzle_volume_count).
      for (const k of ["extruder_nozzle_stats", "extruder_nozzle_stats_new"]) if (Array.isArray(o[k])) o[k] = Array<string>(nozzles).fill("Standard#1");
      if (Array.isArray(o.extruder_ams_count) && o.extruder_ams_count.length > nozzles) o.extruder_ams_count = o.extruder_ams_count.slice(0, nozzles);
      if (!readable) retargetNotes.push("warnPurgeReset");
      // Which nozzle prints each filament: a one-nozzle target has only the first.
      if (oneNozzle && Array.isArray(o.filament_map)) o.filament_map = o.filament_map.map(() => "1");
      if (machine.flavour === "bambu") nameFilamentEntries(o);
      if (newModel) {
        // A Bambu printer's file for another one: its own filament presets, by name. Any other: blank, and declared.
        const { own, differs } = fromBambuPrinter ? nameBambuFilaments(o, bambuMachine, BAMBU_PLATE_TEMP_KEY[String(o.curr_bed_type)], { listed, nozzle: srcNozzle }) : { own: [], differs: false };
        const process = fromBambuPrinter && nameBambuProcess(o, bambuMachine);
        targetFilamentGcode(o, () => null, own);
        if (differs || process) retargetNotes.push("warnPresetValues");
        if (!own.length || !own.every(Boolean)) retargetNotes.push("warnPickFilament");
      }
      if (machine.flavour === "bambu") {
        fillFilamentLists(o, fromBambuPrinter);
        if (emptyMissingNames(o)) retargetNotes.push("warnNoProfile");
      }
      out[path] = strToU8(JSON.stringify(o));
      continue;
    }

    // Drop sliced/cache junk (gcode, plate artifacts, slice_info) — regenerated on re-slice.
    if (isStrippable(path)) {
      removed.push(path);
      continue;
    }

    if (EMBEDDED_PRESET.test(base) && srcModel !== machine.printerModel) {
      const preset = embeddedPresetForTarget(base, data, fromBambuPrinter ? bambuMachine : undefined);
      if (preset) out[path] = preset;
      else removed.push(path);
      continue;
    }

    if (lower.endsWith(".model")) {
      const raw = strFromU8(data);
      const replate = plateShifts.size > 0 && raw.includes("<build");
      // A Bambu printer's file must say it comes from Bambu Studio, or its settings are ignored.
      const bambuApp = machine.flavour === "bambu" && raw.includes("<build") && needsBambuGenerator(raw);
      if ((stateMap && raw.includes("paint_color")) || replate || bambuApp) {
        let text = stateMap ? raw.replace(/paint_color="([0-9A-Fa-f]+)"/g, (_m, c) => `paint_color="${remapPaintCode(c, stateMap)}"`) : raw;
        if (replate) text = replateBuildItems(text, plateShifts).xml;
        if (bambuApp) text = forceBambuGenerator(text);
        out[path] = strToU8(text);
      } else {
        out[path] = data; // byte-identical — don't re-encode geometry
      }
      continue;
    }

    if (base === "model_settings.config" && machine.flavour === "orca") {
      // An Orca-based slicer (the K2's Creality Print / OrcaSlicer) drops Bambu's text_info.
      let xml = plateNozzles(strFromU8(data));
      if (reduced && map) xml = remapSlotRefs(xml, { slot: map });
      out[path] = strToU8(addOrcaEditableText(xml, entries).xml);
      continue;
    }

    if (singleXml !== null && base === "custom_gcode_per_layer.xml") {
      out[path] = strToU8(singleXml);
      continue;
    }

    if (reduced && map && base === "custom_gcode_per_layer.xml") {
      out[path] = strToU8(remapToolChanges(strFromU8(data), { slot: map }, useColours));
      continue;
    }

    if (base === "layer_config_ranges.xml" && ((reduced && map) || machine.flavour === "bambu")) {
      const src = strFromU8(data), moved = reduced && map ? remapRangeSlots(src, { slot: map }) : src;
      const words = machine.flavour === "bambu" ? bambuWordsXml(moved, ears) : { xml: moved, closest: false };
      closest ||= words.closest;
      out[path] = words.xml === src ? data : strToU8(words.xml);
      continue;
    }

    if (base === "model_settings.config" && machine.flavour === "bambu") {
      // Per-object/per-part overrides need the same Bambu meaning as the project config (bambuCompat).
      let xml = plateNozzles(strFromU8(data));
      if (reduced && map) xml = remapSlotRefs(xml, { slot: map });
      const words = bambuWordsXml(xml, ears);
      closest ||= words.closest;
      out[path] = strToU8(bambuCompatSettingsXml(words.xml, Number(machine.nozzle ?? 0.4), srcFromBambu));
      continue;
    }

    if (reduced && map && lower.endsWith(".config")) {
      // model_settings.config (XML) part→extruder refs and per-object feature overrides → the reduced slots.
      out[path] = strToU8(remapSlotRefs(strFromU8(data), { slot: map }));
      continue;
    }

    out[path] = data;
  }

  if (closest) retargetNotes.push("warnClosest");
  const zipped = packThreeMF(out, raw);
  return {
    blob: new Blob([zipped.buffer as ArrayBuffer], { type: "model/3mf" }),
    removed,
    kept: Object.keys(out).length,
    colorsKept: Math.min(useColours.length || colorsTotal, slots),
    colorsTotal,
    over4: colorsTotal > 4,
    reduced,
    painted: !!stateMap,
    manual,
    preserved: false,
    swaps,
    diff: null,
    ...(retargetNotes.length ? { retargetNotes } : {}),
  };
}

/** The code our by-layer pauses carry until they are told apart from the file's own. */
const SWAP_MARK = "@bedready-swap";

export async function cleanThreeMF(file: File, target: CleanTarget, opts?: CleanOpts): Promise<CleanResult> {
  if (MACHINES[target] && !canTarget(MACHINES[target]) && !opts?.notOnOffer) throw new ThreeMFError("no_target", 0, 0);
  const buf = new Uint8Array(await file.arrayBuffer());
  const raw = readThreeMF(buf);
  // Raw G-code at a height was written for one printer. First of all, so that no path below carries it.
  const chosen = target === "generic" || target === "current" ? undefined : MACHINES[target];
  const from = chosen && (projectPrinterModel(raw) ?? prusaPrinterModel(raw));
  // "Current" is whatever printer the slicer has open: nobody here knows it, so it never counts as the same one.
  const heightCode = target === "current" || (chosen && from !== chosen.printerModel) ? dropHeightCode(raw, strFromU8, strToU8) : [];
  const told = heightCode.length ? { heightCode } : {};
  // Snapmaker Orca writes layer heights by object id since 2.4.1. Its own 2.4.0 and older, Bambu Studio and
  // OrcaSlicer count positions, and 2.4.1 still reads a file without the version line that way.
  const root = Object.entries(raw).find(([p]) => /^\/?3D\/3dmodel\.model$/i.test(p))?.[1];
  for (const path of Object.keys(raw)) {
    if (!root || !/(^|\/)layer_heights_profile\.txt$/i.test(path)) continue;
    const text = strFromU8(raw[path]);
    if (!text.startsWith("layer_heights_profile_format_version=")) continue;
    const placed = layerHeightsByPlace(text, strFromU8(root));
    if (placed === null) throw new ThreeMFError("unclear_heights", 0, 0);
    if (placed.trim()) raw[path] = strToU8(placed);
    else delete raw[path]; // an empty one is an error to the slicers
  }
  // Prusa multi-volume → paint, then process. Only a U1 project has a place for holes and modifiers.
  const painted3mf = sayTooLarge(() => applyPrusaVolumePaint(raw, target === "u1" ? orcaPartSettings : undefined));
  const thin = chosen ? thinFilaments(painted3mf, chosen) : { entries: painted3mf, thick: false };
  const entries = target === "u1" || chosen?.flavour === "orca" ? orcaWords(thin.entries, chosen) : thin.entries;

  // Generic "strip vendor lock": produce a clean core-spec 3MF — keep geometry (.model + rels),
  // [Content_Types].xml and thumbnails/images; drop every vendor slicer config (Metadata/*.config,
  // slice_info, .gcode, .ini…). Colours/painting live in the .model, so they're preserved; only the
  // vendor *config* is removed. No U1 profile is stamped or preserved. Mirrors the app's normalize mode.
  if (target === "generic") return stripToGeneric(entries, raw);

  // RETARGET: a specific non-U1 target printer from the registry. Same slicer family → rewrite the vendor
  // config for that printer; cross family → clean Generic 3MF. The U1 branch below is untouched (the U1
  // stays the default and only it gets Full Spectrum / M600 / band-swap — U1 hardware features).
  const targetMachine = target !== "u1" && target !== "current" ? MACHINES[target] : undefined;
  if (targetMachine && targetMachine.id !== "u1") {
    const res = retargetThreeMF(entries, raw, targetMachine, opts);
    return { ...res, ...told, ...(thin.thick ? { retargetNotes: ["warnThickFilament", ...(res.retargetNotes ?? [])] } : {}) };
  }

  // PrusaSlicer stores paint under slic3rpe:* attrs (byte-identical values, just a different name).
  // Rename to Orca's paint_* up front so the entire painted pipeline below — detection, usage tally,
  // >4 reduction, codec remap — treats a Prusa file exactly like a Bambu/Orca one.
  // Any PrusaSlicer file (has a Slic3r_PE config) needs its .model cleaned — rename paint attrs and
  // strip the slic3rpe namespace — so Orca doesn't treat it as a foreign 3mf.
  const isPrusa = target === "u1" && Object.keys(entries).some((p) => /slic3r_pe(_model)?\.config$/i.test(p));
  const prusaPaint = target === "u1" && hasPrusaPaint(entries);
  if (isPrusa) {
    for (const [path, data] of Object.entries(entries)) {
      if (!path.toLowerCase().endsWith(".model")) continue;
      const t = strFromU8(data);
      if (/slic3rpe[:=]/.test(t)) entries[path] = strToU8(renamePrusaPaint(t));
    }
  }

  let srcColours: string[] = [];
  let srcTypes: string[] = [];
  let srcCfg: Record<string, unknown> | null = null;
  let painted = false;
  let maxSlot = 0;
  let hasGeometry = false; // a .model with real mesh data
  let hasPlateGcode = false; // an already-sliced plate_N.gcode
  let hasVLH = false; // variable layer height (breaks prime tower + tree supports in Orca)
  const partSlots = new Set<number>();
  const byHeight = heightSlots(entries);
  for (const [path, data] of Object.entries(entries)) {
    const lower = path.toLowerCase();
    const base = lower.split("/").pop() ?? "";
    if (/plate_\d+\.gcode$/.test(lower)) hasPlateGcode = true;
    if (base === "layer_config_ranges.xml" || base === "layer_heights_profile.txt") hasVLH = true;
    if (base === "project_settings.config") {
      try {
        const o = parseProjectConfig(data);
        srcCfg = o;
        srcColours = (Array.isArray(o.filament_colour) ? o.filament_colour : []) as string[];
        srcTypes = sourceFilamentTypes(o);
      } catch {
        /* ignore */
      }
    }
    if (lower.endsWith(".model")) {
      const text = strFromU8(data);
      if (!painted && text.includes("paint_color")) painted = true;
      if (!hasGeometry && text.includes("<vertex")) hasGeometry = true;
    }
    if (lower.endsWith(".config")) {
      for (const m of strFromU8(data).matchAll(/key="extruder"\s+value="(\d+)"/g)) {
        const v = parseInt(m[1], 10);
        partSlots.add(v);
        if (v > maxSlot) maxSlot = v;
      }
    }
  }

  // An already-sliced export (plate G-code, no editable mesh) can't be re-targeted — converting it
  // would silently emit a near-empty model. Reject with a clear message instead.
  if (!hasGeometry && hasPlateGcode) {
    throw new ThreeMFError("already_sliced", 0, 0);
  }

  // Prusa files have no project_settings.config → no palette from the scan. Pull it from Slic3r_PE.config
  // so >4 painted colours can be reduced (and the kept colours match the creator's, not U1 defaults).
  if (!srcColours.length) {
    const pp = readPrusaPalette(entries);
    if (pp) {
      srcColours = pp.colours;
      srcTypes = pp.types;
    }
  }

  // PrusaSlicer "Full Spectrum" (ColorMix): filament_colour lists only the 4 bases, but the model is
  // painted with those 4 PLUS the mixed (virtual) colours. Use the full palette (from full_spectrum.json)
  // as srcColours so the >4 path runs and every painted state maps to a real colour (else the mixed states
  // reference non-existent slots and the colours come out wrong).
  const fsPalette = paletteFromFullSpectrum(entries);
  if (fsPalette && fsPalette.length > srcColours.length) {
    srcColours = fsPalette;
    srcTypes = fsPalette.map((_, i) => srcTypes[i] ?? srcTypes[0] ?? "PLA");
  }
  const fsRecipes = fsPalette ? recipesFromFullSpectrum(entries) : null; // author's exact mix recipes

  const colorsTotal = srcColours.length;
  if (colorsTotal > MAX_COLORS) throw tooManyColours(colorsTotal);
  const over4 = colorsTotal > 4;
  const objectAssigned = !painted && maxSlot > 4;
  // A by-layer (height) multicolour file with >4 colours can keep them all via M600 spool swaps.
  const byLayerOver4 = !painted && byLayerColors(entries, partSlots).pauses;
  // Heights name filaments too: past slot 4 they need the merge a part would.
  const heightAssigned = !painted && Math.max(0, ...byHeight.ranges, ...byHeight.changes) > 4;
  const useSwap = Boolean(opts?.swapPauses) && target === "u1" && byLayerOver4;

  let reduced = false;
  let map: number[] | null = null;
  let useColours = srcColours;
  let useTypes = srcTypes;
  let stateMap: ((s: number) => number) | null = null; // painted-file paint-code remap
  let swapRemap: Map<number, number> | null = null; // by-layer >4: source slot(1-based) -> head(0-based)
  let swaps: SwapInstruction[] = [];
  const mixDefs: MixedDef[] = []; // Full Spectrum: virtual mixed-filament definitions for >4 colours
  let fsKeptOld: number[] | null = null; // Full Spectrum: new filament index → source index
  let customFS = false; // custom-palette Full Spectrum → stamp the U1 profile with the user's 4 colours
  let keptAll = false; // pass-through: every source filament written out, nothing merged or mixed
  let bandSwapXml: string | null = null; // painted band-swap: the synthesized custom_gcode_per_layer.xml (M600 pauses)
  const manual = Boolean(opts?.slots && opts.slots.length > 0);

  // Painted band-swap candidacy: is this painted file cleanly vertically colour-banded? Detect up front so
  // the branch chain can pick this exact-colour path over Full Spectrum's approximation.
  let bandDetect: { bands: ColorBand[]; strays?: ColorBand[]; baseState: number } | null = null;
  // Guard the direct (uncapped) unzip in extractMeshFromBuffer against a very large input (defense in
  // depth — the input already passed safeUnzip's caps upstream in cleanThreeMF).
  if (target === "u1" && painted && opts?.bandSwap && buf.length < 200_000_000) {
    try {
      const mesh = extractMeshFromBuffer(buf);
      if (mesh.positions.length > 0) {
        const bp = detectColorBandsForMesh(mesh, mesh.baseState);
        if (bp.banded && bp.bands.length > 1 && !swapBlock(entries) && bandSpoolsStay(bp, mesh.baseState, paintedFeatures(entries))) bandDetect = { bands: bp.bands, strays: bp.strays, baseState: mesh.baseState };
      }
    } catch {
      /* best-effort — fall through to the normal path if the mesh can't be read */
    }
  }

  // KEEP ALL COLOURS (pass-through). Every other >4 path decides something for the user: merge the
  // least-used, approximate them as mixes, or insert swap pauses. This one decides nothing — the
  // filament list arrives in the output exactly as the author wrote it, and Snapmaker Orca asks the
  // user which head each one loads on. Snapmaker's own converter offers the same choice, and Orca
  // fixed its filament→nozzle mapping for over-count files in 2.3.3–2.3.4.
  //
  // It is genuinely LESS capable than merging or Full Spectrum, not more; it is here because it is
  // sometimes what the user wants, and because "we merge to 4" was the only thing we could say.
  // Deliberately first in the chain: if the user explicitly asked to keep everything, no other mode
  // gets to overrule that.
  // Painted usage (area per state) is a full pass over every triangle; tally it once per conversion.
  let paintUse: number[] | null = null;
  const paintUsage = (): number[] => (paintUse ??= tallyPaintUsage(entries, colorsTotal));
  if (target === "u1" && opts?.keepAllColours && over4 && srcCfg) {
    // An identity kept-set through the variable-length builder = every source filament, in order, with
    // U1 hardware identity swapped in. Paint codes and per-object extruder refs stay valid untouched
    // precisely because nothing is renumbered.
    fsKeptOld = [...Array(colorsTotal).keys()];
    keptAll = true;
  } else if (target === "u1" && bandDetect) {
    // BAND-SWAP: the model is vertically banded, so map each colour to a physical head and insert an M600
    // pause for every colour beyond the 4 heads — keeping ALL colours exactly (no Full Spectrum mixing).
    // The heads now, the heights once the layers it prints with are known (below).
    const { instructions, headOf, customGcodeXml } = buildBandSwapPlan(bandDetect.bands, srcColours, "M600", undefined, bandDetect.baseState, N_PHYSICAL, { strays: bandDetect.strays });
    const baseHead = (headOf.get(bandDetect.baseState) ?? 0) + 1; // unpainted faces (state 0) print here
    stateMap = (s) => (s === 0 ? baseHead : (headOf.get(s) ?? 0) + 1); // flatten each colour onto its head
    map = srcColours.map((_, i) => headOf.get(i + 1) ?? 0); // config extruder refs → head (0-based)
    // Each head's declared colour = the first band colour assigned to it (the spool you load first).
    const firstOnHead = (h: number) => { for (const [st, hd] of headOf) if (hd === h) return st; return 1; };
    useColours = [0, 1, 2, 3].map((h) => normalizeHex(srcColours[firstOnHead(h) - 1] ?? "#FFFFFF"));
    useTypes = [0, 1, 2, 3].map((h) => srcTypes[firstOnHead(h) - 1] ?? srcTypes[0] ?? "PLA");
    swaps = instructions;
    bandSwapXml = customGcodeXml;
    reduced = true;
  } else if (target === "u1" && (painted || objectAssigned) && colorsTotal > 0 && opts?.fullSpectrum && opts?.customPhysical?.length === 4) {
    // CUSTOM-PALETTE Full Spectrum: reproduce EVERY painted colour as a mix of the user's own 4 base
    // filaments (e.g. CMYK) — works at ANY colour count. The 4 physicals are the custom hexes (not model
    // colours), so we stamp the U1 profile with them and map every source colour to a pure/virtual mix.
    const physHex = opts.customPhysical.map(normalizeHex);
    const newOf = new Map<number, number>(); // source index → output 1-based filament index
    let mixIdx = 0;
    for (let oldI = 0; oldI < colorsTotal; oldI++) {
      const ov = opts.mixes?.[oldI];
      if (ov && ov.a >= 1 && ov.a <= 4 && ov.b >= 1 && ov.b <= 4) {
        // manual 2-component override
        if (ov.a === ov.b) newOf.set(oldI, ov.a);
        else { newOf.set(oldI, 5 + mixIdx); mixDefs.push({ componentA: ov.a, componentB: ov.b, mixBPercent: ov.mixBPercent, stableId: ++mixIdx }); }
        continue;
      }
      const mm = bestMixMulti(normalizeHex(srcColours[oldI]), physHex);
      if (mm.ids.length === 1) { newOf.set(oldI, mm.ids[0]); continue; } // pure physical
      if (mm.ids.length === 2) {
        const [a, b] = mm.ids, pctB = mm.weights[1];
        if (pctB >= 92) { newOf.set(oldI, b); continue; } // near-pure → merge
        if (pctB <= 8) { newOf.set(oldI, a); continue; }
        newOf.set(oldI, 5 + mixIdx);
        mixDefs.push({ componentA: a, componentB: b, mixBPercent: pctB, stableId: ++mixIdx });
        continue;
      }
      // 3-component (gradient) mix — g<ids>/w<weights>, distribution mode 0 (verified vs a real Orca save).
      newOf.set(oldI, 5 + mixIdx);
      mixDefs.push({
        componentA: mm.ids[0], componentB: mm.ids[1], mixBPercent: 50,
        gradientIds: mm.ids.join(""), gradientWeights: mm.weights.join("/"), distributionMode: 0,
        stableId: ++mixIdx,
      });
    }
    stateMap = (s) => (s === 0 ? 0 : newOf.get(s - 1) ?? 1);
    map = srcColours.map((_, i) => (newOf.get(i) ?? 1) - 1);
    useColours = physHex;
    useTypes = physHex.map(() => "PLA");
    customFS = true;
    reduced = true;
  } else if (target === "u1" && useSwap) {
    // Keep ALL colours: round-robin source slots onto the 4 heads; pauses (below) handle the rest.
    map = srcColours.map((_, i) => i % 4);
    swapRemap = new Map(srcColours.map((_, i) => [i + 1, i % 4]));
    useColours = [0, 1, 2, 3].map((h) => normalizeHex(srcColours[h] ?? "#FFFFFF"));
    useTypes = [0, 1, 2, 3].map((h) => srcTypes[h] ?? srcTypes[0] ?? "PLA");
    reduced = true;
  } else if (target === "u1" && (painted || objectAssigned) && colorsTotal > 0 && opts?.fullSpectrum && over4) {
    // Works for painted files AND object-encoded ones (per-part `key="extruder"`): the `map` below
    // remaps those extruder refs onto the physical heads / virtual mixes, so a 5-colour object model
    // keeps its extra colour as a mixed_filament_definition instead of silently dropping to 4.
    // NB: no srcCfg requirement — Prusa files carry no project_settings.config but still have a
    // palette (from Slic3r_PE.config) and painted geometry, so Full Spectrum must work for them too.
    // The output config falls back to withMixes(buildU1Config(...)) when srcCfg is null.
    // Full Spectrum (smart): keep 4 colours as physical heads; render the rest as mixes of those 4.
    // WHICH 4 to keep matters: a mix only *approximates* a colour, so virtualising the wrong one looks
    // bad. We can't reproduce an un-mixable colour (white, a pure primary) from the others, but we can
    // fake a mixable one (grey ≈ white+black). So instead of keeping the 4 most-*used* colours (which
    // would drop a small-but-un-mixable colour like white eyes and keep grey → white eyes printed grey),
    // greedily drop the colour the survivors can mix MOST faithfully — lowest best-mix ΔE wins, usage
    // only breaks ties (drop the less-painted of two equally-mixable colours). ΔE dominates on purpose:
    // a colour a mix can't fake (high ΔE) must stay physical even if it's tiny — area doesn't make a
    // wrong colour acceptable. Physical set still overridable via opts.physical (UI pick).
    const pu = paintUsage();
    const order = [...Array(colorsTotal).keys()].sort((a, b) => (pu[b] ?? 0) - (pu[a] ?? 0));
    const physOld =
      // Full Spectrum file (Prusa ColorMix): the first 4 palette entries ARE the physical bases and the
      // rest are already mixes of them — you can't load a "mix" on a head. Force the 4 bases as physical;
      // otherwise the picker may choose a virtual mix colour as a filament and Orca renders one colour.
      fsPalette
        ? [0, 1, 2, 3]
        : opts!.physical && opts!.physical.length === 4
          ? opts!.physical.slice(0, 4)
          : bestPhysicalSet(srcColours.slice(0, colorsTotal), pu);
    // The filament actually LOADED on each head. Defaults to the model's colour for that main, but the
    // UI can override any slot's hex (opts.physicalHex, aligned to opts.physical) so you can map to the
    // 4 filaments you really have — even ones not in the model. Mixes are then computed from these.
    // A ColorMix file's 4 bases are authoritative — ignore any physicalHex override from the page (which is
    // derived from the UI's picked colours and would otherwise stamp the wrong bases, e.g. a mix as a head).
    const physHex = physOld.map((i, k) => normalizeHex((fsPalette ? undefined : opts!.physicalHex?.[k]) || srcColours[i]));
    // filament_colour stays the 4 PHYSICAL only; mixes are virtual filaments (5+) that exist purely as
    // mixed_filament_definitions — no main-colour entry (matches how Orca stores a Full Spectrum file).
    const newOf = new Map<number, number>(); // source index → output 1-based filament index
    physOld.forEach((oldI, k) => newOf.set(oldI, k + 1));
    let mixIdx = 0;
    for (const oldI of order) {
      if (newOf.has(oldI)) continue; // physical
      const ov = opts!.mixes?.[oldI]; // manual override (a/b 1-based into the 4 physical) — always 2-way
      if (ov && ov.a >= 1 && ov.a <= 4 && ov.b >= 1 && ov.b <= 4) {
        if (ov.a === ov.b) newOf.set(oldI, ov.a); // pure physical
        else { newOf.set(oldI, 5 + mixIdx); mixDefs.push({ componentA: ov.a, componentB: ov.b, mixBPercent: ov.mixBPercent, stableId: ++mixIdx }); }
        continue;
      }
      // Full Spectrum file: reproduce the AUTHOR'S exact recipe (base extruders + ratios from
      // full_spectrum.json) rather than re-approximating it — otherwise a near-white mix can drift to a
      // cyan-heavy blend (white eyes → blue). Component extruders are 1-based into the 4 bases = the same
      // physical positions here (physOld is [0,1,2,3]).
      const rec = fsRecipes?.get(oldI + 1)?.filter((c) => c.extruder >= 1 && c.extruder <= 4);
      if (rec && rec.length) {
        if (rec.length === 1 || rec[0].extruder === rec[1]?.extruder) { newOf.set(oldI, rec[0].extruder); continue; }
        if (rec.length === 2) {
          newOf.set(oldI, 5 + mixIdx);
          mixDefs.push({ componentA: rec[0].extruder, componentB: rec[1].extruder, mixBPercent: Math.round(rec[1].ratio * 100), stableId: ++mixIdx });
          continue;
        }
        const g = rec.slice(0, 3);
        newOf.set(oldI, 5 + mixIdx);
        mixDefs.push({
          componentA: g[0].extruder, componentB: g[1].extruder, mixBPercent: 50,
          gradientIds: g.map((c) => c.extruder).join(""), gradientWeights: g.map((c) => Math.round(c.ratio * 100)).join("/"), distributionMode: 0,
          stableId: ++mixIdx,
        });
        continue;
      }
      // Converter-chosen: search pure/2-way/3-way (bestMixMulti) so a colour no pair can reach can still be
      // matched by a 3-filament gradient — same logic as custom-palette FS. Collapse near-pure (≥92% one
      // side) 2-way matches into that physical (a 95%-of-one "mix" is a redundant near-duplicate filament).
      const mm = bestMixMulti(normalizeHex(srcColours[oldI]), physHex);
      if (mm.ids.length === 1) { newOf.set(oldI, mm.ids[0]); continue; } // pure physical
      if (mm.ids.length === 2) {
        const [a, b] = mm.ids, pctB = mm.weights[1];
        if (pctB >= 92) { newOf.set(oldI, b); continue; }
        if (pctB <= 8) { newOf.set(oldI, a); continue; }
        newOf.set(oldI, 5 + mixIdx);
        mixDefs.push({ componentA: a, componentB: b, mixBPercent: pctB, stableId: ++mixIdx });
        continue;
      }
      // 3-component (gradient) mix — g<ids>/w<weights>, distribution mode 0 (verified vs a real Orca save).
      newOf.set(oldI, 5 + mixIdx);
      mixDefs.push({
        componentA: mm.ids[0], componentB: mm.ids[1], mixBPercent: 50,
        gradientIds: mm.ids.join(""), gradientWeights: mm.weights.join("/"), distributionMode: 0,
        stableId: ++mixIdx,
      });
    }
    fsKeptOld = physOld; // only the 4 physical land in filament_colour
    stateMap = (s) => (s === 0 ? 0 : newOf.get(s - 1) ?? 1);
    // Also remap object/part `key="extruder"` refs (e.g. the unpainted base colour) the same way —
    // otherwise the base would point at a now-virtual index and render as a mix.
    map = srcColours.map((_, i) => (newOf.get(i) ?? 1) - 1);
    useColours = physHex;
    useTypes = physOld.map((i) => srcTypes[i] ?? "PLA");
    reduced = true;
  } else if (target === "u1" && painted && colorsTotal > 0) {
    // Painted file: remap the paint codec so colors land in the right slots
    // (reduces >4 to 4; identity for <=4 unless the user reassigns). Needs a known palette — without
    // one (e.g. a Prusa file with no readable colours) we leave the codes untouched rather than guess.
    let assign: number[];
    if (manual && opts!.assign) {
      assign = opts!.assign;
      useColours = opts!.slots!.slice(0, 4).map(normalizeHex);
    } else {
      const r = reduceColors(srcColours, paintUsage());
      assign = r.map;
      useColours = r.colors;
    }
    const sources = slotSources(assign, 4, srcColours, useColours);
    useTypes = sources.map((oi) => (oi >= 0 ? srcTypes[oi] ?? "PLA" : "PLA"));
    const pu = paintUsage();
    const domIdx = pu.indexOf(Math.max(...pu, 0));
    const domSlot = domIdx >= 0 && assign[domIdx] != null ? assign[domIdx] + 1 : 1;
    stateMap = (s) => (s === 0 ? 0 : s >= 1 && s <= colorsTotal ? assign[s - 1] + 1 : domSlot);
    map = assign;
    reduced = true;
  } else if (target === "u1") {
    if (manual) {
      useColours = opts!.slots!.slice(0, 4).map(normalizeHex);
      if (opts!.assign && srcTypes.length) {
        useTypes = slotSources(opts!.assign, 4, srcColours, useColours).map((oi) => (oi >= 0 ? srcTypes[oi] ?? "PLA" : "PLA"));
      }
      // Rewrite per-object `key="extruder"` refs whenever the slot order actually changed — either a
      // >4 object reduction (objectAssigned) OR the user reordered the ≤4 slots (a non-identity assign,
      // e.g. via the slot ◀▶ buttons). Without this, reordering colours on a multi-plate "one colour
      // per plate" file rewrites filament_colour but leaves the extruder refs pointing at the old slots
      // → every plate prints the wrong colour. Identity assign (only editing colour VALUES in place)
      // needs no remap, so we skip it.
      const reorders = opts!.assign && !opts!.assign.every((a, i) => a === i);
      if (opts!.assign && (objectAssigned || reorders)) {
        map = opts!.assign;
        reduced = true;
      }
    } else if (over4 && (objectAssigned || heightAssigned)) {
      const r = reduceColors(srcColours, tallyUsage(entries, srcColours.length));
      map = r.map;
      useColours = r.colors;
      useTypes = slotSources(r.map, r.colors.length, srcColours, r.colors).map((oi) => srcTypes[oi] ?? srcTypes[0] ?? "PLA");
      reduced = true;
    }
  }

  // Profile mode: preserve the creator's settings (identity-swap) by default; "stamp" uses the
  // bundled tested U1 profile. Preserve needs a source config with filaments; else fall back to stamp.
  const wantPreserve = (opts?.mode ?? "preserve") === "preserve";
  // Custom-palette FS remaps the whole colour space to the user's filaments → stamp the tested U1
  // profile with those colours (preserving the source's per-filament settings would misalign).
  const canPreserve = wantPreserve && srcCfg !== null && colorsTotal > 0 && !customFS;
  // Only when the source's own filament values go into the file: our tested profile needs none of them.
  if (target === "u1" && (canPreserve || (fsKeptOld && srcCfg))) assertFilamentLayout(entries);
  const machine = opts?.machine ?? U1; // target printer (only the U1 is validated today)
  const brand: FilamentBrand = opts?.filamentBrand ?? "source";
  // source filament index -> slot 0..3 (reduction map if any, else manual assign, else identity).
  const assignEff = map ?? opts?.assign ?? srcColours.map((_, i) => Math.min(i, 3));
  // Full Spectrum: an object can print in a virtual mix (5+), but walls, supports and the prime tower
  // are printed by ONE filament on a head. A feature key whose filament became a mix goes to the head
  // that carries most of that mix.
  const mixHead = (d: MixedDef | undefined): number => {
    if (!d) return 0;
    const ids = d.gradientIds ? d.gradientIds.split("").map(Number) : [d.componentA, d.componentB];
    const w = d.gradientWeights ? d.gradientWeights.split("/").map(Number) : [100 - d.mixBPercent, d.mixBPercent];
    return (ids[w.indexOf(Math.max(...w))] ?? d.componentA) - 1;
  };
  const featureMap = map && mixDefs.length ? map.map((v) => (v < 4 ? v : mixHead(mixDefs[v - 4]))) : undefined;
  const slotRemap: SlotRemap | null = map ? { slot: map, feature: featureMap, mixes: hasMixes(srcCfg) } : null;
  const diff: DiffReport | null =
    target === "u1"
      ? {
          mode: canPreserve ? "preserve" : "stamp",
          printerFrom:
            (srcCfg?.printer_settings_id as string) ?? (srcCfg?.printer_model as string) ?? null,
          printerTo: machine.name,
          clamped: [],
          sentinelFixed: [],
          towerSafety: [],
          droppedForeignKeys: 0,
          antiClobber: false,
          vlhGuard: false,
          vlhDropped: false,
          bedShift: null,
          prusaPaint,
          foreignNative: false,
          fullSpectrumMixes: mixDefs.length,
          nozzleFit: [],
          highFlow: null,
          untestedProfile: machine.testedProfile === false,
          keptAllColours: keptAll ? colorsTotal : 0,
          filamentBrand: brand === "source" ? null : brand,
        }
      : null;
  const u1Area = machine.profile?.printable_area, srcArea = srcCfg?.printable_area;
  const msEntry = Object.entries(entries).find(([p]) => (p.split("/").pop() ?? "").toLowerCase() === "model_settings.config");
  const mainEntry = Object.entries(entries).find(([p]) => p.replace(/^\//, "").toLowerCase() === "3d/3dmodel.model");
  const plateCount = msEntry ? strFromU8(msEntry[1]).split("<plate>").length - 1 : 0;
  const srcTower = srcCfg ? primeTowerOf(srcCfg as Record<string, unknown>) : null;
  let layout: BedLayout | null = null; // a project from another bed: set with the finished settings (finishConfig)
  let u1Tower: { x: number[]; y: number[] } | null = null, cornered = false;
  let apart = new Set<number>();
  let offBed = false; // a plate that couldn't be put on the U1's bed, in a file that keeps its places
  let onePlate: Box | null = null; // where a one-plate file's parts end up on the U1's bed
  let plateShifts = new Map<string, [number, number]>();
  let dx = 0, dy = 0;
  if (target === "u1" && !(bedSize(srcArea) && planCentring({ cfg: { printable_area: u1Area }, from: srcArea, boxes: [] }))) {
    // The same bed, or one the file doesn't give. The U1's printable area starts at 0.5,1: a model laid out from 0,0
    // is nudged by that, so one that fills the bed doesn't land on the excluded border.
    const u1Org = bedOrigin(u1Area), srcOrg = bedOrigin(srcArea);
    dx = +(u1Org[0] - srcOrg[0]).toFixed(3);
    dy = +(u1Org[1] - srcOrg[1]).toFixed(3);
    const placed = mainEntry ? itemBoxes(entries, strFromU8(mainEntry[1])) : [], millimetres = !!mainEntry && !/<model\b[^>]*\bunit="(?!millimeter")/i.test(strFromU8(mainEntry[1].subarray(0, 4096)));
    if (bedSize(srcArea) && millimetres) offBed = overTheEdge(placed, msEntry ? strFromU8(msEntry[1]) : null, u1Area, [dx, dy]);
    if (plateCount <= 1 && mainEntry) {
      const o = onUnknownBed(unionBox(placed.map((i) => i.box)), u1Area, srcTower, [dx, dy], !bedSize(srcArea));
      if (!bedSize(srcArea) && millimetres) offBed = overTheEdge(placed, null, u1Area, o.shift);
      if (diff && o.moved) diff.recentred = { dx: +(o.shift[0] - dx).toFixed(3), dy: +(o.shift[1] - dy).toFixed(3) };
      [dx, dy] = o.shift;
      onePlate = o.parts;
      u1Tower = o.tower;
      cornered = !!o.tower;
      if (o.moved || o.tower) apart.add(1);
    }
  }
  const placeOnU1 = (cfg: Record<string, unknown>) => {
    if (target !== "u1" || !mainEntry || !srcArea) return;
    layout = layoutOnBed(entries, strFromU8(mainEntry[1]), msEntry ? strFromU8(msEntry[1]) : null, srcArea, { ...cfg, printable_area: u1Area }, { tower: srcTower, excluded: excludedAreas(cfg.bed_exclude_area) });
    if (!layout) return;
    ({ shifts: plateShifts, tower: u1Tower, apart, cornered } = layout);
    if (diff && layout.centred.length) diff.centred = true;
  };
  // Each plate's parts on the U1's bed, by plate number.
  const partsOnPlates = (): (Box | null)[] => {
    if (layout) return layout.parts;
    if (plateCount < 2 || !msEntry || !mainEntry) return [onePlate];
    const boxes = new Map(itemBoxes(entries, strFromU8(mainEntry[1])).map((i) => [i.key, i.box] as const));
    const plates = parsePlates(strFromU8(msEntry[1])), bed = bedSize(u1Area) ?? [0, 0], cols = plateColumns(plates.length);
    const out: (Box | null)[] = [];
    for (const p of plates) {
      const k = p.id - 1, org = [(k % cols) * 1.2 * bed[0], 0 - Math.floor(k / cols) * 1.2 * bed[1]];
      // An empty plate has nothing to stand clear of.
      out[k] = !p.inst.length ? NOTHING : unionBox(p.inst.filter((key) => boxes.has(key)).map((key): Box => {
        const b = boxes.get(key)!;
        return [b[0] - org[0], b[1] - org[1], b[2] - org[0], b[3] - org[1]];
      }));
    }
    return Array.from(out, (b) => b ?? null);
  };
  let checkTower = false;
  // Inject the Full Spectrum mixed-filament definitions + global dithering keys into a built config.
  const withMixes = (cfg: string): string => {
    if (!mixDefs.length) return cfg;
    const o = JSON.parse(cfg) as Record<string, unknown>;
    o.mixed_filament_definitions = serializeMixedDefs(mixDefs);
    for (const [k, v] of Object.entries(MIXED_DITHERING_DEFAULTS)) o[k] = v;
    // "Subdivide Mix Layer" — on by default (smoother blends), but the user can turn it off (fewer
    // toolchanges/less purge). MIXED_DITHERING_DEFAULTS turns it on; honour an explicit false.
    if (opts?.subdivide === false) {
      o.dithering_local_z_mode = "0";
      o.dithering_local_z_infill = "0";
    }
    // Mixed (Full Spectrum) zones lay down two filaments in alternating thin layers, so they run
    // hotter and fuse supports more readily than solid regions — give support interfaces extra
    // clearance for these prints. Floor only (never reduce a creator's larger gap). Bumped 0.3→0.35:
    // a real Minion print still had support lightly fused to a mixed feature (the goggles) at 0.3.
    const topGap = parseFloat(String(o.support_top_z_distance ?? "0"));
    if (!(topGap >= 0.35)) o.support_top_z_distance = "0.35";
    const botGap = parseFloat(String(o.support_bottom_z_distance ?? "0"));
    if (!(botGap >= 0.25)) o.support_bottom_z_distance = "0.25";
    // Mixed zones swap filament every dither step → lots of purge. Send that purge to the wipe tower
    // instead of dumping it into the model/supports (flush_into_support defaulted to 1, which deposits
    // coloured purge into the supports right beside painted features — the ooze/blobs seen on real mixed
    // prints). Turning all three flush-into-* off routes the purge to the tower. (NB: purge_in_prime_tower
    // is a single-extruder-multi-material setting — hidden and force-disabled on the U1 toolchanger — so
    // we don't touch it; flush_into_* is the real lever here.)
    o.flush_into_objects = "0";
    o.flush_into_infill = "0";
    o.flush_into_support = "0";
    // Explicit mixed-colour layer height: re-slice the painted mixed zones at this height via
    // dithering_z_step_size (the only key that actually changes the slice — the per-component heights
    // and bounds are no-ops with Local-Z/gradient off). Painted-zones-only so the rest of the model
    // keeps its normal layer height. Verified against Snapmaker Orca's update_layer_height_profile.
    const mlh = opts?.mixedLayerHeight;
    if (mlh && mlh > 0) {
      o.dithering_z_step_size = String(mlh);
      o.dithering_step_painted_zones_only = "1";
      // Switch from the default adaptive "Subdivide Mix Layer" (Local-Z) pipeline to the fixed-height
      // z-step pipeline — they're mutually exclusive (z-step guard is !local_z && !gradient && step>0).
      o.dithering_local_z_mode = "0";
      o.dithering_local_z_infill = "0";
    }
    // Make Orca actually KEEP these overrides on import. When a 3mf's print_settings_id names a system
    // preset, Orca rebuilds that preset and only re-applies the keys listed in different_settings_to_system
    // — anything else (our support gaps, purge routing, Subdivide toggles, the mix defs themselves)
    // silently reverts to the stock preset. So we must declare every print key we changed here. Format
    // (verified against a real Orca save): a filament_count+2 array of c-style key lists; index 0 = the
    // PRINT-preset diffs (these mixed/dithering/support/flush keys are all print-scoped), the rest blank.
    const overrideKeys = [
      "mixed_filament_definitions",
      ...Object.keys(MIXED_DITHERING_DEFAULTS),
      "support_top_z_distance", "support_bottom_z_distance",
      "flush_into_objects", "flush_into_infill", "flush_into_support",
    ];
    const filCount = Array.isArray(o.filament_colour) ? (o.filament_colour as unknown[]).length : 4;
    const prev = Array.isArray(o.different_settings_to_system) ? (o.different_settings_to_system as string[]) : [];
    const prevPrint = (prev[0] ?? "").split(";").filter(Boolean); // keep any the source already declared
    const printDiffs = [...new Set([...prevPrint, ...overrideKeys])].sort();
    const dss = new Array<string>(filCount + 2).fill("");
    dss[0] = printDiffs.join(";");
    o.different_settings_to_system = dss;
    return JSON.stringify(o);
  };
  // The VLH guard (prime tower off, tree→normal supports) applies only when the file has variable layers
  // AND the caller didn't opt to keep the tower. The VLH profile itself is preserved regardless.
  const dropVlh = hasVLH && opts?.vlhGuard === "keep-prime-tower";
  const guardVlh = hasVLH && !dropVlh && (opts?.vlhGuard === "keep-layers" || !opts?.keepPrimeTowerVlh);
  if (dropVlh && diff) diff.vlhDropped = true;
  // High Flow goes on last, after the U1 clamps: its speeds sit above the standard ceilings on purpose.
  const highFlow = !!opts?.highFlow && target === "u1" && machine.id === U1.id;
  const newModel = target === "u1" && srcCfg?.printer_model !== machine.printerModel;
  const finishConfig = (cfg: string): string => {
    const o = JSON.parse(withMixes(cfg)) as Record<string, unknown>;
    // Uneven layers begin where the project's did: OrcaSlicer prints even ones when the settings name another first layer.
    const was = layersOf(o).firstLayer, first = dropVlh ? was : firstLayerFor({ ...layersOf(srcCfg ?? undefined), profileFirst: profileFirstLayer(withFittingHeights(entries)) }, was, machine);
    if (first !== was) {
      o.initial_layer_print_height = String(first);
      if (declaresAnything(o)) pinProcessKeys(o, ["initial_layer_print_height"]);
      if (diff) diff.nozzleFit = diff.nozzleFit.filter((d) => d.key !== "initial_layer_print_height");
    }
    // The tower stands where the project had it, or where it was fitted, with the U1's own settings too: those
    // name one corner, and the parts keep their places, so a part there ended up under it (2026-12-23).
    placeOnU1(o);
    const prints = primeTowerOf(o);
    if (prints) {
      const place = placeTower(prints, srcTower && { ...srcTower, ...(u1Tower ?? {}), known: srcTower.x.length }, partsOnPlates(), u1Area, (n) => apart.has(n));
      o.wipe_tower_x = place.x.map(fmt);
      o.wipe_tower_y = place.y.map(fmt);
      checkTower = (place.check || cornered) && colorsTotal > 1;
    }
    if (highFlow) {
      const slots = applyHighFlow(o);
      if (diff) diff.highFlow = slots;
    }
    // The next step must find something else declared than G-code, and declares every key there is.
    if (newModel) undeclareGcode(o);
    // Last, on the finished config: a file that still declares nothing (stamp mode) declares everything
    // but the machine G-code, so upstream OrcaSlicer slices it.
    declareWhenNothingIs(o);
    if (newModel) targetFilamentGcode(o, (i) => u1FilamentPreset((o.filament_type as string[] | undefined)?.[i]));
    return JSON.stringify(o);
  };
  const makeU1Config = () =>
    finishConfig(
      fsKeptOld && srcCfg
        ? buildFullSpectrumConfig(srcCfg, fsKeptOld, colorsTotal, useColours, diff ?? undefined, guardVlh, machine, brand, slotRemap ?? undefined)
        : canPreserve
          ? buildPreservedConfig(srcCfg!, useColours, useTypes, assignEff, diff ?? undefined, guardVlh, machine, brand)
          : buildU1Config(useColours, useTypes, guardVlh, diff ?? undefined, machine, brand),
    );

  const removed: string[] = [];
  const out: Record<string, Uint8Array> = {};
  let hadProject = false;
  // The settings first: they say where the plates go (placeOnU1), whatever order the file's parts come in.
  const u1Config = target === "u1" && Object.keys(entries).some((p) => (p.split("/").pop() ?? "").toLowerCase() === "project_settings.config") ? makeU1Config() : null;

  for (const [path, data] of Object.entries(entries)) {
    const lower = path.toLowerCase();
    const base = lower.split("/").pop() ?? "";

    if (base === "project_settings.config") {
      hadProject = true;
      if (u1Config !== null) out[path] = strToU8(u1Config);
      else removed.push(path);
      continue;
    }

    // By-layer colour sequence: rewrite pauses to the U1's M600, and (if requested) insert
    // batched M600 spool-swap pauses so >4 colours print without merging.
    if (target === "u1" && base === "custom_gcode_per_layer.xml") {
      let xml = strFromU8(data).replace(
        LAYER_TAG,
        (tag) => (/\btype="1"/.test(tag) ? tag.replace(/(\bgcode=")[^"]*(")/, "$1M600$2") : tag),
      );
      if (useSwap && swapRemap) {
        const r = insertSwapPausesPerPlate(xml, swapRemap, srcColours, SWAP_MARK, [1, 2, 3, 4]);
        xml = r.xml;
        swaps = r.instructions;
      }
      // After the pauses, which are planned from the source's filament numbers. With pauses each change
      // still loads its own colour, so it keeps its label; merged, it shows its slot's.
      if (reduced && slotRemap) xml = remapToolChanges(xml, slotRemap, useSwap ? undefined : useColours);
      out[path] = strToU8(xml);
      continue;
    }

    if (isStrippable(path)) {
      removed.push(path);
      continue;
    }

    if (dropVlh && base === "layer_heights_profile.txt") {
      removed.push(path);
      continue;
    }
    if (base === "layer_config_ranges.xml" && (dropVlh || (reduced && slotRemap))) {
      let xml = strFromU8(data);
      if (dropVlh) xml = dropRangeLayerHeights(xml);
      if (reduced && slotRemap) xml = remapRangeSlots(xml, slotRemap);
      out[path] = strToU8(xml);
      continue;
    }

    if (lower.endsWith(".model")) {
      const raw = strFromU8(data); // Prusa slic3rpe:* attrs already renamed to paint_* upfront
      const needsPaint = !!stateMap && raw.includes("paint_color");
      const needsShift = target === "u1" && (!!dx || !!dy) && raw.includes("<build");
      const needsReplate = plateShifts.size > 0 && raw.includes("<build");
      const needsGen = target === "u1" && needsGeneratorFix(raw);
      if (!needsPaint && !needsShift && !needsReplate && !needsGen) {
        out[path] = data; // byte-identical — don't re-encode geometry
        continue;
      }
      let text = needsPaint
        ? raw.replace(/paint_color="([0-9A-Fa-f]+)"/g, (_m, c) => `paint_color="${remapPaintCode(c, stateMap!)}"`)
        : raw;
      if (needsReplate) {
        const r = replateBuildItems(text, plateShifts);
        text = r.xml;
        if (diff && r.moved) diff.replated = r.moved;
      }
      if (needsShift) {
        const r = shiftBuildItems(text, dx, dy);
        if (r.applied) {
          text = r.xml;
          if (diff) diff.bedShift = { dx, dy };
        }
      }
      if (needsGen) {
        text = forceOrcaGenerator(text); // foreign producer → trusted, else colours dropped
        if (diff) diff.foreignNative = true;
      }
      out[path] = strToU8(text);
    } else if (target === "u1" && base === "model_settings.config") {
      let xml = strFromU8(data);
      if (reduced && slotRemap) xml = remapSlotRefs(xml, slotRemap);
      const t = addOrcaEditableText(xml, entries); // Bambu text → editable in Snapmaker Orca
      if (diff && t.count) diff.editableText = t.count;
      out[path] = t.count || (reduced && slotRemap) ? strToU8(t.xml) : data;
    } else if (target === "current" && (EMBEDDED_PRESET.test(base) || /^print_settings?_\d+\.config$/.test(base))) {
      removed.push(path); // the maker's own presets hold printer G-code, and Snapmaker Orca lists them
    } else if (newModel && EMBEDDED_PRESET.test(base)) {
      const preset = embeddedPresetForTarget(base, data);
      if (preset) out[path] = preset;
      else removed.push(path);
    } else if (reduced && slotRemap && lower.endsWith(".config")) {
      out[path] = strToU8(remapSlotRefs(strFromU8(data), slotRemap));
    } else {
      out[path] = data;
    }
  }

  if (target === "u1" && !hadProject) {
    // No project_settings.config to preserve → the bundled stamp. A PrusaSlicer project still carries
    // the creator's process in Slic3r_PE.config, so its layer height, walls, shells, infill, supports
    // and temperatures come across (applySourceProcess). Custom-palette Full Spectrum stamps a palette
    // of the user's own filaments, so the source's per-extruder temperatures would not line up.
    const iniEntry = Object.entries(entries).find(([p]) => (p.split("/").pop() ?? "").toLowerCase() === "slic3r_pe.config");
    const source: SourceProcess | undefined =
      iniEntry && !customFS && (opts?.mode ?? "preserve") === "preserve"
        ? { ini: strFromU8(iniEntry[1]), slotSrc: slotSources(assignEff, 4, srcColours, useColours) }
        : undefined;
    out["Metadata/project_settings.config"] = strToU8(finishConfig(buildU1Config(useColours, useTypes, guardVlh, diff ?? undefined, machine, brand, source)));
  }

  // Painted band-swap: the M600 pauses, next to the pauses and colour changes the file has itself (the loop
  // above already gave those the target's filament numbers). Replacing them lost a maker's own (2026-12-22).
  let ownStops: OwnStops | undefined;
  let respool = false; // a plate with swaps leaves other spools on the heads than the next plate starts with
  const byLayer = useSwap && swaps.length > 0; // the same for a file that changes color by layer: its pauses are in already, marked
  if (target === "u1" && (bandSwapXml || byLayer)) {
    const own = Object.keys(out).filter((p) => /(^|\/)custom_gcode_per_layer\.xml$/i.test(p));
    const ms = Object.entries(out).find(([p]) => /model_settings\.config$/i.test(p))?.[1];
    const plates = ms ? plateNumbers(strFromU8(ms)) : [];
    const ownXml = own.length ? strFromU8(out[own[0]]) : null;
    // The layers it prints with: the U1's own settings and another nozzle both change them.
    const cfg = Object.entries(out).find(([p]) => /(^|\/)project_settings\.config$/i.test(p))?.[1];
    const printed = layersOf(cfg && parseProjectConfig(cfg)), made = ownStopsOf(entries);
    const span = ownLayerHeights(withFittingHeights(entries), dropVlh);
    // By layer, the color changes are in the file's own list too, and they are no stops.
    const stops = [...(ownXml ?? "").matchAll(LAYER_TAG)].some(([tag]) => !byLayer || !(/\btype="2"/.test(tag) || tag.includes(SWAP_MARK)));
    if (span === null && (stops || swaps.length)) throw new ThreeMFError("unclear_heights", 0, 0);
    const reach = layerReach(made, printed, span);
    const band = bandSwapXml && bandDetect ? buildBandSwapPlan(bandDetect.bands, srcColours, "M600", printed.layerHeight, bandDetect.baseState, N_PHYSICAL, { firstLayer: printed.firstLayer, span, strays: bandDetect.strays }) : undefined;
    if (band) [bandSwapXml, swaps] = [band.customGcodeXml, band.instructions];
    const uneven = span?.some((h) => Math.abs(h - (printed.layerHeight ?? 0.2)) > 1e-6);
    const placed = byLayer && ownXml && !uneven ? pausesOnChanges(ownXml, swaps, SWAP_MARK, printed) : undefined;
    if (placed) swaps = placed.swaps;
    const { xml, ...rest } = bandSwapXml ? mergeOwnStops(bandSwapXml, ownXml, plates, printed.layerHeight, reach) : mergeInsertedPauses(placed?.xml ?? ownXml ?? "", SWAP_MARK, "M600", printed.layerHeight, reach);
    const swapping = bandSwapXml ? (swaps.length ? plates : []) : [...(ownXml ?? "").matchAll(/<plate>[\s\S]*?<\/plate>/g)].filter(([b]) => b.includes(SWAP_MARK)).map(([b]) => Number(/<plate_info\b[^>]*\bid="(\d+)"/.exec(b)?.[1]));
    respool = swapping.some((id) => plates.some((next) => next > id));
    for (const p of own) delete out[p];
    out["Metadata/custom_gcode_per_layer.xml"] = strToU8(xml);
    const other = made?.layerHeight !== printed.layerHeight || made?.firstLayer !== printed.firstLayer;
    const said: ReturnType<typeof bandNotes> = band ? bandNotes(band, span, printed.layerHeight) : byLayer && uneven && other ? { rough: true } : {};
    if ((rest.kept && swaps.length) || rest.joined.length || rest.lost.length || rest.close || said.wrong || said.rough || said.tied) ownStops = { ...rest, ...said };
  }

  // PrusaSlicer files have no model_settings.config; without it Orca refuses to load
  // the file as a project ("loading geometry data only"). Synthesize one from the build items.
  if (target === "u1" && !Object.keys(out).some((p) => /model_settings\.config$/i.test(p))) {
    const mainModel = Object.entries(out).find(
      ([p, d]) => p.toLowerCase().endsWith(".model") && strFromU8(d).includes("<build"),
    );
    if (mainModel) {
      const ms = generateOrcaModelSettings(strFromU8(mainModel[1]));
      if (ms) out["Metadata/model_settings.config"] = strToU8(ms);
    }
  }

  // Bambu Studio and OrcaSlicer take a file without settings as bare geometry and leave its stops out (Plater.cpp,
  // 2.9.2 and 2.5.4); a PrusaSlicer project's are read by PrusaSlicer only.
  const stopsMayGo = target === "current" && hasStops(raw, strFromU8);
  // OrcaSlicer 2.5.4 prints even layers when the first layer in the settings isn't the height profile's; Snapmaker Orca 2.4.3 follows
  // the profile (sliced 2026-12-24).
  const firstLayer = target === "u1" ? layersOf(outCfgOf(out)).firstLayer : undefined, wasFirst = layersOf(outCfgOf(entries)).firstLayer;
  const offTop = target === "u1" ? profilesOffTheTop(out) : new Set<number>(); // these go in every slicer
  const layersMayGo = firstLayer !== undefined && firstLayer !== wasFirst && Object.entries(out).some(([p, d]) => /(^|\/)layer_heights_profile\.txt$/i.test(p)
    && [...strFromU8(d).matchAll(/^object_id=(\d+)\|\s*[\d.]+\s*;\s*([\d.]+)/gm)].some(([, place, h]) => !offTop.has(Number(place)) && Math.abs(Number(h) - firstLayer) > 1e-6));
  const notes: RetargetNote[] = [...(thin.thick ? ["warnThickFilament" as const] : []), ...layoutNotes(layout), ...(offBed ? ["warnPlateOff" as const] : []), ...(offTop.size ? ["warnLayersGo" as const] : []), ...(layersMayGo ? ["warnLayersMayGo" as const] : []), ...(stopsMayGo ? ["warnStopsMayGo" as const] : []), ...(respool ? ["warnRespool" as const] : []), ...(newModel && hasOwnGcode(srcCfg) ? ["warnFilamentCode" as const] : []), ...(checkTower ? ["warnTowerCheck" as const] : [])];
  const zipped = packThreeMF(out, raw);
  return {
    blob: new Blob([zipped.buffer as ArrayBuffer], { type: "model/3mf" }),
    removed,
    kept: Object.keys(out).length,
    // Pass-through keeps every filament, so the U1's 4 heads are not the ceiling here.
    colorsKept: target === "u1" ? (keptAll ? colorsTotal : Math.min(useColours.length || 4, 4)) : 0,
    colorsTotal,
    over4,
    reduced,
    painted,
    manual,
    preserved: target === "u1" && canPreserve,
    swaps,
    diff,
    ...told,
    ...(ownStops ? { ownStops } : {}),
    ...(notes.length ? { retargetNotes: notes } : {}),
    ...(target !== "u1"
      ? hasPrusaPartKinds(raw) ? { untranslated: ["part_kinds" as const] } : {}
      : losesPrusaSettings(raw, orcaPartSettings) ? { untranslated: ["prusa_part_settings" as const] } : {}),
  };
}

// ---------- part / plate splitting (run on ALREADY-converted bytes) ----------
// These operate on a converted .3mf and only touch <build> items + model_settings <plate> blocks —
// geometry and paint are never modified, so colours can't change. Dropped objects simply aren't
// placed (they become unreferenced resources the slicer ignores).

const PLATE_ARTIFACT = /^(plate|plate_no_light|top|pick)_\d+\.(png|json)$|^plate_\d+\.gcode(\.md5)?$/;
// stale per-plate file references inside a <plate> block (regenerated on re-slice)
const stripPlateRefs = (block: string) =>
  block.replace(/\s*<metadata key="(gcode_file|thumbnail_file|thumbnail_no_light_file|top_file|pick_file)"[^>]*\/>/g, "");

/** Prune model_settings to a kept object-id set: drop plate instances, <assemble> items, and (only
 *  when its object ids align with the build's) orphan <object> setting blocks. Removing these dangling
 *  references is what lets the slicer load an isolated subset — a leftover <assemble> item pointing at
 *  a removed object makes Bambu/Orca reject the whole file. */
function pruneModelSettings(xml: string, keep: Set<number>): string {
  // plates: drop instances not kept; drop the whole plate when nothing of ours is left; renumber the
  // survivors from 1 so a part that was on plate 2+ doesn't leave a phantom empty plate 1 in the slicer.
  let plateIdx = 0;
  xml = xml.replace(/<plate>[\s\S]*?<\/plate>/g, (block) => {
    let b = block;
    for (const inst of block.matchAll(/<model_instance>[\s\S]*?<\/model_instance>/g))
      if (!keep.has(parseInt(/key="object_id" value="(\d+)"/.exec(inst[0])?.[1] ?? "-1", 10))) b = b.replace(inst[0], "");
    if (!/<model_instance>/.test(b)) return ""; // empty plate → remove
    plateIdx += 1;
    return stripPlateRefs(b).replace(/key="plater_id" value="\d+"/, `key="plater_id" value="${plateIdx}"`);
  });
  // assemble: drop items not kept; drop the block entirely if empty (a dangling item is fatal)
  xml = xml.replace(/<assemble>[\s\S]*?<\/assemble>/g, (block) => {
    let b = block;
    for (const it of block.matchAll(/<assemble_item\b[^>]*\/>/g))
      if (!keep.has(parseInt(/object_id="(\d+)"/.exec(it[0])?.[1] ?? "-1", 10))) b = b.replace(it[0], "");
    return /<assemble_item/.test(b) ? b : "";
  });
  // per-object settings: drop orphans — but only when every kept id maps to a settings object (some
  // slicer versions number model_settings objects differently from the build; don't risk nuking ours).
  const msIds = [...xml.matchAll(/<object id="(\d+)"/g)].map((m) => parseInt(m[1], 10));
  if ([...keep].every((id) => msIds.includes(id)))
    xml = xml.replace(/<object id="(\d+)"[\s\S]*?<\/object>/g, (block, id) => (keep.has(parseInt(id, 10)) ? block : ""));
  return xml;
}

const normPath = (p: string) => p.replace(/^\//, "");

/** Shift a build <item> tag's transform translation by (dx,dy) in the XY plane. */
function shiftItemXY(tag: string, dx: number, dy: number): string {
  return tag.replace(/transform="([^"]*)"/, (_m, t) => {
    const n = t.trim().split(/\s+/).map(Number);
    if (n.length >= 12) { n[9] += dx; n[10] += dy; } // indices 9,10 = tx,ty
    return `transform="${n.join(" ")}"`;
  });
}

/** Isolate the given build-item object ids into a standalone .3mf: removes the OTHER objects'
 *  geometry (so a later re-convert sees only this part's colours → an independent ≤4 palette),
 *  trims <build>, prunes model_settings (plates/assemble/orphan objects), drops empty .model files +
 *  their relationships, and drops cut_information (the isolated part has no cut-group left).
 *  The parts go back to their own place on their plate, and so does the prime tower (plate-seat.ts).
 *  `translateXY` is for a file that doesn't say where its plates are: it shifts the kept items so the
 *  part lands on the bed. `towerUnclear`: the tower may then stand on the parts, or its place is unreadable. */
export function subsetThreeMF(bytes: Uint8Array, keep: Set<number>, translateXY?: [number, number]): Uint8Array {
  return subsetWithTower(bytes, keep, translateXY).bytes;
}
export function subsetWithTower(bytes: Uint8Array, keep: Set<number>, translateXY?: [number, number]): { bytes: Uint8Array; towerUnclear: boolean } {
  const entries = safeUnzip(bytes);

  // 1) Parse the object graph across all .model files (each file has its own id namespace).
  const fileObjs = new Map<string, Map<number, { comps: { path: string; id: number }[] }>>();
  let mainPath = "";
  for (const [path, data] of Object.entries(entries)) {
    if (!path.toLowerCase().endsWith(".model")) continue;
    const xml = strFromU8(data);
    // Every .model carries a <build> (the spec requires one); only the ROOT has build <item>s.
    if (/<item\b/.test(fromFirst(xml, "<build"))) mainPath = normPath(path);
    const objs = new Map<number, { comps: { path: string; id: number }[] }>();
    for (const om of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
      const id = parseInt(/id="(\d+)"/.exec(om[1])?.[1] ?? "-1", 10);
      if (id < 0) continue;
      const comps = [...om[2].matchAll(/<component\b([^>]*?)\/?>/g)]
        .map((c) => ({
          path: /path="([^"]*)"/.exec(c[1])?.[1] ? normPath(/path="([^"]*)"/.exec(c[1])![1]) : normPath(path),
          id: parseInt(/objectid="(\d+)"/.exec(c[1])?.[1] ?? "-1", 10),
        }))
        .filter((c) => c.id >= 0);
      objs.set(id, { comps });
    }
    fileObjs.set(normPath(path), objs);
  }

  // 2) Transitive closure: every (file, object) reachable from the kept build items.
  const needed = new Set<string>();
  const stack = [...keep].map((id) => `${mainPath}#${id}`);
  while (stack.length) {
    const key = stack.pop()!;
    if (needed.has(key)) continue;
    needed.add(key);
    const [p, idStr] = key.split("#");
    for (const c of fileObjs.get(p)?.get(parseInt(idStr, 10))?.comps ?? []) stack.push(`${c.path}#${c.id}`);
  }

  // Colour changes, height ranges, layer heights and brim ears go by place, so they follow the kept objects.
  const byName = (want: string) => Object.entries(entries).find(([p]) => normPath(p) === want || (p.split("/").pop() ?? "").toLowerCase() === want)?.[1];
  const main = byName(mainPath), settings = byName("model_settings.config");
  const kept = keptPlaces(main ? strFromU8(main) : "", settings ? strFromU8(settings) : null, keep);

  // The plate the kept objects are on, by its place among the plates, and how far they move.
  const settingsXml = settings ? strFromU8(settings) : "";
  const plateList = parsePlates(settingsXml);
  const at = plateList.findIndex((p) => p.inst.some((k) => keep.has(parseInt(k, 10))));
  const index = Math.max(at, 0) + 1;
  const project = byName("project_settings.config");
  let area: unknown;
  try { area = project && (JSON.parse(strFromU8(project)) as { printable_area?: unknown }).printable_area; } catch { /* no bed */ }
  const start = plateStart(area, index, plateList.length);
  const keptItems = [...(main ? strFromU8(main) : "").matchAll(/<item\b[^>]*\/>/g)].map((m) => m[0]).filter((tag) => keep.has(parseInt(/objectid="(\d+)"/.exec(tag)?.[1] ?? "-1", 10)));
  const seated = !!start && at >= 0 && standsOnGrid(keptItems, area, start);
  const move: [number, number] | undefined = seated ? [0 - start[0], 0 - start[1]] : translateXY;
  let towerUnclear = false;

  // 3) Rebuild: prune geometry to the closure, trim build, prune model_settings, drop empty models.
  const out: Record<string, Uint8Array> = {};
  const droppedModels = new Set<string>();
  for (const [path, data] of Object.entries(entries)) {
    const lower = path.toLowerCase();
    const base = lower.split("/").pop() ?? "";
    if (PLATE_ARTIFACT.test(base) || base === "cut_information.xml" || base === "filament_sequence.json") continue;
    if (lower.endsWith(".model")) {
      let xml = strFromU8(data).replace(/<object\b([^>]*)>([\s\S]*?)<\/object>/g, (full, attrs) =>
        needed.has(`${normPath(path)}#${parseInt(/id="(\d+)"/.exec(attrs)?.[1] ?? "-1", 10)}`) ? full : "",
      );
      if (/<build\b/.test(xml)) {
        xml = xml.replace(/(<build\b[^>]*>)([\s\S]*?)(<\/build>)/, (_m, open, inner, close) => {
          const kept = [...inner.matchAll(/<item\b[^>]*\/>/g)]
            .map((m) => m[0])
            .filter((tag) => keep.has(parseInt(/objectid="(\d+)"/.exec(tag)?.[1] ?? "-1", 10)))
            .map((tag) => (move && (move[0] || move[1]) ? shiftItemXY(tag, move[0], move[1]) : tag));
          return `${open}\n    ${kept.join("\n    ")}\n  ${close}`;
        });
      }
      if (!/<object\b/.test(xml)) { droppedModels.add(normPath(path)); continue; } // nothing left → drop file
      out[path] = strToU8(xml);
    } else if (base === "model_settings.config") {
      out[path] = strToU8(pruneModelSettings(strFromU8(data), keep));
    } else if (PLATE_HEIGHT_FILE.test(path)) {
      const text = heightsForKept(path, strFromU8(data), kept);
      if (text !== null) out[path] = strToU8(text);
    } else if (base === "project_settings.config") {
      const tower = towerOfPlate(strFromU8(data), index);
      towerUnclear = tower.unclear || (!seated && hasTower(tower.text));
      out[path] = strToU8(tower.text);
    } else if (base === "slice_info.config") {
      out[path] = strToU8(strFromU8(data).replace(/<plate>[\s\S]*?<\/plate>/g, "")); // stale slice info
    } else {
      out[path] = data;
    }
  }

  // 4) Drop relationships pointing at removed .model files (dangling rels also reject the load).
  if (droppedModels.size) {
    for (const [path, data] of Object.entries(out)) {
      if (!path.toLowerCase().endsWith(".rels")) continue;
      out[path] = strToU8(
        strFromU8(data).replace(/\s*<Relationship\b[^>]*\/>/g, (rel) =>
          droppedModels.has(normPath(/Target="([^"]*)"/.exec(rel)?.[1] ?? "")) ? "" : rel,
        ),
      );
    }
  }
  return { bytes: zipSync(out), towerUnclear };
}

/** Rewrite model_settings so each group of object ids becomes its own plate (one multi-plate file).
 *  Geometry + build items are kept as-is; only plate assignment changes. */
export function reassignPlates(bytes: Uint8Array, groups: number[][]): Uint8Array {
  const entries = safeUnzip(bytes);
  const out: Record<string, Uint8Array> = {};
  const plateBlocks = groups
    .map((ids, i) => {
      const insts = ids
        .map(
          (id) =>
            `    <model_instance>\n      <metadata key="object_id" value="${id}"/>\n      <metadata key="instance_id" value="0"/>\n    </model_instance>`,
        )
        .join("\n");
      return `  <plate>\n    <metadata key="plater_id" value="${i + 1}"/>\n    <metadata key="plater_name" value=""/>\n    <metadata key="locked" value="false"/>\n${insts}\n  </plate>`;
    })
    .join("\n");
  for (const [path, data] of Object.entries(entries)) {
    const lower = path.toLowerCase();
    const base = lower.split("/").pop() ?? "";
    if (PLATE_ARTIFACT.test(base)) continue;
    if (base === "model_settings.config") {
      let xml = strFromU8(data).replace(/[ \t]*<plate>[\s\S]*?<\/plate>\n?/g, ""); // remove old plates
      xml = xml.replace(/<\/config>\s*$/, `${plateBlocks}\n</config>\n`);
      out[path] = strToU8(xml);
    } else if (base === "slice_info.config") {
      out[path] = strToU8(strFromU8(data).replace(/<plate>[\s\S]*?<\/plate>/g, ""));
    } else {
      out[path] = data;
    }
  }
  return zipSync(out);
}

/** Bundle several already-compressed .3mf files into one .zip (store, no recompression). */
export function zipFiles(files: { name: string; bytes: Uint8Array }[]): Uint8Array {
  return zipSync(Object.fromEntries(files.map((f) => [f.name, f.bytes])), { level: 0 });
}

/** Trigger a browser download for a Blob. */
/** Tested-print settings read from a converted .3mf — IN THE BROWSER, nothing uploaded. Lets a
 *  "verified link" entry carry the dialed U1 settings (colors/types/temps/layer height) without
 *  re-hosting the model file (important for MakerWorld & other no-redistribution licenses). */
export type ProfileSettings = {
  colors: string[];
  filamentTypes: string[];
  nozzleTemps: number[];
  layerHeight: number | null;
  fullSpectrum: boolean;
};

export async function extractPrintSettings(file: File): Promise<ProfileSettings | null> {
  const entries = safeUnzip(new Uint8Array(await file.arrayBuffer()));
  const cfgEntry = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("project_settings.config"));
  if (!cfgEntry) return null;
  let cfg: Record<string, unknown>;
  try {
    cfg = parseProjectConfig(cfgEntry[1]);
  } catch {
    return null;
  }
  const arr = (k: string): unknown[] => (Array.isArray(cfg[k]) ? (cfg[k] as unknown[]) : []);
  const colors = arr("filament_colour").map((c) => normalizeHex(String(c)));
  const filamentTypes = arr("filament_type").map((t) => String(t));
  // A layout nobody can read gives no temperatures, not some other filament's.
  const nozzleTemps = (filamentVariantPicks(cfg) === "unclear" ? [] : arr("nozzle_temperature")).map((t) => parseInt(String(t), 10)).filter((n) => Number.isFinite(n));
  const lh = cfg.layer_height != null ? parseFloat(String(cfg.layer_height)) : NaN;
  const layerHeight = Number.isFinite(lh) ? lh : null;
  let fullSpectrum = Boolean(cfg.mixed_filament_definitions && String(cfg.mixed_filament_definitions).trim());
  if (!fullSpectrum) {
    const ms = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("model_settings.config"));
    if (ms) fullSpectrum = /mixed_filament/i.test(strFromU8(ms[1]));
  }
  return { colors, filamentTypes, nozzleTemps, layerHeight, fullSpectrum };
}

/** Trigger a browser download for a Blob. */
// Trigger a browser "Save file" for `blob` under `filename`. Attach the anchor to the DOM (some engines
// ignore a detached <a download>) and defer cleanup so the save has committed before we tear it down.
function saveViaAnchor(href: string, filename: string, cleanup?: () => void) {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    cleanup?.();
  }, 1500);
}

// WebKit/Safari — desktop, iOS, and the extension popup/content-script contexts. iOS Chrome/Firefox/Edge
// also contain "Safari" in the UA, so exclude their tokens. The extension-popup origin is a belt-and-
// suspenders extra trigger.
export function isWebKit(): boolean {
  if (typeof location !== "undefined" && location.protocol === "safari-web-extension:") return true;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return /\bsafari\b/i.test(ua) && !/\b(crios|fxios|edgios|chrome|chromium|android|edg|opr|firefox)\b/i.test(ua);
}

/** Returns the file's address, by which the browser lists the download. */
export function download(blob: Blob, filename: string): string {
  // Safari ignores the download-filename attribute for blob: URLs (WebKit bug 167341) and saves the file
  // named after the blob's UUID with NO extension — so the U1 file lands as an unopenable "unknown file".
  // Safari DOES honor the filename for data: URLs, so on WebKit read the blob into a data: URL first.
  // Other engines keep the efficient blob path (no giant base64 string, no memory spike on large files).
  // Safari won't download a data: URL from an extension popup at all (it silently no-ops), but it DOES
  // download a blob: URL. The catch: with the blob's real type ("model/3mf", unregistered) Safari tries to
  // *handle/preview* the content and in that mode drops the download-filename → a nameless "unknown file".
  // Re-wrapping the SAME bytes as application/octet-stream (cheap — no data copy) forces true download mode,
  // where Safari honors the download attribute and saves it as the proper .u1.3mf name.
  const dl = isWebKit() && blob.type !== "application/octet-stream" ? new Blob([blob], { type: "application/octet-stream" }) : blob;
  const url = URL.createObjectURL(dl);
  saveViaAnchor(url, filename, () => URL.revokeObjectURL(url));
  return url;
}
