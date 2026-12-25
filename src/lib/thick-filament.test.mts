// A project made for 2.85 mm filament (Bambu's TPU for the H3C, older printers) on a printer that takes 1.75 mm.
// Every file here is made up. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { cleanThreeMF, type CleanTarget } from "./convert.ts";

const T = '<vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/><vertex x="0" y="0" z="9"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles>';
const CFG = "Metadata/project_settings.config";
/** PLA in slot 1 (two flow variants) and 2.85 mm TPU in slot 2 (one), as the H3C's lists have them. */
const H3C = {
  printer_model: "Bambu Lab H3C", printer_settings_id: "Bambu Lab H3C 0.4 nozzle", printable_area: ["0x0", "330x0", "330x320", "0x320"], nozzle_diameter: ["0.4"],
  filament_colour: ["#FF0000", "#0000FF"], filament_type: ["PLA", "TPU"], filament_settings_id: ["Bambu PLA Basic @BBL H3C", "Bambu TPU 75A(2.85mm) @BBL H3C"],
  filament_self_index: ["1", "1", "2"], filament_extruder_variant: ["Direct Drive Standard", "Direct Drive High Flow", "Direct Drive TPU285"],
  filament_diameter: ["1.75", "2.85"], filament_flow_ratio: ["0.98", "0.97", "1.21"], filament_max_volumetric_speed: ["21", "40", "10"],
  enable_pressure_advance: ["1", "1"], pressure_advance: ["0.03", "0.09"], nozzle_temperature: ["220", "220", "230"],
  different_settings_to_system: ["", "", "nozzle_temperature", ""],
};
async function run(cfg: Record<string, unknown> | null, target: CleanTarget, extra: Record<string, string> = {}) {
  const f = new File([zipSync({
    ...(cfg ? { [CFG]: strToU8(JSON.stringify(cfg)) } : {}),
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, strToU8(v)])),
    "Metadata/model_settings.config": strToU8('<config><object id="1"><metadata key="extruder" value="2"/><part id="1" subtype="normal_part"><metadata key="name" value="a"/></part></object></config>'),
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.09.02.65</metadata><resources><object id="1" type="model"><mesh>${T}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>`),
  }) as BlobPart], "t.3mf");
  const r = await cleanThreeMF(f, target), z = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  return { z, o: z[CFG] ? JSON.parse(strFromU8(z[CFG])) : null, told: !!r.retargetNotes?.includes("warnThickFilament") };
}
const at = (v: string[], filaments: number, slot: number) => (v.length === filaments ? v[slot] : v.at(-1));

test("the target's diameter, and none of the numbers tuned for the thick filament", async () => {
  for (const target of ["bambu-p1s", "bambu-a1-mini", "creality-k2", "anycubic-kobra-s1"] as const) {
    const { o, told } = await run(H3C, target);
    assert.ok(told, target);
    assert.ok(o.filament_diameter.every((d: string) => d === "1.75"), target);
    assert.deepEqual([at(o.filament_flow_ratio, 2, 1), at(o.filament_max_volumetric_speed, 2, 1), at(o.enable_pressure_advance, 2, 1)], ["1", "2", "0"], target);
    assert.deepEqual([o.filament_flow_ratio[0], o.filament_max_volumetric_speed[0], o.enable_pressure_advance[0], o.pressure_advance[0]], ["0.98", "21", "1", "0.03"], `${target}: the thin filament keeps its own`);
    assert.doesNotMatch(String(o.filament_extruder_variant), /TPU285/);
    assert.equal(at(o.nozzle_temperature, 2, 1), "230", "its temperature stays");
    assert.match(o.different_settings_to_system[2], /nozzle_temperature.*filament_max_volumetric_speed/);
    assert.doesNotMatch(o.different_settings_to_system[1], /volumetric/);
  }
});

test("the U1 gets Snapmaker's values for that material", async () => {
  const { o, told } = await run(H3C, "u1");
  assert.ok(told);
  const i = o.filament_type.indexOf("TPU");
  assert.deepEqual([o.filament_diameter[i], o.filament_flow_ratio[i], o.filament_max_volumetric_speed[i]], ["1.75", "1", "3.2"]);
  const p = o.filament_type.indexOf("PLA");
  assert.deepEqual([o.filament_diameter[p], o.filament_flow_ratio[p], o.filament_max_volumetric_speed[p]], ["1.75", "0.98", "21"]);
});

test("a short project that only names the preset, an embedded preset, and a PrusaSlicer project are told as well", async () => {
  const short: Record<string, unknown> = { ...H3C };
  delete short.filament_diameter;
  const s = await run(short, "bambu-p1s");
  assert.ok(s.told);
  assert.equal(at(s.o.filament_max_volumetric_speed, 2, 1), "2");
  const own = await run(H3C, "bambu-p1s", { "Metadata/filament_settings_1.config": '{"name":"Mine","filament_diameter":["2.85"],"filament_flow_ratio":["1.21"]}' });
  assert.ok(!("Metadata/filament_settings_1.config" in own.z));
  for (const target of ["u1", "prusa-mk4s", "bambu-p1s"] as const) assert.ok((await run(null, target, { "Metadata/Slic3r_PE.config": "; printer_model = OLD\n; filament_diameter = 2.85\n; filament_colour = #FF0000\n; filament_type = PLA\n" })).told, target);
});

test("1.75 mm projects are left alone, and nobody is told", async () => {
  const thin = { ...H3C, filament_diameter: ["1.75", "1.75"], filament_settings_id: ["Bambu PLA Basic @BBL H3C", "Bambu TPU 95A @BBL H3C"] };
  for (const target of ["u1", "bambu-p1s", "creality-k2"] as const) {
    const { o, told } = await run(thin, target);
    assert.equal(told, false);
    assert.equal(target === "u1" ? o.filament_flow_ratio[1] : at(o.filament_flow_ratio, 2, 1), "1.21", target);
  }
  assert.equal((await run(H3C, "current")).told, false, "whatever printer is open: nobody here knows it");
});
