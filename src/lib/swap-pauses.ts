// M600 swap-pause planning for >4-colour files on the 4-toolhead Snapmaker U1.
//
// When a file has more colours than physical toolheads, several source slots must share one head.
// Instead of MERGING colours (losing them), we keep them all and insert M600 pause commands into
// the project's `custom_gcode_per_layer.xml` so the user swaps the physical spool at the right
// height. Pauses are keyed to absolute `top_z` (mm), which survives re-slicing in Snapmaker Orca.
//
// Algorithm mirrors the approach proven by thadius83/bambu-to-snapmaker-u1 (independent TS impl):
//   1. ext→phys map (source slot 1-based → physical head 0-based).
//   2. Walk colour-change layers in Z order, tracking the slot loaded on each head; a requested
//      slot ≠ loaded slot is a swap event.
//   3. Greedily batch swaps that don't overlap in Z into one pause.
//   4. Insert a pause layer one layer-height before each batch's first needed colour.

import type { LayerSpan } from "./plate-heights";
import type { Layers } from "./targets";

export const N_PHYSICAL = 4;

export type SwapInstruction = {
  z: number;
  toolhead: number; // 1-based physical head
  fromSlot: number;
  toSlot: number;
  fromColour: string;
  toColour: string;
  label: string;
  plate?: number; // only when several plates change color: each is printed, and loaded, by itself
};

type LayerTag = { attrs: Record<string, string>; raw: string };

/** Parse `<layer .../>` self-closing tags (attributes only) in document order. */
function parseLayers(xml: string): LayerTag[] {
  const out: LayerTag[] = [];
  for (const m of xml.matchAll(/<layer\b([^>]*?)\/?>/g)) {
    const attrs: Record<string, string> = {};
    for (const a of m[1].matchAll(/(\w+)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = a[2];
    out.push({ attrs, raw: m[0] });
  }
  return out;
}

function layerXml(attrs: Record<string, string>): string {
  const order = ["top_z", "type", "extruder", "color", "extra", "gcode"];
  const keys = [...order.filter((k) => k in attrs), ...Object.keys(attrs).filter((k) => !order.includes(k))];
  return `<layer ${keys.map((k) => `${k}="${attrs[k]}"`).join(" ")}/>`;
}

/** To a millionth: 7.999999999999999 is 8. */
const mm6 = (z: number) => Math.round(z * 1e6) / 1e6;

/** physical head → [source slots] for heads that hold more than one source slot. */
export function detectConflicts(remap: Map<number, number>): Map<number, number[]> {
  const groups = new Map<number, number[]>();
  for (const [src, phys] of remap) {
    if (phys < 0) continue;
    const arr = groups.get(phys) ?? [];
    arr.push(src);
    groups.set(phys, arr);
  }
  const conflicts = new Map<number, number[]>();
  for (const [p, srcs] of groups) if (srcs.length > 1) conflicts.set(p, srcs.sort((a, b) => a - b));
  return conflicts;
}

/**
 * Insert batched M600 pauses into a custom_gcode_per_layer.xml string.
 * `remap`: source slot (1-based) → physical head (0-based). `colours`: source slot colours (0-based).
 * Each pause stands at the height of the change it serves, before it: the slicers stop at the start of a layer,
 * ahead of its tool changes (Snapmaker Orca 2.4.3 and OrcaSlicer 2.5.4, sliced 2026-12-23). One layer below, as it
 * was, that layer printed in the new color whenever the head was in use right up to its swap.
 * `startSlots`: source slots on their heads when the print starts; a head without one starts with the first it prints.
 * Returns the rewritten XML and the ordered list of swap instructions (for the UI).
 */
export function insertSwapPauses(
  xml: string,
  remap: Map<number, number>,
  colours: string[],
  pauseGcode: string,
  startSlots: number[] = [],
  physical = N_PHYSICAL, // heads on the printer: the U1's 4, or more for a relief built for a bigger toolchanger
): { xml: string; instructions: SwapInstruction[] } {
  if (detectConflicts(remap).size === 0) return { xml, instructions: [] };

  const extToPhys = new Map<number, number>();
  for (const [src, phys] of remap) if (phys >= 0) extToPhys.set(src, phys % physical);

  // The slicers go by height, whatever the order in the file.
  const layers = parseLayers(xml).sort((a, b) => parseFloat(a.attrs.top_z) - parseFloat(b.attrs.top_z) || 0);
  // Of several changes at one height only the last one's color prints: no spool is asked for the others.
  const lastAt = new Map(layers.filter((l) => l.attrs.type === "2").map((l) => [parseFloat(l.attrs.top_z), l]));
  const prints = (l: (typeof layers)[number]) => l.attrs.type === "2" && lastAt.get(parseFloat(l.attrs.top_z)) === l;
  const loadedInit = new Map<number, number>();
  for (const src of [...startSlots, ...layers.filter(prints).map((l) => parseInt(l.attrs.extruder ?? "0", 10))]) {
    const h = extToPhys.get(src);
    if (h !== undefined && !loadedInit.has(h)) loadedInit.set(h, src);
  }
  if (layers.length === 0) return { xml, instructions: [] };

  type Detail = { firstNeeded: number; lastUse: number; phys: number; fromSlot: number; toSlot: number; fromColour: string; toColour: string };
  const details: Detail[] = [];
  const loaded = new Map(loadedInit);
  const headLast = new Map<number, number>();

  layers.forEach((layer, i) => {
    if (!prints(layer)) return; // only colour-change layers
    const ext = parseInt(layer.attrs.extruder ?? "0", 10);
    const phys = extToPhys.get(ext);
    if (phys === undefined) return;
    const cur = loaded.get(phys);
    if (cur !== ext) {
      details.push({
        firstNeeded: i,
        lastUse: headLast.get(phys) ?? -1,
        phys,
        fromSlot: cur ?? ext,
        toSlot: ext,
        fromColour: cur && cur <= colours.length ? colours[cur - 1] : "",
        toColour: layer.attrs.color ?? "",
      });
      loaded.set(phys, ext);
    }
    headLast.set(phys, i);
  });

  if (details.length === 0) return { xml, instructions: [] };

  // Greedy batch: merge while max(lastUse) < min(firstNeeded) across the batch.
  const batches: Detail[][] = [];
  let cur: Detail[] = [];
  for (const d of details) {
    if (cur.length === 0) { cur = [d]; continue; }
    const mx = Math.max(...[...cur, d].map((s) => s.lastUse));
    const mn = Math.min(...[...cur, d].map((s) => s.firstNeeded));
    if (mx < mn) cur.push(d);
    else { batches.push(cur); cur = [d]; }
  }
  batches.push(cur);

  const instructions: SwapInstruction[] = [];
  const inserts: { afterRaw: string; pause: string }[] = [];
  for (const batch of batches) {
    const minFirst = Math.min(...batch.map((s) => s.firstNeeded));
    const pauseZ = `${mm6(parseFloat(layers[minFirst].attrs.top_z ?? "0") || 0)}`;
    inserts.push({
      afterRaw: layers[minFirst].raw,
      pause: layerXml({ top_z: pauseZ, type: "1", extruder: "1", color: "", extra: "", gcode: pauseGcode }),
    });
    for (const s of batch)
      instructions.push({
        z: parseFloat(pauseZ),
        toolhead: s.phys + 1,
        fromSlot: s.fromSlot,
        toSlot: s.toSlot,
        fromColour: s.fromColour,
        toColour: s.toColour,
        label: `T${s.phys + 1}: ${s.fromColour || "?"} → ${s.toColour || "?"} @ ${Math.round(parseFloat(pauseZ) * 100) / 100}mm`,
      });
  }

  // Insert each pause immediately BEFORE its target layer tag in the XML.
  let outXml = xml;
  for (const ins of inserts) outXml = outXml.replace(ins.afterRaw, () => ins.pause + ins.afterRaw);
  return { xml: outXml, instructions };
}

/** Whether the slicers follow a plate's color changes, by its block's mode: "MultiAsSingle" or none given (sliced 2026-12-23). */
export const followsChanges = (block: string) => (/<mode\b[^>]*\bvalue\s*=\s*["']([^"']*)/.exec(block)?.[1] ?? "MultiAsSingle") === "MultiAsSingle";

/**
 * insertSwapPauses for a whole project: every plate is a print of its own and starts with the first spools on
 * the heads. Planned as one list, plate 2 got no pauses, and plate 1 those of both.
 */
export function insertSwapPausesPerPlate(xml: string, remap: Map<number, number>, colours: string[], pauseGcode: string, startSlots?: number[]): { xml: string; instructions: SwapInstruction[] } {
  const several = [...xml.matchAll(/<plate>[\s\S]*?<\/plate>/g)].filter(([b]) => /\btype="2"/.test(b) && followsChanges(b)).length > 1;
  if (!/<plate>/.test(xml)) return !followsChanges(xml) ? { xml, instructions: [] } : insertSwapPauses(xml, remap, colours, pauseGcode, startSlots);
  const instructions: SwapInstruction[] = [];
  const out = xml.replace(/<plate>[\s\S]*?<\/plate>/g, (block) => {
    if (!followsChanges(block)) return block;
    const r = insertSwapPauses(block, remap, colours, pauseGcode, startSlots);
    const plate = Number(/<plate_info\b[^>]*\bid="(\d+)"/.exec(block)?.[1]);
    instructions.push(...r.instructions.map((s) => (several && plate ? { ...s, plate } : s)));
    return r.xml;
  });
  return { xml: out, instructions };
}

/**
 * Plan manual filament swaps for a vertically colour-BANDED painted model (from `detectColorBands`).
 * A painted file has no `type="2"` colour-change layers, so we synthesise one per band boundary and reuse
 * `insertSwapPauses`' proven head-tracking + batching. Each distinct band colour is assigned a physical
 * head in order of first appearance (Z); the 5th+ colour reuses a head, which `insertSwapPauses` turns
 * into a manual swap at the right height.
 *
 * `bands`: bottom→top, `state` = 1-based palette index. `colours`: palette (0-based, colour of state s
 * is `colours[s-1]`). `layerHeight`, `more.firstLayer` (mm): the layers it prints with, so that each pause stands on the
 * top of the first layer in the new color. `more.span`: the lowest and highest layer when they are uneven; then half the
 * lowest above the band's bottom, which no such top is below: never late, a layer early at most. `more.strays`: color outside its bands.
 * (Before: one layer below the band's bottom, two layers early.) Returns the swap instructions (EMPTY when ≤4 distinct colours: the 4 toolheads cover
 * it with no manual swap) and `headOf` (state → 0-based physical head) so the caller can flatten the
 * paint onto the assigned heads.
 */
export function buildBandSwapPlan(
  bands: { state: number; z0: number; z1: number }[],
  colours: string[],
  pauseGcode: string,
  layerHeight?: number,
  baseState?: number,
  physical = N_PHYSICAL,
  more: { firstLayer?: number; span?: [number, number] | null; strays?: { state: number; z0: number; z1: number }[] } = {},
): { instructions: SwapInstruction[]; headOf: Map<number, number>; customGcodeXml: string; wrong: string[]; tied: string[] } {
  // Distinct band colours in order of first appearance up the Z axis. Seed the base colour first so it
  // lands on head 0 (slot 1) — unpainted faces have no paint_color and print on the base extruder, so the
  // base colour must be the one loaded on head 0 or those faces come out wrong.
  const order: number[] = [];
  // A base color nothing prints takes no head from one that does.
  if (baseState != null && (!bands.length || [...bands, ...(more.strays ?? [])].some((b) => b.state === baseState))) order.push(baseState);
  for (const b of bands) if (!order.includes(b.state)) order.push(b.state);
  if (baseState != null && !order.includes(baseState)) order.push(baseState);
  // First 4 colours get their own head; the 5th+ reuses a head (round-robin) → a manual swap. Not
  // globally optimal when a reused head's colour returns higher up, but correct, and fine in the ≤5-swap
  // sweet spot this feature targets.
  const remap = new Map<number, number>();
  order.forEach((s, i) => remap.set(s, i % physical));

  const each = layerHeight && layerHeight > 0 ? layerHeight : 0.2, first = more.firstLayer && more.firstLayer > 0 ? more.firstLayer : each;
  const low = Math.min(each, more.span?.[0] ?? each), high = Math.max(each, more.span?.[1] ?? each);
  // The first layer whose middle is in the band: the slicers cut there.
  const topOf = (z: number) => (high - low > 1e-6
    ? z + low / 2
    : z <= first / 2 + 1e-4 ? first : first + Math.max(1, Math.ceil((z - first + each / 2) / each - 1e-4)) * each);
  // A band that starts exactly in a layer's middle: the slicers round that height to 32 bits, and take this layer or the
  // next by which way it falls (Snapmaker Orca 2.4.3, sliced 2026-12-24). This one is never late, so it stays, and is told.
  const inMiddle = (z: number) => {
    const n = (z - first + each / 2) / each;
    return high - low <= 1e-6 && (Math.abs(z - first / 2) <= 1e-4 || (Math.round(n) >= 1 && Math.abs(n - Math.round(n)) <= 1e-4));
  };
  const tags = bands
    .map((b) => `<layer top_z="${mm6(topOf(b.z0))}" type="2" extruder="${b.state}" color="${colours[b.state - 1] ?? ""}"/>`)
    .join("");
  const xml = `<custom_gcodes_per_layer><plate>${tags}</plate></custom_gcodes_per_layer>`;
  const { instructions } = insertSwapPauses(xml, remap, colours, pauseGcode, order, physical);

  // A painted band model already maps each colour to its head via the paint remap, so the only thing the
  // output needs from the custom-gcode file is a PAUSE at each manual-swap height (one per distinct Z,
  // even if two heads swap at once). Emit a standalone Orca custom_gcode_per_layer.xml with just those.
  const pauseZs = [...new Set(instructions.map((s) => s.z))].sort((a, b) => a - b);
  const pauseTags = pauseZs
    .map((z) => layerXml({ top_z: `${z}`, type: "1", extruder: "1", color: "", extra: "", gcode: pauseGcode }))
    .join("\n    ");
  const customGcodeXml =
    `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n  <plate>\n    <plate_info id="1"/>\n    ${pauseTags}\n  </plate>\n</custom_gcodes_per_layer>\n`;

  // Color outside its bands prints right as long as its spool is on the head then.
  const wrong = new Set<number>();
  for (const { state, z0, z1 } of more.strays ?? []) {
    const head = remap.get(state) ?? 0; // one that has no band goes to the first head
    const on = [{ slot: order.find((s) => remap.get(s) === head)!, z: 0 }, ...instructions.filter((s) => s.toolhead === head + 1).map((s) => ({ slot: s.toSlot, z: s.z - each / 2 }))];
    on.forEach((o, i) => {
      const from = Math.max(z0, o.z), to = Math.min(z1, on[i + 1]?.z ?? Infinity);
      if (o.slot !== state && from <= to) wrong.add(Math.round(from * 100) / 100);
    });
  }
  const middles = new Set(bands.filter((b) => inMiddle(b.z0)).map((b) => mm6(topOf(b.z0))));
  return { instructions, headOf: remap, customGcodeXml, tied: pauseZs.filter((z) => middles.has(mm6(z))).map(String), wrong: [...wrong].sort((a, b) => a - b).map(String) };
}

/** What a <layer> is, in the slicer's own numbers (CustomGCode::Type); older files say it in `gcode` alone. */
function stopType(a: Record<string, string>): number {
  if (a.type != null) return Number(a.type);
  return a.gcode === "M600" ? 0 : a.gcode === "M601" ? 1 : a.gcode === "tool_change" ? 2 : 4;
}

/** What became of the file's own stops next to the swap pauses: how many stay as they were, and heights in mm. */
export type OwnStops = {
  kept: number;
  joined: string[];
  lost: string[];
  /** With a maxLayerHeight only: swap pauses so close together that the printer may stop once for them. */
  close?: string[];
  /** Band swaps: heights where a part needs a color whose spool is off its head. */
  wrong?: string[];
  /** Swaps on uneven layers: a pause can come a layer early. */
  rough?: true;
  /** Swaps to a color that starts exactly in the middle of a layer (mm): the pause can come a layer early. */
  tied?: string[];
  /** Stops in a block that names no plate, which no slicer reads: left out. */
  unplaced?: true;
};

/**
 * The file's own custom_gcode_per_layer.xml with the swap plan's pauses added, plate by plate, in height
 * order. The slicers put a stop on the layer whose top is nearest to its height, by rounding when it is
 * exactly halfway, and keep one stop per layer: Snapmaker Orca and OrcaSlicer the last in the file, Bambu Studio
 * 2.9.2 the first (sliced 2026-12-23; ToolOrdering::assign_custom_gcodes). So on a layer that gets a swap
 * pause:
 *  - the maker's own pause and the swap are one stop, with the maker's message;
 *  - a colour change or typed G-code can't stay: the swap has to happen there.
 * A filament change at a height (type 2) is not a stop and never takes a layer's place.
 *
 * The same rules as Khayt's lib/swap-pauses.js mergeOwnStops; own-stops-vectors.json is shared with it,
 * so a change here goes there too.
 *
 * `planXml`: buildBandSwapPlan's file, whose pauses go on every plate. `ownXml`: the project's own, its
 * filament numbers already the target's. `plates`: the project's plate numbers ([] = one plate).
 * `maxLayerHeight` (mm): only when a stop of the file's own need not sit on a layer top (layerReach): uneven
 * layers, or another layer height or first layer than the file was made with. Where the tops are is then the
 * slicer's to work out, so a stop within one such layer of a swap, either side, counts as sharing its layer.
 * That can name a stop that would have fitted, but never loses a swap unseen.
 */
export function mergeOwnStops(planXml: string, ownXml: string | null, plates: number[], layerHeight?: number, maxLayerHeight?: number): OwnStops & { xml: string } {
  type Stop = { tag: string; z: number; type: number; message: string };
  type Block = { stops: Stop[]; mode: string };
  let unplaced = false;
  const blocksOf = (xml: string): Map<number, Block> => {
    const found = [...xml.matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map((m) => m[1]);
    const out = new Map<number, Block>();
    // Without <plate> blocks it is all plate 1's; the slicer skips a block that names no plate.
    for (const b of found.length ? found : [xml]) {
      const id = found.length ? Number(/<plate_info\b[^>]*\bid=["'](\d+)["']/.exec(b)?.[1]) : 1;
      if (!id) {
        unplaced ||= /<layer\b/.test(b);
        continue;
      }
      const was = out.get(id) ?? { stops: [], mode: "" };
      for (const [tag] of b.matchAll(/<layer\b(?:"[^"]*"|'[^']*'|[^"'>])*>/g)) {
        const a: Record<string, string> = {};
        for (const m of tag.matchAll(/(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[m[1]] = m[2] ?? m[3].replace(/"/g, "&quot;");
        // Files from before types were written keep the message in `color`.
        was.stops.push({ tag: tag.replace(/\s*\/?>$/, "/>"), z: Number(a.top_z), type: stopType(a), message: (a.type == null ? a.color : a.extra) || "" });
      }
      was.mode = (/<mode\b[^>]*>/.exec(b)?.[0] ?? was.mode).replace(/\s*\/?>$/, "/>");
      out.set(id, was);
    }
    return out;
  };
  const own = ownXml ? blocksOf(ownXml) : new Map<number, Block>();
  const pauses = [...blocksOf(planXml).values()][0]?.stops ?? [];
  const ids = plates.length ? plates : [1];
  const half = (layerHeight && layerHeight > 0 ? layerHeight : 0.2) / 2 + 1e-4;
  const reach = maxLayerHeight && maxLayerHeight > 0 ? maxLayerHeight + 1e-6 : 0;
  const mm = (z: number) => String(Math.round(z * 100) / 100);
  const heights = pauses.map((p) => p.z).sort((a, b) => a - b);
  const close = !Number.isFinite(reach) ? [] : [...new Set(heights.filter((z, i) => z - heights[i - 1] <= reach || heights[i + 1] - z <= reach).map(mm))];
  const near = { ...(reach && close.length ? { close } : {}), ...(unplaced ? { unplaced: true as const } : {}) };
  if (![...own.values()].some((b) => b.stops.length) && ids.length === 1 && ids[0] === 1) return { xml: planXml, kept: 0, joined: [], lost: [], ...near };
  const joined = new Set<string>();
  const lost = new Set<string>();
  let kept = 0;
  const text = [...new Set([...ids, ...own.keys()])].sort((a, b) => a - b).map((id) => {
    const mine = own.get(id) ?? { stops: [], mode: "" };
    const swaps = ids.includes(id) ? pauses.map((p) => ({ ...p, says: [] as string[] })) : [];
    // The swap whose layer a stop is on: the nearest one, the lower of two. Halfway counts on both sides: the
    // slicer's rounding decides there (first layer 0.3 over 0.2: 6 of 15 swaps lost to a stop above, 2026-12-23).
    const shares = (z: number) => {
      const far = (p: { z: number }) => Math.abs(p.z - z);
      return swaps.filter((p) => far(p) <= (reach || half)).sort((a, b) => (Math.abs(far(a) - far(b)) < 1e-6 ? a.z - b.z : far(a) - far(b)))[0];
    };
    const stay = [...mine.stops].sort((a, b) => a.z - b.z).filter((s) => {
      const swap = s.type === 2 ? undefined : shares(s.z);
      if (!swap) {
        kept++;
        return true;
      }
      if (s.type !== 1) {
        lost.add(mm(s.z));
        return false;
      }
      joined.add(mm(s.z));
      // Another swap that may be on that swap's layer says it too: only one of them is left there.
      for (const p of swaps) {
        if (!s.message || (p !== swap && Math.abs(p.z - swap.z) > reach) || p.says.includes(s.message)) continue;
        p.says.push(s.message);
        p.tag = p.tag.replace(/\bextra="[^"]*"/, () => `extra="${p.says.join(" / ")}"`);
      }
      return false;
    });
    const lines = [...stay, ...swaps].sort((a, b) => a.z - b.z).map((s) => s.tag);
    return `  <plate>\n    ${[`<plate_info id="${id}"/>`, ...lines, ...(mine.mode ? [mine.mode] : [])].join("\n    ")}\n  </plate>`;
  });
  const up = (set: Set<string>) => [...set].sort((a, b) => Number(a) - Number(b));
  return {
    xml: `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n${text.join("\n")}\n</custom_gcodes_per_layer>\n`,
    kept,
    joined: up(joined),
    lost: up(lost),
    ...near,
  };
}

/** The pauses and colour changes a project has itself, as the converter will find them for the U1. */
export type OwnStopsSource = Layers & {
  xml: string; // "" when it has none
  plates: number[];
  nozzle?: number; // mm, the one it was made for
  noSettings?: boolean; // none that can be read: it prints with the U1's
  profileFirst?: number; // mm, the first layer of its layer-height profile (profileFirstLayer)
  /** ownLayerHeights of the project as it is, and with its variable heights taken out (`flat`). */
  uneven?: { asIs?: LayerSpan | null; flat?: LayerSpan | null };
};

/**
 * insertSwapPauses' file (by-layer color changes, more than four), whose inserted pauses carry `mark` as their code:
 * each plate's own stops beside its own swaps, by mergeOwnStops' rules, and `code` on the swaps.
 */
export function mergeInsertedPauses(xml: string, mark: string, code: string, layerHeight?: number, maxLayerHeight?: number): OwnStops & { xml: string } {
  const found = [...xml.matchAll(/<plate>[\s\S]*?<\/plate>/g)].map((m) => m[0]);
  const plates = new Map<number, { swaps: string; own: string }>();
  for (const block of found.length ? found : [`<plate><plate_info id="1"/>${xml.replace(/<\?xml[^>]*>|<\/?custom_gcodes_per_layer>/g, "")}</plate>`]) {
    const id = Number(/<plate_info\b[^>]*\bid="(\d+)"/.exec(block)?.[1]);
    if (!id) continue; // the slicer skips a block that names no plate
    const was = plates.get(id) ?? { swaps: "", own: "" };
    was.own += block.replace(/<layer\b(?:"[^"]*"|[^">])*>/g, (tag) => {
      if (!tag.includes(`gcode="${mark}"`)) return tag;
      was.swaps += tag.replace(mark, code);
      return "";
    });
    plates.set(id, was);
  }
  const all: OwnStops = { kept: 0, joined: [], lost: [] };
  const close: string[] = [];
  const blocks = [...plates].sort(([a], [b]) => a - b).map(([id, { swaps, own }]) => {
    const m = mergeOwnStops(`<plate><plate_info id="1"/>${swaps}</plate>`, own, [id], layerHeight, maxLayerHeight);
    // The color changes this file is about are no stops of the maker's.
    all.kept += m.kept - [...own.matchAll(/<layer\b(?:"[^"]*"|[^">])*>/g)].filter(([tag]) => /\btype="2"/.test(tag) || (!/\btype="/.test(tag) && /\bgcode="tool_change"/.test(tag))).length;
    all.joined.push(...m.joined);
    all.lost.push(...m.lost);
    close.push(...(m.close ?? []));
    return /<plate>[\s\S]*<\/plate>/.exec(m.xml)?.[0] ?? "";
  });
  const each = (z: string[]) => [...new Set(z)].sort((a, b) => Number(a) - Number(b));
  return {
    xml: `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n  ${blocks.join("\n  ")}\n</custom_gcodes_per_layer>\n`,
    kept: all.kept, joined: each(all.joined), lost: each(all.lost), ...(close.length ? { close: each(close) } : {}),
  };
}

/**
 * mergeOwnStops' maxLayerHeight: the tallest layer that prints (mm, the first one too), or undefined when the
 * layers are all alike and the ones the file was made with, so that its stops sit on their tops. `span`: ownLayerHeights.
 */
export function layerReach(made: Layers, printed: Layers, span: LayerSpan | null | undefined): number | undefined {
  const differs = (a?: number, b?: number) => a !== b && !(a && b && Math.abs(a - b) < 1e-6);
  const each = printed.layerHeight ?? 0.2;
  if (!differs(made.layerHeight, printed.layerHeight) && !differs(made.firstLayer, printed.firstLayer) && !span?.some((h) => differs(h, each))) return undefined;
  return Math.max(each, printed.firstLayer ?? 0, span?.[1] ?? 0);
}

/**
 * What a band swap will do to them, before converting: the same plan and merge as the conversion.
 * `printed`: the layers it will print with, when they aren't the project's own (printedLayers).
 */
export function bandStopsPreview(bands: { state: number; z0: number; z1: number }[], colours: string[], baseState: number, own: OwnStopsSource, flat = false, printed: Layers = own, strays?: { state: number; z0: number; z1: number }[]): OwnStops {
  const span = flat ? own.uneven?.flat : own.uneven?.asIs;
  const plan = buildBandSwapPlan(bands, colours, "M600", printed.layerHeight, baseState, N_PHYSICAL, { firstLayer: printed.firstLayer, span, strays });
  // Heights nobody can read (null): the conversion stops there and says so.
  const { kept, joined, lost, close } = mergeOwnStops(plan.customGcodeXml, own.xml || null, own.plates, printed.layerHeight, layerReach(own, printed, span));
  return { kept: plan.instructions.length ? kept : 0, joined, lost, ...(close ? { close } : {}), ...bandNotes(plan, span, printed.layerHeight) };
}

type Band = { state: number; z0: number; z1: number };

/** Whether a band plan leaves these filaments' spools on: walls, infill or supports set to one print with it from the bed to the top. */
export function bandSpoolsStay({ bands, strays }: { bands: Band[]; strays?: Band[] }, baseState: number, slots: number[]): boolean {
  const { instructions, headOf } = buildBandSwapPlan(bands, [], "M600", undefined, baseState, N_PHYSICAL, { strays });
  // The spool a head starts with is the first filament listed for it: one nothing prints with is listed last.
  const starts = (s: number) => [...headOf].find(([, head]) => head === headOf.get(s))?.[0] === s;
  return !instructions.length || slots.every((s) => starts(s) && !instructions.some((i) => i.toolhead === headOf.get(s)! + 1));
}

/**
 * Pauses marked `mark` in a list of color changes by height, moved to the layer their change starts on: the slicers start a
 * change on the first layer whose top is at or above it, but stop at the nearest (Snapmaker Orca 2.4.3 and OrcaSlicer 2.5.4,
 * sliced 2026-12-24). The two differ when it prints with other layers than the list was made with. Even layers only.
 */
export function pausesOnChanges(xml: string, swaps: SwapInstruction[], mark: string, { layerHeight = 0.2, firstLayer = layerHeight }: Layers): { xml: string; swaps: SwapInstruction[] } {
  const top = (z: number) => mm6(z <= firstLayer + 1e-4 ? firstLayer : firstLayer + Math.ceil((z - firstLayer) / layerHeight - 1e-3) * layerHeight);
  return {
    xml: xml.replace(/<layer\b(?:"[^"]*"|[^">])*>/g, (tag) => (tag.includes(mark) ? tag.replace(/\btop_z="([^"]*)"/, (_m, z) => `top_z="${top(parseFloat(z))}"`) : tag)),
    swaps: swaps.map((s) => ({ ...s, z: top(s.z), label: s.label.replace(/@ [\d.]+mm$/, `@ ${Math.round(top(s.z) * 100) / 100}mm`) })),
  };
}

/** What a band plan itself has to say. */
export function bandNotes(plan: { instructions: SwapInstruction[]; wrong: string[]; tied: string[] }, span: LayerSpan | null | undefined, layerHeight = 0.2): Pick<OwnStops, "wrong" | "rough" | "tied"> {
  if (!plan.instructions.length) return {};
  return { ...(plan.wrong.length ? { wrong: plan.wrong } : {}), ...(span?.some((h) => Math.abs(h - layerHeight) > 1e-6) ? { rough: true as const } : {}), ...(plan.tied.length ? { tied: plan.tied } : {}) };
}

// ── One nozzle ────────────────────────────────────────────────────────────────────────────────────
// A single-nozzle printer (an Ender, an A1 without AMS) has one filament path, so a file that changes
// filament BY HEIGHT keeps its colours only as pauses: every tool change (type 2) becomes a pause
// (type 1) at that height, which Bambu Studio and OrcaSlicer write as the printer preset's own pause
// command; the person swaps the filament while it waits. What the printer then does with that pause is its firmware's business: the
// page says "pauses in the file — check on your printer", and nothing here claims more (Dev Hub,
// 2026-12-03). A colour change to the colour already loaded is dropped.

/**
 * Rewrite a custom_gcode_per_layer.xml for one nozzle. `colours`: the source slots' colours (0-based);
 * `firstSlot`: the source slot printing at the bottom (1-based). Returns the XML, the swap list for the
 * page, and the slot loaded first. Non-tool-change layers (pauses, custom G-code) are kept as they are.
 */
export function singleNozzleColourChanges(
  xml: string,
  colours: string[],
  firstSlot = 1,
): { xml: string; instructions: SwapInstruction[] } {
  const instructions: SwapInstruction[] = [];
  let loaded = firstSlot;
  const colourOf = (slot: number, attr?: string) => (attr && attr.trim() ? attr : colours[slot - 1] ?? "");
  const out = xml.replace(/<layer\b([^>]*?)\/?>/g, (raw, attrText: string) => {
    const attrs: Record<string, string> = {};
    for (const a of attrText.matchAll(/(\w+)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = a[2];
    if (attrs.type !== "2") return raw;
    const slot = parseInt(attrs.extruder ?? "0", 10);
    if (!(slot >= 1) || slot === loaded) return "";
    const z = parseFloat(attrs.top_z);
    const toColour = colourOf(slot, attrs.color);
    instructions.push({
      z: Number.isFinite(z) ? z : 0,
      toolhead: 1,
      fromSlot: loaded,
      toSlot: slot,
      fromColour: colours[loaded - 1] ?? "",
      toColour,
      label: `Z ${Number.isFinite(z) ? z.toFixed(2) : "?"} mm: change to ${toColour || `filament ${slot}`}`,
    });
    loaded = slot;
    // A pause (type 1), not a colour change (type 0): sliced from the CLI, Bambu Studio 2.9.2 and
    // OrcaSlicer 2.5.3 left a colour change on the loaded extruder as an empty block, while a pause
    // becomes the printer preset's own pause command (Bambu "M400 U1", Creality "PAUSE").
    return layerXml({ ...attrs, type: "1", extruder: "1", color: toColour, extra: `Change filament to ${toColour || `filament ${slot}`}`, gcode: "" });
  });
  return { xml: out, instructions };
}
