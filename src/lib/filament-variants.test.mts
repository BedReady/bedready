// Bambu Studio 2.x lists a value per extruder variant for each filament. Read by slot, one filament got
// another's temperature. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, extractPrintSettings, ThreeMFError } from "./convert.ts";

const MESH = `<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles>`;
const MODEL = `<?xml version="1.0"?><model><resources><object id="1"><mesh>${MESH}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
const file = (cfg: Record<string, unknown>) =>
  new File([zipSync({ "Metadata/project_settings.config": strToU8(JSON.stringify(cfg)), "3D/3dmodel.model": strToU8(MODEL) }) as BlobPart], "t.3mf");
const cfgOf = async (blob: Blob) =>
  JSON.parse(strFromU8(unzipSync(new Uint8Array(await blob.arrayBuffer()))["Metadata/project_settings.config"])) as Record<string, string[]>;

const STD = "Direct Drive Standard", HF = "Direct Drive High Flow", E3D = "Direct Drive E3D High Flow", BOW = "Bowden Standard", BOWHF = "Bowden High Flow";
// Each filament's Standard temperature and flow limit; every other variant's entry is a trap.
const TYPES = ["PLA", "PETG", "TPU", "PLA"], TEMPS = ["220", "245", "230", "215"], FLOW = ["21", "16", "3.6", "12"];
function source(variants: string[][], extra: Record<string, unknown> = {}) {
  const each = (std: string[], trap: (s: number) => string) => variants.flatMap((vs, f) => vs.map((v, i) => (v === STD ? std[f] : trap(i))));
  return {
    printer_model: "Bambu Lab X1 Carbon", printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle",
    printable_area: ["0x0", "256x0", "256x256", "0x256"],
    filament_colour: ["#000000", "#FFFFFF", "#FF0000", "#00FF00"], filament_type: TYPES,
    filament_settings_id: ["Bambu PLA Basic @BBL X1C", "Bambu PETG HF @BBL X1C", "Bambu TPU 95A @BBL X1C", "Bambu PLA Matte @BBL X1C"],
    filament_self_index: variants.flatMap((vs, f) => vs.map(() => String(f + 1))),
    filament_extruder_variant: variants.flat(),
    nozzle_temperature: each(TEMPS, (i) => String(261 + i)),
    nozzle_temperature_initial_layer: each(TEMPS, (i) => String(261 + i)),
    filament_max_volumetric_speed: each(FLOW, (i) => String(40 + i)),
    flush_volumes_vector: Array(8).fill("140"),
    ...extra,
  };
}
const LAYOUTS: Record<string, string[][]> = {
  "Standard + High Flow": Array(4).fill([STD, HF]),
  "High Flow listed first": Array(4).fill([HF, STD]),
  "three variants": Array(4).fill([STD, HF, E3D]),
  "direct and Bowden": Array(4).fill([STD, HF, BOW, BOWHF]),
  "filaments with different numbers of variants": [[STD, HF], [STD], [STD, HF, E3D], [STD, HF]],
};

for (const [name, variants] of Object.entries(LAYOUTS)) {
  test(`U1: PLA, PETG, TPU and PLA keep their own values (${name})`, async () => {
    const c = await cfgOf((await cleanThreeMF(file(source(variants)), "u1")).blob);
    assert.deepEqual(c.filament_type, TYPES);
    assert.deepEqual(c.nozzle_temperature, TEMPS);
    assert.deepEqual(c.nozzle_temperature_initial_layer, TEMPS);
    assert.deepEqual(c.filament_max_volumetric_speed, FLOW);
  });
}

test("U1, slots 1 and 2 swapped: the values move with their filaments", async () => {
  const r = await cleanThreeMF(file(source(LAYOUTS["Standard + High Flow"])), "u1", { slots: ["#FFFFFF", "#000000", "#FF0000", "#00FF00"], assign: [1, 0, 2, 3] });
  const c = await cfgOf(r.blob);
  assert.deepEqual(c.nozzle_temperature, ["245", "220", "230", "215"]);
  assert.deepEqual(c.filament_max_volumetric_speed, ["16", "21", "3.6", "12"]);
});

test("another Bambu, slots swapped: one entry per filament, and the index says so", async () => {
  const r = await cleanThreeMF(file(source(LAYOUTS["Standard + High Flow"])), "bambu-p1s", { slots: ["#FFFFFF", "#000000", "#FF0000", "#00FF00"], assign: [1, 0, 2, 3] });
  const c = await cfgOf(r.blob);
  assert.deepEqual(c.filament_type, ["PETG", "PLA", "TPU", "PLA"]);
  assert.deepEqual(c.nozzle_temperature, ["245", "220", "230", "215"]);
  assert.deepEqual(c.filament_self_index, ["1", "2", "3", "4"]);
  assert.deepEqual(c.filament_extruder_variant, [STD, STD, STD, STD]);
});

test("another Bambu, nothing moved: Bambu Studio's own lists stay whole", async () => {
  const src = source(LAYOUTS["Standard + High Flow"]);
  const c = await cfgOf((await cleanThreeMF(file(src), "bambu-p1s")).blob);
  assert.deepEqual(c.nozzle_temperature, src.nozzle_temperature);
  assert.deepEqual(c.filament_self_index, src.filament_self_index);
});

test("an Orca-based slicer gets one entry per filament", async () => {
  const c = await cfgOf((await cleanThreeMF(file(source(LAYOUTS["Standard + High Flow"])), "creality-k2")).blob);
  assert.deepEqual(c.nozzle_temperature, TEMPS);
  assert.deepEqual(c.filament_max_volumetric_speed, FLOW);
});

test("one value per filament (older files): kept as they are", async () => {
  const c = await cfgOf((await cleanThreeMF(file(source(Array(4).fill([STD]))), "u1")).blob);
  assert.deepEqual(c.nozzle_temperature, TEMPS);
  const old = source(Array(4).fill([STD]), { filament_self_index: undefined, filament_extruder_variant: undefined });
  assert.deepEqual((await cfgOf((await cleanThreeMF(file(old), "u1")).blob)).nozzle_temperature, TEMPS);
});

const UNCLEAR: Record<string, Record<string, unknown>> = {
  "no fields at all": { filament_self_index: undefined, filament_extruder_variant: undefined },
  "no variant names": { filament_extruder_variant: undefined },
  "no Standard entry": { filament_extruder_variant: Array(8).fill(HF) },
  "a list of another length": { nozzle_temperature: ["220", "245", "230", "220", "215", "240"] },
  "a filament the file does not have": { filament_self_index: ["1", "1", "2", "2", "3", "3", "9", "9"] },
};
for (const [name, extra] of Object.entries(UNCLEAR)) {
  test(`a layout that cannot be read stops the conversion (${name})`, async () => {
    const f = file(source(LAYOUTS["Standard + High Flow"], extra));
    const unclear = (e: unknown) => e instanceof ThreeMFError && e.code === "unclear_filaments";
    await assert.rejects(cleanThreeMF(f, "u1"), unclear);
    await assert.rejects(cleanThreeMF(f, "creality-k2"), unclear);
    // The tested U1 profile takes nothing from those lists, so it still converts.
    assert.ok((await cleanThreeMF(f, "u1", { mode: "stamp" })).blob.size > 0);
  });
}

test("the settings reader gives one temperature per filament, and none when it cannot tell", async () => {
  const src = source(LAYOUTS["Standard + High Flow"]);
  assert.deepEqual((await extractPrintSettings(file(src)))?.nozzleTemps, TEMPS.map(Number));
  assert.deepEqual((await extractPrintSettings(file({ ...src, filament_extruder_variant: undefined })))?.nozzleTemps, []);
});
