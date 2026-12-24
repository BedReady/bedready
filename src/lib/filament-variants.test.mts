// Bambu Studio 2.x lists a value per extruder variant for each filament. Read by slot, one filament got
// another's temperature. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, extractPrintSettings, filamentListsCover, ThreeMFError } from "./convert.ts";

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

// Bambu Studio 2.9.2's window opens a project as bare geometry when these lists don't cover its filaments.
const ONE_NOZZLE_BAMBUS = ["bambu-x1c", "bambu-p1s", "bambu-a1", "bambu-a1-mini", "bambu-p2s", "bambu-a1-no-ams"] as const;
const bare = (extra: Record<string, unknown> = {}) => {
  const cfg: Record<string, unknown> = source(Array(4).fill([STD]));
  delete cfg.filament_self_index;
  delete cfg.filament_extruder_variant;
  return { ...cfg, ...extra };
};

test("the rule itself: missing lists count as one entry, as in Bambu Studio", () => {
  const colours = (n: number) => ({ filament_colour: Array(n).fill("#000000") });
  assert.equal(filamentListsCover(colours(1)), true);
  assert.equal(filamentListsCover(colours(2)), false);
  assert.equal(filamentListsCover({ ...colours(2), filament_self_index: ["1", "2"] }), false);
  assert.equal(filamentListsCover({ ...colours(2), filament_self_index: ["1", "2"], filament_extruder_variant: [STD, STD] }), true);
  assert.equal(filamentListsCover({ ...colours(2), filament_self_index: ["1", "1", "2"], filament_extruder_variant: [STD, HF, STD] }), true);
  assert.equal(filamentListsCover({ ...colours(3), filament_self_index: ["1", "2"], filament_extruder_variant: [STD, STD] }), false);
});

for (const [from, model] of [["a Snapmaker U1 project", "Snapmaker U1"], ["a Bambu Studio 1.x project", "Bambu Lab X1 Carbon"]])
  for (const to of ONE_NOZZLE_BAMBUS)
    test(`${from} for ${to}: every filament is in the lists`, async () => {
      const c = await cfgOf((await cleanThreeMF(file(bare({ printer_model: model })), to)).blob);
      assert.ok(filamentListsCover(c), JSON.stringify([c.filament_colour, c.filament_self_index, c.filament_extruder_variant]));
      if (to === "bambu-a1-no-ams") return;
      assert.deepEqual(c.filament_self_index, ["1", "2", "3", "4"]);
      assert.deepEqual(c.filament_extruder_variant, Array(4).fill(STD));
      assert.deepEqual(c.nozzle_temperature, TEMPS);
    });

test("to a Bambu, slots swapped or merged: the lists cover the new filaments", async () => {
  const slots = ["#FFFFFF", "#000000", "#FF0000"];
  const c = await cfgOf((await cleanThreeMF(file(bare({ printer_model: "Snapmaker U1" })), "bambu-p1s", { slots, assign: [1, 0, 2, 2] })).blob);
  assert.ok(filamentListsCover(c));
  assert.equal(c.filament_self_index.length, c.filament_colour.length);
});

test("to a Bambu: variants named without an index get one, all for the standard hot end", async () => {
  const c = await cfgOf((await cleanThreeMF(file(bare({ filament_extruder_variant: [STD, HF, STD, STD] })), "bambu-p1s")).blob);
  assert.deepEqual(c.filament_extruder_variant, Array(4).fill(STD));
  assert.deepEqual(c.filament_self_index, ["1", "2", "3", "4"]);
});

test("to a Bambu: lists by Bambu Studio 2.x stay as they are", async () => {
  const src = source(LAYOUTS["filaments with different numbers of variants"]);
  const c = await cfgOf((await cleanThreeMF(file(src), "bambu-p1s")).blob);
  for (const k of ["filament_self_index", "filament_extruder_variant", "nozzle_temperature"] as const) assert.deepEqual(c[k], src[k]);
});

test("to a Bambu: values that say nothing about whose they are stop the conversion", async () => {
  const cfg = bare({ nozzle_temperature: ["220", "261", "245", "262", "230", "263", "215", "264"] });
  await assert.rejects(cleanThreeMF(file(cfg), "bambu-p1s"), (e: unknown) => e instanceof ThreeMFError && e.code === "unclear_filaments");
});

test("to other makes nothing is added", async () => {
  const c = await cfgOf((await cleanThreeMF(file(bare()), "anycubic-kobra-s1")).blob);
  assert.equal("filament_self_index" in c, false);
});

test("a Bambu Studio project that went to the U1 and back prints each object in its own filament", async () => {
  const model = MODEL.replace("<model>", '<model><metadata name="Application">BambuStudio-02.09.02.65</metadata>');
  const made = (cfg: Record<string, unknown>) => new File([zipSync({ "Metadata/project_settings.config": strToU8(JSON.stringify(cfg)), "3D/3dmodel.model": strToU8(model) }) as BlobPart], "t.3mf");
  const u1 = (await cleanThreeMF(made(bare()), "u1", { mode: "stamp" })).blob;
  assert.equal((await cfgOf(u1)).wall_filament as unknown, "1"); // Orca's "the object's own"; Bambu Studio reads "filament 1"
  const back = await cfgOf((await cleanThreeMF(new File([u1], "t.3mf"), "bambu-p1s")).blob);
  for (const k of ["wall_filament", "sparse_infill_filament", "solid_infill_filament", "ooze_prevention"]) assert.equal(back[k] as unknown, "0", k);
  const own = await cfgOf((await cleanThreeMF(made(bare({ wall_filament: "2" })), "bambu-p1s")).blob);
  assert.equal(own.wall_filament as unknown, "2"); // chosen in Bambu Studio for a Bambu: kept
});

// Shared with Khayt's converter: the same file, the same results.
type Case = { name: string; application?: string; orcaTag?: string; object?: Record<string, string>; config: Record<string, unknown>; target: "bambu-p1s"; opts?: { slots: string[]; assign: number[] }; expect: Record<string, unknown> };
for (const c of (JSON.parse(readFileSync(new URL("./bambu-filament-lists-vectors.json", import.meta.url), "utf8")) as { cases: Case[] }).cases)
  test(`Bambu filament lists: ${c.name}`, async () => {
    const tag = (name: string, v?: string) => (v ? `<metadata name="${name}">${v}</metadata>` : "");
    const model = MODEL.replace("<model>", `<model>${tag("Application", c.application)}${tag("OrcaSlicer", c.orcaTag)}`);
    const own = c.object && `<config><object id="1">${Object.entries(c.object).map(([k, v]) => `<metadata key="${k}" value="${v}"/>`).join("")}</object></config>`;
    const src = new File([zipSync({ "Metadata/project_settings.config": strToU8(JSON.stringify(c.config)), "3D/3dmodel.model": strToU8(model), ...(own ? { "Metadata/model_settings.config": strToU8(own) } : {}) }) as BlobPart], "t.3mf");
    if (c.expect.error) return assert.rejects(cleanThreeMF(src, c.target, c.opts), (e: unknown) => e instanceof ThreeMFError && e.code === c.expect.error);
    const { blob } = await cleanThreeMF(src, c.target, c.opts);
    const o = (await cfgOf(blob)) as Record<string, unknown>;
    const { object, ...expect } = c.expect;
    assert.deepEqual(Object.fromEntries(Object.keys(expect).map((k) => [k, o[k] ?? null])), expect);
    if (object) assert.deepEqual(Object.fromEntries([...strFromU8(unzipSync(new Uint8Array(await blob.arrayBuffer()))["Metadata/model_settings.config"]).matchAll(/key="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]])), object);
    if (c.target.startsWith("bambu")) assert.ok(filamentListsCover(o));
  });
