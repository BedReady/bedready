// Bambu / Orca painted 3MF → a PrusaSlicer project for a multi-tool Prusa (the CORE One INDX first).
//
// Until this existed, a cross-family retarget fell back to a Generic 3MF. PrusaSlicer 2.9.6 does read
// Bambu's `paint_color` and its `p:path` components — verified by slicing on 2026-10-01 — so the
// painting survived. Three things did not:
//
//   1. WHICH TOOLHEAD. Paint states point at filament 1…n of whatever printer is active, so a model
//      painted for a Bambu AMS lands on INDX tools in creator order, not on the spools you loaded.
//      Here every state is remapped through the converter's slot assignment (`map`), the same one the
//      slot editor and "match colors to these slots" produce.
//   2. THE UNPAINTED FACES. Bambu stores a part's own filament in Metadata/model_settings.config,
//      which PrusaSlicer does not read, so a part assigned to filament 3 printed with tool 1. Every
//      face is painted EXPLICITLY here instead (the inverse of paint.ts's applyPrusaVolumePaint), so
//      nothing depends on a "base extruder" either slicer could interpret differently.
//   3. (Not solved here, on purpose) THE PRINTER. NO Metadata/Slic3r_PE.config is written, so the
//      person's own selected printer, filament and print profiles stay in charge. Until 0.6.22 a
//      minimal one named the target's preset and carried the slot colours, on the belief that
//      PrusaSlicer fills the other keys from that preset. It does not: it lays a project's config over
//      FullPrintConfig::defaults() (2.9.6 Plater.cpp load_files), selects the named preset, then writes
//      those defaults over it (Preset.cpp load_external_preset). Every converted file sliced with the
//      bed at 0 °C, 0.3 mm layers, "G28, G1 Z5" as the whole start G-code and no tool-change G-code,
//      under Prusa's own preset name. Prusa's profiles are AGPL and cannot be shipped in here, so
//      NEVER write a partial Slic3r_PE.config: it is every key or no file.
//
// Without a config PrusaSlicer centres the objects on the selected printer's bed. Build items are still
// moved from the source bed's centre to the target's, for readers that do not.
//
// Paint states after remapping are ≤ the target's toolheads (8 at most), so the encoding is the one
// PrusaSlicer's `mmu_segmentation` and Bambu's `paint_color` share: they only diverge above 16 states.

import { strFromU8, strToU8 } from "fflate";
import { encodeSolidPaint, remapPaintCode, normalizeHex } from "./paint";
import { mixRgb } from "./filament-mixer";
import { deltaE, hexToRgb, rgbToHex } from "./color-mix";
import type { Machine } from "./targets";
import { MAX_TEXT_ENTRY, ThreeMFError } from "./convert";

const SLIC3RPE_NS = "http://schemas.slic3r.org/3mf/2017/06";

// ── COLORMIX: PRUSASLICER FULLSPECTRUM VIRTUAL EXTRUDERS ─────────────────────────────────────────
//
// PrusaSlicer 2.9.6 prints a "virtual extruder" as a repeating cycle of physical tools, one per
// layer, in proportion to its component ratios. Read from its source (libslic3r/Feature/
// FullSpectrum/VirtualExtruder.cpp, Format/3mf.cpp at version_2.9.6) and confirmed by slicing on
// 2026-10-02: a face painted with virtual id 9 = {T1 0.5, T2 0.5} alternated T0/T1 through its
// layers, and the same file without the JSON fell back to T0.
//
//   · The definitions live in Metadata/Prusa_Slicer_full_spectrum.json, version 1:
//     { physical_extruders: [{id, color}], virtual_extruders: [{id, kind: "fullspectrum",
//       components: [{extruder, ratio}]}] }. `color` is optional and left out, so PrusaSlicer predicts
//     the blend with its own calibrated mixer rather than displaying ours.
//   · Virtual ids sit above the physical tools (9+ on the 8T). physical_extruders lists every tool,
//     so PrusaSlicer's import-time remap never runs (it shifts paint states only, not base extruders).
//   · 2 or 3 components (MAX_BLEND_COMPONENTS = 3). Ratios are the ones PrusaSlicer's own dialog
//     offers, 1:1, 1:3, 3:1 and 1:1:1, because any ratio becomes a layer cycle and an odd one makes a
//     long cycle of tool changes.
//   · Paint states stay ≤ 16, the encoding paint_color and mmu_segmentation share without the
//     MmPaintingVersion 2 extension, so the 8T gets at most 8 blends and the 4T 12, capped at 8.
export const FULL_SPECTRUM_FILE = "Metadata/Prusa_Slicer_full_spectrum.json";
const MAX_PAINT_STATE = 16;
const MAX_BLENDS = 8;
/** A spool this close needs no blend: a toolchange on every layer is not worth a near-invisible shift. */
const KEEP_SPOOL_DE = 6;
/** A blend has to beat the nearest spool by this much (CIEDE2000) to be worth its tool changes. */
const BLEND_MARGIN_DE = 2;

export type PrusaBlend = {
  /** 1-based physical tools and their shares; shares sum to 1. */
  components: { tool: number; ratio: number }[];
  /** Our predicted colour (Snapmaker's pigment model), for the preview only. */
  hex: string;
};

export type ColorMixPlan = {
  /** Per palette colour: 0-based target. < tools = a physical slot; tools + k = blend k. */
  map: number[];
  blends: PrusaBlend[];
  /** Per palette colour: what it is predicted to print as. */
  predicted: string[];
};

type Rgb3 = [number, number, number];
const rgb3 = (hex: string): Rgb3 => {
  const c = hexToRgb(hex) ?? { r: 255, g: 255, b: 255 };
  return [c.r, c.g, c.b];
};
const hex3 = ([r, g, b]: Rgb3) => rgbToHex(r, g, b).toUpperCase();

/** Every blend PrusaSlicer's dialog can express from these slots: pairs at 1:1, 1:3, 3:1, triples 1:1:1. */
function candidateBlends(slots: string[], loaded: (i: number) => boolean = () => true): PrusaBlend[] {
  const c = slots.map(rgb3);
  const out: PrusaBlend[] = [];
  const ok = (...ix: number[]) => ix.every(loaded);
  for (let i = 0; i < c.length; i++)
    for (let j = i + 1; j < c.length; j++)
      if (ok(i, j)) for (const t of [0.5, 0.25, 0.75])
        out.push({ components: [{ tool: i + 1, ratio: 1 - t }, { tool: j + 1, ratio: t }], hex: hex3(mixRgb(c[i], c[j], t)) });
  for (let i = 0; i < c.length; i++)
    for (let j = i + 1; j < c.length; j++)
      for (let k = j + 1; k < c.length; k++)
        if (ok(i, j, k)) out.push({
          components: [{ tool: i + 1, ratio: 1 / 3 }, { tool: j + 1, ratio: 1 / 3 }, { tool: k + 1, ratio: 1 / 3 }],
          hex: hex3(mixRgb(mixRgb(c[i], c[j], 0.5), c[k], 1 / 3)),
        });
  return out;
}

const blendKey = (b: PrusaBlend) => b.components.map((x) => `${x.tool}:${x.ratio.toFixed(4)}`).join("|");

/**
 * For each palette colour: the nearest loaded spool, or a blend of them when no spool is close and a
 * blend is clearly closer. Identical blends are shared. If more blends are wanted than ids exist, the
 * ones that improve their colour least go back to their spool.
 *
 * `usable` marks the slots that really hold a spool. The converter pads a 5-colour model to an 8-tool
 * INDX with white placeholders; without the mask those were matched and blended as if white were
 * loaded. Omitted (or nothing marked), every slot counts.
 */
export function planColorMix(palette: string[], slots: string[], tools: number, usable?: boolean[]): ColorMixPlan {
  const n = Math.min(Math.max(1, tools), slots.length || tools);
  const loaded = slots.slice(0, n).map(normalizeHex);
  const anyUsable = !!usable && loaded.some((_, i) => usable[i]);
  const isLoaded = (i: number) => !anyUsable || !!usable![i];
  const cands = candidateBlends(loaded, isLoaded);
  type Pick = { spool: number; spoolDE: number; blend: PrusaBlend | null; blendDE: number };
  const picks: Pick[] = palette.map((hex) => {
    let spool = 0;
    let spoolDE = Infinity;
    loaded.forEach((s, i) => {
      if (!isLoaded(i)) return;
      const d = deltaE(hex, s);
      if (d < spoolDE) {
        spoolDE = d;
        spool = i;
      }
    });
    if (spoolDE < KEEP_SPOOL_DE) return { spool, spoolDE, blend: null, blendDE: Infinity };
    let blend: PrusaBlend | null = null;
    let blendDE = Infinity;
    for (const b of cands) {
      const d = deltaE(hex, b.hex);
      if (d < blendDE) {
        blendDE = d;
        blend = b;
      }
    }
    return blendDE < spoolDE - BLEND_MARGIN_DE ? { spool, spoolDE, blend, blendDE } : { spool, spoolDE, blend: null, blendDE };
  });
  // Distinct blends, best improvement first, capped by the ids the paint encoding can address.
  const room = Math.max(0, Math.min(MAX_BLENDS, MAX_PAINT_STATE - n));
  const gain = new Map<string, number>();
  for (const p of picks) if (p.blend) gain.set(blendKey(p.blend), Math.max(gain.get(blendKey(p.blend)) ?? 0, p.spoolDE - p.blendDE));
  const kept = [...gain.entries()].sort((a, b) => b[1] - a[1]).slice(0, room).map(([k]) => k);
  const blends: PrusaBlend[] = [];
  const idOf = new Map<string, number>();
  for (const p of picks) {
    if (!p.blend) continue;
    const k = blendKey(p.blend);
    if (!kept.includes(k) || idOf.has(k)) continue;
    idOf.set(k, blends.length);
    blends.push(p.blend);
  }
  return {
    map: picks.map((p) => (p.blend && idOf.has(blendKey(p.blend)) ? n + idOf.get(blendKey(p.blend))! : p.spool)),
    blends,
    predicted: picks.map((p, i) => (p.blend && idOf.has(blendKey(p.blend)) ? p.blend.hex : loaded[p.spool] ?? palette[i])),
  };
}

/** The FullSpectrum JSON, in the shape PrusaSlicer 2.9.6 writes it (minus the optional colour). */
export function fullSpectrumJson(machine: Machine, colours: string[], blends: PrusaBlend[]): string {
  const n = Math.max(1, machine.toolheads);
  return JSON.stringify(
    {
      version: 1,
      physical_extruders: Array.from({ length: n }, (_, i) => ({ id: i + 1, color: normalizeHex(colours[i] ?? "#FFFFFF") })),
      virtual_extruders: blends.map((b, k) => ({
        id: n + 1 + k,
        kind: "fullspectrum",
        components: b.components.map((c) => ({ extruder: c.tool, ratio: +c.ratio.toFixed(6) })),
      })),
    },
    null,
    4,
  );
}

export type PrusaProjectInput = {
  /**
   * Source filament index (0-based) → target (0-based); null = identity. A target at or past the
   * machine's tool count is a blend: tools + k means `blends[k]`, written as virtual extruder
   * tools + 1 + k.
   */
  map: number[] | null;
  /** ColorMix blends the map may point at. Empty or absent: no FullSpectrum file is written. */
  blends?: PrusaBlend[];
  /** One colour per target slot. */
  colours: string[];
};

type Extruders = { object: Map<string, number>; part: Map<string, number> };

/** Bambu/Orca model_settings.config: object id → its extruder, and object id/part id → the part's. */
function readExtruders(entries: Record<string, Uint8Array>): Extruders {
  const object = new Map<string, number>();
  const part = new Map<string, number>();
  const entry = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("model_settings.config"));
  if (!entry) return { object, part };
  const xml = strFromU8(entry[1]);
  for (const om of xml.matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) {
    const [, oid, body] = om;
    const own = body.replace(/<part\b[\s\S]*?<\/part>/g, "").match(/key="extruder" value="(\d+)"/);
    if (own) object.set(oid, parseInt(own[1], 10));
    for (const pm of body.matchAll(/<part id="(\d+)"[^>]*>([\s\S]*?)<\/part>/g)) {
      const e = pm[2].match(/key="extruder" value="(\d+)"/);
      if (e) part.set(`${oid}/${pm[1]}`, parseInt(e[1], 10));
    }
  }
  return { object, part };
}

const MODEL_ROOT = "3d/3dmodel.model";
const noSlash = (p: string) => p.replace(/^\//, "");
/** The object a `<component …>` names, as "path#id". Without a p:path it is in the same file. */
const componentKey = (attrs: string, file: string) =>
  `${noSlash(/p:path="([^"]+)"/.exec(attrs)?.[1] ?? file)}#${/\bobjectid="(\d+)"/.exec(attrs)?.[1] ?? ""}`;

/** How long a model's text gets once every face carries its paint. */
function paintedLength(xml: string): number {
  let n = xml.length;
  for (let i = xml.indexOf("<triangle "); i >= 0; i = xml.indexOf("<triangle ", i + 10)) n += 32; // ` slic3rpe:mmu_segmentation="0C"`
  return n;
}

/**
 * Which source filament the unpainted faces of each mesh print with, by "path#id".
 * A mesh is a part of the placed object that leads to it, through any number of components, in a file of
 * its own (Bambu Studio's way) or in the main one (Snapmaker Orca's, and older files): its filament is the part's,
 * else that object's, else 1 (as Bambu Studio has it). Meshes in the
 * main file used to be taken for objects of their own, and all printed with 1.
 *
 * 0 for the objects in `ranged`: they stay unpainted, so that the filament of their height range counts.
 *
 * Paint sits on the mesh, so one mesh in objects of different filaments needs a copy for each. Those are made here,
 * in `texts`, and `parts` learns their numbers.
 */
function ownFilaments(texts: Record<string, string>, ex: Extruders, parts: Map<string, PartInfo>, ranged: Set<string>): (path: string, id: string) => number {
  const file = Object.keys(texts).find((p) => noSlash(p).toLowerCase() === MODEL_ROOT);
  const found = new Map<string, number>();
  if (!file) return () => 1;
  const main = noSlash(file), blocks = new Map<string, { text: string; mesh: boolean; to: string[] }>();
  let next = 1, visits = 0, added = 0;
  for (const [path, xml] of Object.entries(texts))
    for (const [text, id, , body] of xml.matchAll(OBJECT_RE)) {
      next = Math.max(next, parseInt(id, 10) + 1);
      blocks.set(`${noSlash(path)}#${id}`, { text, mesh: body.includes("<mesh"), to: [...body.matchAll(/<component\b([^>]*)\/>/g)].map((m) => componentKey(m[1], noSlash(path))) });
    }
  const idOf = (key: string) => key.slice(key.lastIndexOf("#") + 1);
  /** Every mesh below `key`, with the filament it prints with as part of object `root`. */
  const meshes = (key: string, root: string, own: number, out: [string, number][], depth = 0): [string, number][] => {
    const b = blocks.get(key);
    if (!b || depth > 64 || ++visits > 5_000_000) return out;
    const f = ranged.has(root) ? 0 : (depth && ex.part.get(`${root}/${idOf(key)}`)) || own;
    if (b.mesh) out.push([key, f]);
    for (const k of b.to) meshes(k, root, f, out, depth + 1);
    return out;
  };
  const copies = new Map<string, { text: string; filaments: string; id: string }[]>(); // original → its copies
  /**
   * The object to use for `key` as a part of `root`: itself while everything below prints alike for all who use it,
   * else a copy, one for each set of filaments.
   */
  const use = (key: string, root: string, own: number, depth: number): string => {
    const old = idOf(key), b = blocks.get(key), below = meshes(key, root, own, [], 1), mine = new Map<string, number>();
    if (!b || depth > 64 || below.every(([k, f]) => (found.get(k) ?? mine.get(k) ?? f) === f && mine.set(k, f))) {
      for (const [k, f] of mine) found.set(k, f);
      return old;
    }
    const list = copies.get(key) ?? [], filaments = below.map(([, f]) => f).join(), part = parts.get(`${root}/${old}`);
    let copy = list.find((c) => c.filaments === filaments);
    if (!copy) {
      const id = String(next++), path = key.slice(0, key.lastIndexOf("#")), f = ex.part.get(`${root}/${old}`) || own;
      if (b.mesh) found.set(`${path}#${id}`, below[0][1]);
      const text = b.text.replace(/<object id="\d+"/, `<object id="${id}"`).replace(/\sp:UUID="[^"]*"/g, "");
      // Too much text for one file, painted, can't be written: say so before it fails.
      if (!added) added = Object.values(texts).reduce((n, x) => n + paintedLength(x), 0);
      const size = (added += paintedLength(text));
      if (size > MAX_TEXT_ENTRY) throw new ThreeMFError("expands_too_large", Math.round(size / 1048576), Math.round(MAX_TEXT_ENTRY / 1048576));
      copies.set(key, [...list, (copy = { text: point(text, path, root, f, depth + 1), filaments, id })]);
    }
    if (part) parts.set(`${root}/${copy.id}`, part);
    return copy.id;
  };
  const point = (block: string, path: string, root: string, own: number, depth: number) =>
    block.replace(/<component\b([^>]*)\/>/g, (tag, attrs: string) => {
      const to = use(componentKey(attrs, path), root, own, depth);
      return tag.replace(/\bobjectid="\d+"/, `objectid="${to}"`);
    });

  const placed = [...new Set([...texts[file].matchAll(/<item\b[^>]*\bobjectid="(\d+)"/g)].map((m) => m[1]))];
  const pointed = new Map<string, string>(); // placed object → its block, components pointing at the right copies
  // An object that is a mesh itself can't be pointed at a copy: it comes first and keeps the mesh.
  const isMesh = (id: string) => !!blocks.get(`${main}#${id}`)?.mesh;
  for (const root of [...placed.filter(isMesh), ...placed.filter((id) => !isMesh(id))]) {
    const key = `${main}#${root}`, own = ex.object.get(root) || 1, b = blocks.get(key);
    if (b?.mesh) found.set(key, ranged.has(root) ? 0 : own);
    else if (b) pointed.set(key, point(b.text, main, root, own, 1));
  }
  // Listed but not placed: never printed, and painted as before.
  for (const root of ex.object.keys()) for (const [k, f] of meshes(`${main}#${root}`, root, ex.object.get(root) || 1, [])) if (!found.has(k)) found.set(k, f);
  // Each copy right behind its original: a 3MF object is defined before it is used.
  if (copies.size)
    for (const path of Object.keys(texts))
      texts[path] = texts[path].replace(OBJECT_RE, (block, id: string) => {
        const key = `${noSlash(path)}#${id}`;
        return (pointed.get(key) ?? block) + (copies.get(key) ?? []).map((c) => c.text).join("");
      });
  return (path, id) => found.get(`${noSlash(path)}#${id}`) ?? ex.object.get(id) ?? 1;
}

// ── MODIFIERS, NEGATIVE PARTS, SUPPORT BLOCKERS AND ENFORCERS ────────────────────────────────────
//
// Bambu/Orca keep a part's KIND in model_settings.config (`<part subtype="negative_part">`), which
// PrusaSlicer does not read, and the project used to drop that file. PrusaSlicer 2.9 also turns every
// `<component>` of a non-PrusaSlicer 3MF into its own object (Format/3mf.cpp _create_object_instance at
// version_2.9.2), so a hole cutter arrived as a solid object printed beside the model, painted like it.
//
// PrusaSlicer's own form for a multi-part object is ONE mesh object holding every part's triangles, with
// Metadata/Slic3r_PE_model.config naming each part's triangle range and its `volume_type`
// (_generate_volumes in the same file; ModelVolume::type_from_string). So an object that has any
// non-model part is flattened into that form: each component's vertices go through its transform,
// parts keep their names and kinds, and only MODEL parts are painted. An object of two or more model
// parts is flattened too (see flattenNonModelParts); a one-part object is left exactly as before.
const PRUSA_VOLUME_TYPE: Record<string, string> = {
  normal_part: "ModelPart",
  modifier_part: "ParameterModifier",
  negative_part: "NegativeVolume",
  support_blocker: "SupportBlocker",
  support_enforcer: "SupportEnforcer",
};

/** What the PrusaSlicer project could not carry over, for the user to be told. */
export type PrusaUntranslated = "per_height_colors" | "height_ranges" | "part_settings" | "part_kinds" | "prusa_part_settings";

type PartInfo = { subtype: string; name: string; extruder?: number; settings: boolean; text?: Record<string, string> };

/** model_settings.config parts by "objectId/partId": kind, name, extruder, and whether it sets anything else. */
function readParts(entries: Record<string, Uint8Array>): Map<string, PartInfo> {
  const parts = new Map<string, PartInfo>();
  const entry = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("model_settings.config"));
  if (!entry) return parts;
  const IDENTITY = /^(name|extruder|matrix|source_.*)$/;
  for (const om of strFromU8(entry[1]).matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) {
    for (const pm of om[2].matchAll(/<part id="(\d+)"([^>]*)>([\s\S]*?)<\/part>/g)) {
      const subtype = /subtype="([^"]+)"/.exec(pm[2])?.[1] ?? "normal_part";
      const meta = [...pm[3].matchAll(/<metadata key="([^"]+)" value="([^"]*)"/g)];
      const ext = meta.find((m) => m[1] === "extruder")?.[2];
      // Bambu keeps a text part's parameters as <text_info …/> on the part (see convert.ts addOrcaEditableText).
      const ti = /<text_info\b([^>]*?)\/?>/.exec(pm[3])?.[1];
      const text = ti ? Object.fromEntries([...ti.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]])) : undefined;
      parts.set(`${om[1]}/${pm[1]}`, {
        subtype,
        name: meta.find((m) => m[1] === "name")?.[2] ?? "",
        extruder: ext ? parseInt(ext, 10) : undefined,
        settings: meta.some((m) => !IDENTITY.test(m[1])),
        text: text && text.text != null ? text : undefined,
      });
    }
  }
  return parts;
}

const OBJECT_RE = /<object id="(\d+)"([^>]*)>([\s\S]*?)<\/object>/g;
const xmlAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Determinant of a 3MF transform's linear part (rows t[0..2], t[3..5], t[6..8]). Negative = a mirror. */
function det3(t: number[]): number {
  return t[0] * (t[4] * t[8] - t[5] * t[7]) - t[1] * (t[3] * t[8] - t[5] * t[6]) + t[2] * (t[3] * t[7] - t[4] * t[6]);
}

/** Apply a 3MF row-major 3×4 transform ("m00 m01 m02 m10 … m32") to a point. */
function transformPoint(t: number[] | null, x: number, y: number, z: number): [number, number, number] {
  if (!t) return [x, y, z];
  return [x * t[0] + y * t[3] + z * t[6] + t[9], x * t[1] + y * t[4] + z * t[7] + t[10], x * t[2] + y * t[5] + z * t[8] + t[11]];
}

// ---------- editable text (Bambu text_info → PrusaSlicer's slic3rpe:text) ----------
// PrusaSlicer keeps a text volume editable when its Slic3r_PE_model.config <volume> carries the volume's
// matrix and the pair <slic3rpe:shape …/> <slic3rpe:text …/> (Format/3mf.cpp, version_2.9.0:
// TextConfigurationSerialization::to_xml, to_xml(EmbossShape)). The vertices are baked, so on load it
// takes the volume's mesh back through the inverse of `matrix`. The shape's `transform` is the "fix of
// baked transformation", create_fix(): matrix⁻¹ · translate(centre of the mesh's bounding box after the
// matrix). Bambu's text_info maps the way convert.ts orcaTextPair maps it for Orca targets.

/** A 3MF 3×4 transform ("m00 m01 m02 m10 … m32", p' = p·M) as PrusaSlicer's row-major 4×4 matrix string. */
export function prusaMatrix(t: number[] | null): string {
  const m = t ?? [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  // Column-vector form A: A(r, c) = m[3c + r] for c < 3, A(r, 3) = m[9 + r].
  const rows = [0, 1, 2].map((r) => [m[r], m[3 + r], m[6 + r], m[9 + r]]);
  return [...rows.flat(), 0, 0, 0, 1].map((v) => String(+v.toFixed(9))).join(" ");
}

/** create_fix(): (M⁻¹ · translate(centre)) in the 3MF 12-number form PrusaSlicer reads back. */
export function prusaTextFix(t: number[] | null, centre: [number, number, number]): string {
  const m = t ?? [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  // Column-vector A = [R | t], R(r, c) = m[3c + r].
  const R = [0, 1, 2].map((r) => [m[r], m[3 + r], m[6 + r]]);
  const tv = [m[9], m[10], m[11]];
  const det = R[0][0] * (R[1][1] * R[2][2] - R[1][2] * R[2][1]) - R[0][1] * (R[1][0] * R[2][2] - R[1][2] * R[2][0]) + R[0][2] * (R[1][0] * R[2][1] - R[1][1] * R[2][0]);
  const inv = [
    [(R[1][1] * R[2][2] - R[1][2] * R[2][1]) / det, (R[0][2] * R[2][1] - R[0][1] * R[2][2]) / det, (R[0][1] * R[1][2] - R[0][2] * R[1][1]) / det],
    [(R[1][2] * R[2][0] - R[1][0] * R[2][2]) / det, (R[0][0] * R[2][2] - R[0][2] * R[2][0]) / det, (R[0][2] * R[1][0] - R[0][0] * R[1][2]) / det],
    [(R[1][0] * R[2][1] - R[1][1] * R[2][0]) / det, (R[0][1] * R[2][0] - R[0][0] * R[2][1]) / det, (R[0][0] * R[1][1] - R[0][1] * R[1][0]) / det],
  ];
  // M⁻¹ · T(c): rotation inv, translation inv · (c − t).
  const d = [centre[0] - tv[0], centre[1] - tv[1], centre[2] - tv[2]];
  const ft = [0, 1, 2].map((r) => inv[r][0] * d[0] + inv[r][1] * d[1] + inv[r][2] * d[2]);
  // add_transformation(): for each column c, rows 0..2.
  const out: number[] = [];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) out.push(inv[r][c]);
  out.push(...ft);
  return out.map((v) => String(+v.toFixed(9))).join(" ");
}

/** PrusaSlicer's text pair for one Bambu text part (attributes are already XML-escaped in the source). */
function prusaTextPair(info: Record<string, string>, fix: string): string[] {
  const surface = parseInt(info.surface_type ?? info.is_surface_text ?? "0", 10) || 0;
  const font = info.font_name ?? "";
  const boldness = parseFloat(info.boldness ?? "0"), skew = parseFloat(info.skew ?? "0");
  const shape = [
    `<slic3rpe:shape scale="1"`, `depth="${info.thickness ?? "1"}"`, surface ? `use_surface="1"` : "", `transform="${fix}"`, "/>",
  ].filter(Boolean).join(" ");
  const text = [
    `<slic3rpe:text text="${info.text ?? ""}"`, `style_name="${info.style_name ?? ""}"`,
    `font_descriptor="${font}" font_descriptor_type="undefined"`, `line_height="${info.font_size ?? "10"}"`,
    Math.abs(boldness) > 1e-6 ? `boldness="${info.boldness}"` : "", Math.abs(skew) > 1e-6 ? `skew="${info.skew}"` : "",
    surface === 3 ? `per_glyph="1"` : "", `horizontal="center" vertical="middle"`,
    font ? `family="${font}"` : "", info.italic === "1" ? `style="italic"` : "", info.bold === "1" ? `weight="bold"` : "", "/>",
  ].filter(Boolean).join(" ");
  return [shape, text];
}

/** Centre of a Bambu/Orca `printable_area` polygon, or null. */
function areaCentre(area: unknown): [number, number] | null {
  if (!Array.isArray(area) || !area.length) return null;
  const pts = area.map((p) => String(p).split("x").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/** Settings in model_settings.config beyond a part's kind, name and filament (layer height, infill …). */
function hasObjectSettings(entries: Record<string, Uint8Array>): boolean {
  const entry = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("model_settings.config"));
  if (!entry) return false;
  for (const om of strFromU8(entry[1]).matchAll(/<object id="\d+"[^>]*>([\s\S]*?)<\/object>/g)) {
    const own = om[1].replace(/<part\b[\s\S]*?<\/part>/g, "");
    for (const m of own.matchAll(/<metadata key="([^"]+)"/g)) if (!/^(name|extruder|matrix|source_.*)$/.test(m[1])) return true;
  }
  return false;
}

/**
 * The project's entries. Geometry files are rewritten (explicit, remapped, Prusa-named paint), Bambu
 * metadata is dropped, and no Slic3r_PE.config is written (see the top). Everything else passes through.
 * `untranslated` lists what the source carried that the project could not, so the user can be told.
 * A project whose painted text is longer than a string can be is refused as too large.
 */
export function toPrusaProject(
  entries: Record<string, Uint8Array>,
  machine: Machine,
  input: PrusaProjectInput,
): { out: Record<string, Uint8Array>; removed: string[]; painted: boolean; untranslated: PrusaUntranslated[]; perHeight: { z: number; toSlot: number; colour: string }[] } {
  const size = { painted: 0 };
  try {
    return buildPrusaProject(entries, machine, input, size);
  } catch (e) {
    if (e instanceof RangeError && size.painted > MAX_TEXT_ENTRY) throw new ThreeMFError("expands_too_large", Math.round(size.painted / 1048576), Math.round(MAX_TEXT_ENTRY / 1048576));
    throw e;
  }
}

function buildPrusaProject(
  entries: Record<string, Uint8Array>,
  machine: Machine,
  input: PrusaProjectInput,
  size: { painted: number },
): ReturnType<typeof toPrusaProject> {
  const slots = Math.max(1, machine.toolheads);
  const blends = (input.blends ?? []).slice(0, Math.max(0, MAX_PAINT_STATE - slots));
  const toSlot = (filament: number): number => {
    // 1-based source filament → 1-based target tool or virtual extruder, clamped onto what exists.
    const s = input.map ? (input.map[filament - 1] ?? 0) + 1 : filament;
    return Math.min(Math.max(1, s), slots + blends.length);
  };
  const parts = readParts(entries);

  // What is dropped with Metadata/: say so instead of losing it silently. Per-height colour changes
  // (custom_gcode_per_layer.xml) and height-range settings (layer_config_ranges.xml) are kept in
  // Bambu's dialect, with Orca option names and object numbering PrusaSlicer reads differently, so
  // they are not translated; neither are per-object or per-part settings.
  const untranslated = new Set<PrusaUntranslated>();
  for (const [path, data] of Object.entries(entries)) {
    const base = path.toLowerCase().split("/").pop() ?? "";
    if (base === "custom_gcode_per_layer.xml" && /<layer\b/.test(strFromU8(data))) untranslated.add("per_height_colors");
    if (base === "layer_config_ranges.xml" && /<range\b/.test(strFromU8(data))) untranslated.add("height_ranges");
  }
  if ([...parts.values()].some((p) => p.settings) || hasObjectSettings(entries)) untranslated.add("part_settings");

  // One triangle, painted for PrusaSlicer: every state remapped, and an unpainted face given its part's
  // filament explicitly. Linear on purpose: `([^>]*?)\s*\/>` let both halves match whitespace, so a run
  // of spaces with no "/>" backtracked quadratically — a 903-byte file held the main thread 15 s
  // (2026-10-02 review).
  const PAINT_ATTR = /\s(?:paint_color|slic3rpe:mmu_segmentation)="[0-9A-Fa-f]*"/g;
  const paintTriangle = (rawAttrs: string, base: number): string => {
    const attrs = rawAttrs.trimEnd();
    const stateMap = (s: number) => (s === 0 ? base : toSlot(s));
    const m = /\s(?:paint_color|slic3rpe:mmu_segmentation)="([0-9A-Fa-f]+)"/.exec(attrs);
    // base 0: leave an unpainted face unpainted (an object whose filament comes from its height ranges).
    if (!m && base <= 0) return `<triangle${attrs}/>`;
    const code = m ? remapPaintCode(m[1], stateMap) : encodeSolidPaint(base);
    return `<triangle${attrs.replace(PAINT_ATTR, "")} slic3rpe:mmu_segmentation="${code}"/>`;
  };

  const texts: Record<string, string> = {};
  for (const [path, data] of Object.entries(entries)) if (path.toLowerCase().endsWith(".model")) texts[path] = strFromU8(data);
  size.painted = Object.values(texts).reduce((n, x) => n + paintedLength(x), 0);
  const baseOf = ownFilaments(texts, readExtruders(entries), parts, objectsWithFilamentRanges(texts, entries));
  // Height ranges in PrusaSlicer's own file (prusaHeightRanges): the same format, its own name. The
  // meshes of an object whose range names a filament keep their unpainted faces unpainted: a face painted with its
  // part's filament (as every other face is, below) overrides the range's extruder, and the relief
  // printed in one colour.
  const heightRanges = prusaHeightRanges(entries, toSlot);
  const flat = flattenNonModelParts(texts, parts, baseOf, (f) => (f <= 0 ? 0 : toSlot(f)), paintTriangle, size);
  if (heightRanges && !heightRanges.dropped) untranslated.delete("height_ranges");
  const perHeight = prusaPerHeight(entries, toSlot, slots === 1, input.colours ?? []);
  if (perHeight) untranslated.delete("per_height_colors");
  // PrusaSlicer reads Slic3r_PE_model.config (volume ranges, types, matrices, editable text) only as a
  // PrusaSlicer project, which the root model says with slic3rpe:Version3mf. Without it the flattened
  // object loaded as "outside of the print volume" and nothing sliced (2026-12-01, PrusaSlicer 2.9.7).
  if (flat.config) {
    const root = Object.keys(texts).find((p) => p.toLowerCase() === "3d/3dmodel.model");
    if (root && !texts[root].includes('name="slic3rpe:Version3mf"')) {
      texts[root] = texts[root].replace(/(<model\b[^>]*>)/, '$1<metadata name="slic3rpe:Version3mf">1</metadata>');
      if (!/xmlns:slic3rpe=/.test(texts[root])) texts[root] = texts[root].replace(/<model\b/, '<model xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"');
    }
  }

  // Source bed centre, from project_settings.config, so items land on the target bed's centre.
  let shift: [number, number] = [0, 0];
  const ps = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("project_settings.config"));
  if (ps) {
    try {
      const c = areaCentre((JSON.parse(strFromU8(ps[1])) as Record<string, unknown>).printable_area);
      if (c) shift = [machine.bed.x / 2 - c[0], machine.bed.y / 2 - c[1]];
    } catch {
      /* malformed config: leave positions alone */
    }
  }

  const out: Record<string, Uint8Array> = {};
  const removed: string[] = [];
  let painted = flat.painted;
  for (const [path, data] of Object.entries(entries)) {
    const lower = path.toLowerCase();
    if (lower.startsWith("metadata/") && (lower.endsWith(".config") || lower.endsWith(".json") || lower.endsWith(".xml") || lower.endsWith(".gcode") || lower.endsWith(".md5") || lower.endsWith("model_settings.config.rels"))) {
      removed.push(path); // Bambu/Orca settings, slice info, plate JSON: meaningless to PrusaSlicer
      continue;
    }
    if (!lower.endsWith(".model")) {
      out[path] = data;
      continue;
    }
    let xml = texts[path];
    const filePath = path.replace(/^\//, "");
    const isRoot = lower === "3d/3dmodel.model";
    xml = xml.replace(OBJECT_RE, (block, oid: string) => {
      if (!block.includes("<triangle")) return block; // a component wrapper: nothing to paint
      if (isRoot && flat.ids.has(oid)) return block; // flattened above, already painted part by part
      const b0 = baseOf(filePath, oid);
      const base = b0 <= 0 ? 0 : toSlot(b0);
      return block.replace(/<triangle\b([^>]*)\/>/g, (_t, rawAttrs: string) => {
        painted = true;
        return paintTriangle(rawAttrs, base);
      });
    });
    if (painted && !/xmlns:slic3rpe=/.test(xml)) {
      xml = xml.replace(/<model\b/, `<model xmlns:slic3rpe="${SLIC3RPE_NS}"`);
    }
    if (isRoot && (shift[0] || shift[1])) {
      xml = xml.replace(/<item\b([^>]*?)\btransform="([^"]+)"/g, (_m, pre: string, tr: string) => {
        const v = tr.trim().split(/\s+/).map(Number);
        if (v.length !== 12 || !v.every(Number.isFinite)) return `<item${pre}transform="${tr}"`;
        v[9] += shift[0];
        v[10] += shift[1];
        return `<item${pre}transform="${v.map((n) => +n.toFixed(6)).join(" ")}"`;
      });
    }
    out[path] = strToU8(xml);
  }
  if (flat.config) out[PRUSA_MODEL_CONFIG] = strToU8(flat.config);
  if (heightRanges) out[PRUSA_LAYER_RANGES] = strToU8(heightRanges.xml);
  if (perHeight) out[PRUSA_PER_HEIGHT] = strToU8(perHeight.xml);
  if (blends.length) out[FULL_SPECTRUM_FILE] = strToU8(fullSpectrumJson(machine, input.colours, blends));
  return { out, removed, painted, untranslated: [...untranslated], perHeight: perHeight?.changes ?? [] };
}

export const PRUSA_MODEL_CONFIG = "Metadata/Slic3r_PE_model.config";

/**
 * Bambu/Orca height ranges (Metadata/layer_config_ranges.xml) as PrusaSlicer's own file,
 * Metadata/Prusa_Slicer_layer_config_ranges.xml. Same format and numbering (objects by 1-based position
 * in the model, PrusaSlicer 2.9 Format/3mf.cpp _add_layer_config_ranges_file_to_archive); only the name
 * differs, and `extruder` goes through the same slot map as the paint. A HueForge relief changes
 * filament by height this way; without it the relief printed in one colour on every Prusa printer
 * (image tools → Prusa XL, 2026-12-03). Null when the file has no ranges.
 *
 * Only the options both slicers name and mean alike come across: the filament and the layer height.
 * The rest are Orca settings PrusaSlicer would skip, or worse read by a shared name (Orca's
 * `seam_position` "back" is no PrusaSlicer value); `dropped` says some were left out.
 */
export const PRUSA_LAYER_RANGES = "Metadata/Prusa_Slicer_layer_config_ranges.xml";
export const PRUSA_PER_HEIGHT = "Metadata/Prusa_Slicer_custom_gcode_per_print_z.xml";

/**
 * Bambu/Orca per-height G-code (Metadata/custom_gcode_per_layer.xml) as PrusaSlicer's own file
 * (PrusaSlicer 2.9 Format/3mf.cpp _add_custom_gcode_per_print_z_file_to_archive: <code print_z type
 * extruder color extra gcode/> + <mode>; types ColorChange 0, PausePrint 1, ToolChange 2, Custom 4).
 * It was dropped and only reported ("per_height_colors"). On a ONE-tool printer (an MK4S without MMU)
 * each filament change becomes a colour change, which PrusaSlicer writes as the printer's own
 * color_change_gcode (M600 on Prusa firmware), and a change to the loaded colour is dropped; on a
 * multi-tool printer it stays a tool change, through the same slot map as the paint. Pauses and custom
 * G-code carry over. Null when the file has no per-height entries.
 */
export function prusaPerHeight(
  entries: Record<string, Uint8Array>,
  toSlot: (filament: number) => number,
  single: boolean,
  colours: string[],
): { xml: string; changes: { z: number; toSlot: number; colour: string }[] } | null {
  const file = Object.keys(entries).find((p) => (p.split("/").pop() ?? "").toLowerCase() === "custom_gcode_per_layer.xml");
  if (!file) return null;
  const codes: string[] = [];
  const changes: { z: number; toSlot: number; colour: string }[] = [];
  let loaded = 1;
  const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  for (const m of strFromU8(entries[file]).matchAll(/<layer\b([^>]*?)\/?>/g)) {
    const a: Record<string, string> = {};
    for (const kv of m[1].matchAll(/(\w+)\s*=\s*"([^"]*)"/g)) a[kv[1]] = kv[2];
    const z = parseFloat(a.top_z);
    if (!Number.isFinite(z)) continue;
    const type = parseInt(a.type ?? "", 10);
    const ext = parseInt(a.extruder ?? "1", 10) || 1;
    if (type === 2) {
      const colour = a.color || colours[ext - 1] || "";
      if (single) {
        if (ext === loaded) continue;
        loaded = ext;
        changes.push({ z, toSlot: 1, colour });
        codes.push(`<code print_z="${z}" type="0" extruder="1" color="${attr(colour)}" extra="" gcode="M600"/>`);
      } else {
        const t = toSlot(ext);
        changes.push({ z, toSlot: t, colour });
        codes.push(`<code print_z="${z}" type="2" extruder="${t}" color="${attr(colour)}" extra="" gcode="tool_change"/>`);
      }
    } else if (type === 0 || type === 1 || type === 4) {
      codes.push(`<code print_z="${z}" type="${type}" extruder="${single ? 1 : toSlot(ext)}" color="${attr(a.color ?? "")}" extra="${attr(a.extra ?? "")}" gcode="${attr(a.gcode ?? "")}"/>`);
    }
  }
  if (!codes.length) return null;
  const mode = single ? "SingleExtruder" : "MultiAsSingle";
  return { xml: `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_print_z bed_idx="0">\n${codes.join("\n")}\n<mode value="${mode}"/>\n</custom_gcodes_per_print_z>\n`, changes };
}

/**
 * Placed objects with a height range that names a filament (by position, as the file numbers them). Only their faces
 * stay unpainted. Bambu Studio writes 0 for a range that leaves the filament alone (Print.cpp: "value is default 0"),
 * and such a range used to turn every part of the object to filament 1.
 */
function objectsWithFilamentRanges(texts: Record<string, string>, entries: Record<string, Uint8Array>): Set<string> {
  const out = new Set<string>();
  const file = Object.keys(entries).find((p) => (p.split("/").pop() ?? "").toLowerCase() === "layer_config_ranges.xml");
  const root = Object.keys(texts).find((p) => p.toLowerCase() === MODEL_ROOT);
  if (!file || !root) return out;
  const order = [...new Set([...texts[root].matchAll(/<item\b[^>]*\bobjectid="(\d+)"/g)].map((m) => m[1]))];
  for (const [, n, body] of strFromU8(entries[file]).matchAll(/<object\s+id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) {
    const id = order[parseInt(n, 10) - 1];
    if (id && /opt_key="extruder"\s*>\s*0*[1-9]/.test(body)) out.add(id);
  }
  return out;
}
export function prusaHeightRanges(entries: Record<string, Uint8Array>, toSlot: (filament: number) => number): { xml: string; dropped: boolean } | null {
  const file = Object.keys(entries).find((p) => (p.split("/").pop() ?? "").toLowerCase() === "layer_config_ranges.xml");
  if (!file) return null;
  const xml = strFromU8(entries[file]);
  if (!/<range\b/.test(xml)) return null;
  let dropped = false;
  const kept = xml.replace(/[ \t]*<option\s+opt_key="([^"]*)"\s*>([^<]*)<\/option>[ \t]*\r?\n?/g, (m: string, key: string, value: string) => {
    if (key === "extruder" && parseInt(value, 10) > 0) return m.replace(value, String(toSlot(parseInt(value, 10))));
    if (key === "extruder" || key === "layer_height") return m;
    dropped = true;
    return "";
  });
  return { xml: kept, dropped };
}

/**
 * Flatten every root object that has a non-model part into one mesh object, in place in `texts`, and
 * return the Slic3r_PE_model.config describing its volumes (see the note above PRUSA_VOLUME_TYPE).
 * Objects whose components cannot be resolved to meshes (nested components, a missing file) are left
 * alone. Each flattened object gets an id no .model file uses: PrusaSlicer looks volume metadata up by
 * bare object id across all files, so a reused id would hand these ranges to another mesh.
 */
function flattenNonModelParts(
  texts: Record<string, string>,
  parts: Map<string, PartInfo>,
  baseOf: (path: string, objectId: string) => number,
  toSlot: (filament: number) => number,
  paintTriangle: (rawAttrs: string, base: number) => string,
  size: { painted: number },
): { ids: Set<string>; config: string; painted: boolean } {
  const ids = new Set<string>();
  const rootPath = Object.keys(texts).find((p) => p.toLowerCase() === "3d/3dmodel.model");
  // Objects with a non-model part, or a Bambu text part (to keep it editable), are flattened.
  const special = (p: PartInfo) => p.subtype !== "normal_part" || !!p.text;
  if (!rootPath) return { ids, config: "", painted: false };

  let nextId = 1;
  const refs = new Map<string, number>(); // "path#id" → how many components reference it
  const norm = (p: string) => p.replace(/^\//, "");
  for (const [path, xml] of Object.entries(texts)) {
    for (const om of xml.matchAll(OBJECT_RE)) {
      nextId = Math.max(nextId, parseInt(om[1], 10) + 1);
      for (const cm of om[3].matchAll(/<component\b([^>]*)\/>/g)) {
        const key = `${norm(/p:path="([^"]+)"/.exec(cm[1])?.[1] ?? path)}#${/objectid="(\d+)"/.exec(cm[1])?.[1]}`;
        refs.set(key, (refs.get(key) ?? 0) + 1);
      }
    }
  }
  const meshOf = (path: string, oid: string): string | null => {
    const file = Object.keys(texts).find((p) => norm(p) === path);
    if (!file) return null;
    for (const om of texts[file].matchAll(OBJECT_RE)) if (om[1] === oid && om[3].includes("<mesh")) return om[3];
    return null;
  };

  const consumed = new Map<string, number>();
  const objectsXml: string[] = [];
  const renamed = new Map<string, number>();
  const joined = new Map<string, string>(); // root object → the one mesh object it becomes
  let painted = false;
  for (const [, rid, attrs, body] of texts[rootPath].matchAll(OBJECT_RE)) {
    if (!body.includes("<components")) continue;
    const comps = [...body.matchAll(/<component\b([^>]*)\/>/g)].map((cm) => ({
      path: norm(/p:path="([^"]+)"/.exec(cm[1])?.[1] ?? rootPath),
      oid: /objectid="(\d+)"/.exec(cm[1])?.[1] ?? "",
      t: (() => {
        const v = /transform="([^"]+)"/.exec(cm[1])?.[1]?.trim().split(/\s+/).map(Number);
        return v && v.length === 12 && v.every(Number.isFinite) ? v : null;
      })(),
    }));
    const kinds = comps.map((c) => parts.get(`${rid}/${c.oid}`)?.subtype ?? "normal_part");
    // Flattened: an object with a non-model or text part, and ANY object of two or more parts. Left as
    // components, PrusaSlicer 2.9 makes each part its own object and drops each to the bed: a HueForge
    // plate's colour layers (base, then red at z 0.8, …) were stacked onto each other at z = 0, and
    // PrusaSlicer stopped on "gcode path conflicts" and crashed (image tools → Prusa XL, 2026-12-03).
    if (comps.length < 2 && !comps.some((c) => { const p = parts.get(`${rid}/${c.oid}`); return p && special(p); })) continue;
    const meshes = comps.map((c) => meshOf(c.path, c.oid));
    if (meshes.some((m) => m === null)) continue;
    size.painted = Math.max(size.painted, meshes.reduce((n, m) => n + paintedLength(m!), 0));

    const vertices: string[] = [];
    const triangles: string[] = [];
    const volumes: string[] = [];
    comps.forEach((c, i) => {
      const part = parts.get(`${rid}/${c.oid}`);
      const kind = kinds[i];
      const isModel = kind === "normal_part";
      const vOffset = vertices.length;
      const first = triangles.length;
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const vm of meshes[i]!.matchAll(/<vertex\b([^>]*)\/>/g)) {
        const num = (k: string) => parseFloat(new RegExp(`\\b${k}="([^"]+)"`).exec(vm[1])?.[1] ?? "0");
        const [x, y, z] = transformPoint(c.t, num("x"), num("y"), num("z"));
        [x, y, z].forEach((v, k) => { if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; });
        vertices.push(`<vertex x="${+x.toFixed(6)}" y="${+y.toFixed(6)}" z="${+z.toFixed(6)}"/>`);
      }
      const base = toSlot(baseOf(c.path, c.oid));
      // A mirroring transform (negative determinant) turns the baked mesh inside out unless each
      // triangle's winding is reversed with it. Reversed the way PrusaSlicer's its_flip_triangles does
      // (swap the 2nd and 3rd vertex), so a painted face reads exactly as it did when PrusaSlicer
      // flipped the inside-out volume itself on load (Format/3mf.cpp: volume() < 0 → flip_triangles).
      const mirrored = !!c.t && det3(c.t) < 0;
      for (const tm of meshes[i]!.matchAll(/<triangle\b([^>]*)\/>/g)) {
        const idx = Object.fromEntries([...tm[1].matchAll(/\b(v[123])="(\d+)"/g)].map((m) => [m[1], m[2]]));
        const swap: Record<string, string> = mirrored ? { v2: "v3", v3: "v2" } : {};
        const attrs = tm[1].replace(/\b(v[123])="(\d+)"/g, (_m, k: string, n: string) =>
          `${k}="${parseInt(idx[swap[k]] ?? n, 10) + vOffset}"`);
        // Only a model part is printed, so only a model part is painted.
        if (isModel) {
          painted = true;
          triangles.push(paintTriangle(attrs, base));
        } else {
          triangles.push(`<triangle${attrs.trimEnd().replace(/\s(?:paint_color|slic3rpe:mmu_segmentation)="[0-9A-Fa-f]*"/g, "")}/>`);
        }
      }
      if (triangles.length === first) return;
      const meta = [
        `<metadata type="volume" key="name" value="${xmlAttr(part?.name || `part ${c.oid}`)}"/>`,
        `<metadata type="volume" key="volume_type" value="${PRUSA_VOLUME_TYPE[kind] ?? "ModelPart"}"/>`,
        ...(kind === "modifier_part" && part?.extruder ? [`<metadata type="volume" key="extruder" value="${toSlot(part.extruder)}"/>`] : []),
        // A text part: its matrix (so PrusaSlicer can take the baked mesh back) and the editable-text pair.
        ...(part?.text && Number.isFinite(lo[0])
          ? [`<metadata type="volume" key="matrix" value="${prusaMatrix(c.t)}"/>`,
            ...prusaTextPair(part.text, prusaTextFix(c.t, [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as [number, number, number]))]
          : []),
      ];
      volumes.push(`  <volume firstid="${first}" lastid="${triangles.length - 1}">\n   ${meta.join("\n   ")}\n  </volume>`);
      const key = `${c.path}#${c.oid}`;
      consumed.set(key, (consumed.get(key) ?? 0) + 1);
    });
    if (!volumes.length) continue;
    const id = nextId++;
    renamed.set(rid, id);
    ids.add(String(id));
    objectsXml.push(` <object id="${id}" instances_count="1">\n${volumes.join("\n")}\n </object>`);
    joined.set(rid, `<object id="${id}"${attrs}><mesh><vertices>${vertices.join("")}</vertices><triangles>${triangles.join("")}</triangles></mesh></object>`);
  }
  if (!renamed.size) return { ids, config: "", painted: false };
  // A part mesh referenced only by flattened objects now lives inside them; left in its file it would
  // load as an extra object. It goes in the same step as the new object comes in: for a moment both in one
  // text was more than a string can hold (3 million faces, December 2026).
  const placed = new Set([...texts[rootPath].matchAll(/<item\b[^>]*\bobjectid="(\d+)"/g)].map((m) => `${norm(rootPath)}#${renamed.get(m[1]) ?? m[1]}`));
  const gone = new Set([...consumed].filter(([key, n]) => refs.get(key) === n && !placed.has(key)).map(([key]) => key));
  for (const path of Object.keys(texts)) {
    const own = norm(path), isRoot = path === rootPath;
    if (!isRoot && ![...gone].some((key) => key.slice(0, key.lastIndexOf("#")) === own)) continue;
    texts[path] = texts[path].replace(OBJECT_RE, (block, id: string) => (isRoot ? joined.get(id) : undefined) ?? (gone.has(`${own}#${id}`) ? "" : block));
  }
  texts[rootPath] = texts[rootPath].replace(/(<item\b[^>]*?\bobjectid=")(\d+)(")/g, (m, a: string, n: string, b: string) =>
    renamed.has(n) ? `${a}${renamed.get(n)}${b}` : m,
  );
  const config = `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${objectsXml.join("\n")}\n</config>\n`;
  return { ids, config, painted };
}

// ── PRUSA → A DIFFERENT PRUSA ────────────────────────────────────────────────────────────────────

/** PrusaSlicer's own start G-code default: a project carrying it never had a Prusa's settings. */
const BARE_START = /^G28 ; home all axes\\nG1 Z5 F5000/;
const PRUSA_FAMILY = /MK\d|XL|COREONE_?INDX|COREONE|MINI|HT90|IX/i;

/**
 * The printer a PrusaSlicer project was made for (its printer_model), and whether the settings beside
 * the name are really that printer's. BedReady 0.6.21 and before wrote two kinds that are not: a name
 * with next to no settings (Bambu → Prusa), and the old printer's whole settings under the new one's
 * name (Prusa → Prusa). Both lack Slic3r_PE_model.config, which PrusaSlicer always writes (3mf.cpp
 * _save_model_to_file; all 60 local projects have it). Opened and saved again they gain it, but keep
 * the bare default start G-code, or printer_notes that name another Prusa.
 */
export function prusaSettings(entries: Record<string, Uint8Array>): { model: string; own: boolean } | null {
  const find = (name: string) => Object.entries(entries).find(([p]) => p.toLowerCase().endsWith(name))?.[1];
  const ini = find("slic3r_pe.config");
  if (!ini) return null;
  const text = strFromU8(ini);
  const get = (k: string) => new RegExp(`^;?[ \\t]*${k}[ \\t]*=[ \\t]*(\\S.*?)[ \\t]*$`, "im").exec(text)?.[1] ?? "";
  const family = (s: string) => PRUSA_FAMILY.exec(s)?.[0].toUpperCase().replace("_", "");
  const model = get("printer_model"), start = get("start_gcode");
  if (!model) return null;
  const notes = [...get("printer_notes").matchAll(/PRINTER_MODEL_([A-Z0-9_.]+)/gi)].map((m) => family(m[1])).filter(Boolean);
  const named = family(model);
  const own = !!find("slic3r_pe_model.config") && !!start && !BARE_START.test(start) && !(named && notes.length && !notes.includes(named));
  return { model, own };
}

/** The filament a PrusaSlicer project starts on: its first object's (0 or absent means 1). */
function firstFilament(entries: Record<string, Uint8Array>): number {
  const e = Object.entries(entries).find(([p]) => p.toLowerCase().endsWith("slic3r_pe_model.config"));
  const obj = e && /<object\b[^>]*>([\s\S]*?)<\/object>/.exec(strFromU8(e[1]))?.[1];
  if (!obj) return 1;
  const ext = (s: string) => parseInt(/key="extruder" value="([1-9]\d*)"/.exec(s)?.[1] ?? "0", 10);
  const at = obj.indexOf("<volume");
  return (at >= 0 && ext(obj.slice(at, obj.indexOf("</volume>", at)))) || ext(at < 0 ? obj : obj.slice(0, at)) || 1;
}

/** A project's settings, or a leftover that only means something on the printer it was sliced for. */
const PRUSA_PRINTER_FILES = /^(slic3r_pe\.config|prusa_slicer_wipe_tower_information\.xml)$/;

/**
 * A PrusaSlicer project for another Prusa. Its settings file goes whole: it holds the old printer's
 * start, end and tool-change G-code and limits, and a file without them would get PrusaSlicer's bare
 * defaults rather than the new printer's own (see the top). Parts, their kinds and settings, painting,
 * height ranges and colour changes by height stay, with every filament number moved through `map`
 * (0-based source → 0-based target, null = unchanged). A one-tool target stops for a colour change
 * where the source changed tools.
 */
export function prusaToPrusa(entries: Record<string, Uint8Array>, machine: Machine, map: number[] | null): { out: Record<string, Uint8Array>; removed: string[] } {
  const move = (n: number) => (map && n >= 1 && n <= map.length ? map[n - 1] + 1 : n);
  const out: Record<string, Uint8Array> = {};
  const removed: string[] = [];
  for (const [path, data] of Object.entries(entries)) {
    const lower = path.toLowerCase();
    const base = lower.split("/").pop() ?? "";
    if (PRUSA_PRINTER_FILES.test(base) || /\.gcode(\.md5)?$/.test(base)) {
      removed.push(path);
      continue;
    }
    const edit = (f: (xml: string) => string) => {
      const xml = strFromU8(data);
      const next = f(xml);
      out[path] = next === xml ? data : strToU8(next); // untouched stays byte for byte
    };
    if (map && lower.endsWith(".model")) {
      edit((xml) => xml.replace(/\b(slic3rpe:mmu_segmentation|paint_color)="([0-9A-Fa-f]+)"/g, (_m, k: string, c: string) => `${k}="${remapPaintCode(c, (s) => (s === 0 ? 0 : move(s)))}"`));
    } else if (map && base === "slic3r_pe_model.config") {
      edit((xml) => xml.replace(/(<object\b[^>]*>)([\s\S]*?)(?=<volume\b|<\/object>)/g, (m: string, open: string, head: string) =>
        // An object that names no extruder prints with filament 1: say so if 1 has moved.
        /key="extruder" value="[1-9]\d*"/.test(head) || move(1) === 1
          ? m
          : `${open}\n  <metadata type="object" key="extruder" value="1"/>${head.replace(/[ \t]*<metadata type="object" key="extruder" value="0"\/>\r?\n?/, "")}`)
        .replace(/(key="(?:\w+_)?extruder" value=")(\d+)(")/g, (_m, a: string, n: string, b: string) => `${a}${move(parseInt(n, 10))}${b}`));
    } else if (map && base === "prusa_slicer_layer_config_ranges.xml") {
      edit((xml) => xml.replace(/(opt_key="(?:\w+_)?extruder"\s*>)\s*(\d+)/g, (_m, a: string, n: string) => `${a}${move(parseInt(n, 10))}`));
    } else if (base === "prusa_slicer_custom_gcode_per_print_z.xml") {
      const single = machine.toolheads <= 1;
      let loaded = firstFilament(entries);
      edit((xml) => {
        const next = xml.replace(/<code\b[^>]*>/g, (tag) => {
          const n = parseInt(/\bextruder="(\d+)"/.exec(tag)?.[1] ?? "1", 10) || 1;
          if (!single) return tag.replace(/\bextruder="\d+"/, `extruder="${move(n)}"`);
          if (!/\btype="2"/.test(tag)) return tag.replace(/\bextruder="\d+"/, 'extruder="1"');
          if (n === loaded) return "";
          loaded = n;
          return tag.replace('type="2"', 'type="0"').replace(/\bextruder="\d+"/, 'extruder="1"').replace(/\bgcode="[^"]*"/, 'gcode="M600"');
        });
        return single ? next.replace(/<mode value="[^"]*"/g, '<mode value="SingleExtruder"') : next;
      });
    } else if (map && base === "prusa_slicer_full_spectrum.json") {
      edit((text) => {
        try {
          const o = JSON.parse(text) as { virtual_extruders?: { components?: { extruder?: number }[] }[] };
          for (const v of o.virtual_extruders ?? []) for (const c of v.components ?? []) if (c.extruder) c.extruder = move(c.extruder);
          return JSON.stringify(o);
        } catch {
          return text;
        }
      });
    } else out[path] = data;
  }
  return { out, removed };
}
