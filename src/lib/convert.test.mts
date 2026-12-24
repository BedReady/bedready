// Converter regression suite. Run: `npm test` (tsx --test).
// Fixtures are built in-memory with fflate so the suite is self-contained (no external .3mf files).
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { plateColumns } from "./plate-grid";
import { layoutOnBed, bambuCompat, cleanThreeMF, analyzeThreeMF, convertWarnings, warningTextEn, filamentPresetId, reduceColors, subsetThreeMF, reassignPlates, detectProfile, safeUnzip, ThreeMFError, textEntryTooLarge, MAX_TEXT_ENTRY, type Analysis } from "./convert.ts";
import { readFile } from "node:fs/promises";
import { remapPaintCode, dominantState, encodeSolidPaint } from "./paint.ts";
import { U1, u1NozzleVariant, type Machine } from "./targets.ts";
import { mixRgb } from "./filament-mixer.ts";
import { singleNozzleColourChanges } from "./swap-pauses.ts";
import { bestMix, bestPhysicalSet, materialFromPresetName, meshVolume, tallyPaintUsage } from "./convert.ts";
import { parseStl, stlTo3MF } from "./stl.ts";

// ---------- fixtures ----------
function file3mf(entries: Record<string, string>): File {
  const z = zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)])), { level: 0 });
  return new File([z as BlobPart], "test.3mf");
}
function project(o: Record<string, unknown> = {}): string {
  return JSON.stringify({
    printer_settings_id: "Bambu Lab P1S 0.4 nozzle",
    printable_area: ["0x0", "256x0", "256x256", "0x256"],
    filament_colour: ["#000000", "#FFFFFF"],
    filament_type: ["PLA", "PLA"],
    ...o,
  });
}
const MESH = `<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles>`;
const model = (extra = "", build = `<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build>`) =>
  `<?xml version="1.0"?><model><resources><object id="1"><mesh>${MESH}</mesh></object></resources>${extra}${build}</model>`;

async function cfgOf(blob: Blob): Promise<Record<string, unknown>> {
  const e = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const ps = Object.entries(e).find(([p]) => p.toLowerCase().endsWith("project_settings.config"));
  return ps ? JSON.parse(strFromU8(ps[1])) : {};
}
const analysis = (o: Partial<Analysis>): Analysis =>
  ({ colors: [], types: [], painted: false, maxSlot: 0, encoding: "simple", usage: [], ...o });

// ---------- paint codec ----------
test("paint codec: identity remap is stable", () => {
  for (const code of ["4", "0C", "8", "10"]) {
    const round = remapPaintCode(code, (s) => s);
    // re-decoding the round-tripped code yields the same dominant state
    assert.equal(dominantState(round), dominantState(code));
  }
});
test("paint codec: remap changes the leaf state", () => {
  const code = "4"; // a painted state
  const remapped = remapPaintCode(code, (s) => (s === 0 ? 0 : s + 1));
  assert.notEqual(dominantState(remapped), 0);
});

// ---------- reduceColors ----------
test("reduceColors collapses >4 to exactly 4 and maps every source", () => {
  const hexes = ["#FF0000", "#FE0000", "#00FF00", "#0000FF", "#FFFFFF", "#000000"];
  const r = reduceColors(hexes, [100, 1, 100, 100, 100, 100]); // 2nd is least-used, near red
  assert.equal(r.colors.length, 4);
  assert.equal(r.map.length, hexes.length);
  assert.ok(r.map.every((m) => m >= 0 && m < 4));
  // the rarely-used near-duplicate red should fold into the red group
  assert.equal(r.map[1], r.map[0]);
});
test("filament mixer matches the slicer's golden value", () => {
  // From filament_mixer_model.h: lerp(0,33,133, 252,211,0, 0.5) → (47,141,56)
  assert.deepEqual(mixRgb([0, 33, 133], [252, 211, 0], 0.5), [47, 141, 56]);
  assert.deepEqual(mixRgb([10, 20, 30], [200, 100, 50], 0), [10, 20, 30]); // t=0 → c1
  assert.deepEqual(mixRgb([10, 20, 30], [200, 100, 50], 1), [200, 100, 50]); // t=1 → c2
});
test("bestMix: exact mix resolves to its components; pure stays pure", () => {
  const bases = ["#002185", "#FCD300", "#FF0000", "#FFFFFF"]; // blue, yellow, red, white
  const green = bestMix("#2F8D38", bases); // == mix(blue, yellow, 0.5)
  assert.ok(green.deltaE < 1);
  assert.deepEqual([green.a, green.b].sort(), [1, 2]); // blue + yellow
  assert.equal(green.mixBPercent, 50);
  const pure = bestMix("#FCD300", bases);
  assert.equal(pure.a, pure.b); // a pure colour beats any mix
  assert.ok(pure.deltaE < 1);
});
test("reduceColors: a pinned colour is protected from merging", () => {
  const hexes = ["#FF0000", "#FE0000", "#00FF00", "#0000FF", "#FFFF00"];
  const usage = [100, 100, 100, 100, 1]; // yellow is least-used → normally merged away
  assert.ok(!reduceColors(hexes, usage).colors.includes("#FFFF00"));
  const pinned = reduceColors(hexes, usage, [4]); // pin yellow
  assert.equal(pinned.colors.length, 4);
  assert.ok(pinned.colors.includes("#FFFF00")); // survives; a more-used colour merges instead
});

// ---------- convertWarnings ----------
test("convertWarnings: mixed materials -> tower adhesion warn", () => {
  const w = convertWarnings(analysis({ types: ["PLA", "PETG"], colors: ["#000", "#fff"] }));
  const hit = w.find((x) => x.key === "warnMixedFilaments");
  assert.ok(hit && hit.level === "warn");
  assert.equal(hit!.params?.families, "PLA + PETG");
});
test("convertWarnings: painted -> edit-fragility info; >4 -> reduce/M600 info", () => {
  const painted = convertWarnings(analysis({ types: ["PLA"], painted: true, colors: ["#000"] }));
  assert.ok(painted.some((x) => x.key === "warnPaintedEdits"));
  const over4 = convertWarnings(analysis({ types: ["PLA"], colors: ["a", "b", "c", "d", "e"], encoding: "by-layer", swapPauses: true }));
  const o = over4.find((x) => x.key === "warnOverFourByLayer");
  assert.ok(o, "by-layer >4 should offer the M600 route");
  assert.equal(o!.params?.count, 5);
  // Non-by-layer files can't use M600 pauses, so they get the plain merge sentence.
  const merge = convertWarnings(analysis({ types: ["PLA"], colors: ["a", "b", "c", "d", "e"] }));
  assert.ok(merge.some((x) => x.key === "warnOverFourMerge"));
});

// The reason this file changed shape: these warnings used to be English sentences built inside
// lib/, which has no locale. They shipped untranslated in all 6 non-English locales while the page
// around them was translated. Keys can drift from messages/ silently, so pin both directions.
test("every warning key exists in messages/en.json and renders in English", async () => {
  const en = JSON.parse(await readFile(new URL("../../messages/en.json", import.meta.url), "utf8"));
  const emitted = [
    ...convertWarnings(analysis({ types: ["PLA", "PETG"], painted: true, colors: ["a", "b", "c", "d", "e"], encoding: "by-layer" })),
    ...convertWarnings(analysis({ types: ["PLA"], colors: ["a", "b", "c", "d", "e"] })),
    { level: "warn" as const, key: "warnOverhangYes", params: { percent: 30 } },
    { level: "info" as const, key: "warnOverhangNo" },
    { level: "warn" as const, key: "warnTooBig", params: { x: 1, y: 2, z: 3, maxXY: 270, maxZ: 270 } },
  ];
  for (const w of emitted) {
    assert.ok(en.convert[w.key], `messages/en.json convert.${w.key} is missing`);
    // warningTextEn backs the browser extension, which has no i18n runtime.
    assert.notEqual(warningTextEn(w), w.key, `warningTextEn has no case for ${w.key}`);
  }
});
test("convertWarnings: single material, <=4, not painted -> no warnings", () => {
  assert.equal(convertWarnings(analysis({ types: ["PLA", "PLA"], colors: ["#000", "#fff"] })).length, 0);
});

// ---------- cleanThreeMF integration ----------
test("tower-safety: output forces rib wall type (preserve)", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ wipe_tower_wall_type: "rectangle" }), "3D/3dmodel.model": model() });
  const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  assert.equal(c.wipe_tower_wall_type, "rib");
});
// Snapmaker Orca 2.4 stores each filament's standard AND high-flow values side by side (step size 2).
// Shape copied from a real 2.4.0 export (four SnapSpeed slots, standard hot ends).
const FLOW_VARIANT_SOURCE = {
  printer_settings_id: "Snapmaker U1 (0.4 nozzle)",
  filament_colour: ["#2D9E59", "#080A0D", "#E2DEDB", "#F97429"],
  filament_type: ["PLA", "PLA", "PLA", "PLA"],
  filament_settings_id: Array(4).fill("Snapmaker PLA SnapSpeed @U1"),
  filament_flow_step_size: ["2", "2", "2", "2"],
  filament_flow_support: Array(4).fill(["standard", "high_flow"]).flat(),
  filament_volume_type: Array(4).fill("standard"),
  nozzle_volume_type: Array(4).fill("standard"),
  filament_max_volumetric_speed: Array(4).fill(["20", "40"]).flat(),
  enable_pressure_advance: Array(4).fill(["0", "1"]).flat(),
  pressure_advance: Array(4).fill(["0.02", "0.024"]).flat(),
  process_flow_support: ["standard", "high_flow"],
  outer_wall_speed: ["200", "500"],
};
test("flow variants: every slot keeps its STANDARD value, not slot 0's high-flow one (preserve)", async () => {
  const f = file3mf({ "Metadata/project_settings.config": JSON.stringify(FLOW_VARIANT_SOURCE), "3D/3dmodel.model": model() });
  const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  assert.deepEqual(c.filament_max_volumetric_speed, ["20", "20", "20", "20"]);
  assert.deepEqual(c.enable_pressure_advance, ["0", "0", "0", "0"]);
  assert.deepEqual(c.pressure_advance, ["0.02", "0.02", "0.02", "0.02"]);
  assert.deepEqual(c.outer_wall_speed, ["200"]);
});
test("flow variants: a filament that declares high_flow first still collapses to standard", async () => {
  const { collapseFlowVariants } = await import("./convert.ts");
  const o = collapseFlowVariants({
    filament_flow_step_size: ["2", "1"],
    filament_flow_support: ["high_flow", "standard", "standard"],
    filament_volume_type: ["high_flow", "standard"],
    nozzle_volume_type: ["high_flow"],
    nozzle_temperature: ["230", "220", "210"],
    process_flow_support: ["high_flow", "standard"],
    sparse_infill_speed: ["600", "270"],
  });
  assert.deepEqual(o.nozzle_temperature, ["220", "210"]);
  assert.deepEqual(o.filament_flow_step_size, ["1", "1"]);
  assert.deepEqual(o.filament_flow_support, ["standard", "standard"]);
  assert.deepEqual(o.filament_volume_type, ["standard", "standard"]);
  assert.deepEqual(o.nozzle_volume_type, ["standard"]);
  assert.deepEqual(o.sparse_infill_speed, ["270"]);
  assert.deepEqual(o.process_flow_support, ["standard"]);
});
test("flow variants: a same-family retarget does not carry eight entries into four slots", async () => {
  const f = file3mf({ "Metadata/project_settings.config": JSON.stringify(FLOW_VARIANT_SOURCE), "3D/3dmodel.model": model() });
  const c = await cfgOf((await cleanThreeMF(f, "creality-k2", { mode: "preserve" })).blob);
  assert.deepEqual(c.filament_max_volumetric_speed, ["20", "20", "20", "20"]);
  assert.deepEqual(c.filament_flow_step_size, ["1", "1", "1", "1"]);
});
test("anti-clobber: print_settings_id suffixed; inherits_group dropped as a foreign key (preserve)", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ print_settings_id: "0.20 Foo", inherits_group: ["a", "b"] }), "3D/3dmodel.model": model() });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  const c = await cfgOf(r.blob);
  assert.match(String(c.print_settings_id), / \(converted\)$/);
  // inherits_group is not in the U1 schema → dropped entirely (can't reference a library profile).
  assert.equal(c.inherits_group, undefined);
  assert.equal(r.diff?.antiClobber, true);
});
// LayerHound side-by-side (2026-11-26): every preserve-mode Bambu conversion kept the source's
// print_compatible_printers (X1C/X1/P1S/X1E), and Snapmaker Orca refused to slice it ("process not
// compatible with printer", exit 239). scripts/slicer-golden.mjs checks the same thing in the slicer.
const BAMBU_COMPAT = {
  print_compatible_printers: ["Bambu Lab X1 Carbon 0.4 nozzle", "Bambu Lab X1 0.4 nozzle", "Bambu Lab P1S 0.4 nozzle", "Bambu Lab X1E 0.4 nozzle"],
  upward_compatible_machine: ["Bambu Lab P1P 0.4 nozzle", "Bambu Lab A1 0.4 nozzle"],
};
for (const [label, opts, preset] of [
  ["preserve", { mode: "preserve" }, "Snapmaker U1 (0.4 nozzle)"],
  ["stamp", { mode: "stamp" }, "Snapmaker U1 (0.4 nozzle)"],
  ["Full Spectrum", { mode: "preserve", fullSpectrum: true }, "Snapmaker U1 (0.4 nozzle)"],
  ["preserve, 0.6 nozzle", { mode: "preserve", machine: u1NozzleVariant(0.6) }, "Snapmaker U1 (0.6 nozzle)"],
  ["stamp, 0.2 nozzle", { mode: "stamp", machine: u1NozzleVariant(0.2) }, "Snapmaker U1 (0.2 nozzle)"],
] as const) {
  test(`compatible printers (${label}): the process names the U1 preset, never the source's Bambu printers`, async () => {
    const f = file3mf({ "Metadata/project_settings.config": project(BAMBU_COMPAT), "3D/3dmodel.model": model() });
    const c = await cfgOf((await cleanThreeMF(f, "u1", opts as never)).blob);
    assert.deepEqual(c.print_compatible_printers, [preset]);
    assert.equal(c.printer_settings_id, preset, "the compatible list must name the printer the file declares");
    assert.deepEqual(c.upward_compatible_machine, []);
  });
}
// Idle heads (LayerHound side-by-side, 2026-11-26): a single-nozzle source's ooze_prevention 0 /
// standby -5 are its slicer's defaults, not a choice about the U1's parked heads.
for (const [label, opts] of [["preserve", { mode: "preserve" }], ["Full Spectrum", { mode: "preserve", fullSpectrum: true }]] as const) {
  test(`idle heads (${label}): a single-nozzle source takes the U1's ooze/standby/idle values`, async () => {
    const f = file3mf({ "Metadata/project_settings.config": project({ nozzle_diameter: ["0.4"], ooze_prevention: "0", standby_temperature_delta: "-5", idle_temperature: ["0", "0"] }), "3D/3dmodel.model": model() });
    const c = await cfgOf((await cleanThreeMF(f, "u1", opts as never)).blob);
    assert.equal(c.ooze_prevention, "1");
    assert.equal(c.standby_temperature_delta, "-150");
    assert.ok(Array.isArray(c.idle_temperature) && (c.idle_temperature as unknown[]).length === (c.filament_colour as unknown[]).length, "one idle temperature per filament");
  });
}
test("idle heads: a multi-nozzle source keeps its own choice (preserve)", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"], ooze_prevention: "0", standby_temperature_delta: "-40" }), "3D/3dmodel.model": model() });
  const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  assert.equal(c.ooze_prevention, "0");
  assert.equal(c.standby_temperature_delta, "-40");
});
test("U1 machine G-code is Snapmaker Orca 2.4.2's stock (purifier, pre-extrude, chamber wait, nozzle wipe, waits at tool change)", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project(), "3D/3dmodel.model": model() });
  for (const mode of ["preserve", "stamp"] as const) {
    const c = await cfgOf((await cleanThreeMF(f, "u1", { mode })).blob);
    const start = String(c.machine_start_gcode), change = String(c.change_filament_gcode), end = String(c.machine_end_gcode);
    for (const cmd of ["SET_PURIFIER_MODE", "SM_PRINT_PREEXTRUDE_FILAMENT", "WAIT_CHAMBER_TEMP"]) assert.ok(start.includes(cmd), `${mode}: start G-code lacks ${cmd}`);
    // 2.4.2: a retract and a wipe before the first preheat, and a −100 branch for nozzles at 265 °C+.
    assert.ok(start.includes("G1 E-2 F1200"), `${mode}: 2.4.2 retracts before preheating`);
    assert.equal(start.split("ROUGHLY_CLEAN_NOZZLE_WITH_DISCARD").length - 1, 2, `${mode}: 2.4.2 wipes the nozzle twice`);
    assert.ok(start.includes("{if nozzle_temperature[initial_extruder] < 265}"), `${mode}: 2.4.2 high-temperature branch`);
    assert.ok(start.includes('{if curr_bed_type=="High Temp Plate"}'), `${mode}: bed-mesh Z_OFFSET branch as 2.4.2 has it`);
    // 2.4.2 waits for the next head's temperature again (2.4.1 used M104).
    assert.equal(change.split('"M109 S" +').length - 1, 2, `${mode}: tool change waits (M109)`);
    assert.ok(!change.includes('"M104 S" +'), `${mode}: no non-waiting tool change`);
    assert.ok(change.includes('print_sequence == "by object"'), `${mode}: tool change lifts to clear finished objects`);
    assert.match(end, /^;===== date: 20261003/);
    assert.equal(c.nozzle_type, "stainless_steel", `${mode}: 2.4.2's 0.4 preset is stainless`);
  }
});
// PrusaSlicer sources keep the creator's process (LayerHound side-by-side, 2026-11-26: the T-rex's
// 0.15 mm layers, 3 walls, 6/4 shells and aligned infill became the U1's 0.20 / 2 / 5/3 / grid).
const PRUSA_PROCESS_INI = [
  "; generated by PrusaSlicer 2.9.0",
  "; printer_model = XL5",
  "; extruder_colour = #864638;#D88269;#FEFFF4",
  "; filament_colour = #864638;#D88269;#FEFFF4",
  "; filament_type = PLA;PLA;PLA",
  "; layer_height = 0.15",
  "; first_layer_height = 0.2",
  "; perimeters = 3",
  "; top_solid_layers = 6",
  "; bottom_solid_layers = 4",
  "; fill_density = 15%",
  "; fill_pattern = alignedrectilinear",
  "; top_fill_pattern = monotoniclines",
  "; seam_position = rear",
  "; support_material = 1",
  "; support_material_auto = 1",
  "; support_material_style = organic",
  "; temperature = 220,215,300",
  "; first_layer_temperature = 230,225,300",
  "; bed_temperature = 60,60,60",
  "",
].join("\n");
const prusaFile = (ini = PRUSA_PROCESS_INI) => file3mf({ "Metadata/Slic3r_PE.config": ini, "3D/3dmodel.model": model() });
test("PrusaSlicer source: the creator's layers, walls, shells, infill, supports and temperatures reach the U1 file", async () => {
  const r = await cleanThreeMF(prusaFile(), "u1");
  const c = await cfgOf(r.blob);
  assert.equal(c.layer_height, "0.15");
  assert.equal(c.initial_layer_print_height, "0.2");
  assert.equal(c.wall_loops, "3");
  assert.equal(c.top_shell_layers, "6");
  assert.equal(c.bottom_shell_layers, "4");
  assert.equal(c.sparse_infill_density, "15%");
  assert.equal(c.sparse_infill_pattern, "alignedrectilinear");
  assert.equal(c.top_surface_pattern, "monotonicline");
  assert.equal(c.seam_position, "back");
  assert.equal(c.enable_support, "1");
  assert.equal(c.support_type, "tree(auto)");
  const nt = c.nozzle_temperature as string[];
  assert.deepEqual(nt.slice(0, 2), ["220", "215"], "each slot takes its own extruder's temperature");
  assert.ok(+nt[2] <= 300 && +nt[2] <= +(c.nozzle_temperature_range_high as string[])[2], "held inside the U1's declared range");
  assert.deepEqual((c.textured_plate_temp as string[]).slice(0, 3), ["60", "60", "60"], "the bed of the plate the U1 is set to");
  // Declared, so Orca keeps them when it rebuilds the named system preset on import.
  const dss = c.different_settings_to_system as string[];
  for (const k of ["layer_height", "wall_loops", "sparse_infill_pattern", "enable_support"]) assert.ok(dss[0].split(";").includes(k), `${k} not declared`);
  assert.ok(dss[1].split(";").includes("nozzle_temperature_initial_layer"));
  assert.ok(r.diff?.sourceProcess?.includes("wall_loops"));
});
test("PrusaSlicer source: stamp mode is the tested profile, untouched", async () => {
  const c = await cfgOf((await cleanThreeMF(prusaFile(), "u1", { mode: "stamp" })).blob);
  assert.equal(c.layer_height, "0.2");
  assert.equal(c.wall_loops, "2");
});
test("PrusaSlicer source: a layer height the nozzle cannot print, or a percentage, stays the U1's", async () => {
  const ini = PRUSA_PROCESS_INI.replace("; layer_height = 0.15", "; layer_height = 0.5").replace("; first_layer_height = 0.2", "; first_layer_height = 75%");
  const c = await cfgOf((await cleanThreeMF(prusaFile(ini), "u1")).blob);
  assert.equal(c.layer_height, "0.2");
  assert.equal(c.initial_layer_print_height, "0.25");
  assert.equal(c.wall_loops, "3", "the rest still comes across");
});
// Brand "source" on the U1 (LayerHound side-by-side, report item 5): a Bambu preset NAME is not in
// Snapmaker Orca's U1 library, so it becomes Generic <type>; the creator's VALUES stay, declared.
test("library presets: a foreign preset name becomes the U1's Generic <type>, the creator's values kept and declared", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({
      filament_settings_id: ["Bambu PLA Matte @BBL X1C", "Bambu PLA Matte @BBL X1C"],
      nozzle_temperature: ["210", "225"],
      filament_max_volumetric_speed: ["22", "22"],
    }),
    "3D/3dmodel.model": model(),
  });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  const c = await cfgOf(r.blob);
  const ids = c.filament_settings_id as string[];
  assert.deepEqual(ids.slice(0, 2), ["Generic PLA", "Generic PLA"]);
  assert.deepEqual((c.nozzle_temperature as string[]).slice(0, 2), ["210", "225"], "the creator's temperatures stay");
  const dss = c.different_settings_to_system as string[];
  assert.equal(dss.length, ids.length + 2, "[print, ...filaments, printer]");
  for (const s of [1, 2]) {
    const keys = dss[s].split(";");
    assert.ok(keys.includes("nozzle_temperature"), `filament ${s}: temperature declared`);
    assert.ok(keys.includes("filament_max_volumetric_speed"), `filament ${s}: flow declared`);
    for (const k of ["filament_colour", "filament_settings_id", "filament_ids", "filament_vendor"]) assert.ok(!keys.includes(k), `${k} is the preset's identity, not a creator setting`);
  }
  assert.equal(r.diff?.libraryFilaments, 4);
});
test("library presets: a U1 or plain name stays, and the explicit brands are unchanged", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({ filament_settings_id: ["Snapmaker PLA Basic @U1", "My Own PLA"] }),
    "3D/3dmodel.model": model(),
  });
  const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  assert.deepEqual((c.filament_settings_id as string[]).slice(0, 2), ["Snapmaker PLA Basic @U1", "My Own PLA"]);
  const g = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve", filamentBrand: "snapmaker" })).blob);
  assert.equal((g.filament_settings_id as string[])[0], "Snapmaker PLA");
});
test("a clear Bambu filament (#00000000) reads as white, not black", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ filament_colour: ["#000000", "#00000000"] }), "3D/3dmodel.model": model() });
  const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  assert.deepEqual((c.filament_colour as string[]).slice(0, 2), ["#000000", "#FFFFFF"]);
});
// Retraction and wipe are the extruder's (Dev Hub, 2026-11-26): the target's, in every mode. The
// creator's own filament-level overrides still come across.
for (const [label, nozzle, rl, wd, rmt] of [["0.4", 0.4, "1.5", "2", "1"], ["0.6", 0.6, "1.4", "1", "3"], ["0.2", 0.2, "0.4", "2", "1"]] as const) {
  test(`retraction is the U1's (${label} nozzle), and a filament override stays the creator's`, async () => {
    const f = file3mf({
      "Metadata/project_settings.config": project({
        retraction_length: ["0.8", "0.8"], wipe_distance: ["1.5", "1.5"], retraction_minimum_travel: ["2", "2"],
        filament_retraction_length: ["0.6", "nil"],
      }),
      "3D/3dmodel.model": model(),
    });
    for (const opts of [{ mode: "preserve" }, { mode: "preserve", fullSpectrum: true }] as const) {
      const c = await cfgOf((await cleanThreeMF(f, "u1", { ...opts, machine: u1NozzleVariant(nozzle) } as never)).blob);
      assert.deepEqual(c.retraction_length, [rl, rl, rl, rl], `${JSON.stringify(opts)}: retraction_length`);
      assert.deepEqual(c.wipe_distance, [wd, wd, wd, wd]);
      assert.deepEqual(c.retraction_minimum_travel, [rmt, rmt, rmt, rmt]);
      assert.equal((c.filament_retraction_length as string[])[0], "0.6", "the creator's filament override");
    }
  });
}
// Editable text (Turki, 2026-11-30): Orca discards Bambu's <text_info>, so a Bambu text part arrived
// as a plain mesh. The converter adds Orca's own <slic3rpe:shape>/<slic3rpe:text> to the part.
const TEXT_PART_MESH = `<vertices><vertex x="-9" y="-2" z="0"/><vertex x="11" y="-2" z="0"/><vertex x="11" y="4" z="0.5"/><vertex x="-9" y="4" z="0.5"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="2" v3="3"/></triangles>`;
const textFile = (extraPart = "") =>
  file3mf({
    "Metadata/project_settings.config": project(),
    "3D/3dmodel.model": `<?xml version="1.0"?><model xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"><resources><object id="3"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/><component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 -5 3 1"/></components></object></resources><build><item objectid="3" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`,
    "3D/Objects/object_1.model": `<?xml version="1.0"?><model><resources><object id="1"><mesh>${MESH}</mesh></object><object id="2"><mesh>${TEXT_PART_MESH}</mesh></object></resources><build/></model>`,
    "Metadata/model_settings.config": `<?xml version="1.0"?><config><object id="3"><part id="1" subtype="normal_part"><metadata key="name" value="base"/></part><part id="2" subtype="normal_part"><metadata key="name" value="Your Name"/><text_info text="Caf&amp;eacute; &quot;Q&quot;" font_name="HarmonyOS Sans SC" style_name="Zalecane" boldness="0" skew="0" font_size="7.4" thickness="0.5" bold="1" italic="0" surface_type="1" />${extraPart}</part></object></config>`,
  });
async function settingsOf(blob: Blob): Promise<string> {
  const e = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  return strFromU8(e["Metadata/model_settings.config"]);
}
for (const mode of ["preserve", "stamp"] as const) {
  test(`editable text (${mode}): a Bambu text part gains Orca's shape and text config, text_info kept`, async () => {
    const r = await cleanThreeMF(textFile(), "u1", { mode });
    const xml = await settingsOf(r.blob);
    assert.ok(xml.includes("<text_info "), "Bambu Studio still reads text_info");
    const shape = /<slic3rpe:shape [^>]*>/.exec(xml)?.[0] ?? "";
    assert.match(shape, /depth="0\.5"/);
    assert.match(shape, /use_surface="1"/);
    // Orca's own fix matrix: a translation to the part mesh's bounding-box centre (1, 1, 0.25).
    assert.match(shape, /transform="1 0 0 0 1 0 0 0 1 1 1 0\.25"/);
    const text = /<slic3rpe:text [^>]*>/.exec(xml)?.[0] ?? "";
    assert.match(text, /text="Caf&amp;eacute; &quot;Q&quot;"/, "the text attribute is copied as written, still escaped");
    assert.match(text, /line_height="7\.4"/);
    assert.match(text, /family="HarmonyOS Sans SC"/);
    assert.match(text, /weight="bold"/);
    assert.ok(xml.indexOf("<text_info") < xml.indexOf("<slic3rpe:text"), "after text_info, so Orca never warns 'both found'");
    assert.equal((xml.match(/<slic3rpe:text /g) ?? []).length, 1, "only the text part, not the base");
    assert.equal(r.diff?.editableText, 1);
  });
}
test("editable text: a part that already has Orca's text config is left alone", async () => {
  const xml = await settingsOf((await cleanThreeMF(textFile('<slic3rpe:text text="x" line_height="5" />'), "u1")).blob);
  assert.equal((xml.match(/<slic3rpe:text /g) ?? []).length, 1);
  assert.ok(!xml.includes("<slic3rpe:shape"));
});
test("editable text: retarget adds it for an Orca-based printer, not for a Bambu one (Bambu reads text_info)", async () => {
  assert.ok((await settingsOf((await cleanThreeMF(textFile(), "creality-k2")).blob)).includes("<slic3rpe:text "));
  const bambu = await settingsOf((await cleanThreeMF(textFile(), "bambu-a1")).blob);
  assert.ok(!bambu.includes("<slic3rpe:text") && bambu.includes("<text_info "));
});
test("editable text: a file without text keeps its model_settings.config byte for byte", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project(), "3D/3dmodel.model": model(), "Metadata/model_settings.config": `<config><object id="1"><part id="1"/></object></config>` });
  assert.equal(await settingsOf((await cleanThreeMF(f, "u1")).blob), `<config><object id="1"><part id="1"/></object></config>`);
});
// Multi-plate layouts (2026-11-30): Orca puts plate k at column/row × bed × 1.2, so on the U1's 270 mm
// bed every plate after the first moved 16.8 mm per column/row against its parts. Business Card BC001's
// plate 4 then hit its wipe tower and refused to slice.
test("plateColumns is Orca's compute_colum_count", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 7, 9, 10].map(plateColumns), [1, 2, 2, 2, 3, 3, 3, 4]);
});
const twoPlates = (itemX: [number, number]) =>
  file3mf({
    "Metadata/project_settings.config": project(),
    "3D/3dmodel.model": model("", `<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${itemX[0]} 128 0"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 ${itemX[1]} 128 0"/></build>`).replace("</resources>", `<object id="2"><mesh>${MESH}</mesh></object></resources>`),
    "Metadata/model_settings.config": `<config><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="0"/></model_instance></plate><plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance></plate></config>`,
  });
const itemXs = async (blob: Blob) => {
  const xml = strFromU8(unzipSync(new Uint8Array(await blob.arrayBuffer()))["3D/3dmodel.model"]);
  return [...xml.matchAll(/<item\b[^>]*transform="([^"]+)"/g)].map((m) => parseFloat(m[1].trim().split(/\s+/)[9]));
};
test("multi-plate: every plate goes to the middle of its plate on the U1's 270 mm bed", async () => {
  // Plate 2 sits at x = 256 × 1.2 = 307.2 on the Bambu bed and 270 × 1.2 = 324 on the U1's.
  const r = await cleanThreeMF(twoPlates([128, 307.2 + 100]), "u1", { mode: "preserve" });
  const [x1, x2] = await itemXs(r.blob);
  // From the middle of 256 (128) to the middle of the U1's 0.5..270.5 (135.5): 7.5 more on every plate.
  assert.equal(x1, 128 + 7.5);
  assert.ok(Math.abs(x2 - (324 + 100 + 7.5)) < 1e-6, `plate 2 item at ${x2}, want 431.5`);
  assert.equal(r.diff?.replated, 2);
  assert.equal(r.diff?.centred, true);
});
test("multi-plate: a retarget to a bigger bed (K2, 350 mm) moves plate 2 by its new stride, to the middle", async () => {
  const [, x2] = await itemXs((await cleanThreeMF(twoPlates([128, 307.2 + 100]), "creality-k2")).blob);
  assert.ok(Math.abs(x2 - (350 * 1.2 + 100 + 47)) < 1e-6, `plate 2 item at ${x2}, want 567`);
});
test("a one-plate file whose bed is the U1's own size isn't moved to the middle", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ printable_area: ["0x0", "270x0", "270x270", "0x270"] }), "3D/3dmodel.model": model(), "Metadata/model_settings.config": `<config><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="0"/></model_instance></plate></config>` });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  assert.equal(r.diff?.replated, undefined);
  assert.equal(r.diff?.centred, undefined);
});
// Snapmaker Orca 2.4.1 SEGFAULTS slicing a multi-filament project with NO flush_volumes_matrix (found
// by the Khayt Electron lane, 2026-11-30). Every U1 output here carries one: the source's or the U1
// reference's. Lengths that do not match the slot count (a 3×3 source, the reference's 7×7) slice
// fine on 2.4.1 and keep the creator's tuning, so they are left alone; only absence crashes.
for (const [label, opts, src] of [
  ["preserve, source without a matrix", { mode: "preserve" }, {}],
  ["preserve, source with a 3×3", { mode: "preserve" }, { flush_volumes_matrix: ["0", "280", "280", "280", "0", "280", "280", "280", "0"] }],
  ["stamp", { mode: "stamp" }, {}],
  ["Full Spectrum", { mode: "preserve", fullSpectrum: true }, {}],
] as const) {
  test(`purge matrix (${label}): the U1 file always carries flush_volumes_matrix and flush_volumes_vector`, async () => {
    const f = file3mf({ "Metadata/project_settings.config": project(src), "3D/3dmodel.model": model() });
    const c = await cfgOf((await cleanThreeMF(f, "u1", opts as never)).blob);
    assert.ok(Array.isArray(c.flush_volumes_matrix) && (c.flush_volumes_matrix as unknown[]).length > 0, "no flush_volumes_matrix: Snapmaker Orca 2.4.1 segfaults");
    assert.ok(Array.isArray(c.flush_volumes_vector) && (c.flush_volumes_vector as unknown[]).length > 0);
  });
}
// Upstream OrcaSlicer 2.5.1 refuses a wrong-sized matrix ("Flush volumes matrix do not match to the
// correct size!"); every U1 file came out with the reference's 7×7 or the source's own m×m.
const isSquareOf = (c: Record<string, unknown>) => {
  const n = (c.filament_colour as unknown[]).length;
  return (c.flush_volumes_matrix as unknown[]).length === n * n && (c.flush_volumes_vector as unknown[]).length === 2 * n;
};
test("purge matrix is n×n (and the vector 2n) in every mode", async () => {
  for (const opts of [{ mode: "preserve" }, { mode: "stamp" }, { mode: "preserve", fullSpectrum: true }] as const) {
    const f = file3mf({ "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00", "#0000FF"], filament_type: ["PLA", "PLA", "PLA"], flush_volumes_matrix: ["0", "111", "112", "121", "0", "122", "131", "132", "0"] }), "3D/3dmodel.model": model() });
    const c = await cfgOf((await cleanThreeMF(f, "u1", opts as never)).blob);
    assert.ok(isSquareOf(c), `${JSON.stringify(opts)}: ${(c.flush_volumes_matrix as unknown[]).length} entries for ${(c.filament_colour as unknown[]).length} filaments`);
  }
});
test("purge matrix keeps the creator's purge volumes for the slots their filaments landed in", async () => {
  // Three source filaments with distinct volumes: from i to j is "1ij".
  const f = file3mf({ "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00", "#0000FF"], filament_type: ["PLA", "PLA", "PLA"], flush_volumes_matrix: ["0", "112", "113", "121", "0", "123", "131", "132", "0"] }), "3D/3dmodel.model": model() });
  const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  const m = c.flush_volumes_matrix as string[], n = 4;
  assert.equal(m[0 * n + 1], "112"); assert.equal(m[1 * n + 0], "121"); assert.equal(m[2 * n + 1], "132");
  for (let i = 0; i < n; i++) assert.equal(m[i * n + i], "0", "the diagonal is 0");
});
test("purge matrix in stamp mode is the U1 reference's own, cut to the slots", async () => {
  const ref = (U1.profile as Record<string, unknown>).flush_volumes_matrix as string[];
  const r = Math.round(Math.sqrt(ref.length));
  const c = await cfgOf((await cleanThreeMF(file3mf({ "Metadata/project_settings.config": project(), "3D/3dmodel.model": model() }), "u1", { mode: "stamp" })).blob);
  const m = c.flush_volumes_matrix as string[];
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (i !== j) assert.equal(m[i * 4 + j], ref[i * r + j]);
});
test("purge matrix: a PrusaSlicer source (stamped) carries one too", async () => {
  const c = await cfgOf((await cleanThreeMF(file3mf({ "Metadata/Slic3r_PE.config": "; filament_colour = #FF0000;#00FF00\n", "3D/3dmodel.model": model() }), "u1")).blob);
  assert.ok(Array.isArray(c.flush_volumes_matrix) && (c.flush_volumes_matrix as unknown[]).length > 0);
});
test("value-clamp: speed above U1 ceiling is capped + reported", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ outer_wall_speed: "350" }), "3D/3dmodel.model": model() });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  const c = await cfgOf(r.blob);
  assert.equal(c.outer_wall_speed, "200"); // U1 ceiling
  assert.ok(r.diff?.clamped.some((x) => x.key === "outer_wall_speed" && x.to === "200"));
});
test("temp-clamp: nozzle temp above the U1 range ceiling is capped + reported", async () => {
  // A project off a hotter machine. Preserve mode used to carry 320 °C straight into a file claiming
  // to be U1-ready; the cap is the U1's ceiling as Snapmaker's own presets declare it (PA-CF: 300),
  // not the reference's own nozzle_temperature (270, just the reference filament's value).
  const f = file3mf({
    "Metadata/project_settings.config": project({ nozzle_temperature: ["320", "320"], nozzle_temperature_initial_layer: ["320", "320"] }),
    "3D/3dmodel.model": model(),
  });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  const c = await cfgOf(r.blob);
  assert.deepEqual(c.nozzle_temperature, ["300", "300", "300", "300"]);
  assert.deepEqual(c.nozzle_temperature_initial_layer, ["300", "300", "300", "300"]);
  assert.ok(r.diff?.clamped.some((x) => x.key === "nozzle_temperature" && x.to === "300"));
});
test("temp-clamp: Snapmaker's own PA-CF default (290 °C) is not cut to the ABS reference's 280", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ nozzle_temperature: ["290", "290"], filament_type: ["PA-CF", "PA-CF"] }), "3D/3dmodel.model": model() });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  assert.deepEqual((await cfgOf(r.blob)).nozzle_temperature, ["290", "290", "290", "290"]);
  assert.equal(r.diff?.clamped.some((x) => x.key === "nozzle_temperature"), false);
});
test("temp-clamp: an in-range temp is preserved, not normalised to the reference", async () => {
  // 275 is above the reference's own nozzle_temperature (270) but inside the declared range (280),
  // so the creator's choice must survive — clamping to 270 here would be a regression.
  const f = file3mf({ "Metadata/project_settings.config": project({ nozzle_temperature: ["275", "275"] }), "3D/3dmodel.model": model() });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  const c = await cfgOf(r.blob);
  assert.deepEqual(c.nozzle_temperature, ["275", "275", "275", "275"]);
  assert.equal(r.diff?.clamped.some((x) => x.key === "nozzle_temperature"), false);
});
test("temp-clamp: a cool PLA temp is left alone (no lower clamp)", async () => {
  // range_low is 240 in the reference, but 190 °C PLA is correct — never clamp upward.
  const f = file3mf({ "Metadata/project_settings.config": project({ nozzle_temperature: ["190", "190"] }), "3D/3dmodel.model": model() });
  const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  assert.deepEqual(c.nozzle_temperature, ["190", "190", "190", "190"]);
});
test("declared nozzle range describes the U1, not the source machine", async () => {
  // The range keys are what a validator reads. Preserving the source's meant a too-hot preserved
  // temp looked in-range downstream.
  const f = file3mf({
    "Metadata/project_settings.config": project({ nozzle_temperature_range_high: ["320", "320"], nozzle_temperature_range_low: ["200", "200"] }),
    "3D/3dmodel.model": model(),
  });
  const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  // The U1's envelope across Snapmaker's own presets (PLA floor 190, PA-CF ceiling 300), not the ABS
  // reference's 240–280 and not the source machine's.
  assert.deepEqual(c.nozzle_temperature_range_high, ["300", "300", "300", "300"]);
  assert.deepEqual(c.nozzle_temperature_range_low, ["190", "190", "190", "190"]);
});
test("clamp skips a 0 reference (auto sentinel, not a ceiling)", async () => {
  // overhang_1_4_speed U1 ref is 0 → a real source value must NOT be clamped to 0
  const f = file3mf({ "Metadata/project_settings.config": project({ overhang_1_4_speed: "60" }), "3D/3dmodel.model": model() });
  const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  assert.equal(c.overhang_1_4_speed, "60");
});
test("bed-origin shift: (0,0)-origin model nudged by +0.5/+1", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ printable_area: ["0x0", "270x0", "270x270", "0x270"] }), "3D/3dmodel.model": model() });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  assert.deepEqual(r.diff?.bedShift, { dx: 0.5, dy: 1 });
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const root = strFromU8(Object.entries(e).find(([p]) => p.endsWith("3dmodel.model"))![1]);
  const t = /transform="([^"]+)"/.exec(root)![1].trim().split(/\s+/).map(Number);
  assert.equal(t[9], 128.5);
  assert.equal(t[10], 129);
});
test("generic (strip vendor lock): keeps geometry + thumbnail, drops vendor configs", async () => {
  const f = file3mf({
    "[Content_Types].xml": `<?xml version="1.0"?><Types/>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships/>`,
    "3D/3dmodel.model": model(`<metadata name="paint_color">1</metadata>`),
    "3D/_rels/3dmodel.model.rels": `<?xml version="1.0"?><Relationships/>`,
    "Metadata/plate_1.png": "thumb",
    "Metadata/project_settings.config": project(),
    "Metadata/model_settings.config": `<config/>`,
    "Metadata/slice_info.config": `<config/>`,
    "Metadata/plate_1.gcode": "G1",
  });
  const r = await cleanThreeMF(f, "generic");
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const paths = Object.keys(e);
  // kept: core-spec geometry + rels + content types + thumbnail image
  assert.ok(paths.includes("[Content_Types].xml"));
  assert.ok(paths.includes("_rels/.rels"));
  assert.ok(paths.includes("3D/3dmodel.model"));
  assert.ok(paths.includes("3D/_rels/3dmodel.model.rels"));
  assert.ok(paths.includes("Metadata/plate_1.png"));
  // dropped: every vendor slicer config + sliced gcode
  assert.ok(!paths.some((p) => /\.config$/i.test(p)), "all vendor configs stripped");
  assert.ok(!paths.some((p) => /\.gcode$/i.test(p)), "sliced gcode stripped");
  // colours/paint live in the .model geometry and are preserved byte-for-byte
  assert.ok(strFromU8(e["3D/3dmodel.model"]).includes("paint_color"));
  assert.equal(r.diff, null);
  assert.ok(r.removed.length >= 3);
});
// ---------- multi-printer retargeting (non-U1 targets) ----------
test("retarget Bambu → another Bambu (X1C): printer identity rewritten, colours preserved", async () => {
  // Source is a Bambu project (P1S) with 2 colours → retarget to the Bambu X1 Carbon (same family).
  const f = file3mf({
    "Metadata/project_settings.config": project({ printer_model: "Bambu Lab P1S", filament_colour: ["#112233", "#445566"] }),
    "3D/3dmodel.model": model(),
  });
  const r = await cleanThreeMF(f, "bambu-x1c");
  const c = await cfgOf(r.blob);
  assert.equal(c.printer_model, "Bambu Lab X1 Carbon"); // printer_model retargeted
  assert.equal(c.printer_settings_id, "Bambu Lab X1 Carbon 0.4 nozzle"); // the real system preset (targets.ts), not a made-up name
  assert.deepEqual(c.printable_area, ["0x0", "256x0", "256x256", "0x256"]); // X1C bed polygon
  assert.equal(c.printable_height, "256");
  assert.deepEqual(c.filament_colour, ["#112233", "#445566"]); // colours preserved (≤4, no reorder)
  assert.equal(r.diff, null); // retarget carries no U1 diff
  assert.equal(r.reduced, false);
});

test("retarget Bambu → Prusa MK4 + MMU3: a PrusaSlicer project without a settings file", async () => {
  const f = file3mf({
    "[Content_Types].xml": `<?xml version="1.0"?><Types/>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships/>`,
    "3D/3dmodel.model": model(`<metadata name="paint_color">1</metadata>`),
    "Metadata/project_settings.config": project(),
    "Metadata/slice_info.config": `<config/>`,
  });
  const r = await cleanThreeMF(f, "prusa-mk4-mmu3");
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  assert.equal(e["Metadata/Slic3r_PE.config"], undefined);
  assert.ok(!Object.keys(e).some((p) => /project_settings|slice_info/i.test(p)), "Bambu configs dropped");
  assert.equal(r.diff, null);
});

test("retarget across ecosystems the other way (Prusa → Bambu): still a Generic-stripped 3MF", async () => {
  const f = file3mf({
    "[Content_Types].xml": `<?xml version="1.0"?><Types/>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships/>`,
    "3D/3dmodel.model": model(`<metadata name="paint_color">1</metadata>`),
    "Metadata/Slic3r_PE.config": "; printer_model = MK4IS\n; filament_colour = #FF0000\n",
  });
  const r = await cleanThreeMF(f, "bambu-x1c"); // Prusa source, Bambu target → cross family
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const paths = Object.keys(e);
  assert.ok(!paths.some((p) => /\.config$/i.test(p)), "vendor configs stripped (generic fallback)");
  assert.ok(paths.includes("3D/3dmodel.model"), "geometry kept");
  assert.equal(r.diff, null);
});

test("retarget >4 colours reduces to the target slot count and remaps paint", async () => {
  const codes = ["4", "8", "0C", "1C", "2C"]; // paint states 1..5
  const tris = codes.map((c) => `<triangle v1="0" v2="1" v3="2" paint_color="${c}"/>`).join("");
  const verts = `<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>`;
  const m = `<?xml version="1.0"?><model><resources><object id="1"><mesh>${verts}<triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build></model>`;
  const f = file3mf({
    "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF"], filament_type: ["PLA", "PLA", "PLA", "PLA", "PLA"] }),
    "3D/3dmodel.model": m,
  });
  const r = await cleanThreeMF(f, "bambu-x1c"); // 4 slots
  assert.equal(r.colorsTotal, 5);
  assert.equal(r.reduced, true);
  const c = await cfgOf(r.blob);
  assert.equal((c.filament_colour as string[]).length, 4, "reduced to the target's 4 slots");
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const xml = strFromU8(Object.entries(e).find(([p]) => p.endsWith("3dmodel.model"))![1]);
  const states = [...xml.matchAll(/paint_color="([0-9A-Fa-f]+)"/g)].map((mm) => dominantState(mm[1]));
  assert.ok(Math.max(...states) <= 4, `all paint states remapped to ≤4 slots (got ${states})`);
});

test("regression: target u1 output is unchanged (identity + colours + no mixed defs)", async () => {
  // A plain 2-colour Bambu file → U1. The default (preserve) path must still stamp the U1 identity,
  // preserve the creator's colours, and add no Full Spectrum mixed_filament_definitions.
  const f = file3mf({ "Metadata/project_settings.config": project({ filament_colour: ["#000000", "#FFFFFF"] }), "3D/3dmodel.model": model() });
  const c = await cfgOf((await cleanThreeMF(f, "u1")).blob);
  assert.equal(c.printer_settings_id, "Snapmaker U1 (0.4 nozzle)"); // U1 identity, unchanged
  assert.deepEqual(c.filament_colour, ["#000000", "#FFFFFF", "#FFFFFF", "#FFFFFF"]); // colours preserved, padded to 4
  assert.ok(!String(c.mixed_filament_definitions ?? "").trim()); // no Full Spectrum mixes on a plain file
});

test("VLH guard: prime tower forced off + tree->normal when layer_config_ranges present", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({ enable_prime_tower: "1", support_type: "tree(auto)" }),
    "3D/3dmodel.model": model(),
    "Metadata/layer_config_ranges.xml": `<objects/>`,
  });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  const c = await cfgOf(r.blob);
  assert.equal(c.enable_prime_tower, "0");
  assert.equal(c.support_type, "normal(auto)");
  assert.equal(r.diff?.vlhGuard, true);
});
test("vlhGuard keep-prime-tower: tower and tree supports kept, variable heights removed, swaps kept", async () => {
  const ranges = `<?xml version="1.0" encoding="utf-8"?>
<objects>
 <object id="1">
  <range min_z="0" max_z="0.64">
   <option opt_key="extruder">1</option>
   <option opt_key="layer_height">0.12</option>
  </range>
 </object>
</objects>`;
  const f = file3mf({
    "Metadata/project_settings.config": project({ enable_prime_tower: "1", support_type: "tree(auto)" }),
    "3D/3dmodel.model": model(),
    "Metadata/layer_config_ranges.xml": ranges,
    "Metadata/layer_heights_profile.txt": "object_id=1|0.0;0.2;0.2;0.1",
  });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve", vlhGuard: "keep-prime-tower" });
  const c = await cfgOf(r.blob);
  assert.equal(c.enable_prime_tower, "1");
  assert.equal(c.support_type, "tree(auto)");
  assert.equal(r.diff?.vlhGuard, false);
  assert.equal(r.diff?.vlhDropped, true);
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  assert.ok(!Object.keys(e).some((p) => p.endsWith("layer_heights_profile.txt")), "adaptive profile removed");
  const xml = strFromU8(e["Metadata/layer_config_ranges.xml"]);
  assert.ok(!xml.includes('opt_key="layer_height"'), "range layer heights removed");
  assert.ok(xml.includes('<option opt_key="extruder">1</option>'), "the range's filament swap stays");
});

test("vlhGuard keep-layers wins over the old keepPrimeTowerVlh flag", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({ enable_prime_tower: "1" }),
    "3D/3dmodel.model": model(),
    "Metadata/layer_heights_profile.txt": "object_id=1|0.0;0.2",
  });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve", vlhGuard: "keep-layers", keepPrimeTowerVlh: true });
  assert.equal((await cfgOf(r.blob)).enable_prime_tower, "0");
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  assert.ok(Object.keys(e).some((p) => p.endsWith("layer_heights_profile.txt")), "layers kept");
});

test("sliced-gcode reject: plate gcode + no mesh throws a clear error", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project(),
    "3D/3dmodel.model": `<?xml version="1.0"?><model></model>`, // no <vertex>
    "Metadata/plate_1.gcode": "G1 X0 Y0\n",
  });
  await assert.rejects(() => cleanThreeMF(f, "u1", { mode: "preserve" }), /already-sliced/);
});
test("Prusa-MMU translation: slic3rpe:* paint attrs renamed to paint_*, values verbatim", async () => {
  // A Prusa-style model: paint stored under slic3rpe:mmu_segmentation, value "5C0D".
  const prusaModel = `<?xml version="1.0"?><model xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><resources><object id="1"><mesh>${MESH.replace('<triangle v1="0" v2="1" v3="2"/>', '<triangle v1="0" v2="1" v3="2" slic3rpe:mmu_segmentation="5C0D" slic3rpe:custom_supports="4"/>')}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
  // Prusa files carry no project_settings.config (they use Slic3r_PE.config) → stamp path.
  const f = file3mf({ "Metadata/Slic3r_PE.config": "; prusa\n", "3D/3dmodel.model": prusaModel });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  assert.equal(r.diff?.prusaPaint, true);
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const m = strFromU8(Object.entries(e).find(([p]) => p.endsWith("3dmodel.model"))![1]);
  assert.match(m, /paint_color="5C0D"/); // renamed, value identical
  assert.match(m, /paint_supports="4"/);
  assert.doesNotMatch(m, /slic3rpe:mmu_segmentation=/); // old attr gone
});
test("Prusa >4: palette from Slic3r_PE.config + paint reduced to 4", async () => {
  // 5-colour Prusa MMU model: palette in the INI, paint under slic3rpe:mmu_segmentation (states 1..5).
  const PALETTE = ["#FF0000", "#00FF00", "#0000FF", "#FFFFFF", "#000000"];
  const ini = `; generated by PrusaSlicer\n; filament_colour = ${PALETTE.join(";")}\n; filament_type = PLA;PLA;PLA;PLA;PLA\n`;
  const codes = ["4", "8", "0C", "1C", "2C"]; // leaf states 1,2,3,4,5
  const tris = codes.map((c) => `<triangle v1="0" v2="1" v3="2" slic3rpe:mmu_segmentation="${c}"/>`).join("");
  const verts = `<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>`;
  const m = `<?xml version="1.0"?><model xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><resources><object id="1"><mesh>${verts}<triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
  const f = file3mf({ "Metadata/Slic3r_PE.config": ini, "3D/3dmodel.model": m });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  assert.equal(r.diff?.prusaPaint, true);
  assert.equal(r.colorsTotal, 5);
  assert.equal(r.colorsKept, 4);
  assert.equal(r.reduced, true);
  const c = await cfgOf(r.blob);
  const outColours = c.filament_colour as string[];
  assert.equal(outColours.length, 4);
  // kept colours are drawn from the creator's Prusa palette (not U1 defaults)
  assert.ok(outColours.every((x) => PALETTE.includes(x)));
  // paint was renamed to Orca's attribute and remapped into the 4 slots (no slot >4 remains)
  const xml = strFromU8(Object.entries(unzipSync(new Uint8Array(await r.blob.arrayBuffer()))).find(([p]) => p.endsWith("3dmodel.model"))![1]);
  assert.match(xml, /paint_color=/);
  assert.doesNotMatch(xml, /slic3rpe:mmu_segmentation=/);
});
test("Full Spectrum: >4 painted → 4 physical filaments + mixed_filament_definitions", async () => {
  const codes = ["4", "8", "0C", "1C", "2C"]; // paint states 1..5
  const tris = codes.map((c) => `<triangle v1="0" v2="1" v3="2" paint_color="${c}"/>`).join("");
  const verts = `<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>`;
  const m = `<?xml version="1.0"?><model><resources><object id="1"><mesh>${verts}<triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build></model>`;
  // white, black, red, blue, GREY — grey ≈ white+black so it's the mixable one that should virtualise;
  // the others (esp. un-mixable white) must stay physical. (Mirrors the real Minion: white eyes kept,
  // grey goggle rendered as a mix — not white dropped and printed grey.)
  const f = file3mf({
    "Metadata/project_settings.config": project({ filament_colour: ["#FFFFFF", "#000000", "#FF0000", "#0000FF", "#808080"] }),
    "3D/3dmodel.model": m,
  });
  const r = await cleanThreeMF(f, "u1", { mode: "preserve", fullSpectrum: true });
  const mixes = r.diff!.fullSpectrumMixes;
  assert.ok(mixes >= 1, "grey virtualised as a mix of the 4 physical");
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const c = JSON.parse(strFromU8(Object.entries(e).find(([p]) => p.toLowerCase().endsWith("project_settings.config"))![1]));
  const phys = (c.filament_colour as string[]).map((h) => h.toUpperCase());
  assert.equal(phys.length, 4);
  assert.ok(phys.includes("#FFFFFF"), "un-mixable white kept physical (not dropped)");
  assert.ok(!phys.includes("#808080"), "mixable grey is the one virtualised");
  const defs = String(c.mixed_filament_definitions).split(";");
  assert.equal(defs.length, mixes);
  for (const d of defs) {
    const [a, b, , , mixB] = d.split(",").map(Number);
    assert.ok(a >= 1 && a <= 4 && b >= 1 && b <= 4 && a !== b, "genuine 2-component mix");
    assert.ok(mixB > 8 && mixB < 92, "a real blend, not a near-duplicate of a physical"); // no dup-colour filament
  }
  assert.equal(c.mixed_filament_region_collapse, "1"); // dithering defaults written
});
test("Full Spectrum: manual mix override is used instead of bestMix", async () => {
  const codes = ["4", "8", "0C", "1C", "2C"];
  const tris = codes.map((c) => `<triangle v1="0" v2="1" v3="2" paint_color="${c}"/>`).join("");
  const verts = `<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>`;
  const m = `<?xml version="1.0"?><model><resources><object id="1"><mesh>${verts}<triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build></model>`;
  const f = file3mf({
    "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF"] }),
    "3D/3dmodel.model": m,
  });
  // physical = first 4; override colour index 4 (magenta) to a 30% mix of physical 2+3
  const r = await cleanThreeMF(f, "u1", { mode: "preserve", fullSpectrum: true, physical: [0, 1, 2, 3], mixes: { 4: { a: 2, b: 3, mixBPercent: 30 } } });
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const c = JSON.parse(strFromU8(Object.entries(e).find(([p]) => p.toLowerCase().endsWith("project_settings.config"))![1]));
  const [a, b, , , mixB] = String(c.mixed_filament_definitions).split(";")[0].split(",").map(Number);
  assert.deepEqual([a, b, mixB], [2, 3, 30]); // our override, not bestMix's choice
});
test("pluggable target: a custom machine flows through (name + profile)", async () => {
  // Derive a fake machine from U1 with a different name + reference value, to prove opts.machine is used.
  const fake: Machine = {
    ...U1,
    name: "Test Printer X",
    profile: { ...U1.profile, printer_settings_id: "Test Printer X", wipe_tower_wall_type: "rectangle" },
  };
  const f = file3mf({ "Metadata/project_settings.config": project({ wipe_tower_wall_type: "rib" }), "3D/3dmodel.model": model() });
  const r = await cleanThreeMF(f, "u1", { mode: "stamp", machine: fake });
  const c = await cfgOf(r.blob);
  assert.equal(r.diff?.printerTo, "Test Printer X"); // name came from the machine
  assert.equal(c.wipe_tower_wall_type, "rectangle"); // tower-safety pulled from the machine's profile
  assert.equal(c.printer_settings_id, "Test Printer X");
});
test("analyze: >4 painted file is detected as painted", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({ filament_colour: ["#1", "#2", "#3", "#4", "#5"] }),
    "3D/3dmodel.model": model(`<x paint_color="4"/>`),
  });
  const a = await analyzeThreeMF(f);
  assert.equal(a.painted, true);
  assert.equal(a.encoding, "painted");
});

// ---------- part / plate splitting ----------
const MULTI_PLATE = (() => {
  const tri = `<mesh><vertices><vertex x="0" y="0" z="0"/></vertices><triangles><triangle v1="0" v2="0" v3="0"/></triangles></mesh>`;
  const main =
    `<?xml version="1.0"?><model><resources>` +
    `<object id="2">${tri}</object><object id="4">${tri}</object><object id="6">${tri}</object>` +
    `</resources><build>` +
    `<item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>` +
    `<item objectid="4" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>` +
    `<item objectid="6" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>` +
    `</build></model>`;
  const ms =
    `<?xml version="1.0"?><config>` +
    `<object id="2"><metadata key="name" value="a"/></object><object id="4"><metadata key="name" value="b"/></object><object id="6"><metadata key="name" value="c"/></object>` +
    `<plate><metadata key="plater_id" value="1"/><metadata key="thumbnail_file" value="Metadata/plate_1.png"/><model_instance><metadata key="object_id" value="2"/></model_instance></plate>` +
    `<plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="4"/></model_instance><model_instance><metadata key="object_id" value="6"/></model_instance></plate>` +
    `<assemble><assemble_item object_id="2" instance_id="0"/><assemble_item object_id="4" instance_id="0"/><assemble_item object_id="6" instance_id="0"/></assemble>` +
    `</config>`;
  return new Uint8Array(
    zipSync({
      "Metadata/model_settings.config": strToU8(ms),
      "Metadata/plate_1.png": strToU8("x"),
      "Metadata/plate_2.png": strToU8("x"),
      "3D/3dmodel.model": strToU8(main),
    }),
  );
})();
const ms = (b: Uint8Array) => strFromU8(unzipSync(b)["Metadata/model_settings.config"]);
const buildIds = (b: Uint8Array) =>
  [...strFromU8(unzipSync(b)["3D/3dmodel.model"]).matchAll(/<item\b[^>]*objectid="(\d+)"/g)].map((m) => +m[1]);
const plateGroups = (b: Uint8Array) =>
  [...ms(b).matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map((p) => [...p[1].matchAll(/object_id" value="(\d+)"/g)].map((m) => +m[1]));
const assembleIds = (b: Uint8Array) => [...(ms(b).match(/<assemble>[\s\S]*?<\/assemble>/)?.[0] ?? "").matchAll(/object_id="(\d+)"/g)].map((m) => +m[1]);
const settingObjIds = (b: Uint8Array) => [...ms(b).matchAll(/<object id="(\d+)"/g)].map((m) => +m[1]);

test("subsetThreeMF keeps only the chosen build items + prunes plates/assemble/objects", () => {
  const sub = subsetThreeMF(MULTI_PLATE, new Set([4, 6]));
  assert.deepEqual(buildIds(sub), [4, 6]); // object 2 dropped from <build>
  assert.deepEqual(plateGroups(sub), [[4, 6]]); // plate 1 (object 2) removed entirely
  assert.deepEqual(assembleIds(sub), [4, 6]); // dangling assemble item for object 2 removed (would reject the file)
  assert.deepEqual(settingObjIds(sub), [4, 6]); // orphan object-settings pruned (ids align with build)
  assert.ok(!Object.keys(unzipSync(sub)).some((n) => /plate_\d+\.png/.test(n))); // stale plate artifacts dropped
});

test("subsetThreeMF re-centers the kept part via translateXY (off-bed → on-bed)", () => {
  const off = (() => {
    const tri = `<mesh><vertices><vertex x="0" y="0" z="0"/></vertices><triangles><triangle v1="0" v2="0" v3="0"/></triangles></mesh>`;
    const main =
      `<?xml version="1.0"?><model><resources><object id="4">${tri}</object></resources>` +
      `<build><item objectid="4" transform="1 0 0 0 1 0 0 0 1 480 60 5"/></build></model>`; // off-bed plate-2 spot
    return new Uint8Array(zipSync({ "3D/3dmodel.model": strToU8(main) }));
  })();
  const sub = subsetThreeMF(off, new Set([4]), [135 - 480, 135 - 60]); // shift so x,y → 135
  const item = strFromU8(unzipSync(sub)["3D/3dmodel.model"]).match(/<item\b[^>]*\/>/)![0];
  const t = /transform="([^"]*)"/.exec(item)![1].split(/\s+/).map(Number);
  assert.equal(t[9], 135); // tx recentered
  assert.equal(t[10], 135); // ty recentered
  assert.equal(t[11], 5); // tz untouched
});

test("subsetThreeMF to a single object yields one build item on one plate", () => {
  const sub = subsetThreeMF(MULTI_PLATE, new Set([2]));
  assert.deepEqual(buildIds(sub), [2]);
  assert.deepEqual(plateGroups(sub), [[2]]);
  assert.deepEqual(assembleIds(sub), [2]); // assemble reduced to just object 2
});

test("reordering ≤4 slots on an object-coloured file remaps the extruder refs (plates keep colour)", () => {
  // 2 objects, one colour each (obj1=red/ext1, obj2=green/ext2) — the multi-plate "one colour per
  // plate" shape, with only 2 colours so the >4 reduction never runs.
  const twoObj =
    `<?xml version="1.0"?><model><resources><object id="1"><mesh>${MESH}</mesh></object>` +
    `<object id="2"><mesh>${MESH}</mesh></object></resources>` +
    `<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 150 150 0"/></build></model>`;
  const modelSettings =
    `<?xml version="1.0"?><config><object id="1"><metadata key="extruder" value="1"/></object>` +
    `<object id="2"><metadata key="extruder" value="2"/></object></config>`;
  const entries = {
    "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00"], filament_type: ["PLA", "PLA"] }),
    "3D/3dmodel.model": twoObj,
    "Metadata/model_settings.config": modelSettings,
  };
  const extrOf = (b: Uint8Array, id: number) =>
    new RegExp(`<object id="${id}">[\\s\\S]*?key="extruder"\\s+value="(\\d+)"`).exec(ms(b))?.[1];

  // Reorder: swap the two slots (green→slot0, red→slot1); the UI's moveSlot remaps assign to [1,0].
  return cleanThreeMF(file3mf(entries), "u1", { mode: "preserve", slots: ["#00FF00", "#FF0000"], assign: [1, 0] }).then(async (r) => {
    assert.equal(r.reduced, true, "non-identity assign triggers an extruder remap");
    const b = new Uint8Array(await r.blob.arrayBuffer());
    const cfg = JSON.parse(strFromU8(unzipSync(b)["Metadata/project_settings.config"]));
    assert.deepEqual((cfg.filament_colour as string[]).slice(0, 2), ["#00FF00", "#FF0000"]);
    // obj1 (was red) must now point at slot 2 (#FF0000); obj2 (was green) at slot 1 (#00FF00) → colours unchanged
    assert.equal(extrOf(b, 1), "2", "obj1 extruder remapped to keep red");
    assert.equal(extrOf(b, 2), "1", "obj2 extruder remapped to keep green");
  });
});

test("editing ≤4 slot VALUES in place (identity assign) does NOT remap extruders", () => {
  const twoObj =
    `<?xml version="1.0"?><model><resources><object id="1"><mesh>${MESH}</mesh></object>` +
    `<object id="2"><mesh>${MESH}</mesh></object></resources>` +
    `<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 150 150 0"/></build></model>`;
  const modelSettings =
    `<?xml version="1.0"?><config><object id="1"><metadata key="extruder" value="1"/></object>` +
    `<object id="2"><metadata key="extruder" value="2"/></object></config>`;
  const entries = {
    "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00"], filament_type: ["PLA", "PLA"] }),
    "3D/3dmodel.model": twoObj,
    "Metadata/model_settings.config": modelSettings,
  };
  const extrOf = (b: Uint8Array, id: number) =>
    new RegExp(`<object id="${id}">[\\s\\S]*?key="extruder"\\s+value="(\\d+)"`).exec(ms(b))?.[1];
  return cleanThreeMF(file3mf(entries), "u1", { mode: "preserve", slots: ["#123456", "#ABCDEF"], assign: [0, 1] }).then(async (r) => {
    const b = new Uint8Array(await r.blob.arrayBuffer());
    assert.equal(extrOf(b, 1), "1", "identity assign leaves obj1 extruder untouched");
    assert.equal(extrOf(b, 2), "2", "identity assign leaves obj2 extruder untouched");
  });
});

test("subsetThreeMF renumbers a surviving plate to 1 (no phantom empty plate)", () => {
  // objects 4 & 6 live on plate 2; isolating them must renumber that plate to 1
  const sub = subsetThreeMF(MULTI_PLATE, new Set([4, 6]));
  const plateIds = [...ms(sub).matchAll(/key="plater_id" value="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(plateIds, [1]); // single surviving plate, renumbered from 2 → 1
});

test("reassignPlates puts each group on its own plate (geometry untouched)", () => {
  const multi = reassignPlates(MULTI_PLATE, [[2], [4], [6]]);
  assert.deepEqual(buildIds(multi), [2, 4, 6]); // all parts still placed
  assert.deepEqual(plateGroups(multi), [[2], [4], [6]]); // three single-object plates
});

// ---------- foreign-producer trust (Snapmaker Orca m_is_bbl_3mf whitelist) ----------
// Orca loads "geometry data only" (colours dropped) unless the <metadata name="Application">
// producer string starts with BambuStudio-/OrcaSlicer-. Converted files must be rewritten.
async function modelOf(blob: Blob): Promise<string> {
  const e = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const m = Object.entries(e).find(([p]) => p.toLowerCase().endsWith("3dmodel.model")) ??
    Object.entries(e).find(([p]) => p.toLowerCase().endsWith(".model"));
  return m ? strFromU8(m[1]) : "";
}
function pathsOf(blob: Blob): Promise<string[]> {
  return blob.arrayBuffer().then((b) => Object.keys(unzipSync(new Uint8Array(b))));
}
const appOf = (xml: string) => /<metadata name="Application">([^<]*)<\/metadata>/.exec(xml)?.[1] ?? null;
const modelWithApp = (app: string) =>
  `<?xml version="1.0"?><model><metadata name="Application">${app}</metadata><resources><object id="1"><mesh>${MESH}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;

test("foreign producer (PrusaSlicer) Application string is rewritten to OrcaSlicer-", async () => {
  const f = file3mf({ "3D/3dmodel.model": modelWithApp("PrusaSlicer-2.7.1+win64"), "Metadata/project_settings.config": project() });
  const r = await cleanThreeMF(f, "u1");
  assert.ok(appOf(await modelOf(r.blob))?.startsWith("OrcaSlicer-"));
});

test("foreign producer (Creality_Print) Application string is rewritten to OrcaSlicer-", async () => {
  const f = file3mf({ "3D/3dmodel.model": modelWithApp("Creality_Print V6.0.0.75 Alpha"), "Metadata/project_settings.config": project() });
  const r = await cleanThreeMF(f, "u1");
  assert.ok(appOf(await modelOf(r.blob))?.startsWith("OrcaSlicer-"));
});

test("native OrcaSlicer/Bambu producer is left untouched", async () => {
  for (const app of ["OrcaSlicer-2.1.1", "BambuStudio-01.09.00", "SnapmakerOrca-1.0.0", "Snapmaker_Orca-2.4.0"]) {
    const f = file3mf({ "3D/3dmodel.model": modelWithApp(app), "Metadata/project_settings.config": project() });
    const r = await cleanThreeMF(f, "u1");
    assert.equal(appOf(await modelOf(r.blob)), app);
  }
});

test("Creality vendor marker (creality.config) is stripped", async () => {
  const f = file3mf({
    "3D/3dmodel.model": modelWithApp("Creality_Print V6.0.0 Alpha"),
    "Metadata/project_settings.config": project(),
    "Metadata/creality.config": `<config><metadata key="Application" value="Creality_Print"/></config>`,
  });
  const r = await cleanThreeMF(f, "u1");
  assert.ok(!(await pathsOf(r.blob)).some((p) => /creality\.config$/i.test(p)));
});

test("rewriting the producer preserves paint_color data", async () => {
  const painted = `<?xml version="1.0"?><model><metadata name="Application">Creality_Print V6.0.0 Alpha</metadata><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2" paint_color="4"/></triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
  const f = file3mf({ "3D/3dmodel.model": painted, "Metadata/project_settings.config": project() });
  const r = await cleanThreeMF(f, "u1");
  const m = await modelOf(r.blob);
  assert.ok(appOf(m)?.startsWith("OrcaSlicer-"));
  assert.ok(m.includes('paint_color="4"'));
});

// ---------- Full Spectrum on Prusa (no project_settings.config) ----------
// Prusa files carry their palette in Slic3r_PE.config, not project_settings.config. Full Spectrum
// must still engage for >4-colour Prusa files (regression: it was gated on srcCfg and silently
// fell through to reduce-to-4, dropping the 5th colour).
test("Full Spectrum engages for a >4-colour Prusa file (no project_settings.config)", async () => {
  const { encodeSolidPaint } = await import("./paint.ts");
  const tris = [1, 2, 3, 4, 5].map((i) => `<triangle v1="0" v2="1" v3="2" slic3rpe:mmu_segmentation="${encodeSolidPaint(i)}"/>`).join("");
  const model5 = `<?xml version="1.0"?><model xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><metadata name="Application">PrusaSlicer-2.7.1</metadata><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
  const f = file3mf({
    "3D/3dmodel.model": model5,
    "Metadata/Slic3r_PE.config": `; \nfilament_colour = #FFFFFF;#000000;#FF0000;#0000FF;#808080\nfilament_type = PLA;PLA;PLA;PLA;PLA\n`,
  });
  const r = await cleanThreeMF(f, "u1", { fullSpectrum: true });
  const cfg = await cfgOf(r.blob);
  const phys = (cfg.filament_colour as string[]).map((h) => h.toUpperCase());
  assert.equal(phys.length, 4, "4 physical colours kept");
  assert.ok(phys.includes("#FFFFFF") && !phys.includes("#808080"), "white kept, mixable grey virtualised");
  assert.ok(cfg.mixed_filament_definitions && String(cfg.mixed_filament_definitions).trim(), "mixed_filament_definitions written");
  assert.ok((r.diff?.fullSpectrumMixes ?? 0) >= 1, "at least one virtual mix generated for the 5th colour");
  assert.equal(r.colorsTotal, 5);
});

test("mixedLayerHeight re-slices the mixed zones via dithering_z_step_size", async () => {
  const { encodeSolidPaint } = await import("./paint.ts");
  const tris = [1, 2, 3, 4, 5].map((i) => `<triangle v1="0" v2="1" v3="2" slic3rpe:mmu_segmentation="${encodeSolidPaint(i)}"/>`).join("");
  const model5 = `<?xml version="1.0"?><model xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
  const f = file3mf({
    "3D/3dmodel.model": model5,
    "Metadata/Slic3r_PE.config": `; \nfilament_colour = #FFFFFF;#000000;#FF0000;#0000FF;#808080\n`, // grey virtualises → mix present
  });
  // explicit height re-slices the painted mixed zones via dithering_z_step_size (the only key that
  // actually changes the slice; Local-Z must stay off for that path to apply)
  const pinned = await cfgOf((await cleanThreeMF(f, "u1", { fullSpectrum: true, mixedLayerHeight: 0.08 })).blob);
  assert.equal(pinned.dithering_z_step_size, "0.08");
  assert.equal(pinned.dithering_step_painted_zones_only, "1");
  // forcing a fixed height switches OFF the adaptive Subdivide Mix Layer (Local-Z) pipeline — mutually exclusive
  assert.equal(pinned.dithering_local_z_mode, "0");
  assert.equal(pinned.dithering_local_z_infill, "0");
  // 0 / omitted = Auto: z-step stays off (normal layer height in the mix), and Subdivide Mix Layer is
  // ON by default (Orca's dithering_local_z_mode) for cleaner mixes — verified to help on a real print.
  const auto = await cfgOf((await cleanThreeMF(f, "u1", { fullSpectrum: true, mixedLayerHeight: 0 })).blob);
  assert.equal(auto.dithering_z_step_size, "0");
  assert.equal(auto.dithering_local_z_mode, "1");
  assert.equal(auto.dithering_local_z_infill, "1");
  // mixed-zone support clearance floored at 0.35 so supports peel off painted/mixed features cleanly
  assert.ok(parseFloat(String(auto.support_top_z_distance)) >= 0.35, "FS support top gap floored at 0.35");
  // Orca only re-applies project overrides listed in different_settings_to_system when print_settings_id
  // names a system preset — otherwise our support/dithering/purge keys revert to stock on import.
  const dss = auto.different_settings_to_system as string[];
  assert.ok(Array.isArray(dss) && dss.length >= 3, "different_settings_to_system is a per-section array");
  const printDiffs = (dss[0] ?? "").split(";");
  for (const k of ["dithering_local_z_mode", "support_top_z_distance", "flush_into_support", "mixed_filament_definitions"])
    assert.ok(printDiffs.includes(k), `${k} declared as a system override so Orca keeps it`);
  assert.ok(!printDiffs.includes("purge_in_prime_tower"), "no SEMM-only purge_in_prime_tower (force-disabled on U1)");

  // Subdivide Mix Layer defaults on; opts.subdivide=false turns it (and infill subdivision) off.
  const off = await cfgOf((await cleanThreeMF(f, "u1", { fullSpectrum: true, subdivide: false })).blob);
  assert.equal(off.dithering_local_z_mode, "0", "subdivide:false disables Subdivide Mix Layer");
  assert.equal(off.dithering_local_z_infill, "0", "subdivide:false disables infill subdivision");
});

test("bestPhysicalSet: keeps un-mixable colours, virtualises the mixable one (no duplicate filament)", () => {
  // The Minion bug: white (eyes) + grey (goggles) among 5. Grey ≈ white+black is mixable; white is not.
  // Picking by usage alone dropped white → white printed grey AND a filament that duplicated grey.
  const palette = ["#F6FFF2", "#FFE700", "#000000", "#0000FF", "#A4A0AC"]; // white,yellow,black,blue,grey
  // grey barely painted, but it must still be the one dropped (it's the only mixable one).
  const usage = [3, 9, 9, 3, 1];
  const phys = bestPhysicalSet(palette, usage);
  assert.equal(phys.length, 4);
  const keptHex = phys.map((i) => palette[i]);
  assert.ok(keptHex.includes("#F6FFF2"), "white (un-mixable) kept physical");
  assert.ok(!keptHex.includes("#A4A0AC"), "grey (mixable ≈ white+black) virtualised");

  // pinned base is never dropped, even if it's the most mixable colour present.
  const pinnedGrey = bestPhysicalSet(palette, usage, [4]); // pin grey
  assert.ok(pinnedGrey.map((i) => palette[i]).includes("#A4A0AC"), "pinned colour stays physical");

  // ≤4 colours: everything kept, ordered by usage.
  assert.deepEqual(bestPhysicalSet(["#111111", "#222222"], [1, 5]), [1, 0]);
});

test("Custom-palette Full Spectrum: reproduces a ≤4-color model as mixes of the user's filaments (CMYK)", async () => {
  const { encodeSolidPaint } = await import("./paint.ts");
  const tris = [1, 2, 3].map((i) => `<triangle v1="0" v2="1" v3="2" paint_color="${encodeSolidPaint(i)}"/>`).join("");
  const m = `<?xml version="1.0"?><model><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build></model>`;
  // 3 painted colors (orange/green/purple), reproduced from a CMYK base — normal FS wouldn't even offer here.
  const f = file3mf({ "Metadata/project_settings.config": project({ filament_colour: ["#E86A17", "#2FA84F", "#8E44AD"] }), "3D/3dmodel.model": m });
  const CMYK = ["#29ABE2", "#ED1E79", "#FCEE21", "#111111"];
  const r = await cleanThreeMF(f, "u1", { fullSpectrum: true, customPhysical: CMYK });
  assert.ok((r.diff?.fullSpectrumMixes ?? 0) >= 1, "colors become mixes of the custom base");
  const cfg = await cfgOf(r.blob);
  assert.deepEqual((cfg.filament_colour as string[]).map((h) => h.toUpperCase()), CMYK, "filament_colour = the user's CMYK base");
  for (const d of String(cfg.mixed_filament_definitions).split(";").filter(Boolean)) {
    const [a, b] = d.split(",").map(Number);
    assert.ok(a >= 1 && a <= 4 && b >= 1 && b <= 4, "mix components reference the 4 base filaments");
  }
});

test("Custom-palette FS: hard colors use a 3-filament (gradient) mix — g<ids> + w<weights> + m0", async () => {
  const { encodeSolidPaint } = await import("./paint.ts");
  const tris = [1, 2].map((i) => `<triangle v1="0" v2="1" v3="2" paint_color="${encodeSolidPaint(i)}"/>`).join("");
  const m = `<?xml version="1.0"?><model><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build></model>`;
  // brown + olive — not reachable well with any 2 of CMYK, so they should go 3-way.
  const f = file3mf({ "Metadata/project_settings.config": project({ filament_colour: ["#6B4423", "#808000"] }), "3D/3dmodel.model": m });
  const r = await cleanThreeMF(f, "u1", { fullSpectrum: true, customPhysical: ["#29ABE2", "#ED1E79", "#FCEE21", "#111111"] });
  const cfg = await cfgOf(r.blob);
  const defs = String(cfg.mixed_filament_definitions).split(";").filter(Boolean);
  const threeWay = defs.filter((d) => /,g\d{3},w\d+\/\d+\/\d+,m0,/.test(d));
  assert.ok(threeWay.length >= 1, "at least one 3-filament gradient mix (g<3 ids>, w<3 weights>, m0)");
  for (const d of threeWay) {
    const g = /,g(\d{3}),/.exec(d)![1];
    const w = /,w(\d+\/\d+\/\d+),/.exec(d)![1].split("/").map(Number);
    assert.ok([...g].every((c) => +c >= 1 && +c <= 4), "gradient ids are valid filament slots");
    assert.equal(w.reduce((a, b) => a + b, 0), 100, "weights sum to 100");
  }
});

test("Full Spectrum: physical order controls filament_colour (slot) order", async () => {
  const { encodeSolidPaint } = await import("./paint.ts");
  const tris = [1, 2, 3, 4, 5].map((i) => `<triangle v1="0" v2="1" v3="2" paint_color="${encodeSolidPaint(i)}"/>`).join("");
  const m = `<?xml version="1.0"?><model><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles>${tris}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
  const f = () => file3mf({ "3D/3dmodel.model": m, "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF"], filament_type: ["PLA", "PLA", "PLA", "PLA", "PLA"] }) });
  const a = await cfgOf((await cleanThreeMF(f(), "u1", { fullSpectrum: true, physical: [0, 1, 2, 3] })).blob);
  const b = await cfgOf((await cleanThreeMF(f(), "u1", { fullSpectrum: true, physical: [1, 0, 2, 3] })).blob);
  assert.deepEqual(a.filament_colour, ["#FF0000", "#00FF00", "#0000FF", "#FFFF00"]);
  assert.deepEqual(b.filament_colour, ["#00FF00", "#FF0000", "#0000FF", "#FFFF00"]); // slots 1&2 swapped
});

// ---------- band-swap (painted, vertically colour-banded → manual M600 filament swaps) ----------
// 5 vertical wall triangles stacked in Z, each painted a clean band (states 1..5). Convert with
// bandSwap: colours 1-4 ride the 4 heads; colour 5 shares head 1 with an M600 pause at its band.
function bandedPaintedFile(): File {
  const verts: string[] = [];
  const tris: string[] = [];
  for (let k = 0; k < 5; k++) {
    const z0 = k * 4, z1 = z0 + 4, base = k * 3;
    verts.push(`<vertex x="0" y="0" z="${z0}"/>`, `<vertex x="1" y="0" z="${z0}"/>`, `<vertex x="0" y="0" z="${z1}"/>`);
    tris.push(`<triangle v1="${base}" v2="${base + 1}" v3="${base + 2}" paint_color="${encodeSolidPaint(k + 1)}"/>`);
  }
  const mesh = `<vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles>`;
  const mdl = `<?xml version="1.0"?><model><resources><object id="1"><mesh>${mesh}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
  return file3mf({
    "Metadata/project_settings.config": project({
      filament_colour: ["#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff"],
      filament_type: ["PLA", "PLA", "PLA", "PLA", "PLA"],
      layer_height: "0.2",
    }),
    "3D/3dmodel.model": mdl,
  });
}

test("analyze: painted banded file exposes a banded bandPlan", async () => {
  const a = await analyzeThreeMF(bandedPaintedFile());
  assert.equal(a.painted, true);
  assert.ok(a.bandPlan?.banded, "should detect clean vertical banding");
  assert.equal(a.bandPlan?.colorCount, 5);
  assert.equal(a.bandPlan?.manualSwaps, 1);
});

test("band-swap convert: adds one M600 pause + flattens paint onto 4 heads", async () => {
  const r = await cleanThreeMF(bandedPaintedFile(), "u1", { mode: "preserve", bandSwap: true });
  assert.equal(r.swaps.length, 1);
  assert.equal(r.swaps[0].toColour, "#ff00ff"); // the 5th colour is the one you swap in
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const cg = Object.entries(e).find(([p]) => p.toLowerCase().endsWith("custom_gcode_per_layer.xml"));
  assert.ok(cg, "custom_gcode_per_layer.xml was added");
  assert.match(strFromU8(cg![1]), /type="1"[^>]*gcode="M600"/);
  assert.match(strFromU8(cg![1]), /top_z="16\.25"/); // band 5 starts at 16: the U1's layers end at 16.05 and 16.25
  // Every painted face now maps to a head ≤ 4 (colour 5 folded onto head 1).
  const model = Object.entries(e).find(([p]) => p.toLowerCase().endsWith(".model"))!;
  const states = [...strFromU8(model[1]).matchAll(/paint_color="([0-9A-Fa-f]+)"/g)].map((m) => dominantState(m[1]));
  assert.ok(Math.max(...states) <= 4, `all paint states flattened to ≤4 heads (got ${states})`);
});

test("band-swap is opt-in: without bandSwap, a banded painted >4 file is NOT band-swapped", async () => {
  const r = await cleanThreeMF(bandedPaintedFile(), "u1", { mode: "preserve" });
  assert.equal(r.swaps.length, 0);
});

// ---------- STL → 3MF (plain-STL import) ----------
// Build a minimal binary STL (80-byte header + uint32 count + 50 bytes/triangle) in memory.
function binaryStl(tris: number[][][]): Uint8Array {
  const buf = new ArrayBuffer(84 + tris.length * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, tris.length, true); // triangle count; normals left as 0 (slicers recompute them)
  let off = 84;
  for (const tri of tris) {
    off += 12; // skip the facet normal
    for (const p of tri) {
      dv.setFloat32(off, p[0], true);
      dv.setFloat32(off + 4, p[1], true);
      dv.setFloat32(off + 8, p[2], true);
      off += 12;
    }
    off += 2; // 2-byte attribute
  }
  return new Uint8Array(buf);
}

test("parseStl: reads a binary STL's triangle count + vertex positions", () => {
  const pos = parseStl(binaryStl([[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]));
  assert.equal(pos.length, 9); // one triangle = 9 floats
  assert.deepEqual([...pos], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
});

test("stlTo3MF: wraps a binary STL cube into a valid core-spec 3MF (deduped verts)", () => {
  // Unit cube: 8 unique vertices, 12 triangles.
  const v = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const faces = [
    [0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6], [0, 5, 1], [0, 4, 5],
    [1, 6, 2], [1, 5, 6], [2, 7, 3], [2, 6, 7], [3, 4, 0], [3, 7, 4],
  ];
  const stl = binaryStl(faces.map((f) => f.map((i) => v[i])));
  assert.equal(parseStl(stl).length / 9, 12); // 12 triangles parsed

  const e = unzipSync(stlTo3MF(stl, "cube"));
  const paths = Object.keys(e);
  assert.ok(paths.includes("[Content_Types].xml"));
  assert.ok(paths.includes("_rels/.rels"));
  assert.ok(paths.includes("3D/3dmodel.model"));
  const xml = strFromU8(e["3D/3dmodel.model"]);
  assert.equal([...xml.matchAll(/<triangle\b/g)].length, 12); // all faces kept
  assert.equal([...xml.matchAll(/<vertex\b/g)].length, 8); // vertices deduped to 8 unique
  assert.match(xml, /3dmanufacturing\/core\/2015\/02/); // core-spec namespace
});

test("parseStl: ASCII STL parses to the same triangle", () => {
  const ascii = `solid t
facet normal 0 0 0
 outer loop
  vertex 0 0 0
  vertex 1 0 0
  vertex 0 1 0
 endloop
endfacet
endsolid t`;
  const pos = parseStl(new TextEncoder().encode(ascii));
  assert.equal(pos.length, 9);
  assert.deepEqual([...pos], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
});

// ---------- detectProfile ----------
// This is the gate the whole trust chain hangs on: /api/verify-design and /api/admin/attach-profile
// both set `verified` from it, and the /verified wall claims verification can't be granted by hand.
// It had no coverage at all.
test("detectProfile: a Bambu project is detected as a foreign, non-U1 profile", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ printer_model: "Bambu Lab P1S" }), "3D/3dmodel.model": model() });
  const info = await detectProfile(f);
  assert.equal(info.hasProfile, true);
  assert.equal(info.isU1, false, "a Bambu file must never verify as U1");
  assert.equal(info.foreign, true);
});

test("detectProfile: a PrusaSlicer project is detected as foreign (INI config, not JSON)", async () => {
  const f = file3mf({ "Metadata/Slic3r_PE.config": "; printer_model = MK4\n", "3D/3dmodel.model": model() });
  const info = await detectProfile(f);
  assert.equal(info.hasProfile, true);
  assert.equal(info.isU1, false);
});

test("detectProfile: the converter's own U1 output verifies as U1 (the round-trip we promise)", async () => {
  // Convert a Bambu file to U1, then feed the RESULT back in — this is exactly the path a maker takes
  // before attaching a tested profile, so it has to come back isU1.
  const src = file3mf({ "Metadata/project_settings.config": project({ printer_model: "Bambu Lab P1S" }), "3D/3dmodel.model": model() });
  const out = await cleanThreeMF(src, "u1", { mode: "preserve" });
  const info = await detectProfile(new File([await out.blob.arrayBuffer()], "converted.3mf"));
  assert.equal(info.hasProfile, true);
  assert.equal(info.isU1, true, "our own U1 output must pass the U1 check");
  assert.equal(info.foreign, false);
});

test("detectProfile: geometry-only 3mf has no profile (so it can't be verified)", async () => {
  const f = file3mf({ "3D/3dmodel.model": model() });
  const info = await detectProfile(f);
  assert.equal(info.hasProfile, false);
  assert.equal(info.isU1, false);
});

test("detectProfile: a non-.3mf filename is rejected outright", async () => {
  const z = file3mf({ "Metadata/project_settings.config": project(), "3D/3dmodel.model": model() });
  const info = await detectProfile(new File([await z.arrayBuffer()], "notamodel.zip"));
  assert.equal(info.hasProfile, false);
});

// ---------- oversized files ----------
// A 228 MB multi-plate model reported as "Couldn't read that 3MF." — the size reason was computed
// and then thrown away by the UI. The error must carry the numbers so the page can explain itself.
test("safeUnzip: over the compressed cap throws a typed error carrying real numbers", () => {
  const big = new Uint8Array(201 * 1024 * 1024);
  try {
    safeUnzip(big);
    assert.fail("should have thrown");
  } catch (e) {
    assert.ok(e instanceof ThreeMFError, "must be a ThreeMFError, not a bare Error");
    assert.equal(e.code, "too_large");
    assert.equal(e.sizeMB, 201);
    assert.equal(e.capMB, 200);
  }
});

test("safeUnzip: a normal file is unaffected by the guard", () => {
  const z = file3mf({ "Metadata/project_settings.config": project(), "3D/3dmodel.model": model() });
  assert.ok(Object.keys(safeUnzip(new Uint8Array(zipSync({ "a.txt": strToU8("hi") })))).length >= 1);
  assert.ok(z instanceof File);
});

// ---------- not a 3MF ----------
// fflate's streaming Unzip emits nothing for bytes that are not a zip, so a text file renamed .3mf
// unzipped to {} and "converted" into an archive holding only the generated project_settings.config,
// with the page saying Done (2026-11-07 review). Both 3MF readers must refuse it, with the typed error.
const notA3mf = () => new File([strToU8("this is a shopping list, not a model\n")], "list.3mf");
const isNot3mf = (e: unknown) => e instanceof ThreeMFError && e.code === "not_3mf";

test("not a 3MF: a text file named .3mf is refused by every conversion target, not converted", async () => {
  for (const target of ["u1", "generic", "current", "bambu-x1c", "prusa-core-one-indx-4t"] as const) {
    await assert.rejects(cleanThreeMF(notA3mf(), target), isNot3mf, `target ${target} converted a text file`);
  }
});

test("not a 3MF: analyzeThreeMF refuses it with the typed error (the page's 'couldn't read' message)", async () => {
  await assert.rejects(analyzeThreeMF(notA3mf()), isNot3mf);
});

test("not a 3MF: a zip with no 3D/3dmodel.model is refused too", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project(), "notes.txt": "hello" });
  await assert.rejects(cleanThreeMF(f, "u1"), isNot3mf);
  await assert.rejects(analyzeThreeMF(f), isNot3mf);
});

test("not a 3MF: a model part named by _rels/.rels instead of 3D/3dmodel.model is still a 3MF", async () => {
  const rels = `<?xml version="1.0"?><Relationships><Relationship Target="/3D/part.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  const f = file3mf({ "_rels/.rels": rels, "3D/part.model": model() });
  const r = await cleanThreeMF(f, "u1");
  assert.ok(Object.keys(unzipSync(new Uint8Array(await r.blob.arrayBuffer()))).includes("3D/part.model"));
});

test("not a 3MF: an STL wrapped by stlTo3MF still converts (the STL path is unaffected)", async () => {
  const stl = binaryStl([[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]);
  const f = new File([stlTo3MF(stl, "tri") as BlobPart], "tri.3mf");
  const r = await cleanThreeMF(f, "u1");
  assert.ok(r.kept > 1);
  await analyzeThreeMF(f); // does not throw
});

test("not a 3MF: safeUnzip itself stays a generic unzip (other code reads non-3MF zips through it)", () => {
  assert.deepEqual(Object.keys(safeUnzip(strToU8("not a zip"))), []);
  assert.deepEqual(Object.keys(safeUnzip(new Uint8Array(zipSync({ "a.txt": strToU8("hi") })))), ["a.txt"]);
});

// A real 89 MB Luffy model holds ONE 707 MB object_1.model: under the 800 MB total cap, but past
// V8's max string length, so decoding threw "Cannot create a string longer than 0x1fffffe8
// characters" and the UI showed "Couldn't read that 3MF." Found by running 484 real files.
test("textEntryTooLarge: only text entries, only past V8's string limit", () => {
  assert.equal(textEntryTooLarge("3D/Objects/object_1.model", 707 * 1024 * 1024), true);
  assert.equal(textEntryTooLarge("Metadata/project_settings.config", MAX_TEXT_ENTRY + 1), true);
  assert.equal(textEntryTooLarge("3D/3dmodel.model", MAX_TEXT_ENTRY), false, "exactly at the limit is fine");
  assert.equal(textEntryTooLarge("3D/3dmodel.model", 10 * 1024 * 1024), false, "normal model");
  // Thumbnails are never stringified, so their size is irrelevant.
  assert.equal(textEntryTooLarge("Metadata/plate_1.png", 900 * 1024 * 1024), false);
});

// ---------- U1 nozzle variants + nozzle fit ----------
// The U1 ships in four nozzle sizes; we bundle a real export for one (0.4). These assert the other
// three are DERIVED from it by a rule that reproduces the reference exactly at 0.4 — the property that
// makes the derivation checkable against a profile somebody actually printed from.

test("u1NozzleVariant: 0.4 is the bundled export itself, and says it is tested", () => {
  assert.equal(u1NozzleVariant(0.4), U1, "0.4 must be the real export, not a derived copy");
  assert.equal(U1.testedProfile, true);
  // An unknown nozzle falls back to the tested profile rather than inventing one.
  assert.equal(u1NozzleVariant(0.3), U1);
  assert.equal(u1NozzleVariant(NaN), U1);
});

test("u1NozzleVariant: each variant takes its stock preset's retraction, wipe, nozzle type and travel (Snapmaker Orca 2.4.2)", () => {
  const want: Record<number, [string, string, string, string]> = {
    0.2: ["0.4", "2", "hardened_steel", "1"],
    0.6: ["1.4", "1", "hardened_steel", "3"],
    0.8: ["1.5", "2", "hardened_steel", "1"],
  };
  for (const [n, [rl, wd, nt, rmt]] of Object.entries(want)) {
    const p = u1NozzleVariant(Number(n)).profile as Record<string, unknown>;
    assert.deepEqual(p.retraction_length, [rl, rl, rl, rl], `${n}: retraction_length`);
    assert.deepEqual(p.wipe_distance, [wd, wd, wd, wd], `${n}: wipe_distance`);
    assert.equal(p.nozzle_type, nt, `${n}: nozzle_type`);
    assert.deepEqual(p.retraction_minimum_travel, [rmt, rmt, rmt, rmt], `${n}: retraction_minimum_travel`);
  }
  // The tested 0.4 is untouched.
  assert.deepEqual((U1.profile as Record<string, unknown>).retraction_length, ["1.5", "1.5", "1.5", "1.5"]);
});
test("u1NozzleVariant: nozzle type is identity — 0.6 hardened, 0.4 stainless (2.4.2), in every mode", async () => {
  for (const mode of ["preserve", "stamp"] as const) {
    const f = file3mf({ "Metadata/project_settings.config": project({ nozzle_type: "brass" }), "3D/3dmodel.model": model() });
    assert.equal((await cfgOf((await cleanThreeMF(f, "u1", { mode, machine: u1NozzleVariant(0.6) })).blob)).nozzle_type, "hardened_steel", mode);
    assert.equal((await cfgOf((await cleanThreeMF(f, "u1", { mode })).blob)).nozzle_type, "stainless_steel", mode);
  }
});
test("u1NozzleVariant: a derived variant carries that nozzle's identity and is flagged untested", () => {
  const m = u1NozzleVariant(0.2);
  const p = m.profile as Record<string, unknown>;
  assert.equal(m.nozzle, 0.2);
  assert.equal(m.testedProfile, false, "nobody has printed from this one");
  assert.equal(m.derivedFromNozzle, 0.4);
  // Identity — this is what Snapmaker Orca matches its own library preset on.
  assert.equal(p.printer_settings_id, "Snapmaker U1 (0.2 nozzle)");
  assert.equal(p.printer_variant, "0.2");
  assert.deepEqual(p.nozzle_diameter, ["0.2", "0.2", "0.2", "0.2"]);
  assert.equal(p.printer_model, "Snapmaker U1", "same printer, different nozzle");
  // The tested profile is untouched — a derived variant must never mutate the bundled export.
  assert.deepEqual((U1.profile as Record<string, unknown>).nozzle_diameter, ["0.4", "0.4", "0.4", "0.4"]);
});

test("u1NozzleVariant: nozzle-dependent values scale, nozzle-relative ones don't", () => {
  const half = u1NozzleVariant(0.2).profile as Record<string, unknown>;
  const twice = u1NozzleVariant(0.8).profile as Record<string, unknown>;
  const ref = U1.profile as Record<string, unknown>;
  // 0.42 line width on a 0.4 nozzle is 105% of it; that ratio is preserved at every size.
  assert.equal(half.line_width, "0.21");
  assert.equal(twice.line_width, "0.84");
  assert.equal(half.initial_layer_line_width, "0.25"); // 0.5 → half
  // Layer-height limits are the reference's own 20%/80% of nozzle.
  assert.deepEqual(half.max_layer_height, ["0.16", "0.16", "0.16", "0.16"]);
  assert.deepEqual(half.min_layer_height, ["0.04", "0.04", "0.04", "0.04"]);
  // Percentages are ALREADY nozzle-relative — scaling them would apply the ratio twice.
  assert.equal(half.skin_infill_line_width, ref.skin_infill_line_width);
  assert.equal(half.skeleton_infill_line_width, "100%");
  assert.equal(half.ramming_line_width_ratio, ref.ramming_line_width_ratio, "a ratio, not a width");
  // Everything not nozzle-dependent is carried over untouched.
  assert.equal(half.printable_area !== undefined && JSON.stringify(half.printable_area), JSON.stringify(ref.printable_area));
});

test("nozzle fit: a 0.6-nozzle source converted for the 0.4 U1 has its widths refitted", async () => {
  const z = file3mf({
    "Metadata/project_settings.config": project({
      nozzle_diameter: ["0.6", "0.6", "0.6", "0.6"],
      line_width: "0.63", outer_wall_line_width: "0.63", layer_height: "0.3",
    }),
    "3D/3dmodel.model": model(),
  });
  const r = await cleanThreeMF(z, "u1", { mode: "preserve" });
  const cfg = await cfgOf(r.blob);
  // The file already DECLARED a 0.4 nozzle (identity) — before this guard it also asked for 0.63 mm
  // extrusions out of it, which is the bug this test exists for.
  assert.deepEqual(cfg.nozzle_diameter, ["0.4", "0.4", "0.4", "0.4"]);
  assert.equal(cfg.line_width, "0.42");
  assert.equal(cfg.outer_wall_line_width, "0.42");
  assert.equal(cfg.layer_height, "0.2");
  const keys = (r.diff?.nozzleFit ?? []).map((f) => f.key);
  assert.ok(keys.includes("line_width") && keys.includes("layer_height"), "the change is reported, not silent");
});

test("nozzle fit: a matching nozzle changes nothing and reports nothing", async () => {
  const z = file3mf({
    "Metadata/project_settings.config": project({
      nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"], line_width: "0.42", layer_height: "0.2",
    }),
    "3D/3dmodel.model": model(),
  });
  const r = await cleanThreeMF(z, "u1", { mode: "preserve" });
  const cfg = await cfgOf(r.blob);
  assert.equal(cfg.line_width, "0.42");
  assert.equal(cfg.layer_height, "0.2");
  assert.deepEqual(r.diff?.nozzleFit, [], "no-op for the overwhelmingly common case");
});

test("nozzle fit: layer height is held inside the target nozzle's band", async () => {
  // 0.55 mm layers on a 0.6 nozzle (92% — already aggressive). Scaled to a 0.4 nozzle that is 0.367,
  // past what a 0.4 can lay down, so it clamps to the reference's own ceiling of 80%.
  const z = file3mf({
    "Metadata/project_settings.config": project({
      nozzle_diameter: ["0.6", "0.6", "0.6", "0.6"], layer_height: "0.55",
    }),
    "3D/3dmodel.model": model(),
  });
  const cfg = await cfgOf((await cleanThreeMF(z, "u1", { mode: "preserve" })).blob);
  assert.equal(cfg.layer_height, "0.32");
});

test("nozzle fit: converting FOR a 0.2 nozzle writes that nozzle's identity and scales down", async () => {
  const z = file3mf({
    "Metadata/project_settings.config": project({
      nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"], line_width: "0.42", layer_height: "0.2",
    }),
    "3D/3dmodel.model": model(),
  });
  const r = await cleanThreeMF(z, "u1", { mode: "preserve", machine: u1NozzleVariant(0.2) });
  const cfg = await cfgOf(r.blob);
  assert.equal(cfg.printer_settings_id, "Snapmaker U1 (0.2 nozzle)");
  assert.deepEqual(cfg.nozzle_diameter, ["0.2", "0.2", "0.2", "0.2"]);
  assert.equal(cfg.line_width, "0.21");
  assert.equal(cfg.layer_height, "0.1");
  assert.equal(r.diff?.untestedProfile, true, "the UI has to be able to say this one is not tested");
});

test("nozzle fit: a source that declares no nozzle is left alone", async () => {
  const z = file3mf({ "Metadata/project_settings.config": project({ line_width: "0.42" }), "3D/3dmodel.model": model() });
  const r = await cleanThreeMF(z, "u1", { mode: "preserve" });
  assert.equal((await cfgOf(r.blob)).line_width, "0.42");
  assert.deepEqual(r.diff?.nozzleFit, []);
});

// ---------- keep-all-colours pass-through ----------
// The one >4 mode that decides nothing for the user. Its whole contract is "nothing was renumbered",
// so these assert absence of change as much as presence of it.

const overFour = (extra: Record<string, unknown> = {}) =>
  file3mf({
    "Metadata/project_settings.config": project({
      filament_colour: ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF"],
      filament_type: ["PLA", "PLA", "PLA", "PETG", "PLA", "PLA"],
      ...extra,
    }),
    "3D/3dmodel.model": model(),
  });

test("keep all colours: every filament survives, in the author's order", async () => {
  const r = await cleanThreeMF(overFour(), "u1", { mode: "preserve", keepAllColours: true });
  const cfg = await cfgOf(r.blob);
  assert.deepEqual(cfg.filament_colour, ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF"]);
  assert.deepEqual(cfg.filament_type, ["PLA", "PLA", "PLA", "PETG", "PLA", "PLA"]);
  assert.equal(r.reduced, false, "nothing was merged");
  assert.equal(r.colorsKept, 6, "all six kept — the U1's 4 heads are not the ceiling in this mode");
  assert.equal(r.diff?.keptAllColours, 6);
  // Still a U1 file: identity is swapped even though the palette is untouched.
  assert.equal(cfg.printer_model, "Snapmaker U1");
});

test("keep all colours: off by default — the same file still reduces to 4", async () => {
  const r = await cleanThreeMF(overFour(), "u1", { mode: "preserve" });
  const cfg = await cfgOf(r.blob);
  assert.equal((cfg.filament_colour as string[]).length, 4);
  assert.equal(r.colorsKept, 4);
  assert.equal(r.diff?.keptAllColours, 0);
});

test("keep all colours: ignored when the file already fits the 4 heads", async () => {
  const z = file3mf({
    "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00"], filament_type: ["PLA", "PLA"] }),
    "3D/3dmodel.model": model(),
  });
  const r = await cleanThreeMF(z, "u1", { mode: "preserve", keepAllColours: true });
  assert.equal(r.diff?.keptAllColours, 0, "nothing to pass through — this is the ordinary path");
  assert.equal((await cfgOf(r.blob)).printer_model, "Snapmaker U1");
});

test("keep all colours: no mixed-filament definitions are written", async () => {
  // Pass-through must not be mistaken for Full Spectrum. These keys exist in the U1 reference with
  // empty/off defaults, so the contract is that they stay at those defaults — not that they're absent.
  const ref = U1.profile as Record<string, unknown>;
  const cfg = await cfgOf((await cleanThreeMF(overFour(), "u1", { mode: "preserve", keepAllColours: true })).blob);
  assert.equal(cfg.mixed_filament_definitions, ref.mixed_filament_definitions);
  assert.equal(cfg.mixed_filament_definitions, "", "no mixes declared");
  assert.equal(cfg.dithering_local_z_mode, ref.dithering_local_z_mode);
});

// ---------- filament preset brand ----------
// Naming only: no print setting changes. It decides which library preset Orca resolves each slot to,
// which is what model repositories care about when they require Generic or vendor presets.

const branded = () =>
  file3mf({
    "Metadata/project_settings.config": project({
      filament_colour: ["#FF0000", "#00FF00", "#0000FF"],
      filament_type: ["PLA", "PETG", "PC"],
      filament_settings_id: ["Bambu PLA Basic", "Bambu PETG HF", "Bambu PC"],
    }),
    "3D/3dmodel.model": model(),
  });

test("filament brand: the author's preset names are kept by default", async () => {
  const r = await cleanThreeMF(branded(), "u1", { mode: "preserve" });
  const sid = (await cfgOf(r.blob)).filament_settings_id as string[];
  assert.deepEqual(sid.slice(0, 3), ["Bambu PLA Basic", "Bambu PETG HF", "Bambu PC"]);
  assert.equal(r.diff?.filamentBrand, null, "nothing was relabelled");
});

test("filament brand: generic relabels every slot to a universally-resolvable preset", async () => {
  const r = await cleanThreeMF(branded(), "u1", { mode: "preserve", filamentBrand: "generic" });
  const sid = (await cfgOf(r.blob)).filament_settings_id as string[];
  assert.deepEqual(sid.slice(0, 3), ["Generic PLA", "Generic PETG", "Generic PC"]);
  assert.equal(r.diff?.filamentBrand, "generic");
});

test("filament brand: snapmaker uses real presets and falls back where none exists", async () => {
  const sid = ((await cfgOf((await cleanThreeMF(branded(), "u1", { mode: "preserve", filamentBrand: "snapmaker" })).blob))
    .filament_settings_id) as string[];
  // PLA and PETG have Snapmaker presets in the U1 catalogue; PC does not.
  assert.deepEqual(sid.slice(0, 3), ["Snapmaker PLA", "Snapmaker PETG", "Generic PC"]);
});

test("filament brand: naming does not touch colours, types or any print setting", async () => {
  const plain = await cfgOf((await cleanThreeMF(branded(), "u1", { mode: "preserve" })).blob);
  const snap = await cfgOf((await cleanThreeMF(branded(), "u1", { mode: "preserve", filamentBrand: "snapmaker" })).blob);
  for (const k of Object.keys(plain)) {
    if (k === "filament_settings_id") continue;
    assert.deepEqual(snap[k], plain[k], `${k} must be identical — brand mode is a naming change only`);
  }
});

test("filamentPresetId: the mapping itself", () => {
  assert.equal(filamentPresetId("PLA", "snapmaker"), "Snapmaker PLA");
  assert.equal(filamentPresetId("PC", "snapmaker"), "Generic PC", "no Snapmaker PC preset exists");
  assert.equal(filamentPresetId("PETG", "generic"), "Generic PETG");
  assert.equal(filamentPresetId("PETG", "source", "Bambu PETG HF"), "Bambu PETG HF");
  assert.equal(filamentPresetId("PETG", "source"), "Generic PETG", "source with nothing to keep");
  assert.equal(filamentPresetId("", "generic"), "Generic PLA", "an empty type is not a preset name");
});

// An INDX 8T has eight slots: a 6-colour model must keep all six, not be merged down to the U1's 4.
test("reduceColors: target sets the group count; 4 stays the default", () => {
  const six = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF"];
  assert.equal(reduceColors(six, [6, 5, 4, 3, 2, 1]).colors.length, 4);
  const r8 = reduceColors(six, [6, 5, 4, 3, 2, 1], undefined, 8);
  assert.equal(r8.colors.length, 6);
  assert.deepEqual(r8.map, [0, 1, 2, 3, 4, 5]);
  const r5 = reduceColors(six, [6, 5, 4, 3, 2, 1], undefined, 5);
  assert.equal(r5.colors.length, 5);
  assert.ok(r5.map.every((g) => g >= 0 && g < 5));
});

// A compact Bambu config (only keys differing from the system preset) names its material only in
// filament_settings_id. Missing keys used to fall through to the ABS reference: Keychain+S.3mf, a PLA
// MakerWorld file, converted to ABS at 270/90 in both modes (2026-11-01).
test("materialFromPresetName reads the material out of a preset name", () => {
  assert.equal(materialFromPresetName("Bambu PLA Basic @BBL A1"), "PLA");
  assert.equal(materialFromPresetName("Bambu PETG HF @BBL X1C"), "PETG");
  assert.equal(materialFromPresetName("Generic PETG-CF @System"), "PETG-CF");
  assert.equal(materialFromPresetName("Bambu PC FR @BBL X1C"), "PC");
  assert.equal(materialFromPresetName("Polymaker PolyTerra"), undefined);
  assert.equal(materialFromPresetName(undefined), undefined);
});
for (const mode of ["preserve", "stamp"] as const) {
  test(`compact config (${mode}): material from the preset name, its U1 temps for keys the source left out`, async () => {
    const f = file3mf({
      "Metadata/project_settings.config": JSON.stringify({
        printer_settings_id: "Bambu Lab A1 0.4 nozzle",
        filament_colour: ["#000000", "#FFFFFF"],
        filament_settings_id: ["Bambu PLA Basic @BBL A1", "Bambu PETG HF @BBL A1"],
        ...(mode === "preserve" ? { hot_plate_temp: ["60", "70"] } : {}),
      }),
      "3D/3dmodel.model": model(),
    });
    const c = await cfgOf((await cleanThreeMF(f, "u1", { mode })).blob);
    const types = c.filament_type as string[];
    assert.deepEqual(types.slice(0, 2), ["PLA", "PETG"]);
    assert.ok(!types.includes("ABS"), `no ABS slots: ${types}`);
    const noz = (c.nozzle_temperature as string[]).map(Number);
    assert.ok(noz[0] <= 230, `PLA nozzle ${noz[0]}`);
    assert.ok(noz[1] < 270, `PETG nozzle ${noz[1]}`);
    // A key the creator DID set survives preserve mode.
    if (mode === "preserve") assert.deepEqual((c.hot_plate_temp as string[]).slice(0, 2), ["60", "70"]);
  });
}

test("bestPhysicalSet: a 40-colour palette resolves quickly (was ~O(N⁵): 30 colours took 32 s)", () => {
  const palette = Array.from({ length: 40 }, (_, i) => {
    const v = (i * 2654435761) >>> 0; // spread hues deterministically
    return "#" + (v & 0xffffff).toString(16).padStart(6, "0");
  });
  const t0 = performance.now();
  const phys = bestPhysicalSet(palette, palette.map((_, i) => 40 - i));
  const ms = performance.now() - t0;
  assert.equal(phys.length, 4);
  assert.equal(new Set(phys).size, 4);
  assert.ok(ms < 2000, `took ${Math.round(ms)} ms`);
});

test("a palette past MAX_COLORS is refused by analysis and by a non-U1 retarget, not ground through", async () => {
  const many = Array.from({ length: 200 }, (_, i) => "#" + i.toString(16).padStart(6, "0"));
  const f = () => file3mf({ "Metadata/project_settings.config": project({ filament_colour: many }), "3D/3dmodel.model": model(`<x paint_color="4"/>`) });
  await assert.rejects(analyzeThreeMF(f()), /200 filament colours/);
  await assert.rejects(cleanThreeMF(f(), "bambu-x1c"), /200 filament colours/);
});

test("retarget: a slot colour edited without reordering reaches the output (was dropped: reduced=false)", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00"], filament_type: ["PLA", "PLA"] }),
    "3D/3dmodel.model": model(),
  });
  const r = await cleanThreeMF(f, "bambu-x1c", { slots: ["#FF0000", "#0000FF"], assign: [0, 1] });
  const c = await cfgOf(r.blob);
  assert.deepEqual(c.filament_colour, ["#FF0000", "#0000FF"]);
  assert.equal(r.reduced, false);
});
// README "Known behaviours": upstream OrcaSlicer takes the U1 start from its own U1 profile, because we
// never declare these keys. Declared, upstream cannot parse 2.4.2's start (chamber_cooling_mode) and
// the file does not slice (Dev Hub, 2026-11-30).
test("U1 files never declare start/tool-change G-code or nozzle type as differences", async () => {
  for (const opts of [{ mode: "preserve" }, { mode: "stamp" }, { mode: "preserve", fullSpectrum: true }, { mode: "preserve", machine: u1NozzleVariant(0.6) }] as const) {
    const f = file3mf({ "Metadata/project_settings.config": project({ machine_start_gcode: "G28 ; custom", change_filament_gcode: "T[next_extruder]", nozzle_type: "brass" }), "3D/3dmodel.model": model() });
    const c = await cfgOf((await cleanThreeMF(f, "u1", opts as never)).blob);
    const declared = ((c.different_settings_to_system as string[]) ?? []).join(";").split(";");
    for (const k of ["machine_start_gcode", "change_filament_gcode", "nozzle_type", "machine_end_gcode"]) assert.ok(!declared.includes(k), `${JSON.stringify(Object.keys(opts))}: declares ${k}`);
  }
});

// ---------- a one-plate layout from a bigger bed ----------
// A Prusa XL (360 mm) layout landed off the U1's 270 mm bed: upstream OrcaSlicer 2.5.1 refused it
// (CLI_OBJECTS_PARTLY_INSIDE), Snapmaker Orca showed parts off the plate (2026-11-30, T-rex + dragon).
const BIG = `<vertices><vertex x="0" y="0" z="0"/><vertex x="100" y="0" z="0"/><vertex x="0" y="40" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles>`;
const bigModel = (items: string, comps = "") =>
  `<?xml version="1.0"?><model><resources><object id="1"><mesh>${BIG}</mesh></object>${comps}</resources><build>${items}</build></model>`;
async function placed(f: File) {
  const r = await cleanThreeMF(f, "u1");
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const t = [...strFromU8(e["3D/3dmodel.model"]).matchAll(/transform="([^"]+)"/g)].map((m) => m[1].split(" ").map(Number));
  return { r, t };
}
test("an arrangement off the U1 bed that fits moves as one block to the bed centre", async () => {
  // Two parts 40 mm deep at y = 200 and 290: the block spans y 200..330 (130 deep), off the 271 edge.
  const f = file3mf({ "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 150 200 0"/><item objectid="1" transform="1 0 0 0 1 0 0 0 1 150 290 0"/>`) });
  const { r, t } = await placed(f);
  assert.ok(r.diff?.recentred, "recentred");
  const ys = [t[0][10], t[1][10]], xs = [t[0][9], t[1][9]];
  assert.equal(ys[1] - ys[0], 90, "the parts keep their places relative to each other");
  // Bounds x 150..250 → centre 135.5 (U1 bed 0.5..270.5); y 200..330 → centre 136 (1..271).
  assert.ok(Math.abs((xs[0] + xs[0] + 100) / 2 - 135.5) < 1e-6, `x centred: ${xs[0]}`);
  assert.ok(Math.abs((ys[0] + ys[1] + 40) / 2 - 136) < 1e-6, `y centred: ${ys}`);
});
test("re-centring measures components and rotations, not just the item origin", async () => {
  // A component placed 200 mm along y inside its object, the item rotated 90° about z.
  const comps = `<object id="2"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 0 200 0"/></components></object>`;
  const f = file3mf({ "3D/3dmodel.model": bigModel(`<item objectid="2" transform="0 1 0 -1 0 0 0 0 1 100 50 0"/>`, comps) });
  const { r, t } = await placed(f);
  assert.ok(r.diff?.recentred, "the rotated component reached x < 0, so it moved");
  // Rotated: X = −y + tx over the component's y 200..240, Y = x + ty over 0..100: 40 wide, 100 deep.
  const it = t[t.length - 1]; // the build item (the component's transform comes first in the file)
  const x0 = -(200 + 40) + it[9], x1 = -200 + it[9], y0 = it[10], y1 = it[10] + 100;
  assert.ok(Math.abs((x0 + x1) / 2 - 135.5) < 1e-6 && Math.abs((y0 + y1) / 2 - 136) < 1e-6, `centred: x ${x0}..${x1} y ${y0}..${y1}`);
});
test("a layout already on the U1 bed is not re-centred", async () => {
  const f = file3mf({ "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 20 20 0"/>`) });
  const { r } = await placed(f);
  assert.equal(r.diff?.recentred, undefined);
});
test("a layout too big for the U1 bed is left for the user to arrange", async () => {
  const f = file3mf({ "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/><item objectid="1" transform="1 0 0 0 1 0 0 0 1 250 0 0"/>`) });
  const { r, t } = await placed(f);
  assert.equal(r.diff?.recentred, undefined, "350 mm wide does not fit 270");
  assert.equal(t[1][9] - t[0][9], 250);
});
test("a multi-plate file is not re-centred as one block", async () => {
  const plate = (id: number, obj: number) => `<plate><metadata key="plater_id" value="${id}"/><model_instance><metadata key="object_id" value="${obj}"/><metadata key="instance_id" value="0"/></model_instance></plate>`;
  const ms = `<?xml version="1.0"?><config>${plate(1, 1)}${plate(2, 3)}</config>`;
  const twoObj = `<?xml version="1.0"?><model><resources><object id="1"><mesh>${BIG}</mesh></object><object id="3"><mesh>${BIG}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 10 0"/><item objectid="3" transform="1 0 0 0 1 0 0 0 1 320 10 0"/></build></model>`;
  const f = file3mf({ "3D/3dmodel.model": twoObj, "Metadata/model_settings.config": ms, "Metadata/project_settings.config": project() });
  const { r } = await placed(f);
  assert.equal(r.diff?.recentred, undefined);
});

// Upstream OrcaSlicer 2.5.1 treats a file declaring nothing as fully custom, keeps 2.4.2's start and
// fails to parse it (exit 156). Stamp mode declared nothing; now it declares every key but the four.
test("stamp mode declares its settings (so upstream OrcaSlicer rebuilds the U1 start), never the four", async () => {
  for (const machine of [undefined, u1NozzleVariant(0.6)]) {
    const f = file3mf({ "Metadata/project_settings.config": project(), "3D/3dmodel.model": model() });
    const c = await cfgOf((await cleanThreeMF(f, "u1", { mode: "stamp", machine })).blob);
    const d = c.different_settings_to_system as string[];
    assert.equal(d.length, (c.filament_colour as unknown[]).length + 2, "one entry per print, filament and printer");
    for (const entry of d) {
      const keys = entry.split(";");
      for (const k of ["layer_height", "enable_prime_tower", "flush_volumes_matrix", "nozzle_temperature"]) assert.ok(keys.includes(k), `declares ${k}`);
      for (const k of ["machine_start_gcode", "change_filament_gcode", "machine_end_gcode", "nozzle_type", "print_settings_id"]) assert.ok(!keys.includes(k), `never ${k}`);
    }
  }
});

// ---------- colour usage by material ----------
// A Lightbox Maker box lost its black body when 5 colours became 4: "least used" counted parts, and the
// body is 4 big parts against the picture's 237 small ones (2026-11-30).
const cube = (s: number, x = 0) => `<mesh><vertices>${[[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0], [0, 0, s], [s, 0, s], [s, s, s], [0, s, s]].map(([a, b, c]) => `<vertex x="${a + x}" y="${b}" z="${c}"/>`).join("")}</vertices><triangles>${[[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]].map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh>`;
test("meshVolume: a closed cube's volume, wherever it sits", () => {
  assert.ok(Math.abs(meshVolume(cube(10)) - 1000) < 1e-9);
  assert.ok(Math.abs(meshVolume(cube(3, 500)) - 27) < 1e-9);
});
test("colour usage is the volume each colour prints, not how many parts name it", async () => {
  // Object 1 = the body: 1 part, 40 mm cube, extruder 5. Object 2 = the picture: 8 small parts on 1..4.
  const small = [1, 1, 2, 2, 3, 3, 4, 4];
  const comps = small.map((_, k) => `<component objectid="${11 + k}"/>`).join("");
  const res = `<object id="10">${cube(40)}</object>${small.map((_, k) => `<object id="${11 + k}">${cube(2, 50 + k * 3)}</object>`).join("")}` +
    `<object id="1"><components><component objectid="10"/></components></object><object id="2"><components>${comps}</components></object>`;
  const xml = `<?xml version="1.0"?><model><resources>${res}</resources><build><item objectid="1"/><item objectid="2"/></build></model>`;
  const ms = `<?xml version="1.0"?><config><object id="1"><metadata key="extruder" value="5"/><part id="10" subtype="normal_part"/></object>` +
    `<object id="2"><metadata key="extruder" value="1"/>${small.map((e, k) => `<part id="${11 + k}" subtype="normal_part"><metadata key="extruder" value="${e}"/></part>`).join("")}</object></config>`;
  const cols = ["#26221F", "#C5502E", "#D6944E", "#EFEAD4", "#000000"];
  const f = file3mf({ "3D/3dmodel.model": xml, "Metadata/model_settings.config": ms, "Metadata/project_settings.config": project({ filament_colour: cols, filament_type: cols.map(() => "PLA") }) });
  const a = await analyzeThreeMF(f);
  assert.deepEqual(a.usage.map((u) => Math.round(u)), [16, 16, 16, 16, 64000]);
  const r = reduceColors(a.colors, a.usage, undefined, 4);
  assert.ok(r.colors.includes("#000000"), `the body's black stays: ${r.colors}`);
});
test("colour usage falls back to part counts when there is no model_settings to measure", async () => {
  const cols = ["#FF0000", "#00FF00"];
  const f = file3mf({ "3D/3dmodel.model": model(), "Metadata/project_settings.config": project({ filament_colour: cols, filament_type: ["PLA", "PLA"] }) });
  const a = await analyzeThreeMF(f);
  assert.ok(a.usage.every((u) => Number.isInteger(u)), `counts: ${a.usage}`);
});

// Painted files: usage was the number of painted triangles, so a big flat area (a few large triangles)
// could count as the least used. It is the surface area per colour; unpainted triangles count for their
// part's extruder.
test("tallyPaintUsage: area per colour, unpainted triangles to their part's extruder", () => {
  // Object 1 (extruder 5): one big 100×100 triangle, unpainted. Object 2 (extruder 1): 40 small 1×1
  // triangles painted state 2 ("8") and one unpainted 2×2 triangle.
  const big = `<object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="100" y="0" z="0"/><vertex x="0" y="100" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>`;
  const vs: string[] = [], ts: string[] = [];
  for (let k = 0; k < 40; k++) {
    vs.push(`<vertex x="${k * 2}" y="200" z="0"/><vertex x="${k * 2 + 1}" y="200" z="0"/><vertex x="${k * 2}" y="201" z="0"/>`);
    ts.push(`<triangle v1="${k * 3}" v2="${k * 3 + 1}" v3="${k * 3 + 2}" paint_color="8"/>`);
  }
  vs.push(`<vertex x="0" y="300" z="0"/><vertex x="2" y="300" z="0"/><vertex x="0" y="302" z="0"/>`);
  ts.push(`<triangle v1="120" v2="121" v3="122"/>`);
  const small = `<object id="2"><mesh><vertices>${vs.join("")}</vertices><triangles>${ts.join("")}</triangles></mesh></object>`;
  const xml = `<?xml version="1.0"?><model><resources>${big}${small}</resources><build><item objectid="1"/><item objectid="2"/></build></model>`;
  const ms = `<?xml version="1.0"?><config><object id="1"><metadata key="extruder" value="5"/></object><object id="2"><metadata key="extruder" value="1"/></object></config>`;
  const u = tallyPaintUsage({ "3D/3dmodel.model": strToU8(xml), "Metadata/model_settings.config": strToU8(ms) }, 5);
  assert.deepEqual(u.map((x) => Math.round(x * 10) / 10), [2, 20, 0, 0, 5000]);
});
test("tallyPaintUsage: without model_settings, painted triangles count by area", () => {
  const xml = `<?xml version="1.0"?><model><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2" paint_color="0C"/><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  assert.deepEqual(tallyPaintUsage({ "3D/3dmodel.model": strToU8(xml) }, 3), [0, 0, 50]);
});

// A painted PrusaSlicer file has no model_settings: an unpainted triangle prints in its object's
// extruder from Slic3r_PE_model.config. It was left out of the usage, so a big unpainted body counted
// for nothing (Khayt attributes it; Dev Hub 2026-12-01).
test("tallyPaintUsage: PrusaSlicer unpainted triangles count for their object's extruder", () => {
  const tri = (x: number, s: number, paint = "") => ({ v: `<vertex x="${x}" y="0" z="0"/><vertex x="${x + s}" y="0" z="0"/><vertex x="${x}" y="${s}" z="0"/>`, paint });
  const obj = (id: number, parts: { v: string; paint: string }[]) =>
    `<object id="${id}" type="model"><mesh><vertices>${parts.map((p) => p.v).join("")}</vertices><triangles>${parts.map((p, k) => `<triangle v1="${3 * k}" v2="${3 * k + 1}" v3="${3 * k + 2}"${p.paint ? ` paint_color="${p.paint}"` : ""}/>`).join("")}</triangles></mesh></object>`;
  // Object 1 on extruder 3: one big unpainted triangle (5000) + one painted state-1 triangle (0.5).
  // Object 2 with extruder 0 (= default, 1): one unpainted triangle (2).
  const xml = `<?xml version="1.0"?><model><resources>${obj(1, [tri(0, 100), tri(200, 1, "4")])}${obj(2, [tri(0, 2)])}</resources><build><item objectid="1"/><item objectid="2"/></build></model>`;
  const cfg = `<?xml version="1.0"?><config><object id="1" instances_count="1"><metadata type="object" key="extruder" value="3"/></object><object id="2" instances_count="1"><metadata type="object" key="extruder" value="0"/></object></config>`;
  const u = tallyPaintUsage({ "3D/3dmodel.model": strToU8(xml), "Metadata/Slic3r_PE_model.config": strToU8(cfg) }, 3);
  assert.deepEqual(u.map((x) => Math.round(x * 10) / 10), [2.5, 0, 5000]);
});
test("tallyPaintUsage: each object's triangles use that object's own vertices", () => {
  // Two objects, each one triangle indexed 0,1,2 in ITS vertex list: object 1 is tiny (0.5), object 2
  // big (5000). Measured over the whole file, object 2's indices hit object 1's vertices (0.5).
  const o = (id: number, s: number, paint: string) => `<object id="${id}" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="${s}" y="0" z="0"/><vertex x="0" y="${s}" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2" paint_color="${paint}"/></triangles></mesh></object>`;
  const xml = `<?xml version="1.0"?><model><resources>${o(1, 1, "4")}${o(2, 100, "8")}</resources><build><item objectid="1"/><item objectid="2"/></build></model>`;
  assert.deepEqual(tallyPaintUsage({ "3D/3dmodel.model": strToU8(xml) }, 2).map((x) => Math.round(x * 10) / 10), [0.5, 5000]);
});

test("stamp mode keeps each slot's MATERIAL range; preserve declares the U1 envelope", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project(), "3D/3dmodel.model": model() });
  const st = await cfgOf((await cleanThreeMF(f, "u1", { mode: "stamp" })).blob);
  assert.deepEqual([(st.nozzle_temperature_range_low as string[])[0], (st.nozzle_temperature_range_high as string[])[0]], ["190", "240"], "PLA's own range");
  const pr = await cfgOf((await cleanThreeMF(f, "u1", { mode: "preserve" })).blob);
  assert.deepEqual([(pr.nozzle_temperature_range_low as string[])[0], (pr.nozzle_temperature_range_high as string[])[0]], ["190", "300"]);
});

// ---------- a retarget onto a smaller bed ----------
// A 256 mm A1 layout sent to the 180 mm A1 mini kept its placements: Bambu Studio 2.9.2 refused it
// ("Found Object … partly inside", the Business Card file), and its prime tower stayed at y = 220.7,
// off the bed, so the A1 mini's G-code check failed (error_code 4, AutoFeeder). 2026-12-01.
async function retargeted(f: File, target: string) {
  const r = await cleanThreeMF(f, target as never);
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const t = [...strFromU8(e["3D/3dmodel.model"]).matchAll(/<item\b[^>]*transform="([^"]+)"/g)].map((m) => m[1].split(" ").map(Number));
  return { t, cfg: JSON.parse(strFromU8(e["Metadata/project_settings.config"])) as Record<string, unknown> };
}
const offMini = (cfg: Record<string, unknown> = {}) =>
  file3mf({
    "Metadata/project_settings.config": project(cfg),
    // Two 100×40 parts at x 150..250: on the A1's 256 mm bed, off the A1 mini's 180.
    "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 150 100 0"/><item objectid="1" transform="1 0 0 0 1 0 0 0 1 150 150 0"/>`),
  });
test("retarget to a smaller bed: an arrangement off the A1 mini's 180 mm bed moves as one block to its centre", async () => {
  const { t, cfg } = await retargeted(offMini(), "bambu-a1-mini");
  assert.deepEqual(cfg.printable_area, ["0x0", "180x0", "180x180", "0x180"]);
  // Block x 150..250 × y 100..190 → centred on 90,90: x 40..140, y 45..135.
  assert.deepEqual([t[0][9], t[0][10], t[1][9], t[1][10]], [40, 45, 40, 95]);
});
test("retarget to a same-size bed (A1 → X1C, 256 mm) leaves the author's layout alone", async () => {
  const { t } = await retargeted(offMini(), "bambu-x1c");
  assert.deepEqual([t[0][9], t[0][10], t[1][9], t[1][10]], [150, 100, 150, 150]);
});
test("retarget to a smaller bed: parts that cannot fit (200 mm) are left where they are and reported", () => {
  const main = bigModel(`<item objectid="1" transform="2 0 0 0 2 0 0 0 1 20 20 0"/>`);
  const e = { "3D/3dmodel.model": strToU8(main) };
  const l = layoutOnBed(e, main, null, ["0x0", "256x0", "256x256", "0x256"], { printable_area: ["0x0", "180x0", "180x180", "0x180"] })!;
  assert.equal(l.shifts.size, 0);
  assert.deepEqual(l.off, [1]);
});
test("retarget to a smaller bed, multi-plate: a part on plate 2 lands on plate 2 of the A1 mini", async () => {
  // Plate 2 starts at 256 × 1.2 = 307.2 on the A1; local x 150..250 is off a 180 mm plate. On the
  // A1 mini plate 2 starts at 216, and the part is centred on it: local x 40.
  const f = file3mf({
    "Metadata/project_settings.config": project(),
    "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 20 20 0"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 ${307.2 + 150} 100 0"/>`).replace("</resources>", `<object id="2"><mesh>${BIG}</mesh></object></resources>`),
    "Metadata/model_settings.config": `<config><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="0"/></model_instance></plate><plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance></plate></config>`,
  });
  const { t } = await retargeted(f, "bambu-a1-mini");
  assert.deepEqual([t[0][9], t[0][10]], [20, 20], "plate 1's part was already on the bed");
  assert.ok(Math.abs(t[1][9] - (216 + 40)) < 1e-6, `plate 2 part at ${t[1][9]}, want 256`);
  assert.ok(Math.abs(t[1][10] - 70) < 1e-6, `y centred: ${t[1][10]}`);
});
test("retarget to a smaller bed: the prime tower moves with its plate's parts when they fit together", async () => {
  // Parts x 60..160 × y 180..220 and the tower at 15,220, 4 mm wider all round (3 mm brim and 1): together
  // 11..160 across, so moved by 90 - 85.5 = 4.5 to the middle. The tower keeps its place beside the parts
  // (45 mm left, 40 mm behind).
  const f = file3mf({
    "Metadata/project_settings.config": project({ wipe_tower_x: ["15"], wipe_tower_y: ["220"], prime_tower_width: "35", enable_prime_tower: "1" }),
    "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 60 180 0"/>`),
  });
  const { t, cfg } = await retargeted(f, "bambu-a1-mini");
  assert.equal(t[0][9], 64.5);
  const [x, y] = [cfg.wipe_tower_x, cfg.wipe_tower_y].map((v) => Number((v as string[])[0]));
  assert.deepEqual([+(t[0][9] - x).toFixed(3), +(y - t[0][10]).toFixed(3)], [45, 40]);
  assert.ok(t[0][10] >= 0 && y + 35 <= 180, `parts from y ${t[0][10]}, tower at ${y}`);
});
test("retarget to a smaller bed: a tower that cannot travel with the parts goes to a corner clear of them", async () => {
  // The tower isn't asked for, so the parts go to the middle (60 - 38 = 22) without it. Its place, y 220, is off the bed. Bambu's own
  // default corner (back-left), 8 mm in for the brim and skirt, is clear of the parts: x 8,
  // y 180 − 36 − 8 = 136.
  const f = file3mf({
    "Metadata/project_settings.config": project({ wipe_tower_x: ["15"], wipe_tower_y: ["220"], prime_tower_width: "35" }),
    "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 60 60 0"/>`),
  });
  const { t, cfg } = await retargeted(f, "bambu-a1-mini");
  assert.deepEqual([t[0][9], t[0][10]], [22, 22]);
  assert.deepEqual([cfg.wipe_tower_x, cfg.wipe_tower_y], [["8"], ["136"]]);
});
test("retarget: a tower that is off (enable_prime_tower 0) is not moved", async () => {
  const { cfg } = await retargeted(offMini({ wipe_tower_x: ["15"], wipe_tower_y: ["220"], enable_prime_tower: "0" }), "bambu-a1-mini");
  assert.deepEqual([cfg.wipe_tower_x, cfg.wipe_tower_y], [["15"], ["220"]]);
});
test("fit warnings name the printer and its bed (the extension's English text too)", () => {
  const w = { level: "warn" as const, key: "warnTooBig", params: { x: 200, y: 10, z: 10, printer: "Bambu Lab A1 mini", bedX: 180, bedY: 180, maxZ: 180 } };
  assert.match(warningTextEn(w), /Bambu Lab A1 mini's 180×180×180 mm/);
});

// ---------- the U1 from a bigger bed: every plate, and the tower ----------
// Only one-plate files were fitted onto the U1's 270 mm bed. Plate 2 of a 350 mm H2D project kept a
// part at local x 220..320, and a preserved prime tower at x 300 stayed off the bed (2026-12-02).
const H2D = { printer_model: "Bambu Lab H2D", printable_area: ["0x0", "350x0", "350x320", "0x320"] };
const u1Of = async (f: File) => {
  const r = await cleanThreeMF(f, "u1", { mode: "preserve" });
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const t = [...strFromU8(e["3D/3dmodel.model"]).matchAll(/<item\b[^>]*transform="([^"]+)"/g)].map((m) => m[1].split(" ").map(Number));
  return { t, cfg: JSON.parse(strFromU8(e["Metadata/project_settings.config"])) as Record<string, unknown> };
};
test("U1 from a bigger bed, multi-plate: plate 2's part lands on plate 2", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project(H2D),
    "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 50 50 0"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 ${420 + 220} 50 0"/>`).replace("</resources>", `<object id="2"><mesh>${BIG}</mesh></object></resources>`),
    "Metadata/model_settings.config": `<config><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="0"/></model_instance></plate><plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance></plate></config>`,
  });
  const { t } = await u1Of(f);
  const local = t[1][9] - 270 * 1.2;
  assert.ok(local >= 0.5 && local + 100 <= 270.5, `plate 2 part at local x ${local}..${local + 100}`);
});
test("U1 from a bigger bed, one plate: a preserved tower off the bed goes to a clear corner", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({ ...H2D, wipe_tower_x: ["300"], wipe_tower_y: ["250"], prime_tower_width: "35" }),
    "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 50 50 0"/>`),
  });
  const { cfg } = await u1Of(f);
  // U1 bed 0.5..270.5 × 1..271: back-left, 8 mm in: x 8.5, y 271 − 36 − 8 = 227.
  assert.deepEqual([cfg.wipe_tower_x, cfg.wipe_tower_y], [["8.5"], ["227"]]);
});
test("U1: a tower already on the bed is left where the creator put it", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({ ...H2D, wipe_tower_x: ["150"], wipe_tower_y: ["150"], prime_tower_width: "35" }),
    "3D/3dmodel.model": bigModel(`<item objectid="1" transform="1 0 0 0 1 0 0 0 1 20 20 0"/>`),
  });
  const { cfg } = await u1Of(f);
  assert.deepEqual([cfg.wipe_tower_x, cfg.wipe_tower_y], [["150"], ["150"]]);
});

// ---------- Orca-family files for a Bambu printer ----------
// A U1 file (and so every image-tool output) retargeted for a Bambu printer: Bambu Studio 2.9.2 ignored
// its settings (producer "OrcaSlicer-2.1.1"), then refused "100%" line widths and cubic infill at 100%,
// and printed a 4-colour HueForge in one filament (wall/sparse/solid_infill_filament = 1). 2026-12-03.
test("bambuCompat: % line widths → mm of the nozzle; feature filaments → 0; 100% cubic → zig-zag", () => {
  const o: Record<string, unknown> = { skeleton_infill_line_width: "100%", skin_infill_line_width: "100%", line_width: "0.42", wall_filament: "1", sparse_infill_filament: "1", solid_infill_filament: "1", sparse_infill_density: "100%", sparse_infill_pattern: "cubic", ooze_prevention: "1" };
  bambuCompat(o, 0.4, false);
  assert.deepEqual([o.skeleton_infill_line_width, o.line_width, o.wall_filament, o.sparse_infill_filament, o.sparse_infill_pattern, o.ooze_prevention], ["0.4", "0.42", "0", "0", "zig-zag", "0"]);
});
test("bambuCompat: a Bambu Studio source keeps its own feature filaments; a pattern Bambu accepts at 100% stays", () => {
  const o: Record<string, unknown> = { wall_filament: "2", sparse_infill_density: "100%", sparse_infill_pattern: "monotonic" };
  bambuCompat(o, 0.4, true);
  assert.deepEqual([o.wall_filament, o.sparse_infill_pattern], ["2", "monotonic"]);
});
test("retarget for a Bambu printer: an Orca-made file is stamped BambuStudio so its settings are read", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({ skeleton_infill_line_width: "100%", wall_filament: "1" }),
    "3D/3dmodel.model": model().replace("<resources>", '<metadata name="Application">OrcaSlicer-2.1.1</metadata><resources>'),
  });
  const r = await cleanThreeMF(f, "bambu-x1c");
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  assert.match(strFromU8(e["3D/3dmodel.model"]), /<metadata name="Application">BambuStudio-/);
  const c = JSON.parse(strFromU8(e["Metadata/project_settings.config"]));
  assert.deepEqual([c.skeleton_infill_line_width, c.wall_filament], ["0.4", "0"]);
});

test("retarget for a Bambu printer: a file that names no producer gets Bambu Studio's (the image tools' flat plate)", async () => {
  const r = await cleanThreeMF(file3mf({ "Metadata/project_settings.config": project(), "3D/3dmodel.model": model() }), "bambu-a1-mini");
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  assert.match(strFromU8(e["3D/3dmodel.model"]), /<model\b[^>]*><metadata name="Application">BambuStudio-/);
});

// ---------- one nozzle (2026-12-03) ----------
// A single-nozzle printer keeps a by-height file's colours as pauses: Bambu Studio and OrcaSlicer write
// the printer preset's own pause command there (a colour change on the loaded extruder came out empty).
test("one nozzle: by-height tool changes become pauses on extruder 1; a change to the loaded colour is dropped", () => {
  const xml = `<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="2" type="2" extruder="2" color="#FF0000" extra="" gcode="tool_change"/><layer top_z="4" type="2" extruder="2" color="#FF0000" extra="" gcode="tool_change"/><layer top_z="6" type="1" extruder="1" color="" extra="" gcode="M601"/><layer top_z="8" type="2" extruder="3" color="#0000FF" extra="" gcode="tool_change"/></plate></custom_gcodes_per_layer>`;
  const r = singleNozzleColourChanges(xml, ["#FFFFFF", "#FF0000", "#0000FF"]);
  assert.equal((r.xml.match(/type="2"/g) ?? []).length, 0);
  assert.equal((r.xml.match(/type="1"/g) ?? []).length, 3, "two new pauses plus the source's own");
  assert.deepEqual(r.instructions.map((i) => [i.z, i.fromSlot, i.toSlot]), [[2, 1, 2], [8, 2, 3]]);
});
test("one nozzle: a by-height file converted for an Ender keeps its colours as a swap list, slot 1 the bottom colour", async () => {
  const f = file3mf({
    "Metadata/project_settings.config": project({ filament_colour: ["#E0E0E0", "#C21807", "#1F4FD8"], filament_type: ["PLA", "PLA", "PLA"] }),
    "3D/3dmodel.model": model(),
    "Metadata/model_settings.config": `<config><object id="1"><metadata key="extruder" value="1"/></object></config>`,
    "Metadata/custom_gcode_per_layer.xml": `<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="5" type="2" extruder="2" color="#C21807" extra="" gcode="tool_change"/><layer top_z="10" type="2" extruder="3" color="#1F4FD8" extra="" gcode="tool_change"/></plate></custom_gcodes_per_layer>`,
  });
  const r = await cleanThreeMF(f, "creality-ender-3-v3");
  assert.equal(r.swaps.length, 2);
  const c = await cfgOf(r.blob);
  assert.deepEqual(c.filament_colour, ["#E0E0E0"]);
});
test("one nozzle: a painted file with no height changes merges into one colour and lists no pauses", async () => {
  const f = file3mf({ "Metadata/project_settings.config": project({ filament_colour: ["#FF0000", "#00FF00"], filament_type: ["PLA", "PLA"] }), "3D/3dmodel.model": model() });
  const r = await cleanThreeMF(f, "bambu-a1-no-ams");
  assert.equal(r.swaps.length, 0);
  assert.equal((await cfgOf(r.blob)).filament_colour.length, 1);
});
