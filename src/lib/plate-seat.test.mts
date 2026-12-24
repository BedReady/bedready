// Where a plate taken out of a project stands, and its prime tower. The vectors are Khayt's (test/fixtures/plate-tower-vectors.json), unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { hasTower, towerOfPlate } from "./plate-seat.ts";
import { cleanThreeMF, placeTower, subsetWithTower } from "./convert.ts";
import { extractPlateWithTower } from "./plates.ts";

for (const v of JSON.parse(readFileSync(new URL("./plate-tower-vectors.json", import.meta.url), "utf8")) as { name: string; index: number; text: string; expect: string; unclear: boolean }[])
  test(`plate tower: ${v.name}`, () => assert.deepEqual(towerOfPlate(v.text, v.index), { text: v.expect, unclear: v.unclear }));

test("a project prints a tower with two filaments, a place for it, and unless it is off", () => {
  const two = `"filament_colour": ["#fff","#000"]`;
  assert.equal(hasTower(`{${two}, "wipe_tower_x": ["15"]}`), true);
  assert.equal(hasTower(`{${two}, "wipe_tower_x": ["15"], "enable_prime_tower": "0"}`), false);
  assert.equal(hasTower(`{"filament_colour": ["#fff"], "wipe_tower_x": ["15"]}`), false);
  assert.equal(hasTower(`{${two}}`), false);
});

// Three plates on a 256 mm bed: plate 2 starts at x 307.2, plate 3 at y -307.2. A 10 mm part on each, off its plate's middle.
const ON = [[60, 50], [90, 70], [200, 180]];
const START = [[0, 0], [307.2, 0], [0, -307.2]];
function project(over: Record<string, unknown> = {}, off = [0, 0]): Uint8Array {
  const mesh = `<mesh><vertices><vertex x="-5" y="-5" z="0"/><vertex x="5" y="-5" z="0"/><vertex x="0" y="5" z="0"/><vertex x="0" y="0" z="9"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles></mesh>`;
  const ids = [1, 2, 3];
  return zipSync(Object.fromEntries(Object.entries({
    "[Content_Types].xml": `<Types/>`,
    "_rels/.rels": `<Relationships/>`,
    "3D/3dmodel.model": `<model unit="millimeter"><metadata name="Application">BambuStudio-02.00.00.00</metadata><resources>${ids.map((id) => `<object id="${id * 10}" type="model"><components><component p:path="/3D/Objects/object_${id}.model" objectid="1"/></components></object>`).join("")}</resources><build>${ids.map((id, i) => `<item objectid="${id * 10}" transform="1 0 0 0 1 0 0 0 1 ${ON[i][0] + START[i][0] + off[0]} ${ON[i][1] + START[i][1] + off[1]} 0"/>`).join("")}</build></model>`,
    "3D/_rels/3dmodel.model.rels": `<Relationships>${ids.map((id) => `<Relationship Target="/3D/Objects/object_${id}.model" Id="r${id}" Type="t"/>`).join("")}</Relationships>`,
    ...Object.fromEntries(ids.map((id) => [`3D/Objects/object_${id}.model`, `<model unit="millimeter"><resources><object id="1" type="model">${mesh}</object></resources><build/></model>`])),
    "Metadata/model_settings.config": `<config>${ids.map((id) => `<object id="${id * 10}"><metadata key="extruder" value="1"/></object>`).join("")}${ids.map((id) => `<plate><metadata key="plater_id" value="${id}"/><model_instance><metadata key="object_id" value="${id * 10}"/><metadata key="instance_id" value="0"/></model_instance></plate>`).join("")}</config>`,
    "Metadata/project_settings.config": JSON.stringify({ printer_model: "Bambu Lab P1S", printable_area: ["0x0", "256x0", "256x256", "0x256"], layer_height: "0.2", enable_prime_tower: "1", prime_tower_width: "35", filament_colour: ["#FF0000", "#00FF00"], filament_type: ["PLA", "PLA"], wipe_tower_x: ["15", "20", "150"], wipe_tower_y: ["200", "150", "30"], ...over }),
  }).map(([k, v]) => [k, strToU8(v)])));
}
const at = (b: Uint8Array) => {
  const e = unzipSync(b), o = JSON.parse(strFromU8(e["Metadata/project_settings.config"]));
  const t = /<item\b[^>]*transform="([^"]+)"/.exec(strFromU8(e["3D/3dmodel.model"]))![1].split(" ").map(Number);
  return { part: [+t[9].toFixed(3), +t[10].toFixed(3)], tower: [o.wipe_tower_x, o.wipe_tower_y].map((v) => [v].flat().map(Number)) };
};

for (const [how, take] of [
  ["split by plate", (z: Uint8Array, n: number, off = 0) => subsetWithTower(z, new Set([n * 10]), [135 - ON[n - 1][0] - START[n - 1][0] - off, 135 - ON[n - 1][1] - START[n - 1][1]])],
  ["one plate of a big file", (z: Uint8Array, n: number) => extractPlateWithTower(z, n)],
] as const) {
  test(`${how}: the parts and the prime tower stand where they stood on their plate`, () => {
    for (const n of [1, 2, 3]) {
      const r = take(project(), n);
      assert.deepEqual(at(r.bytes), { part: ON[n - 1], tower: [[[15, 20, 150][n - 1]], [[200, 150, 30][n - 1]]] });
      assert.equal(r.towerUnclear, false);
    }
  });

  test(`${how}: a plate the grid doesn't explain is centred, and the person is told about its tower`, () => {
    const c = how === "split by plate" ? 135 : 128;
    const r = take(project({}, [2000, 0]), 2, 2000); // every plate 2 m to the right
    assert.deepEqual({ ...at(r.bytes), told: r.towerUnclear }, { part: [c, c], tower: [[20], [150]], told: true });
    assert.equal(take(project({ enable_prime_tower: "0" }, [2000, 0]), 2, 2000).towerUnclear, false);
  });

  test(`${how}: a project with fewer tower places than plates says so`, () => {
    const z = project({ wipe_tower_x: ["15", "20"], wipe_tower_y: ["200", "150"] });
    assert.deepEqual([1, 2, 3].map((n) => take(z, n).towerUnclear), [false, false, true]);
    assert.deepEqual(at(take(z, 3).bytes).tower, [[15], [200]]);
  });
}

test("converted for the U1, the plate keeps its tower beside its part", async () => {
  const r = await cleanThreeMF(new File([subsetWithTower(project(), new Set([30])).bytes as BlobPart], "p3.3mf"), "u1");
  assert.deepEqual(at(new Uint8Array(await r.blob.arrayBuffer())), { part: [207.5, 188], tower: [[157.5], [38]] }); // 7.5 and 8 from middle to middle
});

// The U1's own settings name one place, 13 / 214.5. The parts keep theirs, so a part there ended up under the tower
// and Snapmaker Orca 2.4.3 refused the plate: "gcode path conflicts found between WipeTower and p2".
for (const mode of ["preserve", "stamp"] as const)
  test(`${mode}: every plate's tower goes with its parts, in the whole project and in one plate of it`, async () => {
    const convert = async (z: Uint8Array) => {
      const r = await cleanThreeMF(new File([z as BlobPart], "a.3mf"), "u1", { mode });
      return { tower: at(new Uint8Array(await r.blob.arrayBuffer())).tower, notes: r.retargetNotes ?? [] };
    };
    assert.deepEqual(await convert(project()), { tower: [[22.5, 27.5, 157.5], [208, 158, 38]], notes: [] });
    assert.deepEqual((await convert(project({ wipe_tower_x: ["15"], wipe_tower_y: ["200"] }))).notes, ["warnTowerCheck"]);
    assert.deepEqual(await convert(subsetWithTower(project(), new Set([30])).bytes), { tower: [[157.5], [38]], notes: [] });
    assert.deepEqual(await convert(extractPlateWithTower(project(), 2).bytes), { tower: [[27.5], [158]], notes: [] });
  });

test("a project whose own tower is off: the U1's settings put theirs clear of the parts on every plate", async () => {
  // Plate 3's part stands at 200 / 180, plate 1's at 60 / 50: neither is near 13 / 214.5. Moved there, plate 1's is.
  const z = project({ enable_prime_tower: "0" }, [-30, 170]);
  const r = await cleanThreeMF(new File([z as BlobPart], "a.3mf"), "u1", { mode: "stamp" });
  const [x, y] = at(new Uint8Array(await r.blob.arrayBuffer())).tower;
  assert.deepEqual([x.length, y.length], [3, 3]);
  assert.notDeepEqual([x[0], y[0]], [13, 214.5]);
});

test("the brim counted for the tower is the U1 profile's own", () => {
  const u1 = JSON.parse(readFileSync(new URL("./u1-profile.json", import.meta.url), "utf8"));
  assert.equal(u1.prime_tower_brim_width, "5");
});

// A one-plate file from a 350 mm bed, its tower at x 300: off the U1's bed. The two move as one block when they fit; else the tower goes to a corner, clear of the parts or not.
for (const mode of ["preserve", "stamp"] as const)
  test(`${mode}: a tower moved without its parts is said when no corner is clear of them`, async () => {
    const convert = async (size: number) => {
      const e = unzipSync(project({ printable_area: ["0x0", "350x0", "350x320", "0x320"], wipe_tower_x: ["300"], wipe_tower_y: ["150"] }));
      const main = strFromU8(e["3D/3dmodel.model"]);
      e["3D/3dmodel.model"] = strToU8(main.replace(/<build>.*<\/build>/s, `<build><item objectid="10" transform="${size} 0 0 0 ${size} 0 0 0 1 135 135 0"/></build>`));
      const ms = strFromU8(e["Metadata/model_settings.config"]);
      e["Metadata/model_settings.config"] = strToU8(ms.replace(/<plate>.*<\/plate>/s, /<plate>.*?<\/plate>/s.exec(ms)![0]));
      return (await cleanThreeMF(new File([zipSync(e) as BlobPart], "a.3mf"), "u1", { mode })).retargetNotes ?? [];
    };
    assert.deepEqual(await convert(22), ["warnTowerCheck"]); // 25 to 245 both ways: no corner is free
    assert.deepEqual(await convert(19), []); // in the middle there is room for it at the right
    assert.deepEqual(await convert(4), ["warnPlateMoved"]); // together they fit
  });

test("where the tower stands, and when the person should check it", () => {
  const bed = ["0.5x1", "270.5x1", "270.5x271", "0.5x271"], w30 = { x: [13], y: [214.5], width: 30 };
  const own = (x: number, y: number, width = 30) => ({ x: [x], y: [y], width });
  const part: [number, number, number, number] = [100, 100, 140, 140];
  // The maker's place is never judged by a wide margin: a tower between the parts is the maker's choice.
  assert.deepEqual(placeTower(w30, own(180, 60), [part], bed), { x: [180], y: [60], check: false });
  assert.equal(placeTower(w30, own(66, 110), [part], bed).check, false);
  // Off the U1's bed, wider than the maker's and now at a part, or parts moved without it: check.
  assert.equal(placeTower(w30, own(245, 60), [part], bed).check, true);
  assert.deepEqual([235, 236].map((x) => placeTower(w30, own(x, 60), [part], bed).check), [false, true]); // its 5 mm brim counts
  assert.equal(placeTower({ ...w30, width: 60 }, own(40, 110), [part], bed).check, true);
  assert.equal(placeTower(w30, own(110, 110), [part], bed, () => true).check, true);
  // One place for two plates: said, unless the second is empty.
  assert.equal(placeTower(w30, own(180, 60), [part, part], bed).check, true);
  assert.equal(placeTower(w30, own(180, 60), [part, [Infinity, Infinity, -Infinity, -Infinity]], bed).check, false);
  // No place of its own: the U1's corner, or a free one; parts nobody can place, or a full bed: check.
  assert.deepEqual(placeTower(w30, null, [part], bed), { x: [13], y: [214.5], check: false });
  const moved = placeTower(w30, null, [[10, 200, 60, 260]], bed);
  assert.equal(moved.check, false);
  assert.notDeepEqual([moved.x[0], moved.y[0]], [13, 214.5]);
  assert.equal(placeTower(w30, null, [null], bed).check, true);
  assert.equal(placeTower(w30, null, [[5, 5, 265, 265]], bed).check, true);
});
