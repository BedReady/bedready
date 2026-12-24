// A layer-height profile that doesn't end at its object's top: every slicer leaves it out, so the converter says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { cleanThreeMF } from "./convert";

const mesh = (top: number, low = 0) => `<mesh><vertices><vertex x="0" y="0" z="${low}"/><vertex x="9" y="0" z="${low}"/><vertex x="0" y="9" z="${top}"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh>`;
const line = (place: number, top: number, first = 0.2) => `object_id=${place}|0.000000;${first};${top / 2};0.2;${top};0.1\n`;
type Given = { objects: string; items: string; profile: string; settings?: string; unit?: string };
const notes = async (g: Given, opts: object = { mode: "preserve" }) => {
  const file = new File([zipSync({
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="${g.unit ?? "millimeter"}"><metadata name="Application">BambuStudio-02.05.00.66</metadata><resources>${g.objects}</resources><build>${g.items}</build></model>`),
    "Metadata/project_settings.config": strToU8(JSON.stringify({ printer_model: "Bambu Lab P1S", nozzle_diameter: ["0.4"], layer_height: "0.2", initial_layer_print_height: "0.2", filament_colour: ["#FF0000"], filament_type: ["PLA"] })),
    "Metadata/layer_heights_profile.txt": strToU8(g.profile),
    ...(g.settings ? { "Metadata/model_settings.config": strToU8(g.settings) } : {}),
  }) as BlobPart], "h.3mf");
  return ((await cleanThreeMF(file, "u1", opts)).retargetNotes ?? []).filter((n) => /Layers/.test(n));
};
const one = (top: number, transform = "", low = 0) => ({ objects: `<object id="1" type="model">${mesh(top, low)}</object>`, items: `<item objectid="1"${transform && ` transform="${transform}"`}/>` });
const at = (scale: number, z = 0) => `${scale} 0 0 0 ${scale} 0 0 0 ${scale} 100 100 ${z}`;

test("a profile that ends at the top is kept, within the slicers' 0.001 mm", async () => {
  assert.deepEqual(await notes({ ...one(9), profile: line(1, 9) }), []);
  assert.deepEqual(await notes({ ...one(9), profile: line(1, 9.0009) }), []);
  assert.deepEqual(await notes({ ...one(9), profile: line(1, 9.002) }), ["warnLayersGo"]);
});
test("a model scaled after its heights were set: said in both modes", async () => {
  for (const mode of ["preserve", "stamp"]) assert.deepEqual(await notes({ ...one(9, at(0.5)), profile: line(1, 9) }, { mode }), ["warnLayersGo"], mode);
  assert.deepEqual(await notes({ ...one(9, at(0.5)), profile: line(1, 4.5) }), []);
});
test("one above the bed is put on it, one that reaches below stays there", async () => {
  assert.deepEqual(await notes({ ...one(9, at(1, 3)), profile: line(1, 9) }), []);
  assert.deepEqual(await notes({ ...one(9, "", -2), profile: line(1, 9) }), []);
  assert.deepEqual(await notes({ ...one(9, "", -2), profile: line(1, 11) }), ["warnLayersGo"]);
});
test("the profile's number is the object's place in the build, not its id", async () => {
  const two = { objects: `<object id="2" type="model">${mesh(9)}</object><object id="5" type="model">${mesh(20)}</object>`, items: `<item objectid="5"/><item objectid="2"/>` };
  assert.deepEqual(await notes({ ...two, profile: line(1, 20) + line(2, 9) }), []);
  assert.deepEqual(await notes({ ...two, profile: line(1, 9) + line(2, 9) }), ["warnLayersGo"]);
});
test("a modifier's height doesn't count", async () => {
  const objects = `<object id="1" type="model">${mesh(9)}</object><object id="2" type="model">${mesh(30)}</object><object id="3" type="model"><components><component objectid="1"/><component objectid="2"/></components></object>`;
  const settings = (kind: string) => `<config><object id="3"><part id="1" subtype="normal_part"></part><part id="2" subtype="${kind}"></part></object></config>`;
  const g = { objects, items: `<item objectid="3"/>`, profile: line(1, 9) };
  assert.deepEqual(await notes({ ...g, settings: settings("modifier_part") }), []);
  assert.deepEqual(await notes({ ...g, settings: settings("normal_part") }), ["warnLayersGo"]);
});
test("a file in inches isn't judged, and heights left out for the prime tower are no news", async () => {
  assert.deepEqual(await notes({ ...one(9), profile: line(1, 5), unit: "inch" }), []);
  assert.deepEqual(await notes({ ...one(9), profile: line(1, 5) }, { mode: "stamp", vlhGuard: "keep-prime-tower" }), []);
});
test("the note about OrcaSlicer only speaks of heights Snapmaker Orca keeps", async () => {
  // 0.36 is more than the U1's nozzle prints as a first layer, so the U1's own stays.
  assert.deepEqual(await notes({ ...one(9), profile: line(1, 9, 0.36) }, { mode: "stamp" }), ["warnLayersMayGo"]);
  assert.deepEqual(await notes({ ...one(9), profile: line(1, 5, 0.36) }, { mode: "stamp" }), ["warnLayersGo"]);
});
