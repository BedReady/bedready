// A plate or an object taken out of a project keeps ITS colour changes, height ranges, layer heights and
// brim ears, and nobody else's. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, subsetThreeMF } from "./convert.ts";
import { extractPlate } from "./plates.ts";

// Three plates. Ids 20/40/60/80 are not positions, and the build is not in id order: 40, 20, 80, 60.
// Plate 1: 40 and 20. Plate 2: 80. Plate 3: 60.
const ORDER = [40, 20, 80, 60];
const PLATES = [[40, 20], [80], [60]];
const change = (z: number, slot: number) => `<layer top_z="${z}" type="2" extruder="${slot}" color="#0000FF" extra="" gcode="tool_change"/>`;
const HEIGHTS = {
  "Metadata/custom_gcode_per_layer.xml": `<?xml version="1.0"?>\n<custom_gcodes_per_layer>\n<plate>\n<plate_info id="1"/>\n${change(1, 2)}\n<mode value="MultiAsSingle"/>\n</plate>\n<plate>\n<plate_info id="2"/>\n${change(2, 2)}\n</plate>\n<plate>\n<plate_info id="3"/>\n${change(3, 3)}\n</plate>\n</custom_gcodes_per_layer>\n`,
  "Metadata/layer_config_ranges.xml": `<?xml version="1.0"?>\n<objects>\n${[1, 2, 3, 4].map((n) => ` <object id="${n}">\n  <range min_z="0" max_z="${n}"><option opt_key="extruder">1</option></range>\n </object>\n`).join("")}</objects>\n`,
  "Metadata/layer_heights_profile.txt": [1, 2, 3, 4].map((n) => `object_id=${n}|0.0;0.2;${n}.0;0.2;9.0;0.1\n`).join(""),
  "Metadata/brim_ear_points.txt": `brim_points_format_version=1\n${[1, 2, 3, 4].map((n) => `object_id=${n}|${n}.0 0.0 0.0 5.0\n`).join("")}`,
};
function project(files: Record<string, string> = HEIGHTS): Uint8Array {
  const mesh = `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/><vertex x="0" y="0" z="9"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles></mesh>`;
  const part = (id: number) => `3D/Objects/object_${id}.model`;
  return zipSync(Object.fromEntries(Object.entries({
    "[Content_Types].xml": `<Types/>`,
    "_rels/.rels": `<Relationships/>`,
    "3D/3dmodel.model": `<model unit="millimeter"><metadata name="Application">BambuStudio-02.00.00.00</metadata><resources>${[20, 40, 60, 80].map((id) => `<object id="${id}" type="model"><components><component p:path="/${part(id)}" objectid="1"/></components></object>`).join("")}</resources><build>${ORDER.map((id) => `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 100 100 0"/>`).join("")}</build></model>`,
    "3D/_rels/3dmodel.model.rels": `<Relationships>${ORDER.map((id) => `<Relationship Target="/${part(id)}" Id="r${id}" Type="t"/>`).join("")}</Relationships>`,
    ...Object.fromEntries(ORDER.map((id) => [part(id), `<model unit="millimeter"><resources><object id="1" type="model">${mesh}</object></resources><build/></model>`])),
    "Metadata/model_settings.config": `<config>${[20, 40, 60, 80].map((id) => `<object id="${id}"><metadata key="extruder" value="1"/></object>`).join("")}${PLATES.map((ids, i) => `<plate><metadata key="plater_id" value="${i + 1}"/>${ids.map((id) => `<model_instance><metadata key="object_id" value="${id}"/><metadata key="instance_id" value="0"/></model_instance>`).join("")}</plate>`).join("")}</config>`,
    "Metadata/project_settings.config": JSON.stringify({ printer_model: "Bambu Lab P1S", printable_area: ["0x0", "256x0", "256x256", "0x256"], layer_height: "0.2", filament_colour: ["#FF0000", "#00FF00", "#0000FF"], filament_type: ["PLA", "PLA", "PLA"] }),
    ...files,
  }).map(([k, v]) => [k, strToU8(v)])));
}
const read = (zip: Uint8Array) => {
  const e = unzipSync(zip);
  const t = (p: string) => (e[`Metadata/${p}`] ? strFromU8(e[`Metadata/${p}`]) : null);
  const all = (s: string | null, re: RegExp) => (s === null ? null : [...s.matchAll(re)].map((m) => m.slice(1).join(":")));
  return {
    changes: all(t("custom_gcode_per_layer.xml"), /<plate_info id="(\d+)"\/>\s*<layer top_z="(\d+)"/g),
    ranges: all(t("layer_config_ranges.xml"), /<object id="(\d+)">\s*<range min_z="0" max_z="(\d+)"/g),
    layers: all(t("layer_heights_profile.txt"), /^object_id=(\d+)\|0\.0;0\.2;(\d+)/gm),
    ears: all(t("brim_ear_points.txt"), /^object_id=(\d+)\|(\d+)/gm),
  };
};
const only = (n: string[] | null, plate: string) => ({ changes: [plate], ranges: n, layers: n, ears: n });

for (const [how, take] of [
  ["split by plate", (z: Uint8Array, plate: number) => subsetThreeMF(z, new Set(PLATES[plate - 1]))],
  ["one plate of a big file", (z: Uint8Array, plate: number) => extractPlate(z, plate)],
] as const) {
  test(`${how}: every plate keeps its own height data, renumbered`, () => {
    assert.deepEqual(read(take(project(), 1)), only(["1:1", "2:2"], "1:1"));
    assert.deepEqual(read(take(project(), 2)), only(["1:3"], "1:2"));
    assert.deepEqual(read(take(project(), 3)), only(["1:4"], "1:3"));
  });

  test(`${how}: layer heights that name the object's own id come out by position, which every slicer version reads`, () => {
    const text = `layer_heights_profile_format_version=2\n${ORDER.map((id, i) => `object_id=${id}|0.0;0.2;${i + 1}.0;0.2;9.0;0.1\n`).join("")}`;
    const old = project({ "Metadata/layer_heights_profile.txt": HEIGHTS["Metadata/layer_heights_profile.txt"] });
    const file = (b: Uint8Array) => strFromU8(unzipSync(b)["Metadata/layer_heights_profile.txt"]);
    for (const plate of [1, 2, 3]) assert.equal(file(take(project({ "Metadata/layer_heights_profile.txt": text }), plate)), file(take(old, plate)));
    assert.equal(file(take(project({ "Metadata/layer_heights_profile.txt": text }), 2)), "object_id=1|0.0;0.2;3.0;0.2;9.0;0.1\n");
  });

  test(`${how}: a plate with none of its own gets no height file, and a header alone is not kept`, () => {
    const first = { ...HEIGHTS };
    first["Metadata/custom_gcode_per_layer.xml"] = `<custom_gcodes_per_layer>${change(1, 2)}</custom_gcodes_per_layer>`;
    first["Metadata/layer_config_ranges.xml"] = `<objects><object id="1"><range min_z="0" max_z="1"/></object></objects>`;
    first["Metadata/layer_heights_profile.txt"] = "object_id=2|0.0;0.2;2.0;0.2;9.0;0.1\n";
    first["Metadata/brim_ear_points.txt"] = "brim_points_format_version=1\nobject_id=1|1.0 0.0 0.0 5.0\n";
    const names = Object.keys(unzipSync(take(project(first), 2)));
    for (const f of Object.keys(HEIGHTS)) assert.ok(!names.includes(f), f);
    assert.match(strFromU8(unzipSync(take(project(first), 1))["Metadata/custom_gcode_per_layer.xml"]), /top_z="1"/); // no plate number: plate 1's
  });
}

test("\"current printer\": layer heights that name the object's own id come out by position too", async () => {
  const by = async (text: string) => {
    const r = await cleanThreeMF(new File([project({ "Metadata/layer_heights_profile.txt": text }) as BlobPart], "p.3mf"), "current");
    return strFromU8(unzipSync(new Uint8Array(await r.blob.arrayBuffer()))["Metadata/layer_heights_profile.txt"]);
  };
  const ids = `layer_heights_profile_format_version=2\n${ORDER.map((id, i) => `object_id=${id}|0.0;0.2;${i + 1}.0;0.2;9.0;0.1\n`).join("")}`;
  assert.equal(await by(ids), ORDER.map((_, i) => `object_id=${i + 1}|0.0;0.2;${i + 1}.0;0.2;9.0;0.1\n`).join(""));
});

test("one object on its own keeps its plate's colour changes and its own ranges", () => {
  assert.deepEqual(read(subsetThreeMF(project(), new Set([20]))), only(["1:2"], "1:1"));
});

test("a project that names no plates keeps its colour changes", () => {
  const e = unzipSync(project());
  e["Metadata/model_settings.config"] = strToU8("<config/>");
  assert.deepEqual(read(subsetThreeMF(zipSync(e), new Set([80]))), { ...only(["1:3"], "1:1"), changes: ["1:1", "2:2", "3:3"] });
});

test("split, then converted for the U1: the plate's own colour change is in the file", async () => {
  const r = await cleanThreeMF(new File([subsetThreeMF(project(), new Set([60])) as BlobPart], "p3.3mf"), "u1");
  assert.deepEqual(read(new Uint8Array(await r.blob.arrayBuffer())).changes, ["1:3"]);
});

// The route a server takes: extractPlate first (one plate, small enough to send), then the conversion.
test("one plate pulled out with extractPlate, then converted for the U1: its own heights, renumbered", async () => {
  const cut = extractPlate(project(), 3);
  const r = await cleanThreeMF(new File([cut as BlobPart], "p3.3mf"), "u1");
  const before = read(cut), after = read(new Uint8Array(await r.blob.arrayBuffer()));
  assert.deepEqual(after.changes, ["1:3"]);
  assert.deepEqual(after.ranges, before.ranges);
  assert.deepEqual(after.layers, before.layers);
  assert.deepEqual(after.ears, before.ears);
});

test("one plate pulled out, then converted: only that plate's raw G-code is told about", async () => {
  const raw = (z: number) => `<layer top_z="${z}" type="4" extruder="1" color="" extra="G1 X45 Y64" gcode="G1 X45 Y64"/>`;
  const files = { ...HEIGHTS, "Metadata/custom_gcode_per_layer.xml": `<custom_gcodes_per_layer>${[1, 2, 3].map((n) => `<plate><plate_info id="${n}"/>${raw(n / 2)}</plate>`).join("")}</custom_gcodes_per_layer>` };
  const r = await cleanThreeMF(new File([extractPlate(project(files), 3) as BlobPart], "p3.3mf"), "u1");
  assert.deepEqual(r.heightCode, [1.5]);
});
