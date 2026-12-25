// The lists Bambu Studio works out a purge tower with, one entry per filament in every file for a Bambu printer. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, type CleanTarget } from "./convert.ts";

const LISTS = ["filament_prime_volume", "filament_prime_volume_nc", "filament_change_length", "filament_change_length_nc", "filament_adhesiveness_category"];
async function lists(target: string, n: number, cfg: Record<string, unknown> = {}, keys = LISTS): Promise<unknown[]> {
  const each = (v: string) => Array<string>(n).fill(v);
  const o = { printer_model: "Snapmaker U1", printer_settings_id: "Snapmaker U1 (0.4 nozzle)", nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"], printable_area: ["0.5x1", "270.5x1", "270.5x271", "0.5x271"], filament_colour: Array.from({ length: n }, (_, i) => `#0000F${i}`), filament_type: each("PLA"), filament_settings_id: each("My PLA"), nozzle_temperature: each("215"), ...cfg };
  const box = `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/><vertex x="0" y="0" z="9"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles></mesh>`;
  const f = new File([zipSync({
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model">${box}</object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 130 130 0"/></build></model>`),
    "Metadata/project_settings.config": strToU8(JSON.stringify(o)),
  }) as BlobPart], "t.3mf");
  const r = await cleanThreeMF(f, target as CleanTarget), c = JSON.parse(strFromU8(unzipSync(new Uint8Array(await r.blob.arrayBuffer()))["Metadata/project_settings.config"])) as Record<string, unknown>;
  return keys.map((k) => c[k]);
}

test("a project without them gets Studio's own defaults, once per filament", async () => {
  for (const t of ["bambu-p1s", "bambu-x1c", "bambu-a1", "bambu-a1-mini", "bambu-p2s"]) assert.deepEqual(await lists(t, 3), [["45", "45", "45"], ["60", "60", "60"], ["10", "10", "10"], ["10", "10", "10"], ["0", "0", "0"]], t);
});

test("what the project has stays; a list that is too short goes on with its first entry, as Studio reads one", async () => {
  assert.deepEqual(await lists("bambu-p1s", 3, { filament_prime_volume: ["30", "45", "30"], filament_change_length: ["5"], filament_adhesiveness_category: ["100", "300"] }), [["30", "45", "30"], ["60", "60", "60"], ["5", "5", "5"], ["10", "10", "10"], ["100", "300", "100"]]);
});

test("a list that is too long ends with the last filament, and a null is one that is missing", async () => {
  assert.deepEqual(await lists("bambu-p1s", 2, { filament_prime_volume: ["30", "45", "15"], filament_prime_volume_nc: null, filament_change_length: [null, "5"], filament_change_length_nc: [], filament_adhesiveness_category: "100" }), [["30", "45"], ["60", "60"], ["5", "5"], ["10", "10"], ["100", "100"]]);
});

test("the first list's old names go, as Studio would put their one value over the list; it counts where there is no list", async () => {
  const keys = ["prime_volume", "wiping_volume", "filament_prime_volume"];
  assert.deepEqual(await lists("bambu-p1s", 3, { prime_volume: "30" }, keys), [undefined, undefined, ["30", "30", "30"]]);
  assert.deepEqual(await lists("bambu-p1s", 2, { wiping_volume: "20" }, keys), [undefined, undefined, ["20", "20"]]);
  assert.deepEqual(await lists("bambu-a1", 2, { prime_volume: "30", wiping_volume: "20", filament_prime_volume: ["15", "45"] }, keys), [undefined, undefined, ["15", "45"]]);
  assert.deepEqual(await lists("creality-k2", 2, { prime_volume: "30" }, keys), ["30", undefined, undefined]);
});

test("whether a filament slows down on overhangs by its own numbers: said for each one, and the maker's word stays", async () => {
  const keys = ["override_process_overhang_speed", "filament_enable_overhang_speed"];
  assert.deepEqual(await lists("bambu-a1", 3, {}, keys), [["0", "0", "0"], ["1", "1", "1"]]);
  assert.deepEqual(await lists("bambu-x1c", 2, { override_process_overhang_speed: ["0", "1"], filament_enable_overhang_speed: ["1", "0"] }, keys), [["0", "1"], ["1", "0"]]);
});

test("the other old names of a filament's list are read as Studio reads them, once per filament", async () => {
  const keys = ["bridge_fan_speed", "overhang_fan_speed", "cooling", "slow_down_for_layer_cooling"];
  assert.deepEqual(await lists("bambu-p1s", 2, { bridge_fan_speed: "80", cooling: ["1", "0"] }, keys), [undefined, ["80", "80"], undefined, ["1", "0"]]);
  assert.deepEqual(await lists("bambu-p1s", 2, { bridge_fan_speed: "80", overhang_fan_speed: ["70", "90"] }, keys.slice(0, 2)), [undefined, ["70", "90"]]);
});

test("one filament has no tower, and another make's slicer isn't asked to read them", async () => {
  const none = LISTS.map(() => undefined);
  assert.deepEqual(await lists("bambu-p1s", 1), none);
  for (const t of ["creality-k2", "anycubic-kobra-s1"]) assert.deepEqual(await lists(t, 3), none, t);
});
