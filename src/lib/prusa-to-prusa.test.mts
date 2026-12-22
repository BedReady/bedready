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
  assert.doesNotMatch(text("tower") ?? "", /"300"/, "the tower's place on the old bed");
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
  assert.match(g, /print_z="4" type="1" extruder="1"[^>]*gcode=""/); // the printer's own pause command is the slicer's to write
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

// ── Where it lands (PrusaSlicer centres a file without settings, and its tower defaults to 180,140) ──

const towerOf = (xml: string | null) => (xml ? [...xml.matchAll(/position_[xy]="([^"]+)"/g)].map((m) => +m[1]) : null);

test("the purge tower is written beside the centred model, not inside it", async () => {
  // The model is 9 × 9 mm: centred on the 360 mm bed it ends at 184.5, so 180,140 would sit under it.
  const { r, text } = await run("prusa-xl-2t");
  assert.deepEqual(towerOf(text("tower")), [194.5, 150]);
  assert.ok(!r.prusaNotes?.includes("warnPrusaArrange"));
  assert.equal((await run("prusa-mk4s")).text("tower"), null, "one tool prints no tower");
});

test("Bambu: several plates ask for Arrange and get no tower place; one plate gets one", async () => {
  const box = `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="40" y="0" z="0"/><vertex x="0" y="40" z="9"/></vertices><triangles><triangle v1="0" v2="1" v3="2" paint_color="8"/></triangles></mesh>`;
  const make = (plates: number) => {
    const ids = Array.from({ length: plates }, (_, i) => i + 1);
    return new File([zipSync({
      "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.00.00.00</metadata><resources>${ids.map((i) => `<object id="${i}" type="model">${box}</object>`).join("")}</resources><build>${ids.map((i) => `<item objectid="${i}" transform="1 0 0 0 1 0 0 0 1 ${100 + (i - 1) * 307.2} 100 0"/>`).join("")}</build></model>`),
      "Metadata/model_settings.config": strToU8(`<config>${ids.map((i) => `<object id="${i}"><metadata key="extruder" value="1"/><part id="${i}" subtype="normal_part"/></object>`).join("")}${ids.map((i) => `<plate><metadata key="plater_id" value="${i}"/><model_instance><metadata key="object_id" value="${i}"/><metadata key="instance_id" value="0"/></model_instance></plate>`).join("")}</config>`),
      "Metadata/project_settings.config": strToU8(JSON.stringify({ filament_colour: ["#FF0000", "#0000FF"], filament_type: ["PLA", "PLA"], printable_area: ["0x0", "256x0", "256x256", "0x256"] })),
    }) as BlobPart], "p.3mf");
  };
  const go = async (n: number) => {
    const r = await cleanThreeMF(make(n), "prusa-xl-5t");
    const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
    return { r, tower: towerOf(e[NAMES.tower] ? strFromU8(e[NAMES.tower]) : null) };
  };
  const one = await go(1), two = await go(2);
  assert.ok(!one.r.prusaNotes?.includes("warnPrusaArrange"));
  assert.deepEqual(one.tower, [210, 150]);
  assert.ok(two.r.prusaNotes?.includes("warnPrusaArrange"));
  assert.equal(two.tower, null);
});

// ── Notes and stale settings (review of #214) ───────────────────────────────────────────────────
const meta = (k: string, v: string | number, type = "object") => `<metadata type="${type}" key="${k}" value="${v}"/>`;
type Box = { id: number; at: [number, number, number]; size: [number, number, number]; vols?: string; head?: string };
/** Boxes as single-part objects, 12 triangles each. */
function project(boxes: Box[], ini: string | null = INI, parts = true) {
  const tri = [[0, 1, 3], [0, 3, 2], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 3, 7], [1, 7, 5]];
  const obj = (b: Box) => `<object id="${b.id}" type="model"><mesh><vertices>${[0, 1, 2, 3, 4, 5, 6, 7].map((c) => `<vertex x="${(c & 1) * b.size[0]}" y="${((c >> 1) & 1) * b.size[1]}" z="${(c >> 2) * b.size[2]}"/>`).join("")}</vertices><triangles>${tri.map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join("")}</triangles></mesh></object>`;
  const files: Record<string, Uint8Array> = {
    [NAMES.model]: strToU8(`<?xml version="1.0"?><model unit="millimeter" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><resources>${boxes.map(obj).join("")}</resources><build>${boxes.map((b) => `<item objectid="${b.id}" transform="1 0 0 0 1 0 0 0 1 ${b.at.join(" ")}"/>`).join("")}</build></model>`),
  };
  if (ini) files[NAMES.ini] = strToU8(ini);
  if (parts) files[NAMES.parts] = strToU8(`<config>${boxes.map((b) => `<object id="${b.id}" instances_count="1">${meta("name", "box")}${b.head ?? ""}${b.vols ?? `<volume firstid="0" lastid="11">${meta("volume_type", "ModelPart", "volume")}</volume>`}</object>`).join("")}</config>`);
  return (extra: Record<string, string> = {}) => new File([zipSync({ ...files, ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, strToU8(v)])) }) as BlobPart], "p.3mf");
}
const box = (id: number, at: Box["at"], size: Box["size"], more: Partial<Box> = {}): Box => ({ id, at, size, ...more });
const notes = async (f: File, target = "prusa-mk4s-mmu3") => (await cleanThreeMF(f, target as CleanTarget)).prusaNotes ?? [];
const cube = [box(1, [100, 100, 0], [20, 20, 20])];

test("a file whose settings are not the printer's own is never kept as that printer's", async () => {
  const full = INI + `; printer_notes = PRINTER_VENDOR_PRUSA3D\\nPRINTER_MODEL_XLIS\n`;
  const stale: [string, string, boolean][] = [
    ["a name and no start G-code (Bambu → Prusa, 0.6.21)", `; generated by BedReady for Prusa XL 5T\n; printer_model = XL5IS\n; extruder_colour = ${COLOURS.join(";")}\n`, false],
    ["the old printer's settings renamed (Prusa → Prusa, 0.6.21)", full, false],
    ["the first, saved again by PrusaSlicer", INI.replace(/start_gcode = .*/, "start_gcode = G28 ; home all axes\\nG1 Z5 F5000 ; lift nozzle\\n"), true],
    ["the second, saved again by PrusaSlicer", full.replace("PRINTER_MODEL_XLIS", "PRINTER_MODEL_MK3"), true],
  ];
  for (const [what, ini, parts] of stale) {
    const f = project(cube, ini, parts);
    const r = await cleanThreeMF(f(), "prusa-xl-5t");
    const names = Object.keys(unzipSync(new Uint8Array(await r.blob.arrayBuffer())));
    assert.ok(!names.includes(NAMES.ini), what);
    assert.deepEqual(r.prusaNotes?.slice(0, 2), ["warnPrusaPickFirst", "warnPrusaStale"], what);
    const a = await analyzeThreeMF(f());
    assert.equal(a.prusaStale, true, what);
    assert.equal(prusaPickFirst(MACHINES["prusa-xl-5t"], a), true, what);
  }
  const good = await cleanThreeMF(project(cube, full)(), "prusa-xl-5t");
  assert.equal(good.prusaPickFirst, undefined, "a real XL project is kept whole");
  assert.equal(good.prusaNotes, undefined);
});

test("colours moved to other tools: the page says so before converting", () => {
  const src = { flavour: "prusa" as const, prusaModel: "XL5IS" };
  assert.equal(prusaPickFirst(MACHINES["prusa-xl-5t"], src), false);
  assert.equal(prusaPickFirst(MACHINES["prusa-xl-5t"], src, true), true);
});

test("no room for the purge tower: the person is told to move it", async () => {
  const wide = project([box(1, [0, 0, 0], [240, 200, 20])]);
  assert.ok((await notes(wide())).includes("warnPrusaTower"));
  assert.ok(!(await notes(project(cube)())).includes("warnPrusaTower"), "room beside it");
  assert.ok(!(await notes(wide(), "prusa-mk4s")).includes("warnPrusaTower"), "one tool prints no tower");
});

test("a model sunk into the bed is mentioned; a sunk modifier or hole is not", async () => {
  assert.ok((await notes(project([box(1, [100, 100, -5], [20, 20, 20])])())).includes("warnPrusaSunk"));
  assert.ok(!(await notes(project(cube)())).includes("warnPrusaSunk"));
  // Triangles 0-1 are the z = 0 face: as a hole they print nothing, but the walls still reach down.
  const kind = (t: string) => `<volume firstid="0" lastid="11">${meta("volume_type", t, "volume")}</volume>`;
  assert.ok(!(await notes(project([box(1, [100, 100, -5], [20, 20, 20], { vols: kind("NegativeVolume") })])())).includes("warnPrusaSunk"));
});

test("the multiple-heights question is announced only when PrusaSlicer asks it", async () => {
  const ask = async (b: Box[]) => (await notes(project(b)())).includes("warnPrusaHeights");
  const under = box(1, [100, 100, 0], [20, 20, 20]), on = box(2, [100, 100, 20], [20, 20, 5]);
  assert.equal(await ask([under, on]), true, "touching");
  assert.equal(await ask([under, box(2, [150, 100, 0], [20, 20, 5])]), false, "apart");
  assert.equal(await ask([under]), false, "one object");
  const two = `<volume firstid="0" lastid="5">${meta("volume_type", "ModelPart", "volume")}</volume><volume firstid="6" lastid="11">${meta("volume_type", "ModelPart", "volume")}</volume>`;
  assert.equal(await ask([{ ...under, vols: two }, on]), false, "an object of two parts");
  assert.equal(await ask([{ ...under, head: meta("fill_density", "40%") + meta("perimeters", 4) }, on]), false, "an object with settings of its own");
});

test("one tool: a change away from the filament the object starts on is a colour stop", async () => {
  const x = `<custom_gcodes_per_print_z bed_idx="0"><code print_z="2" type="2" extruder="1" color="#FF0000" extra="" gcode="tool_change"/><mode value="MultiAsSingle"/></custom_gcodes_per_print_z>`;
  const stops = async (head: string) => {
    const r = await cleanThreeMF(project([box(1, [100, 100, 0], [20, 20, 20], { head })])({ [NAMES.gcodes]: x }), "prusa-mk4s");
    const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
    return (strFromU8(e[NAMES.gcodes] ?? new Uint8Array()).match(/<code /g) ?? []).length;
  };
  assert.equal(await stops(meta("extruder", 3)), 1);
  assert.equal(await stops(meta("extruder", 1)), 0, "already loaded");
});
