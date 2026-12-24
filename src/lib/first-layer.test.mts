// Uneven layers stay when a project gets the U1's own settings: the first layer is the one its height profile begins with.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { cleanThreeMF } from "./convert";
import { profileFirstLayer } from "./plate-heights";
import { firstLayerFor, U1, u1NozzleVariant } from "./targets";

const FILE = "Metadata/layer_heights_profile.txt";
type Case = { name: string; profile: string; own: number | null; printed: number; limits: [number, number]; expect: number };
const { cases } = JSON.parse(readFileSync(new URL("./first-layer-vectors.json", import.meta.url), "utf8")) as { cases: Case[] };
for (const v of cases) test(`first layer: ${v.name}`, () => {
  const machine = { ...U1, profile: { min_layer_height: [String(v.limits[0])], max_layer_height: [String(v.limits[1])] } };
  assert.equal(firstLayerFor({ firstLayer: v.own ?? undefined, profileFirst: profileFirstLayer({ [FILE]: strToU8(v.profile) }) }, v.printed, machine), v.expect);
});

const HEIGHTS = "object_id=1|0.000000;0.200000;4.000000;0.200000;9.000000;0.100000\n";
const project = (cfg: object = {}, profile = HEIGHTS) => new File([zipSync({
  "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.05.00.66</metadata><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="9"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`),
  "Metadata/project_settings.config": strToU8(JSON.stringify({ printer_model: "Bambu Lab P1S", nozzle_diameter: ["0.4"], layer_height: "0.2", initial_layer_print_height: "0.2", filament_colour: ["#FF0000"], filament_type: ["PLA"], ...cfg })),
  ...(profile ? { [FILE]: strToU8(profile) } : {}),
}) as BlobPart], "h.3mf");
const made = async (file: File, opts: object) => {
  const r = await cleanThreeMF(file, "u1", opts);
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer())), cfg = JSON.parse(strFromU8(e["Metadata/project_settings.config"])) as Record<string, unknown>;
  return { first: cfg.initial_layer_print_height, declared: String((cfg.different_settings_to_system as string[])[0]).split(";").includes("initial_layer_print_height"), note: r.retargetNotes?.includes("warnLayersMayGo") ?? false, fit: r.diff?.nozzleFit.map((d) => d.key) ?? [] };
};

test("with the U1's own settings the file keeps its first layer, declared, and there is nothing to warn about", async () => {
  assert.deepEqual(await made(project(), { mode: "stamp" }), { first: "0.2", declared: true, note: false, fit: [] });
});
test("without a profile, or with the profile left out, the U1's own first layer", async () => {
  assert.equal((await made(project({}, ""), { mode: "stamp" })).first, "0.25");
  assert.equal((await made(project(), { mode: "stamp", vlhGuard: "keep-prime-tower" })).first, "0.25");
});
test("another nozzle: kept where it can print it, and not listed as changed; else said", async () => {
  const six = await made(project(), { mode: "preserve", machine: u1NozzleVariant(0.6) });
  assert.deepEqual([six.first, six.note, six.fit.includes("initial_layer_print_height")], ["0.2", false, false]);
  const two = await made(project(), { mode: "preserve", machine: u1NozzleVariant(0.2) });
  assert.deepEqual([two.first, two.note], ["0.1", true]);
});
