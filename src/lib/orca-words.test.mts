// OrcaSlicer's words for settings, in a file for a Bambu printer (convert.ts, bambuWords). Both word lists:
// s_keys_map_* in PrintConfig.cpp, OrcaSlicer 2.5.4 and Bambu Studio 2.9.2.
import { test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { cleanThreeMF, type CleanTarget } from "./convert.ts";

const T = '<vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/><vertex x="0" y="0" z="9"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles>';
const ORCA = '<metadata name="Application">BambuStudio-2.4.0</metadata><metadata name="OrcaSlicer">2.4.0</metadata>';
const list = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i));
type Src = { n?: number; meta?: string; object?: string; ranges?: string; printer?: string; colours?: boolean };
async function run(cfg: Record<string, unknown>, target: CleanTarget = "bambu-p1s", { n = 2, meta = ORCA, object = "", ranges = "", printer = "Snapmaker U1", colours = true }: Src = {}) {
  const f = new File([zipSync({
    "Metadata/project_settings.config": strToU8(JSON.stringify({
      printer_model: printer, printer_settings_id: `${printer} (0.4 nozzle)`, printable_area: ["0x0", "200x0", "200x200", "0x200"], nozzle_diameter: ["0.4"],
      ...(colours ? { filament_colour: list(n, (i) => `#${(i * 40).toString(16).padStart(2, "0")}8000`) } : {}), filament_type: list(n, () => "PLA"), filament_settings_id: list(n, (i) => `Mine ${i + 1}`), ...cfg,
    })),
    "Metadata/model_settings.config": strToU8(`<config><object id="1"><metadata key="extruder" value="1"/>${object}<part id="1" subtype="normal_part"><metadata key="name" value="a"/></part></object></config>`),
    ...(ranges ? { "Metadata/layer_config_ranges.xml": strToU8(`<objects><object id="1"><range min_z="1" max_z="2">${ranges}</range></object></objects>`) } : {}),
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="millimeter">${meta}<resources><object id="1" type="model"><mesh>${T}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>`),
  }) as BlobPart], "t.3mf");
  const r = await cleanThreeMF(f, target);
  const z = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  return { o: JSON.parse(strFromU8(z["Metadata/project_settings.config"])), xml: strFromU8(z["Metadata/model_settings.config"]), ranges: z["Metadata/layer_config_ranges.xml"] ? strFromU8(z["Metadata/layer_config_ranges.xml"]) : "", closest: !!r.retargetNotes?.includes("warnClosest") };
}

test("the same setting under another word: translated, without a note", async () => {
  const r = await run({
    ensure_vertical_shell_thickness: "ensure_all", internal_solid_infill_pattern: "rectilinear", ironing_pattern: "rectilinear", support_ironing_pattern: "rectilinear", top_surface_pattern: "monotonicline",
    sparse_infill_pattern: "lateral-lattice", lateral_lattice_angle_1: "-45", support_style: "organic", seam_position: "aligned", brim_type: "painted", support_interface_pattern: "rectilinear",
  });
  assert.equal(r.closest, false);
  const want = { ensure_vertical_shell_thickness: "enabled", internal_solid_infill_pattern: "zig-zag", ironing_pattern: "zig-zag", support_ironing_pattern: "zig-zag", top_surface_pattern: "monotonicline", sparse_infill_pattern: "2dlattice", sparse_infill_lattice_angle_1: "-45", support_style: "tree_organic", seam_position: "aligned", brim_type: "brim_ears", support_interface_pattern: "rectilinear" };
  for (const [k, v] of Object.entries(want)) assert.equal(r.o[k], v, k);
  assert.ok(!("lateral_lattice_angle_1" in r.o));
});

test("a word Studio has nothing for becomes the closest, and is said", async () => {
  for (const [k, from, to] of [["sparse_infill_pattern", "tpmsd", "gyroid"], ["sparse_infill_pattern", "quartercubic", "cubic"], ["top_surface_pattern", "spiralinset", "concentric"], ["seam_position", "aligned_back", "back"], ["fuzzy_skin", "hole", "none"], ["ensure_vertical_shell_thickness", "ensure_critical_only", "partial"], ["brim_type", "brim_ears", "auto_brim"]]) {
    const r = await run({ [k]: from });
    assert.equal(r.o[k], to, from);
    assert.equal(r.closest, true, from);
  }
});

test("Bambu Studio's own file keeps its words; another Orca printer's file too", async () => {
  const studio = '<metadata name="Application">BambuStudio-02.03.00.70</metadata>';
  const words = { brim_type: "brim_ears", ensure_vertical_shell_thickness: "partial", internal_solid_infill_pattern: "zig-zag", print_settings_id: "0.20mm Standard @BBL X1C" };
  const r = await run(words, "bambu-p1s", { meta: studio, printer: "Bambu Lab X1 Carbon" });
  for (const [k, v] of Object.entries(words)) assert.equal(r.o[k], v, k);
  assert.equal(r.closest, false);
  assert.equal((await run({ sparse_infill_pattern: "tpmsd" }, "creality-k2")).o.sparse_infill_pattern, "tpmsd");
});

test("objects, parts and height ranges are translated as well", async () => {
  const r = await run({}, "bambu-p1s", {
    object: '<metadata key="internal_solid_infill_pattern" value="rectilinear"/><metadata key="outer_wall_filament_id" value="2"/><metadata key="inner_wall_filament_id" value="2"/>',
    ranges: '<option opt_key="sparse_infill_pattern">quartercubic</option><option opt_key="layer_height">0.1</option>',
  });
  assert.match(r.xml, /key="internal_solid_infill_pattern" value="zig-zag"/);
  assert.match(r.xml, /key="wall_filament" value="2"/);
  assert.doesNotMatch(r.xml, /_filament_id/);
  assert.match(r.ranges, /<option opt_key="sparse_infill_pattern">cubic<\/option><option opt_key="layer_height">0\.1<\/option>/);
  assert.equal(r.closest, true);
});

test("OrcaSlicer 2.5's filament choices: the side that shows decides, and 1 is a choice", async () => {
  const all = (v: string) => ({ outer_wall_filament_id: v, inner_wall_filament_id: v, sparse_infill_filament_id: v, internal_solid_filament_id: v, top_surface_filament_id: v, bottom_surface_filament_id: v });
  const three = (o: Record<string, unknown>) => [o.wall_filament, o.sparse_infill_filament, o.solid_infill_filament];
  assert.deepEqual(three((await run(all("1"))).o), ["1", "1", "1"]);
  assert.deepEqual(three((await run(all("0"))).o), ["0", "0", "0"]);
  assert.equal((await run(all("2"))).closest, false);
  const top = await run({ ...all("0"), top_surface_filament_id: "2" });
  assert.deepEqual([...three(top.o), top.closest], ["0", "0", "2", true]);
  // The hidden solid layers alone don't recolour the top.
  assert.deepEqual(three((await run({ ...all("0"), internal_solid_filament_id: "2" })).o), ["0", "0", "0"]);
  // They move with the slots, for an Orca printer too.
  const six = { ...all("0"), outer_wall_filament_id: "6" };
  for (const t of ["creality-k2", "bambu-p1s"] as const) {
    const { o } = await run(six, t, { n: 6 });
    const v = Number(o.outer_wall_filament_id ?? o.wall_filament);
    assert.ok(v >= 1 && v <= 4, `${t}: ${v}`);
  }
});

test("a process named after another make's printer loses the printer", async () => {
  assert.equal((await run({ print_settings_id: "0.20 Standard @Snapmaker U1 (0.4 nozzle)" })).o.print_settings_id, "0.20 Standard");
  assert.equal((await run({ print_settings_id: "My own" })).o.print_settings_id, "My own");
});

test("preset lists of any length end blank and in step with the filaments after a merge", async () => {
  for (const extra of [-1, 0, 1, 2, 4]) for (const colours of [true, false]) {
    const { o } = await run({ inherits_group: ["P", ...list(6 + extra, (i) => `F${i + 1}`)] }, "bambu-p1s", { n: 6, colours });
    const n = o.filament_settings_id.length, g = o.inherits_group;
    assert.ok(g.length <= n + 2, `${extra} ${colours}: ${g.length} for ${n}`);
    assert.equal(g[n + 1] ?? "", "", `${extra} ${colours}`);
    if (colours) o.filament_settings_id.forEach((name: string, i: number) => { if (g[i + 1]) assert.equal(g[i + 1], name.replace("Mine ", "F")); });
  }
});

test("OrcaSlicer's mark counts however its attributes are written", async () => {
  for (const mark of ["<metadata name='OrcaSlicer'>2.4.0</metadata>", '<metadata preserve="1" name="OrcaSlicer">2.4.0</metadata>', '<metadata name = "OrcaSlicer">2.4.0</metadata>']) {
    const r = await run({ wall_filament: "1" }, "bambu-p1s", { meta: `<metadata name="Application">BambuStudio-02.07.00.55</metadata>${mark}`, printer: "Bambu Lab X1 Carbon" });
    assert.equal(r.o.wall_filament, "0", mark);
  }
});

const STUDIO = '<metadata name="Application">BambuStudio-02.09.02.65</metadata>';
const studio = { meta: STUDIO, printer: "Bambu Lab X1 Carbon" };
test("the other way round: Bambu Studio's words in a file for an OrcaSlicer-based slicer", async () => {
  const cfg = {
    sparse_infill_pattern: "2dlattice", sparse_infill_lattice_angle_1: "-40", ironing_pattern: "ironingarchimedeanspiral", support_style: "tree_organic", brim_type: "brim_ears", top_surface_pattern: "globalmonotonicline", seam_position: "back",
    different_settings_to_system: ["sparse_infill_lattice_angle_1;support_style", "", "", ""],
  };
  const want = { sparse_infill_pattern: "lateral-lattice", ironing_pattern: "concentric", lateral_lattice_angle_1: "-40", support_style: "organic", brim_type: "painted", top_surface_pattern: "monotonicline", seam_position: "back" };
  const ranges = '<option opt_key="support_style">tree_organic</option>', object = '<metadata key="ensure_vertical_shell_thickness" value="partial"/>';
  for (const target of ["u1", "creality-k2", "anycubic-kobra-s1", "elegoo-centauri-carbon-canvas"] as const) {
    for (const [from, to] of [["partial", "ensure_moderate"], ["enabled", "ensure_all"], ["disabled", "none"]]) {
      const r = await run({ ...cfg, ensure_vertical_shell_thickness: from }, target, { ...studio, object, ranges });
      for (const [k, v] of Object.entries({ ...want, ensure_vertical_shell_thickness: to })) assert.equal(r.o[k], v, `${target} ${k}`);
      assert.ok(!("sparse_infill_lattice_angle_1" in r.o));
      assert.doesNotMatch(String(r.o.different_settings_to_system), /sparse_infill_lattice/);
      assert.match(r.xml, /key="ensure_vertical_shell_thickness" value="ensure_moderate"/);
      if (r.ranges) assert.match(r.ranges, />organic</);
    }
  }
});

test("OrcaSlicer's own ears stay its own; Creality Print gets the word it knows for rectilinear", async () => {
  const cfg = { brim_type: "brim_ears", internal_solid_infill_pattern: "rectilinear", ensure_vertical_shell_thickness: "ensure_moderate" };
  for (const [target, pattern] of [["u1", "rectilinear"], ["anycubic-kobra-s1", "rectilinear"], ["creality-k2", "zig-zag"]] as const) {
    const { o } = await run(cfg, target);
    assert.deepEqual([o.brim_type, o.internal_solid_infill_pattern, o.ensure_vertical_shell_thickness], ["brim_ears", pattern, "ensure_moderate"], target);
  }
});
