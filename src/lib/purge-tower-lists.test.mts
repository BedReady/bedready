// The lists Bambu Studio works out a purge tower with, one entry per filament in every file for a Bambu printer. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, type CleanTarget } from "./convert.ts";

const LISTS = ["filament_prime_volume", "filament_prime_volume_nc", "filament_change_length", "filament_change_length_nc", "filament_adhesiveness_category"];
async function lists(target: string, n: number, cfg: Record<string, unknown> = {}, keys = LISTS, uses: number[] = []): Promise<unknown[]> {
  const each = (v: string) => Array<string>(n).fill(v);
  const o = { printer_model: "Snapmaker U1", printer_settings_id: "Snapmaker U1 (0.4 nozzle)", nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"], printable_area: ["0.5x1", "270.5x1", "270.5x271", "0.5x271"], filament_colour: Array.from({ length: n }, (_, i) => `#0000F${i}`), filament_type: each("PLA"), filament_settings_id: each("My PLA"), nozzle_temperature: each("215"), ...cfg };
  const box = `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/><vertex x="0" y="0" z="9"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles></mesh>`;
  const ids = uses.length ? uses.map((_, i) => i + 1) : [1];
  const f = new File([zipSync({
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="millimeter"><resources>${ids.map((id) => `<object id="${id}" type="model">${box}</object>`).join("")}</resources><build>${ids.map((id) => `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${100 + 20 * id} 130 0"/>`).join("")}</build></model>`),
    ...(uses.length ? { "Metadata/model_settings.config": strToU8(`<?xml version="1.0"?><config>${uses.map((f, i) => `<object id="${i + 1}"><metadata key="name" value="o${i + 1}"/><metadata key="extruder" value="${f}"/></object>`).join("")}</config>`) } : {}),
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

const PRIME = ["prime_volume", "wiping_volume", "filament_prime_volume"];
const X1C = { printer_model: "Bambu Lab X1 Carbon", printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle", printable_area: ["0x0", "256x0", "256x256", "0x256"], nozzle_diameter: ["0.4"] };

test("the first list's old names go, as Studio would put their one value over the list; it counts where there is no list", async () => {
  assert.deepEqual(await lists("bambu-p1s", 3, { prime_volume: "30" }, PRIME), [undefined, undefined, ["30", "30", "30"]]);
  assert.deepEqual(await lists("bambu-p1s", 2, { wiping_volume: "20" }, PRIME), [undefined, undefined, ["20", "20"]]);
  assert.deepEqual(await lists("bambu-p1s", 2, { ...X1C, prime_volume: "30" }, PRIME), [undefined, undefined, ["30", "30"]]);
  assert.deepEqual(await lists("creality-k2", 2, { prime_volume: "30" }, PRIME), ["30", undefined, undefined]);
});

test("both prime volumes in one file: another make's printer went by the old one, a Bambu printer by the list", async () => {
  const both = { prime_volume: "30", filament_prime_volume: ["45", "15"] };
  assert.deepEqual(await lists("bambu-p1s", 2, both, PRIME), [undefined, undefined, ["30", "30"]]);
  assert.deepEqual(await lists("bambu-p1s", 2, { ...X1C, ...both }, PRIME), [undefined, undefined, ["45", "15"]]);
});

test("one filament, or a project that names none, keeps the old name's value too", async () => {
  assert.deepEqual(await lists("bambu-p1s", 1, { prime_volume: "30" }, PRIME), [undefined, undefined, ["30"]]);
  assert.deepEqual(await lists("bambu-p1s", 1, { prime_volume: "30", filament_colour: undefined }, PRIME), [undefined, undefined, ["30"]]);
});

test("of the two old names wiping_volume counts, as in Studio", async () => {
  for (const from of [{}, X1C]) assert.deepEqual(await lists("bambu-p1s", 2, { ...from, prime_volume: "30", wiping_volume: "20" }, PRIME), [undefined, undefined, ["20", "20"]]);
});

test("every entry is text: Studio reads a list of numbers as empty", async () => {
  assert.deepEqual(await lists("bambu-p1s", 2, { prime_volume: 30, filament_change_length: [5, 6], cooling: [true, false] }, ["filament_prime_volume", "filament_change_length", "slow_down_for_layer_cooling"]), [["30", "30"], ["5", "6"], ["1", "0"]]);
});

test("an old name with nothing in it is one that is missing", async () => {
  const keys = [...PRIME, "bridge_fan_speed", "overhang_fan_speed", "cooling", "slow_down_for_layer_cooling"];
  assert.deepEqual(await lists("bambu-p1s", 2, { prime_volume: [], wiping_volume: "", bridge_fan_speed: [null], cooling: "" }, keys), [undefined, undefined, ["45", "45"], undefined, undefined, undefined, undefined]);
  assert.deepEqual(await lists("bambu-p1s", 2, { prime_volume: [], filament_prime_volume: ["30", "15"] }, PRIME), [undefined, undefined, ["30", "15"]]);
});

test("the old names follow their filaments when some of six go", async () => {
  const keys = ["filament_colour", "filament_prime_volume_nc", "overhang_fan_speed", "slow_down_for_layer_cooling"];
  const [colours, nc, fan, slow] = await lists("bambu-p1s", 6, { filament_prime_volume_nc: ["1", "2", "3", "4", "5", "6"], bridge_fan_speed: ["10", "20", "30", "40", "50", "60"], cooling: ["1", "0", "0", "0", "1", "0"] }, keys, [1, 3, 6]) as string[][];
  assert.equal(colours.length, 4);
  assert.deepEqual(fan, nc.map((x) => `${x}0`));
  assert.deepEqual(slow, nc.map((x) => (x === "1" || x === "5" ? "1" : "0")));
  assert.notDeepEqual(nc, ["1", "2", "3", "4"]);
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
