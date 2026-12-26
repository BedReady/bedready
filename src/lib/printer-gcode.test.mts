// G-code written for one printer never reaches another model, and what is declared is the target's or blank; for the
// same model it is the owner's and stays. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, type CleanOpts, type CleanTarget } from "./convert.ts";
import { MACHINES } from "./targets.ts";

const MESH = `<vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/><vertex x="0" y="0" z="9"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles>`;
const COLOURS = ["#FF0000", "#00FF00", "#0000FF", "#FFFFFF", "#000000", "#FF8800"];
const CODE = "; filament start gcode\nM106 P3 S200\nM142 P1 R35 S40\nM104 S[nozzle_temperature]\n";
/** Every *_gcode key a preset can hold, and two that no slicer has today. */
const KEYS = ["filament_start_gcode", "filament_end_gcode", "filament_new_gcode", "process_change_extrusion_role_gcode", "machine_start_gcode", "machine_end_gcode", "change_filament_gcode", "layer_change_gcode", "before_layer_change_gcode", "time_lapse_gcode", "wrapping_detection_gcode", "machine_pause_gcode", "template_custom_gcode", "printing_by_object_gcode", "change_extrusion_role_gcode", "unheard_of_gcode"];
const LEAK = /M106 P3|M142|M104 S\[|G1 X-48/;

function source(model: string, n: number, declared: string, extra: Record<string, string> = {}): File {
  const colours = COLOURS.slice(0, n), perFilament = (k: string) => k.startsWith("filament_");
  const cfg = {
    printer_model: model, printer_settings_id: `${model} 0.4 nozzle`, print_settings_id: "My process", nozzle_diameter: ["0.4"], printable_area: ["0x0", "256x0", "256x256", "0x256"], layer_height: "0.2",
    filament_colour: colours, filament_type: colours.map(() => "PLA"), filament_settings_id: colours.map(() => "My PLA"), nozzle_temperature: colours.map(() => "220"),
    prime_tower_brim_width: "-1",
    ...Object.fromEntries(KEYS.map((k) => [k, perFilament(k) ? colours.map(() => CODE) : `G1 X-48.2\n${CODE}`])),
    different_settings_to_system: ["", ...colours.map(() => declared), ""],
  };
  return new File([zipSync(Object.fromEntries(Object.entries({
    "3D/3dmodel.model": `<?xml version="1.0"?><model><resources><object id="1"><mesh>${MESH}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`,
    "Metadata/model_settings.config": `<config><object id="1"><metadata key="extruder" value="1"/></object></config>`,
    "Metadata/project_settings.config": JSON.stringify(cfg), ...extra,
  }).map(([k, v]) => [k, strToU8(v)]))) as BlobPart], "t.3mf");
}
async function convert(f: File, target: string, opts?: CleanOpts) {
  const r = await cleanThreeMF(f, target as CleanTarget, { ...opts, notOnOffer: true });
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const files = Object.fromEntries(Object.entries(e).filter(([k]) => !k.endsWith(".model")).map(([k, v]) => [k, strFromU8(v)]));
  const own = files["Metadata/project_settings.config"];
  return { r, files, cfg: own ? (JSON.parse(own) as Record<string, string[]>) : null };
}

/** Start and end code declared once per filament, so no slicer fills it in from the preset the file still names; no other G-code key. */
function assertDeclared(cfg: Record<string, string[]>) {
  const d = cfg.different_settings_to_system.map((x) => x.split(";").filter((k) => /_gcode$/.test(k) && k !== "emit_machine_limits_to_gcode"));
  assert.deepEqual(d, [[], ...cfg.filament_colour.map(() => ["filament_start_gcode", "filament_end_gcode"]), []]);
}

for (const target of Object.keys(MACHINES)) {
  const model = MACHINES[target].printerModel, from = model === "Bambu Lab P1S" ? "Bambu Lab A1" : "Bambu Lab P1S";
  for (const n of [1, 6]) {
    test(`${from} → ${target}, ${n} filaments: none of its G-code, and the new value declared`, async () => {
      const { r, files, cfg } = await convert(source(from, n, "filament_start_gcode;nozzle_temperature"), target);
      for (const [name, text] of Object.entries(files)) assert.doesNotMatch(text, LEAK, name);
      if (!cfg) return; // a PrusaSlicer project: its settings are written from nothing
      assertDeclared(cfg);
      for (const k of ["filament_start_gcode", "filament_end_gcode"]) assert.equal(cfg[k].length, cfg.filament_colour.length, k);
      assert.ok(!Object.keys(cfg).some((k) => /unheard_of|filament_new|process_change/.test(k)));
      assert.deepEqual(r.retargetNotes, target === "u1" ? ["warnFilamentCode"] : ["warnFilamentCode", "warnPickFilament"]); // for the U1 we write its own preset's code
      assert.equal(String(cfg.prime_tower_brim_width) === "-1", MACHINES[target].flavour === "bambu"); // only Bambu Studio reads it
    });
  }
}

test("code that came with the preset is removed without a note: nobody wrote it", async () => {
  assert.equal((await convert(source("Bambu Lab P1S", 2, "nozzle_temperature"), "u1")).r.retargetNotes, undefined);
  assert.deepEqual((await convert(source("Bambu Lab P1S", 2, "nozzle_temperature"), "bambu-h2d")).r.retargetNotes, ["warnPickFilament"]);
});

test("every colour kept (Full Spectrum), and a file with nothing else declared, are covered too", async () => {
  for (const opts of [{ keepAllColours: true }, { mode: "stamp" }, { filamentBrand: "generic" }] as CleanOpts[]) {
    const { cfg } = await convert(source("Bambu Lab P1S", 6, "filament_start_gcode"), "u1", opts);
    assert.doesNotMatch(JSON.stringify(cfg), LEAK);
    assertDeclared(cfg!);
  }
});

test("the same model keeps its owner's filament G-code", async () => {
  for (const [model, target] of [["Snapmaker U1", "u1"], ["Bambu Lab P1S", "bambu-p1s"]]) {
    const { r, cfg } = await convert(source(model, 4, "filament_start_gcode"), target);
    assert.deepEqual(cfg!.filament_start_gcode, Array(4).fill(CODE), target);
    assert.match(cfg!.different_settings_to_system.join(";"), /filament_start_gcode/);
    assert.equal(r.retargetNotes, undefined);
  }
});

test("presets saved inside the project: the printer's goes, the others lose their G-code, the same model keeps them", async () => {
  const preset = JSON.stringify({ name: "My PLA", nozzle_temperature: ["215"], filament_start_gcode: [CODE] });
  const embedded = { "Metadata/filament_settings_1.config": preset, "Metadata/process_settings_1.config": JSON.stringify({ name: "Mine", process_change_extrusion_role_gcode: CODE }), "Metadata/machine_settings_1.config": JSON.stringify({ name: "My P1S", machine_start_gcode: CODE }) };
  for (const target of ["u1", "bambu-a1", "creality-k2"]) {
    const { files } = await convert(source("Bambu Lab P1S", 2, "", embedded), target);
    assert.equal(files["Metadata/machine_settings_1.config"], undefined);
    assert.deepEqual(JSON.parse(files["Metadata/filament_settings_1.config"]), { name: "My PLA", nozzle_temperature: ["215"], filament_start_gcode: [""] });
    assert.equal(JSON.parse(files["Metadata/process_settings_1.config"]).process_change_extrusion_role_gcode, "");
  }
  assert.equal((await convert(source("Bambu Lab P1S", 2, "", embedded), "bambu-p1s")).files["Metadata/filament_settings_1.config"], preset);
});

test("a missing or short list of declared settings is completed, and an on/off setting that ends in _gcode stays", async () => {
  const edit = (f: (c: Record<string, unknown>) => void) => async () => {
    const e = unzipSync(new Uint8Array(await source("Bambu Lab P1S", 3, "").arrayBuffer()));
    const c = JSON.parse(strFromU8(e["Metadata/project_settings.config"]));
    f(c);
    return new File([zipSync({ ...e, "Metadata/project_settings.config": strToU8(JSON.stringify(c)) }) as BlobPart], "t.3mf");
  };
  for (const target of ["u1", "bambu-a1", "creality-k2"]) {
    for (const list of [undefined, ["layer_height"]]) assertDeclared((await convert(await edit((c) => { c.different_settings_to_system = list; })(), target)).cfg!);
    // No colours named: the presets say how many filaments there are.
    const plain = (await convert(await edit((c) => { delete c.filament_colour; c.filament_settings_id = ["A", "B", "C"]; })(), target)).cfg!;
    if (target !== "u1") assert.equal(plain.different_settings_to_system.filter((x) => x.includes("filament_start_gcode")).length, 3);
    assertDeclared((await convert(await edit((c) => { delete c.filament_start_gcode; delete c.filament_end_gcode; })(), target)).cfg!);
  }
  const { cfg } = await convert(await edit((c) => { c.emit_machine_limits_to_gcode = "1"; c.different_settings_to_system = ["emit_machine_limits_to_gcode", "", "", "", ""]; })(), "bambu-a1");
  assert.match(cfg!.different_settings_to_system[0], /emit_machine_limits_to_gcode/);
});

test("nothing of a sliced project's old print is left, nor a pointer to it", async () => {
  const sliced = { "Metadata/plate_1.gcode": CODE, "Metadata/plate_1.gcode.md5": "x", "Metadata/slice_info.config": "<config><plate/></config>", "Metadata/_rels/model_settings.config.rels": '<Relationships><Relationship Target="/Metadata/plate_1.gcode" Id="rel-1"/></Relationships>' };
  for (const target of Object.keys(MACHINES)) {
    const { files } = await convert(source("Bambu Lab P1S", 2, "", sliced), target);
    assert.deepEqual(Object.keys(files).filter((k) => /gcode|slice_info|model_settings\.config\.rels/.test(k)), [], target);
  }
});
