// A file for another Bambu printer names that printer's own presets, so Bambu Studio fills in their start code. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, type CleanOpts, type CleanTarget } from "./convert.ts";
import { canTarget, MACHINES, RETARGET_MACHINES } from "./targets.ts";
import table from "./bambu-presets.json" with { type: "json" };

const MESH = `<vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/><vertex x="0" y="0" z="9"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles>`;
const CODE = "M106 P3 S200", COLOURS = ["#FF0000", "#00FF00", "#0000FF"], BASIC = "Bambu PLA Basic @BBL X1C";

async function convert(target: string, cfg: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, opts: CleanOpts = {}) {
  const ids = [(cfg.filament_settings_id as string[]) ?? [BASIC, BASIC]].flat(), n = ids.length;
  const o = {
    printer_model: "Bambu Lab X1 Carbon", printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle", print_settings_id: "0.20mm Standard @BBL X1C", nozzle_diameter: ["0.4"], layer_height: "0.2",
    filament_colour: COLOURS.slice(0, n), filament_type: ids.map(() => "PLA"), filament_settings_id: ids, nozzle_temperature: ids.map(() => "220"), nozzle_temperature_initial_layer: ids.map(() => "220"), filament_flow_ratio: ids.map(() => "0.98"),
    filament_start_gcode: ids.map(() => CODE), filament_end_gcode: ids.map(() => CODE), inherits_group: Array(n + 2).fill(""), different_settings_to_system: ["wall_loops", ...Array(n + 1).fill("")], wall_loops: "7", ...cfg,
  };
  const f = new File([zipSync(Object.fromEntries(Object.entries({
    "3D/3dmodel.model": `<?xml version="1.0"?><model><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="1"><mesh>${MESH}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 90 90 0"/></build></model>`,
    "Metadata/project_settings.config": JSON.stringify(o), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, JSON.stringify(v)])),
  }).map(([k, v]) => [k, strToU8(v)]))) as BlobPart], "t.3mf");
  const r = await cleanThreeMF(f, target as CleanTarget, opts), e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const read = (k: string) => JSON.parse(strFromU8(e[k]));
  return { notes: r.retargetNotes ?? [], cfg: read("Metadata/project_settings.config") as Record<string, string[]>, read };
}
const NAMES: Record<string, string> = { "bambu-p1s": "Bambu PLA Basic @BBL X1C", "bambu-p2s": "Bambu PLA Basic @BBL P2S", "bambu-a1": "Bambu PLA Basic @BBL A1", "bambu-a1-mini": "Bambu PLA Basic @BBL A1M" };

for (const [target, name] of Object.entries(NAMES)) test(`X1C → ${target}: its own filament preset, code neither blank nor marked`, async () => {
  const { cfg, notes } = await convert(target);
  assert.deepEqual(cfg.filament_settings_id, [name, name]);
  assert.ok(!("filament_start_gcode" in cfg) && !("filament_end_gcode" in cfg));
  assert.deepEqual(cfg.different_settings_to_system, [target === "bambu-p1s" ? "wall_loops" : "wall_loops;prime_tower_width", "", "", ""]);
  assert.equal(cfg.wall_loops as unknown, "7");
  assert.ok(!notes.includes("warnPickFilament"));
});

test("the P1S filaments that got a name of their own in Studio 2.4 are written by the one every version knows", async () => {
  const six = ["Bambu ABS", "Bambu PETG HF", "Bambu PLA Basic", "Bambu PLA Matte", "Bambu PLA Silk+", "Generic PETG HF"];
  const { cfg } = await convert("bambu-p1s", { printer_model: "Bambu Lab A1", printer_settings_id: "Bambu Lab A1 0.4 nozzle", filament_settings_id: ["Bambu ABS @BBL P1S 0.4 nozzle", "Bambu PLA Matte @BBL A1", "Bambu PETG Basic @BBL A1"] });
  assert.deepEqual(cfg.filament_settings_id, ["Bambu ABS @BBL X1C", "Bambu PLA Matte @BBL X1C", "Bambu PETG Basic @BBL X1C"]);
  const p1s = (table as unknown as Record<string, { filament: Record<string, [string]> }>)["Bambu Lab P1S 0.4 nozzle"].filament;
  for (const name of six) assert.equal(p1s[name][0], " @BBL X1C");
  // Bambu PLA Palette came with that name and has no older one.
  assert.deepEqual(Object.keys(p1s).filter((k) => / P1S 0\.4/.test(p1s[k][0])), ["Bambu PLA Palette"], "a new name for the P1S: does filament_name_map.json have it?");
});

test("the process gets the target's own name, where there is one", async () => {
  const run = async (target: string, cfg = {}) => { const { cfg: c } = await convert(target, cfg); return [c.print_settings_id, c.inherits_group[0]]; };
  assert.deepEqual(await run("bambu-a1"), ["0.20mm Standard @BBL A1", ""]);
  assert.deepEqual(await run("bambu-a1-mini"), ["0.20mm Standard @BBL A1M", ""]);
  assert.deepEqual(await run("bambu-p2s"), ["0.20mm Standard @BBL P2S", ""]);
  assert.deepEqual(await run("bambu-p1s"), ["0.20mm Standard @BBL X1C", ""], "Bambu's P1S uses the X1C's");
  assert.deepEqual(await run("bambu-p2s", { print_settings_id: "0.28mm Extra Draft @BBL X1C" }), ["0.28mm Extra Draft @BBL X1C", ""], "the P2S has none");
  assert.deepEqual(await run("bambu-a1", { print_settings_id: "Mine", inherits_group: ["0.20mm Standard @BBL X1C", "", "", ""] }), ["Mine", "0.20mm Standard @BBL A1"]);
});

test("the purge tower keeps the size it was placed with", async () => {
  const { cfg } = await convert("bambu-p2s", { prime_tower_width: "35", prime_tower_brim_width: "3", different_settings_to_system: ["prime_tower_width;wall_loops", "", "", ""] });
  assert.equal(cfg.prime_tower_width as unknown, "35");
  assert.deepEqual(cfg.different_settings_to_system, ["prime_tower_width;wall_loops;prime_tower_brim_width", "", "", ""]);
  assert.deepEqual((await convert("bambu-p1s", { prime_tower_width: "35" })).cfg.different_settings_to_system[0], "wall_loops", "same process: nothing to hold on to");
});

test("every Bambu printer we convert for is in the table, but the H2D, which isn't on offer", () => {
  const missing = Object.values(MACHINES).filter((m) => m.flavour === "bambu" && !((`${m.printerModel} ${m.nozzle ?? "0.4"} nozzle`) in table)).map((m) => m.printerModel);
  assert.deepEqual(missing, ["Bambu Lab H2D"]);
});

test("a preset of the person's own keeps its name and its changes, and gets the target's parent", async () => {
  const { cfg, notes } = await convert("bambu-a1", { filament_settings_id: ["My PLA", BASIC], inherits_group: ["", BASIC, "", ""], different_settings_to_system: ["", "nozzle_temperature;filament_start_gcode", "", ""], nozzle_temperature: ["231", "220"] });
  assert.deepEqual(cfg.filament_settings_id, ["My PLA", NAMES["bambu-a1"]]);
  assert.deepEqual(cfg.inherits_group, ["", NAMES["bambu-a1"], "", ""]);
  assert.deepEqual(cfg.different_settings_to_system.slice(1), ["nozzle_temperature", "", ""]);
  assert.equal(cfg.nozzle_temperature[0], "231");
  assert.deepEqual(notes.filter((n) => /Filament|Preset/.test(n)), ["warnFilamentCode", "warnPresetValues"]);
});

test("one the target has no preset for stays blank and marked; the others don't", async () => {
  for (const odd of ["My PLA", "Generic PLA @System", "Bambu PLA Basic @BBL X1C - Copy", "Bambu PLA Basic @BBL X1C(model.3mf)", "constructor", ""]) {
    const { cfg, notes } = await convert("bambu-a1", { filament_settings_id: [BASIC, odd, BASIC] });
    assert.deepEqual(cfg.filament_settings_id, [NAMES["bambu-a1"], odd, NAMES["bambu-a1"]]);
    assert.deepEqual(cfg.different_settings_to_system, ["wall_loops;prime_tower_width", "", "filament_start_gcode;filament_end_gcode", "", ""], odd);
    assert.deepEqual(cfg.filament_start_gcode, ["", "", ""]);
    assert.ok(notes.includes("warnPickFilament"));
  }
});

const SAID = "warnPresetValues";
test("values that are Bambu's own for the new printer are said, unless the maker set them", async () => {
  // Between two printers with the same process, so only the filament speaks: X1C → P1S.
  const petg = { filament_settings_id: ["Bambu PETG HF @BBL X1C"], filament_type: ["PETG"], nozzle_temperature: ["245"], nozzle_temperature_initial_layer: ["230"], filament_flow_ratio: ["0.95"], filament_max_volumetric_speed: ["21"], curr_bed_type: "Textured PEI Plate", textured_plate_temp: ["70"], cool_plate_temp: ["0"] };
  const said = async (cfg: Record<string, unknown>) => (await convert("bambu-p1s", { ...petg, ...cfg })).notes.includes(SAID);
  const [, first, temp, flow, fastest, textured] = (table as unknown as Record<string, { filament: Record<string, number[]> }>)["Bambu Lab P1S 0.4 nozzle"].filament["Bambu PETG HF"];
  const same = { nozzle_temperature_initial_layer: [`${first}`], nozzle_temperature: [`${temp}`], filament_flow_ratio: [`${flow}`], filament_max_volumetric_speed: [`${fastest}`], textured_plate_temp: [`${textured}`] };
  assert.equal(await said(same), false);
  for (const [k, v, want] of [["nozzle_temperature", temp + 1, true], ["filament_flow_ratio", flow + 0.01, true], ["filament_max_volumetric_speed", fastest + 3, true], ["textured_plate_temp", textured - 9, false], ["textured_plate_temp", textured - 10, true], ["cool_plate_temp", 99, false]] as const) {
    assert.equal(await said({ ...same, [k]: [`${v}`] }), want, `${k} ${v}`);
    assert.equal(await said({ ...same, [k]: [`${v}`], different_settings_to_system: ["", k, ""] }), false, `${k}: the maker's`);
  }
  // One entry per filament and hot end, as Studio 2.9 writes them.
  const two = Object.fromEntries(Object.entries(same).map(([k, v]) => [k, [v[0], "1"]]));
  const lists = { filament_self_index: ["1", "1"], filament_extruder_variant: ["Direct Drive Standard", "Direct Drive High Flow"] };
  assert.equal(await said({ ...two, ...lists }), false);
  assert.equal(await said({ ...two, ...lists, nozzle_temperature: [`${temp + 5}`, `${temp}`] }), true);
});

test("the file holds the new preset's values, so its window, its command line and other slicers agree; the maker's stay", async () => {
  type Numbers = Record<string, { filament: Record<string, number[]> }>;
  const KEYS = ["nozzle_temperature_initial_layer", "nozzle_temperature", "filament_flow_ratio", "filament_max_volumetric_speed", "textured_plate_temp"];
  const cfg = { filament_settings_id: ["Bambu PETG HF @BBL X1C", "My PETG", "SomeBrand PETG"], filament_type: ["PETG", "PETG", "PETG"], inherits_group: ["", "", "Bambu PETG HF @BBL X1C", "", ""], different_settings_to_system: ["", "", "nozzle_temperature", "", ""],
    nozzle_temperature_initial_layer: ["231", "231", "231"], nozzle_temperature: ["241", "255", "241"], filament_flow_ratio: ["0.91", "0.91", "0.91"], filament_max_volumetric_speed: ["9", "9", "9"], textured_plate_temp: ["61", "61", "61"] };
  for (const target of ["bambu-p1s", "bambu-a1", "bambu-p2s"] as const) {
    const [, ...own] = (table as unknown as Numbers)[`${MACHINES[target].printerModel} 0.4 nozzle`].filament["Bambu PETG HF"];
    const { cfg: c, notes } = await convert(target, cfg);
    KEYS.forEach((k, n) => assert.deepEqual(c[k], [String(own[n]), k === "nozzle_temperature" ? "255" : String(own[n]), cfg[k as "nozzle_temperature"][2]], `${target} ${k}`));
    assert.match(c.different_settings_to_system[2], /nozzle_temperature/);
    assert.ok(notes.includes(SAID));
  }
});

// Bambu Studio leaves the list of changes out when nothing was changed (add_if_some_non_empty). So does a program that forgot it.
const FOUR = ["nozzle_temperature_initial_layer", "nozzle_temperature", "filament_flow_ratio", "filament_max_volumetric_speed"] as const;
const HF = { filament_settings_id: ["Bambu PETG HF @BBL X1C", "Bambu PETG HF @BBL X1C"], filament_type: ["PETG", "PETG"], nozzle_temperature_initial_layer: ["230", "230"], nozzle_temperature: ["245", "245"], filament_flow_ratio: ["0.95", "0.95"], filament_max_volumetric_speed: ["21", "21"] };
const four = (c: Record<string, string[]>, i: number) => FOUR.map((k) => c[k][i]);
const A1_HF = ["230", "240", "0.94", "18"];

test("no list, one too short, one shifted by one: a value that isn't the source preset's stays, marked; the rest is the new preset's", async () => {
  for (const list of [undefined, [], ["", ""], ["", "nozzle_temperature", ""], ["", "", "nozzle_temperature", "", ""], "nozzle_temperature"]) {
    const { cfg: c } = await convert("bambu-a1", { ...HF, nozzle_temperature: ["245", "255"], textured_plate_temp: ["61", "61"], different_settings_to_system: list });
    assert.deepEqual([four(c, 0), four(c, 1)], [A1_HF, ["230", "255", "0.94", "18"]], JSON.stringify(list));
    assert.equal(c.different_settings_to_system.length, 4);
    assert.match(c.different_settings_to_system[2], /(^|;)nozzle_temperature(;|$)/, JSON.stringify(list));
    assert.deepEqual(c.textured_plate_temp, ["70", "70"], "plates are left out: Bambu's own changed between versions");
  }
  // A full list with an empty entry is Studio saying "unchanged".
  const full = (await convert("bambu-a1", { ...HF, nozzle_temperature: ["245", "255"], different_settings_to_system: ["", "", "", ""] })).cfg;
  assert.deepEqual(four(full, 1), A1_HF);
  assert.ok(!full.different_settings_to_system.some((x) => x.includes("nozzle_temperature")));
});

test("each of the four counts, for a preset of the person's own too, and only the slot that has it", async () => {
  for (const [n, v] of ["236", "251", "0.9", "12"].entries()) {
    const { cfg: c } = await convert("bambu-a1", { ...HF, filament_settings_id: [HF.filament_settings_id[0], "My PETG"], inherits_group: ["", "", HF.filament_settings_id[0], ""], different_settings_to_system: undefined, [FOUR[n]]: [HF[FOUR[n]][0], v] });
    assert.deepEqual([four(c, 0), four(c, 1)], [A1_HF, A1_HF.map((x, i) => (i === n ? v : x))]);
    assert.deepEqual(c.different_settings_to_system.slice(1), ["", FOUR[n], ""]);
  }
});

test("without a list the source preset is found by its own name, whatever printer the file is for; one we don't know keeps the four", async () => {
  for (const printer_model of ["Bambu Lab X1E", "Bambu Lab P1P", "Bambu Lab X1"])
    assert.deepEqual(four((await convert("bambu-a1", { ...HF, printer_model, different_settings_to_system: undefined })).cfg, 0), A1_HF, printer_model);
  const p1s = ["Bambu PETG HF @BBL P1S 0.4 nozzle", "Bambu PETG HF @BBL P1S 0.4 nozzle"];
  assert.deepEqual(four((await convert("bambu-a1", { ...HF, printer_model: "Bambu Lab P1S", filament_settings_id: p1s, different_settings_to_system: undefined })).cfg, 0), A1_HF);
  const { cfg: c } = await convert("bambu-a1", { ...HF, printer_model: "Bambu Lab X1E", filament_settings_id: ["Bambu PETG HF @BBL X9", HF.filament_settings_id[0]], different_settings_to_system: undefined });
  assert.deepEqual([four(c, 0), four(c, 1)], [["230", "245", "0.95", "18"], A1_HF]);
  assert.equal(c.different_settings_to_system[1], "nozzle_temperature;filament_flow_ratio", "what equals the new preset needs no mark");
});

test("a speed limit for a 0.2 nozzle doesn't come along to a 0.4 one", async () => {
  const small = { nozzle_diameter: ["0.2"], printer_settings_id: "Bambu Lab X1 Carbon 0.2 nozzle", different_settings_to_system: undefined, filament_max_volumetric_speed: ["2", "1"], nozzle_temperature: ["255", "245"] };
  for (const name of ["Bambu PETG HF @BBL X1C 0.2 nozzle", "Bambu PETG HF @BBL X9 0.2 nozzle"]) {
    const { cfg: c } = await convert("bambu-a1", { ...HF, ...small, filament_settings_id: [name, name] });
    assert.deepEqual(c.filament_max_volumetric_speed, ["18", "18"], name);
    assert.equal(c.nozzle_temperature[0], "255");
  }
});

test("a limit from a preset we don't know comes along only when it is lower, or marked", async () => {
  const h2c = { printer_model: "Bambu Lab H2C", printer_settings_id: "Bambu Lab H2C 0.4 nozzle", print_settings_id: "Mine", filament_settings_id: ["Bambu PLA Basic @BBL H2C"], filament_type: ["PLA"], nozzle_temperature_initial_layer: ["220"], nozzle_temperature: ["220"], filament_flow_ratio: ["0.99"] };
  const run = async (limit: string, list?: string[]) => { const { cfg: c, notes } = await convert("bambu-p1s", { ...h2c, filament_max_volumetric_speed: [limit], different_settings_to_system: list }); return [c.filament_max_volumetric_speed[0], c.filament_flow_ratio[0], c.different_settings_to_system[1], notes.includes(SAID)]; };
  assert.deepEqual(await run("25"), ["21", "0.99", "filament_flow_ratio", true]);
  assert.deepEqual(await run("12"), ["12", "0.99", "filament_flow_ratio;filament_max_volumetric_speed", false]);
  assert.deepEqual(await run("25", ["", "filament_max_volumetric_speed", ""]), ["25", "0.98", "filament_max_volumetric_speed", true]);
});

test("a value that stays isn't said to be Bambu's own", async () => {
  const p1s = async (cfg: Record<string, unknown>) => (await convert("bambu-p1s", { ...HF, different_settings_to_system: undefined, ...cfg })).notes.includes(SAID);
  assert.equal(await p1s({}), false);
  assert.equal(await p1s({ nozzle_temperature: ["255", "245"] }), false);
  assert.equal(await p1s({ nozzle_temperature: ["255", "245"], different_settings_to_system: ["", "", "", ""] }), true);
});

test("a name without its \"@BBL\" ending is a person's own, unless Bambu has it like that", async () => {
  const { cfg: c } = await convert("bambu-a1", { ...HF, filament_settings_id: ["Bambu PETG HF", "Generic PETG"], nozzle_temperature: ["255", "245"] });
  assert.equal(c.filament_settings_id[0], "Bambu PETG HF");
  assert.equal(c.nozzle_temperature[0], "255");
  assert.match(c.filament_settings_id[1], /^Generic PETG @BBL A1/);
});

test("a plate's first layer moves with the plate, and keeps Bambu's own difference", async () => {
  const pla = { filament_settings_id: [BASIC, "Bambu PLA Translucent @BBL X1C"], textured_plate_temp: ["55", "55"], textured_plate_temp_initial_layer: ["55", "60"], hot_plate_temp: ["55", "55"], hot_plate_temp_initial_layer: ["55", "55"] };
  const a1 = (await convert("bambu-a1", pla)).cfg, p2s = (await convert("bambu-p2s", pla)).cfg;
  assert.deepEqual([a1.textured_plate_temp[0], a1.textured_plate_temp_initial_layer[0], a1.hot_plate_temp_initial_layer[0]], ["65", "65", a1.hot_plate_temp[0]]);
  assert.deepEqual([p2s.textured_plate_temp[1], p2s.textured_plate_temp_initial_layer[1]], ["55", "60"]);
  const own = (await convert("bambu-a1", { ...pla, different_settings_to_system: ["", "textured_plate_temp_initial_layer", "", ""], textured_plate_temp_initial_layer: ["72", "60"] })).cfg;
  assert.equal(own.textured_plate_temp_initial_layer[0], "72");
  assert.ok(!("eng_plate_temp_initial_layer" in own), "nothing is added");
});

test("a new process name alone is said too", async () => {
  assert.ok((await convert("bambu-a1", { filament_settings_id: ["My PLA"] })).notes.includes(SAID));
  assert.ok(!(await convert("bambu-p1s", { filament_settings_id: ["My PLA"] })).notes.includes(SAID));
});

test("another make's file, and the same model, keep their names", async () => {
  const k2 = await convert("bambu-a1", { printer_model: "Creality K2 Plus", filament_settings_id: ["Generic PLA"] });
  assert.deepEqual(k2.cfg.filament_settings_id, ["Generic PLA"]);
  assert.deepEqual(k2.cfg.different_settings_to_system[1], "filament_start_gcode;filament_end_gcode");
  const same = await convert("bambu-x1c");
  assert.deepEqual(same.cfg.filament_settings_id, [BASIC, BASIC]);
  assert.deepEqual(same.cfg.filament_start_gcode, [CODE, CODE]);
});

test("a filament preset saved inside the project gets the target's parent, and no code", async () => {
  const at = "Metadata/filament_settings_1.config", own = { name: "My PLA", inherits: BASIC, nozzle_temperature: ["231"], filament_start_gcode: [CODE] };
  assert.deepEqual((await convert("bambu-a1", {}, { [at]: own })).read(at), { name: "My PLA", inherits: NAMES["bambu-a1"], nozzle_temperature: ["231"] });
  assert.deepEqual((await convert("bambu-a1", {}, { [at]: { ...own, inherits: "" } })).read(at).filament_start_gcode, [""]);
});

test("each Bambu printer's own limits for speed and acceleration, as its preset has them, never as a change", async () => {
  const limits = (name: string) => (table as unknown as Record<string, { limits: Record<string, string[]> }>)[name].limits;
  const bambus = RETARGET_MACHINES.filter((m) => m.flavour === "bambu" && canTarget(m));
  assert.ok(bambus.length >= 6);
  const theirs = { machine_max_speed_x: ["77", "77"], machine_max_jerk_e: ["9", "9", "9", "9"], machine_max_test: ["9", "9"], different_settings_to_system: ["wall_loops", "", "", "machine_max_speed_x"] };
  for (const m of bambus) for (const from of ["Bambu Lab X1 Carbon", m.printerModel!, "Snapmaker U1"]) {
    const { cfg } = await convert(m.id, { ...theirs, printer_model: from, printer_settings_id: `${from} 0.4 nozzle` });
    const written = Object.fromEntries(Object.entries(cfg).filter(([k]) => k.startsWith("machine_max_")));
    assert.deepEqual(written, limits(m.printerSettingsId!), `${from} → ${m.id}`);
    assert.equal(Object.keys(written).length, 15);
    // Bambu Studio's window takes its own preset's value for all that isn't listed: a newer Studio may have another limit.
    assert.ok(!cfg.different_settings_to_system.join(";").includes("machine_max_"), `${from} → ${m.id}`);
  }
  assert.deepEqual([limits("Bambu Lab P1S 0.4 nozzle").machine_max_speed_x, limits("Bambu Lab A1 0.4 nozzle").machine_max_speed_x, limits("Bambu Lab A1 0.4 nozzle").machine_max_acceleration_x], [["500", "500"], ["500", "200"], ["12000", "12000"]]);
});

test("another make's printer gets no limits from us, as before", async () => {
  for (const id of ["anycubic-kobra-3", "creality-k2"]) {
    assert.ok(RETARGET_MACHINES.some((m) => m.id === id), id);
    const { cfg } = await convert(id, { machine_max_speed_x: ["77", "77"] });
    assert.ok(!Object.keys(cfg).some((k) => k.startsWith("machine_max_")), id);
  }
});

// Studio and Khayt read a file with a start code as one that is complete: it must then hold the printer's limits too, or the
// G-code sets a general printer's slower ones (M201, M203, M204, M205). Today no target's start code is written.
test("no file has a printer's start code without that printer's limits", async () => {
  for (const m of RETARGET_MACHINES.filter((x) => /^(bambu|orca)$/.test(x.flavour))) for (const from of ["Bambu Lab X1 Carbon", m.printerModel!]) {
    const { cfg } = await convert(m.id, { printer_model: from, machine_start_gcode: "; SOURCE" as unknown as string[], machine_max_speed_x: ["77", "77"] });
    if ("machine_start_gcode" in cfg) assert.equal(Object.keys(cfg).filter((k) => k.startsWith("machine_max_")).length, 15, `${from} → ${m.id}`);
  }
});

// Bambu Studio's command line reads these five without a look whether they are there (2.9.2.65, BambuStudio.cpp), and crashes.
test("a file that names no profile gets the names empty, and a sentence; one that names them keeps them", async () => {
  const none = { print_settings_id: undefined, filament_settings_id: undefined, filament_colour: COLOURS, filament_type: ["PLA", "PLA", "PLA"], inherits_group: undefined, different_settings_to_system: undefined };
  for (const m of RETARGET_MACHINES.filter((x) => x.flavour === "bambu" && canTarget(x))) for (const from of ["Bambu Lab X1 Carbon", m.printerModel!, "Snapmaker U1", undefined]) {
    const at = `${from} → ${m.id}`, { cfg, notes } = await convert(m.id, { ...none, printer_model: from, printer_settings_id: undefined, nozzle_diameter: undefined });
    assert.equal(cfg.print_settings_id as unknown, "", at);
    assert.deepEqual([cfg.filament_settings_id, cfg.filament_colour.length], [cfg.filament_colour.map(() => ""), m.id === "bambu-a1-no-ams" ? 1 : 3], at);
    assert.equal(cfg.printer_settings_id as unknown, m.printerSettingsId, at);
    assert.ok(cfg.nozzle_diameter.length && Number(cfg.printable_height) > 0, at);
    assert.equal(notes.filter((n) => n === "warnNoProfile").length, 1, at);
    assert.ok(!(await convert(m.id, { printer_model: from })).notes.includes("warnNoProfile"), at);
  }
  // Only the filaments' names are missing: filled, and nothing to say about the print profile.
  const { cfg, notes } = await convert("bambu-a1", { ...none, print_settings_id: "Mine" });
  assert.deepEqual([cfg.print_settings_id, cfg.filament_settings_id, notes.includes("warnNoProfile")], ["Mine", ["", "", ""], false]);
});

test("a list of names that is empty or too short is filled, and no name is dropped or moved", async () => {
  const of = async (more: Record<string, unknown>, target = "bambu-p1s") => {
    const { cfg, notes } = await convert(target, { filament_colour: COLOURS, filament_type: ["PLA", "PLA", "PLA"], printer_model: "Snapmaker U1", filament_settings_id: undefined, inherits_group: undefined, different_settings_to_system: undefined, ...more });
    return [cfg.print_settings_id, cfg.filament_settings_id, notes.includes("warnNoProfile")];
  };
  const P = "Mine", three = ["A", "B", "C"];
  for (const [ids, want] of [[[], ["", "", ""]], [["A"], ["A", "", ""]], [["", "B"], ["", "B", ""]], [[null, "B"], ["", "B", ""]], ["A", ["A", "", ""]], [three, three]] as [unknown, string[]][])
    assert.deepEqual(await of({ print_settings_id: P, filament_settings_id: ids }), [P, want, false], JSON.stringify(ids));
  for (const [id, want] of [[[], ""], [null, ""], [{}, ""], [[""], ""], ["", ""], [" ", " "], [["Mine"], "Mine"], [["", "Mine"], "Mine"]] as [unknown, string][])
    assert.deepEqual(await of({ print_settings_id: id, filament_settings_id: three }), [want, three, !want.trim()], JSON.stringify(id));
});

test("another make's printer and the U1 get no empty names and no such sentence", async () => {
  for (const id of ["anycubic-kobra-3", "creality-k2", "u1"]) {
    const { cfg, notes } = await convert(id, { print_settings_id: undefined });
    assert.ok(cfg.print_settings_id === undefined || (cfg.print_settings_id as unknown) !== "", id);
    assert.ok(!notes.includes("warnNoProfile"), id);
  }
});
