// A PrusaSlicer project for another Prusa, or for the same one. Run: `npm test`.
//
// It used to rename the preset and keep the old printer's start, end and tool-change G-code and limits,
// drop Slic3r_PE_model.config (so holes, modifiers and support blockers became solid parts), and ignore
// a colour reduction (Dec 2026 review, A4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, analyzeThreeMF, type CleanTarget, type CleanOpts } from "./convert.ts";
import { MACHINES, prusaPickFirst } from "./targets.ts";
import { encodeSolidPaint, remapPaintCode } from "./paint.ts";

const COLOURS = ["#FF0000", "#00FF00", "#0000FF", "#FFFFFF", "#000000"];
const INI = `; printer_model = XL5IS\n; printer_settings_id = Original Prusa XL - 5T Input Shaper 0.4 nozzle\n; nozzle_diameter = 0.4,0.4,0.4,0.4,0.4\n; extruder_colour = ${COLOURS.join(";")}\n; filament_colour = ${COLOURS.join(";")}\n; filament_type = PLA;PLA;PLA;PLA;PLA\n; start_gcode = M862.3 P \\"XL\\"\n; toolchange_gcode = XL TOOLCHANGE\n; layer_height = 0.15\n`;
const face = (n: number) => `<triangle v1="0" v2="1" v3="2"${n ? ` slic3rpe:mmu_segmentation="${encodeSolidPaint(n)}"` : ""}/>`;
const MODEL = `<?xml version="1.0"?><model unit="millimeter" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><metadata name="Application">PrusaSlicer-2.9.2</metadata><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/></vertices><triangles>${[1, 2, 3, 4, 5, 0, 0, 0].map(face).join("")}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 180 180 0"/></build></model>`;
const vol = (n: number, type: string, ext?: number) => `<volume firstid="${n}" lastid="${n}"><metadata type="volume" key="volume_type" value="${type}"/>${ext == null ? "" : `<metadata type="volume" key="extruder" value="${ext}"/>`}</volume>`;
const PARTS = `<config><object id="1" instances_count="1"><metadata type="object" key="fill_density" value="40%"/>${vol(0, "ModelPart", 0)}${vol(5, "NegativeVolume")}${vol(6, "SupportBlocker")}${vol(7, "ParameterModifier", 5)}</object></config>`;
const GCODES = `<custom_gcodes_per_print_z bed_idx="0"><code print_z="2" type="2" extruder="5" color="#000000" extra="" gcode="tool_change"/><code print_z="4" type="1" extruder="5" color="" extra="" gcode="M601"/><mode value="MultiAsSingle"/></custom_gcodes_per_print_z>`;
const NAMES = { model: "3D/3dmodel.model", ini: "Metadata/Slic3r_PE.config", parts: "Metadata/Slic3r_PE_model.config", gcodes: "Metadata/Prusa_Slicer_custom_gcode_per_print_z.xml", tower: "Metadata/Prusa_Slicer_wipe_tower_information.xml", ranges: "Metadata/Prusa_Slicer_layer_config_ranges.xml" };
const source = () => new File([zipSync({
  [NAMES.model]: strToU8(MODEL), [NAMES.ini]: strToU8(INI), [NAMES.parts]: strToU8(PARTS), [NAMES.gcodes]: strToU8(GCODES),
  [NAMES.tower]: strToU8(`<wipe_tower_information bed_idx="0" position_x="300" position_y="300" rotation_deg="0"/>`),
  [NAMES.ranges]: strToU8(`<objects><object id="1"><range min_z="0" max_z="1"><option opt_key="extruder">5</option></range></object></objects>`),
}) as BlobPart], "xl.3mf");
async function run(target: string, opts?: CleanOpts) {
  const r = await cleanThreeMF(source(), target as CleanTarget, opts);
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  return { r, e, text: (k: keyof typeof NAMES) => (e[NAMES[k]] ? strFromU8(e[NAMES[k]]) : null) };
}
const states = (xml: string) => [...xml.matchAll(/mmu_segmentation="([^"]*)"/g)].map((m) => {
  let s = 0;
  remapPaintCode(m[1], (x) => (s = x));
  return s;
});

test("another Prusa with room for every filament: the old printer's settings go, everything else is untouched", async () => {
  const { r, text } = await run("prusa-mk4s-mmu3");
  assert.equal(text("ini"), null, "no settings file: a partial one prints with bare defaults");
  assert.equal(text("tower"), null, "the tower's place on the old bed");
  assert.equal(text("model"), MODEL);
  assert.equal(text("parts"), PARTS, "holes, blockers, modifiers and part settings stay what they are");
  assert.equal(r.prusaPickFirst, true);
  assert.equal(r.preserved, false);
});

test("fewer tools: paint, parts, modifiers, ranges and tool changes all move with their colour", async () => {
  const assign = [1, 0, 1, 0, 0]; // red → 2, green → 1, blue → 2, white → 1, black → 1
  const { r, text } = await run("prusa-xl-2t", { slots: ["#00FF00", "#FF0000"], assign });
  assert.equal(r.reduced, true);
  assert.deepEqual(states(text("model")!), [2, 1, 2, 1, 1]);
  const parts = text("parts")!;
  // The object named no filament, so it printed with 1, which is now tool 2.
  assert.match(parts, /<object id="1"[^>]*>\s*<metadata type="object" key="extruder" value="2"\/>/);
  assert.match(parts, /value="ParameterModifier"\/><metadata type="volume" key="extruder" value="1"/);
  assert.match(parts, /value="ModelPart"\/><metadata type="volume" key="extruder" value="0"/, "0 still means the object's");
  assert.match(text("ranges")!, /"extruder">1</);
  assert.match(text("gcodes")!, /type="2" extruder="1"/);
});

test("fewer tools without an assignment: colours are merged by themselves", async () => {
  const { r, text } = await run("prusa-xl-2t");
  assert.equal(r.reduced, true);
  assert.ok(states(text("model")!).every((s) => s === 1 || s === 2));
});

test("one tool: a tool change by height becomes a stop for a colour change; a pause stays", async () => {
  const { text } = await run("prusa-mk4s");
  const g = text("gcodes")!;
  assert.match(g, /print_z="2" type="0" extruder="1"[^>]*gcode="M600"/);
  assert.match(g, /print_z="4" type="1" extruder="1"[^>]*gcode="M601"/);
  assert.match(g, /mode value="SingleExtruder"/);
  assert.ok(states(text("model")!).every((s) => s === 1));
});

test("the same printer keeps the whole project; an edited colour is written into it", async () => {
  const same = await run("prusa-xl-5t");
  assert.equal(same.text("ini"), INI);
  assert.equal(same.text("parts"), PARTS);
  assert.ok(same.text("tower"));
  assert.equal(same.r.prusaPickFirst, undefined);
  const slots = ["#123456", ...COLOURS.slice(1)];
  const edited = await run("prusa-xl-5t", { slots, assign: [0, 1, 2, 3, 4] });
  assert.equal(edited.text("ini"), INI.replaceAll("#FF0000", "#123456"));
  assert.equal(edited.text("model"), MODEL);
  // Filaments moved to other tools: its per-filament settings would now belong to the wrong ones.
  const moved = await run("prusa-xl-5t", { slots: [COLOURS[1], COLOURS[0], ...COLOURS.slice(2)], assign: [1, 0, 2, 3, 4] });
  assert.equal(moved.text("ini"), null);
  assert.equal(moved.r.prusaPickFirst, true);
  assert.deepEqual(states(moved.text("model")!), [2, 1, 3, 4, 5]);
});

test("the page knows before converting which files leave the printer to the person", async () => {
  const a = await analyzeThreeMF(source());
  assert.equal(a.prusaModel, "XL5IS");
  assert.equal(prusaPickFirst(MACHINES["prusa-xl-5t"], a), false);
  assert.equal(prusaPickFirst(MACHINES["prusa-mk4s"], a), true);
  assert.equal(prusaPickFirst(MACHINES["prusa-xl-5t"]), true, "an unknown file");
  assert.equal(prusaPickFirst(MACHINES["bambu-a1"], a), false);
});
