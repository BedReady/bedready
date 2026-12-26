import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { cleanThreeMF, type CleanTarget } from "./convert.ts";
import { reachesInto } from "./bed-centring.ts";
import { MACHINES } from "./targets.ts";
import { freeTowerPlace, towerRoom } from "./tower-place.ts";

type Box = [number, number, number, number];
const TARGETS = ["bambu-p1s", "bambu-x1c", "bambu-a1", "bambu-a1-mini", "bambu-p2s", "anycubic-kobra-s1", "anycubic-kobra-3", "creality-hi", "elegoo-centauri-carbon-canvas", "creality-k2"];
/** Boxes `[x, y, side, height = 10]` on each plate of a 270 mm bed, in `n` filaments. */
async function convert(target: string, plates: [number, number, number, number?][][], { n = 4, cfg = {}, area = ["0x0", "270x0", "270x270", "0x270"] as string[] | null } = {}) {
  const cols = Math.ceil(Math.sqrt(plates.length)), all = plates.flatMap((p, k) => p.map(([x, y, s, h = 10]) => ({ k, h, x: x + (k % cols) * 324, y: y - Math.floor(k / cols) * 324, s })));
  const mesh = (s: number, h: number) => `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="${s}" y="0" z="0"/><vertex x="${s}" y="${s}" z="0"/><vertex x="0" y="0" z="${h}"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles></mesh>`;
  const o = { printer_model: "Snapmaker U1", printer_settings_id: "Snapmaker U1 (0.4 nozzle)", nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"], ...(area ? { printable_area: area } : {}), filament_colour: Array.from({ length: n }, (_, i) => `#0000F${i}`), filament_type: Array(n).fill("PLA"), enable_prime_tower: "1", prime_tower_width: "30", prime_volume: "45", layer_height: "0.2", ...cfg };
  const f = new File([zipSync({
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="millimeter"><resources>${all.map((b, i) => `<object id="${i + 1}" type="model">${mesh(b.s, b.h)}</object>`).join("")}</resources><build>${all.map((b, i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${b.x} ${b.y} 0"/>`).join("")}</build></model>`),
    "Metadata/project_settings.config": strToU8(JSON.stringify(o)),
    "Metadata/model_settings.config": strToU8(`<?xml version="1.0"?><config>${all.map((_, i) => `<object id="${i + 1}"><metadata key="extruder" value="${(i % n) + 1}"/></object>`).join("")}${plates.map((_, k) => `<plate><metadata key="plater_id" value="${k + 1}"/>${all.map((b, i) => (b.k === k ? `<model_instance><metadata key="object_id" value="${i + 1}"/><metadata key="instance_id" value="0"/></model_instance>` : "")).join("")}</plate>`).join("")}</config>`),
  }) as BlobPart], "t.3mf");
  const r = await cleanThreeMF(f, target as CleanTarget), z = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const c = JSON.parse(strFromU8(z["Metadata/project_settings.config"])) as Record<string, string[]>;
  const bed = c.printable_area.map((p) => p.split("x").map(Number)), W = Math.max(...bed.map((p) => p[0])) - bed[0][0], D = Math.max(...bed.map((p) => p[1])) - bed[0][1];
  const at = [...strFromU8(z["3D/3dmodel.model"]).matchAll(/<item\b[^>]*transform="([^"]+)"/g)].map((m) => m[1].split(" ").map(Number));
  const models = plates.map((_, k) => all.flatMap((b, i): Box[] => { const x = at[i][9] - (k % cols) * 1.2 * W, y = at[i][10] + Math.floor(k / cols) * 1.2 * D; return b.k === k ? [[x, y, x + b.s, y + b.s]] : []; }));
  return { x: c.wipe_tower_x?.map(Number), y: c.wipe_tower_y?.map(Number), models, bed: [bed[0][0], bed[0][1], bed[0][0] + W, bed[0][1] + D], notes: (r.retargetNotes ?? []).filter((note) => /Tower/.test(note)) };
}
/** Four filaments at 0.2 mm: 31.8 mm square, and half a rib more, 5.7 (Bambu Studio's own sum); 3 mm brim. */
const SIDE = 37.4766, FREE = 8;
const meets = (a: Box, b: Box) => a[0] < b[2] - 0.01 && a[2] > b[0] + 0.01 && a[1] < b[3] - 0.01 && a[3] > b[1] + 0.01;

test("the room a tower takes, as Bambu Studio works it out", () => {
  const of = (cfg: Record<string, unknown>, n: number, layer = 0.2, height = 18, bambu = true) => { const r = towerRoom({ prime_tower_width: "30", ...cfg }, n, layer, height, bambu); return [+r.w.toFixed(1), +r.d.toFixed(1), r.margin]; };
  assert.deepEqual(of({ filament_prime_volume: ["45", "45", "45"], prime_tower_brim_width: "5" }, 3), [31.6, 31.6, 10]); // sliced: 36.6 x 37.6 without its brim's first layer
  assert.deepEqual(of({ prime_volume: "45" }, 4), [37.5, 37.5, 8]);
  assert.deepEqual(of({ prime_volume: "45" }, 3, 0.1), [42.4, 42.4, 8]); // sliced: 42
  assert.deepEqual(of({ prime_volume: "30" }, 2), [30, 30, 8]);
  assert.deepEqual(of({ prime_volume: "45", prime_tower_brim_width: "-1" }, 2, 0.2, 250), [45.7, 45.7, 13]);
  assert.deepEqual(of({ prime_volume: "45", prime_tower_rib_wall: "0" }, 4), [30, 33.8, 8]);
  assert.deepEqual(of({ prime_volume: "45" }, 4, 0.2, 18, false), [30, 38.8, 8]);
  // OrcaSlicer's own names, in a file from there: only its family reads them.
  const orca = { prime_volume: "45", wipe_tower_wall_type: "rib", wipe_tower_extra_rib_length: "8" };
  assert.deepEqual([of(orca, 4), of(orca, 4, 0.2, 18, false)], [[37.5, 37.5, 8], [45.5, 45.5, 8]]);
});

test("no place in the project: one on every printer, whole on the bed, clear of the model and of what can't be printed on", async () => {
  for (const t of TARGETS) {
    const { x, y, models, bed, notes } = await convert(t, [[[105, 105, 60]]]);
    const room: Box = [x[0] - FREE, y[0] - FREE, x[0] + SIDE + FREE, y[0] + SIDE + FREE];
    assert.ok(room[0] >= bed[0] && room[1] >= bed[1] && room[2] <= bed[2] && room[3] <= bed[3], `${t} ${room} on ${bed}`);
    assert.ok(!meets(room, models[0][0]), t);
    assert.ok(!(MACHINES[t].excluded ?? []).some((e) => reachesInto(e, room)), t);
    assert.deepEqual(notes, [], t);
  }
});

test("the numbers, for the printers whose own default place doesn't do", async () => {
  const at = async (t: string) => { const r = await convert(t, [[[105, 105, 60]]]); return [r.x[0], r.y[0]]; };
  assert.deepEqual(await at("bambu-p1s"), [8, 210.523]); // 220 reaches past 256
  assert.deepEqual(await at("bambu-a1-mini"), [8, 134.523]); // its bed ends at 180
  assert.deepEqual(await at("anycubic-kobra-3"), [10, 206.25]); // 2 mm along every edge can't be printed on
});

test("each plate gets its own place, an empty one too", async () => {
  const { x, y, models, notes } = await convert("bambu-p1s", [[[10, 200, 60]], [[190, 10, 60]], []]);
  assert.deepEqual([x.length, y.length, notes], [3, 3, []]);
  assert.notDeepEqual([x[0], y[0]], [x[1], y[1]]);
  models.forEach((m, k) => m.forEach((b) => assert.ok(!meets([x[k] - FREE, y[k] - FREE, x[k] + SIDE + FREE, y[k] + SIDE + FREE], b), `plate ${k + 1}`)));
});

test("with every corner taken it stands between the models", () => {
  const taken: Box[] = [[0, 0, 60, 60], [196, 0, 256, 60], [0, 196, 60, 256], [196, 196, 256, 256]], room = { w: 37, d: 37, margin: 8, least: 6 };
  assert.deepEqual(freeTowerPlace(taken, ["0x0", "256x0", "256x256", "0x256"], [], room), [8, 151]);
  assert.equal(freeTowerPlace([[20, 20, 236, 236]], ["0x0", "256x0", "256x256", "0x256"], [], room), null);
  assert.equal(freeTowerPlace([], ["0x0", "40x0", "40x40", "0x40"], [], room), null);
});

test("a little less room around it before none at all: its brim and 3 mm", async () => {
  const bed = ["0x0", "180x0", "180x180", "0x180"], room = towerRoom({ filament_prime_volume: "36", prime_tower_brim_width: "5", prime_tower_width: "30" }, 4, 0.16, 5, true);
  assert.deepEqual([+room.w.toFixed(1), room.margin, room.least], [37.5, 10, 8]);
  assert.deepEqual(freeTowerPlace([[54, 50, 126, 130]], bed, [], room), [8, 134.523]); // 54 mm beside the model
  assert.equal(freeTowerPlace([[53, 50, 127, 130]], bed, [], room), null);
});

test("no room: the file gives no place, as before, and says so", async () => {
  const r = await convert("bambu-a1-mini", [[[50, 50, 160]]]);
  assert.deepEqual([r.x, r.y, r.notes], [undefined, undefined, ["warnTowerNoRoom"]]);
  const two = await convert("bambu-p1s", [[[105, 105, 60]], [[25, 25, 220]]]);
  assert.deepEqual([two.x[1], two.y[1], two.notes], [15, 220, ["warnTowerNoRoom"]]); // the slicer's own place there
});

test("models that can't be placed on a plate are not vouched for", async () => {
  const r = await convert("bambu-p1s", [[[105, 105, 60]], [[105, 105, 60]]], { area: null, cfg: { printer_model: "Workshop One", printer_settings_id: "Workshop One" } });
  assert.deepEqual([r.x.length, r.notes], [2, ["warnTowerCheck"]]);
});

test("nothing for a tower that isn't printed, and the maker's place stays", async () => {
  assert.equal((await convert("bambu-p1s", [[[105, 105, 60]]], { cfg: { enable_prime_tower: "0" } })).x, undefined);
  assert.equal((await convert("bambu-p1s", [[[105, 105, 60]]], { n: 1 })).x, undefined);
  const own = await convert("bambu-p1s", [[[105, 105, 60]]], { cfg: { wipe_tower_x: ["170"], wipe_tower_y: ["120"] } });
  assert.deepEqual([own.x, own.y], [[163], [113]]); // moved with the plate, 270 to 256
});

test("the maker's place, off the new bed: a free one for the tower's real size, not for the width that is set", async () => {
  // Made up like the U1 projects Claude's 3D models come in: a wide model in parts, the tower behind it.
  const cfg = { wipe_tower_x: ["120"], wipe_tower_y: ["190"], prime_tower_brim_width: "5" };
  const { x, y, models, bed, notes } = await convert("bambu-a1-mini", [[[55, 60, 80], [135, 60, 80]]], { cfg });
  const room: Box = [x[0] - 7, y[0] - 7, x[0] + SIDE + 5.5, y[0] + SIDE + 5.5]; // as measured in slices
  assert.ok(room[0] >= bed[0] && room[1] >= bed[1] && room[2] <= bed[2] && room[3] <= bed[3], `${room} on ${bed}`);
  models[0].forEach((b) => assert.ok(!meets(room, b), `${room} and ${b}`));
  assert.deepEqual(notes, []);
});

test("the maker's place reaches over the edge and no other is free: it stays, and that is said", async () => {
  const cfg = { printer_model: "Bambu Lab X1 Carbon", printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle", nozzle_diameter: ["0.4"], prime_tower_brim_width: "5", wipe_tower_x: ["110"], wipe_tower_y: ["214"] };
  const bed = ["0x0", "256x0", "256x256", "0x256"], big: [number, number, number][][] = [[[30, 5, 200]]]; // up to 205
  const full = await convert("bambu-p1s", big, { cfg, area: bed });
  assert.deepEqual([full.x, full.y, full.notes], [[110], [214], ["warnTowerCheck"]]); // 214 + 37.5 + its brim: 257
  const fits = await convert("bambu-p1s", big, { cfg: { ...cfg, wipe_tower_y: ["212.5"] }, area: bed });
  assert.deepEqual([fits.x, fits.y, fits.notes], [[110], [212.5], []]);
  const free = await convert("bambu-p1s", [[[30, 5, 100]]], { cfg, area: bed });
  assert.deepEqual([free.x, free.y, free.notes], [[10], [208.523], []]);
});

test("each plate goes by its own tallest model: a place that fits stays, one that doesn't still moves", async () => {
  // A tower beside a 240 mm model is 44.3 mm wide, beside a 10 mm one 37.5.
  const cfg = { printer_model: "Bambu Lab X1 Carbon", printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle", nozzle_diameter: ["0.4"], wipe_tower_x: ["110", "110"], wipe_tower_y: ["212", "212"] };
  const r = await convert("bambu-p1s", [[[30, 5, 100]], [[30, 5, 100, 240]]], { cfg, area: ["0x0", "256x0", "256x256", "0x256"] });
  assert.deepEqual([r.x[0], r.y[0]], [110, 212]); // to 252.9 with its brim
  assert.deepEqual([r.x[1], +r.y[1].toFixed(1)], [8, 203.7]); // 212 would end at 259.8
  assert.deepEqual(r.notes, []);
});

test("the automatic brim: 3 mm in another make's file, as it is written there, 8 at most for Bambu Studio", async () => {
  const cfg = { printer_model: "Anycubic Kobra 3", printer_settings_id: "Anycubic Kobra 3 0.4 nozzle", nozzle_diameter: ["0.4"], prime_tower_brim_width: "-1", wipe_tower_y: ["100"] };
  const at = async (x: string) => { const r = await convert("anycubic-kobra-3", [[[30, 5, 60]]], { cfg: { ...cfg, wipe_tower_x: [x] }, area: ["0x0", "255x0", "255x255", "0x255"] }); return [r.x[0], r.y[0]]; };
  assert.deepEqual(await at("217"), [217, 100]); // to 250.5: on the bed, and off the 2 mm at its edge
  assert.deepEqual(await at("221"), [10, 206.25]);
  const least = (bambu: boolean) => towerRoom({ prime_tower_brim_width: "-1" }, 2, 0.2, 10, bambu).least;
  assert.deepEqual([least(true), least(false)], [11, 6]);
});
