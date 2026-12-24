// buildBandSwapPlan tests — turning a detectColorBands result into a manual filament-swap plan for the
// 4-head U1. Validates: ≤4 colours need no manual swap (toolchanger covers them), >4 colours produce
// swaps at the right height, and repeated colours reuse their head instead of re-swapping. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { detectColorBands } from "./color-bands.ts";
import { pausesOnChanges, bandSpoolsStay, bandNotes, buildBandSwapPlan, insertSwapPauses } from "./swap-pauses.ts";

const PALETTE = ["#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff", "#00ffff"]; // states 1..6
const band = (state: number, z0: number, z1: number) => ({ state, z0, z1 });

test("2 colours → no manual swaps (both ride the toolheads)", () => {
  const { instructions, headOf } = buildBandSwapPlan([band(1, 0, 5), band(2, 5, 10)], PALETTE, "M600", 0.2);
  assert.equal(instructions.length, 0);
  assert.equal(headOf.get(1), 0);
  assert.equal(headOf.get(2), 1);
});

test("4 colours → still no manual swaps (exactly fills 4 heads)", () => {
  const bands = [band(1, 0, 4), band(2, 4, 8), band(3, 8, 12), band(4, 12, 16)];
  const { instructions } = buildBandSwapPlan(bands, PALETTE, "M600", 0.2);
  assert.equal(instructions.length, 0);
});

test("repeated colour (red, blue, red) → 0 swaps: each colour keeps its own head", () => {
  const bands = [band(1, 0, 5), band(2, 5, 10), band(1, 10, 15)];
  const { instructions } = buildBandSwapPlan(bands, PALETTE, "M600", 0.2);
  assert.equal(instructions.length, 0);
});

test("5 distinct colours → 1 manual swap, on the first layer of the 5th band", () => {
  const bands = [band(1, 0, 4), band(2, 4, 8), band(3, 8, 12), band(4, 12, 16), band(5, 16, 20)];
  const { instructions } = buildBandSwapPlan(bands, PALETTE, "M600", 0.2);
  assert.equal(instructions.length, 1);
  const s = instructions[0];
  assert.equal(s.toSlot, 5); // load the 5th colour
  assert.equal(s.toColour, "#ff00ff"); // state 5 → PALETTE[4]
  assert.equal(s.z, 16.2); // the top of the first layer in the new color
  assert.equal(s.toolhead, 1); // reused head 0 (1-based)
});

test("6 distinct colours → 2 manual swaps", () => {
  const bands = [1, 2, 3, 4, 5, 6].map((s, i) => band(s, i * 4, i * 4 + 4));
  const { instructions } = buildBandSwapPlan(bands, PALETTE, "M600", 0.2);
  assert.equal(instructions.length, 2);
});

test("customGcodeXml: one M600 pause layer per swap height, valid custom_gcode file", () => {
  const bands = [band(1, 0, 4), band(2, 4, 8), band(3, 8, 12), band(4, 12, 16), band(5, 16, 20)];
  const { customGcodeXml } = buildBandSwapPlan(bands, PALETTE, "M600", 0.2);
  assert.match(customGcodeXml, /<custom_gcodes_per_layer>/);
  assert.match(customGcodeXml, /type="1"[^>]*gcode="M600"/);
  assert.equal((customGcodeXml.match(/<layer\b/g) ?? []).length, 1); // one swap → one pause layer
  assert.match(customGcodeXml, /top_z="16\.2"/); // the layer from 16 to 16.2
});

test("baseState seeds head 0 so unpainted faces stay correct", () => {
  // Bottom band is colour 3 (not the base). Force base colour 1 onto head 0.
  const bands = [band(3, 0, 5), band(1, 5, 10)];
  const { headOf } = buildBandSwapPlan(bands, PALETTE, "M600", 0.2, 1);
  assert.equal(headOf.get(1), 0); // base colour → head 0 (slot 1)
  assert.equal(headOf.get(3), 1);
});

// Shared with Khayt: where the pauses stand and which spools they name. `heads`: slot → head (from 1).
type Lines = { heads: Record<string, number>; startSlots?: number[]; lines: [z: number, slot: number][]; expect: unknown };
type Bands = { bands: [state: number, z0: number, z1: number][]; base?: number; span?: [number, number]; strays?: [state: number, z0: number, z1: number][]; layerHeight: number; firstLayer?: number; own?: unknown; expect: unknown };
const shared = JSON.parse(readFileSync(new URL("./swap-plan-vectors.json", import.meta.url), "utf8")) as { byHeight: (Lines & { name: string })[]; bands: (Bands & { name: string })[] };
const said = (s: { z: number; toolhead: number; fromSlot: number; toSlot: number }[]) => s.map((x) => [x.z, x.toolhead, x.fromSlot, x.toSlot]);
for (const v of shared.byHeight) test(`swap plan: ${v.name}`, () => {
  const xml = `<custom_gcodes_per_layer><plate><plate_info id="1"/>${v.lines.map(([z, slot]) => `<layer top_z="${z}" type="2" extruder="${slot}" color="" extra="" gcode="tool_change"/>`).join("")}</plate></custom_gcodes_per_layer>`;
  const r = insertSwapPauses(xml, new Map(Object.entries(v.heads).map(([s, h]) => [Number(s), h - 1])), [], "M600", v.startSlots);
  assert.deepEqual(said(r.instructions), v.expect);
  const tops = [...r.xml.matchAll(/top_z="([\d.]+)" type="1"/g)].map((m) => Number(m[1])).sort((a, b) => a - b); // the slicers sort them
  assert.deepEqual(tops, [...new Set(r.instructions.map((s) => s.z))], "one stop for each height");
});
for (const v of shared.bands) test(`band plan: ${v.name}`, () => {
  const at = ([state, z0, z1]: [number, number, number]) => ({ state, z0, z1 });
  const r = buildBandSwapPlan(v.bands.map(at), PALETTE, "M600", v.layerHeight, v.base, undefined, { firstLayer: v.firstLayer, span: v.span, strays: v.strays?.map(at) });
  assert.deepEqual(said(r.instructions), v.expect);
});

test("walls, infill or supports in a filament of their own: no band swap on their head", () => {
  const five = [1, 2, 3, 4, 5].map((s, i) => band(s, i * 4, i * 4 + 4)); // 5 takes head 1
  assert.deepEqual([[], [2], [4], [1], [5], [6], [2, 1]].map((slots) => bandSpoolsStay({ bands: five }, 1, slots)), [true, true, true, false, false, false, false]);
  assert.equal(bandSpoolsStay({ bands: five.slice(0, 4) }, 1, [6]), true, "no swap at all");
  const from2 = [2, 3, 4, 5, 6].map((s, i) => band(s, i * 4, i * 4 + 4));
  assert.deepEqual([1, 3].map((slot) => bandSpoolsStay({ bands: from2 }, 1, [slot])), [false, true], "filament 1 prints nothing: its head holds 3");
});

test("printed with other layers, a pause goes to the layer its change starts on", () => {
  const xml = `<layer top_z="9.9" type="1" gcode="MARK"/><layer top_z="9.9" type="2" extruder="5"/>`;
  const swaps = [{ z: 9.9, toolhead: 1, fromSlot: 1, toSlot: 5, fromColour: "", toColour: "", label: "T1: ? → ? @ 9.9mm" }];
  const at = (firstLayer: number, layerHeight: number) => { const r = pausesOnChanges(xml, swaps, "MARK", { firstLayer, layerHeight }); return [...[...r.xml.matchAll(/top_z="([^"]*)"/g)].map((m) => Number(m[1])), r.swaps[0].z, r.swaps[0].label.split("@ ")[1]]; };
  assert.deepEqual(at(0.3, 0.2), [9.9, 9.9, 9.9, "9.9mm"], "the layers it was made with");
  assert.deepEqual(at(0.25, 0.2), [10.05, 9.9, 10.05, "10.05mm"]); // 9.85 is nearer, the change is made at 10.05
  assert.deepEqual(at(0.2, 0.28), [10, 9.9, 10, "10mm"]);
});

/** Upright faces: [state, bottom, top]. */
const wall = (...faces: [number, number, number][]) => detectColorBands(Float32Array.from(faces.flatMap(([, a, b]) => [0, 0, a, 10, 0, a, 0, 0, b, 10, 0, a, 10, 0, b, 0, 0, b])), Uint8Array.from(faces.flatMap(([s]) => [s, s])), 1);

test("a band begins where its faces do, not at the slice they fall in", () => {
  assert.deepEqual(wall([1, 0, 3.27], [2, 3.27, 8]).bands.map((b) => Math.round(b.z0 * 1000) / 1000), [0, 3.27]);
});

test("color outside its bands is named only when its spool is off the head", () => {
  const stripes = ([1, 2, 3, 4, 5] as const).map((s, i): [number, number, number] => [s, i * 10, i * 10 + 10]);
  const wrong = (...more: [number, number, number][]) => {
    const p = wall(...stripes, ...more);
    assert.ok(p.banded);
    return buildBandSwapPlan(p.bands, PALETTE, "M600", 0.2, 1, undefined, { strays: p.strays }).wrong;
  };
  assert.deepEqual(wrong(), []);
  assert.deepEqual(wrong([2, 44, 45]), [], "color 2 still has its spool on head 2");
  assert.deepEqual(wrong([1, 44, 45]), ["44"], "head 1 holds color 5 by then");
  assert.deepEqual(wrong([5, 12, 13]), ["12"], "head 1 holds color 1 until 40 mm");
});

test("a color that starts in the middle of a layer: the pause stays on that layer, and its height is told", () => {
  // Sliced: 2.15 and 6.55 start a layer later, 4.35, 8.75 and 10.15 on this one. The pause is never late.
  const plan = (z: number, firstLayer: number, layerHeight = 0.2, span?: [number, number]) => {
    const r = buildBandSwapPlan([band(1, 0, 0.6), band(2, 0.6, 1), band(3, 1, 1.4), band(4, 1.4, 1.8), band(5, z, z + 4)], PALETTE, "M600", layerHeight, 1, undefined, { firstLayer, span });
    return [r.instructions[0].z, r.tied, bandNotes(r, span, layerHeight)];
  };
  for (const [z, top] of [[2.15, 2.25], [4.35, 4.45], [6.55, 6.65], [8.75, 8.85], [10.15, 10.25]]) assert.deepEqual(plan(z, 0.25), [top, [`${top}`], { tied: [`${top}`] }], `${z}`);
  assert.deepEqual(plan(10.1, 0.2), [10.2, ["10.2"], { tied: ["10.2"] }]);
  assert.deepEqual(plan(10.08, 0.2, 0.08), [10.12, ["10.12"], { tied: ["10.12"] }]);
  for (const [z, top] of [[10, 10.2], [10.09, 10.2], [10.0999, 10.2], [10.1001, 10.4], [10.11, 10.4]]) assert.deepEqual(plan(z, 0.2), [top, [], {}], `${z}`);
  // Uneven layers have a note of their own.
  assert.deepEqual(plan(10.1, 0.2, 0.2, [0.08, 0.2])[1], []);
  // A color that changes heads without a pause needs none.
  assert.deepEqual(buildBandSwapPlan([band(1, 0, 10.1), band(2, 10.1, 20)], PALETTE, "M600", 0.2).tied, []);
});
