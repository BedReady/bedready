// Raw G-code inserted at a height never reaches another printer model, and the person hears at which
// heights it was; pauses, colour changes and filament changes stay. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { analyzeThreeMF, cleanThreeMF, type CleanTarget } from "./convert.ts";
import { heightList, withoutHeightCode } from "./height-code.ts";
import { MACHINES } from "./targets.ts";

const MESH = `<vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/><vertex x="0" y="0" z="9"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles>`;
const RAW = "; pattern\nG1 X45.461 Y64.507 F42000\nM900 K0 ; a &gt; b"; // over several lines, as Bambu Studio writes it
const layer = (z: number, type: string, extra: string, gcode: string, slot = 1) => `<layer top_z="${z}" type="${type}" extruder="${slot}" color="#00FF00" extra="${extra}" gcode="${gcode}"/>\n`;
const BY_HEIGHT = `<custom_gcodes_per_layer>\n<plate>\n<plate_info id="1"/>\n${layer(0.45, "4", RAW, RAW)}${layer(0.25, "4", RAW, RAW)}${layer(1, "1", "Insert magnets", "M400 U1")}${layer(2, "2", "", "tool_change", 2)}${layer(3, "4", "", "")}<mode value="MultiExtruder"/>\n</plate>\n</custom_gcodes_per_layer>`;

const project = (model: string) => new File([zipSync(Object.fromEntries(Object.entries({
  "3D/3dmodel.model": `<?xml version="1.0"?><model><resources><object id="1"><mesh>${MESH}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>`,
  "Metadata/model_settings.config": `<config><object id="1"><metadata key="extruder" value="1"/></object><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="0"/></model_instance></plate></config>`,
  "Metadata/project_settings.config": JSON.stringify({ printer_model: model, printable_area: ["0x0", "256x0", "256x256", "0x256"], nozzle_diameter: ["0.4"], filament_colour: ["#FF0000", "#00FF00"], filament_type: ["PLA", "PLA"], filament_settings_id: ["Generic PLA", "Generic PLA"], nozzle_temperature: ["220", "220"] }),
  "Metadata/custom_gcode_per_layer.xml": BY_HEIGHT,
}).map(([k, v]) => [k, strToU8(v)]))) as BlobPart], "t.3mf");
const texts = async (b: Blob) => Object.entries(unzipSync(new Uint8Array(await b.arrayBuffer()))).filter(([k]) => /\.(xml|config)$/.test(k)).map(([, v]) => strFromU8(v)).join("\n");

for (const target of Object.keys(MACHINES)) {
  test(`→ ${target}: raw G-code goes and its heights are told, the pause and the filament change stay`, async () => {
    const r = await cleanThreeMF(project(MACHINES[target].printerModel === "Bambu Lab P1S" ? "Bambu Lab A1" : "Bambu Lab P1S"), target as CleanTarget, { notOnOffer: true });
    const all = await texts(r.blob);
    assert.doesNotMatch(all, /G1 X45|M900|M400 U1/);
    assert.deepEqual(r.heightCode, [0.25, 0.45]); // the empty one at 3 mm did nothing: no word about it
    assert.match(all, /="1" type="1"[^>]*extra="Insert magnets"/);
    assert.match(all, /="2" type="[012]"/); // one nozzle: a colour change, or a pause to swap the spool
  });
}

test("the same printer model keeps every line of it", async () => {
  for (const target of ["u1", "bambu-p1s"]) {
    const r = await cleanThreeMF(project(MACHINES[target].printerModel!), target as CleanTarget, { notOnOffer: true });
    assert.ok((await texts(r.blob)).includes("G1 X45.461 Y64.507 F42000"));
    assert.equal(r.heightCode, undefined);
  }
});

test("\"current printer\": nobody knows which one that is, so raw G-code always goes, from a U1 file too", async () => {
  for (const model of ["Bambu Lab P1S", "Snapmaker U1"]) {
    const r = await cleanThreeMF(project(model), "current");
    const all = await texts(r.blob);
    assert.doesNotMatch(all, /G1 X45|M900|M400 U1/);
    assert.deepEqual(r.heightCode, [0.25, 0.45]);
    assert.match(all, /="1" type="1"[^>]*extra="Insert magnets"/);
    assert.deepEqual(r.retargetNotes, ["warnStopsMayGo"]); // Bambu Studio and OrcaSlicer leave the pause out
  }
});

test("\"current printer\": no word about stops when there are none, and the maker's embedded presets stay behind", async () => {
  const e = unzipSync(new Uint8Array(await project("Bambu Lab P1S").arrayBuffer()));
  e["Metadata/custom_gcode_per_layer.xml"] = strToU8(`<custom_gcodes_per_layer><plate><plate_info id="1"/>${layer(0.25, "4", RAW, RAW)}</plate></custom_gcodes_per_layer>`);
  const presets = ["process_settings_1", "filament_settings_1", "machine_settings_1", "print_setting_1"].map((n) => `Metadata/${n}.config`);
  for (const p of presets) e[p] = strToU8(JSON.stringify({ name: "mine", machine_start_gcode: "G28 ; OLD" }));
  const file = new File([zipSync(e) as BlobPart], "t.3mf");
  const r = await cleanThreeMF(file, "current");
  assert.equal(r.retargetNotes, undefined);
  assert.deepEqual(r.heightCode, [0.25]);
  const names = Object.keys(unzipSync(new Uint8Array(await r.blob.arrayBuffer())));
  for (const p of presets) assert.ok(!names.includes(p), p);
  assert.equal((await analyzeThreeMF(file)).stops, undefined);
  assert.equal((await analyzeThreeMF(project("Bambu Lab P1S"))).stops, true);
});

test("a type is a number to the slicers, however it is spelled", () => {
  for (const type of ["04", "+4", " 4"]) assert.deepEqual(withoutHeightCode(layer(0.45, type, "G1 X300", "")), { xml: "", heights: [0.45] });
});

test("PrusaSlicer's own file, and files from before types were written", () => {
  const r = withoutHeightCode(`<code print_z="0.6" type="4" extruder="1" color="" extra="M900 K1" gcode="M900 K1"/>\n<code print_z="1" type="1" extruder="1" color="" extra="Hi" gcode="M601"/>\n<layer top_z="2" extruder="1" color="" gcode="M601"/>\n<layer top_z="3" extruder="1" color="" gcode="G4 S5"/>`);
  assert.deepEqual(r.heights, [0.6, 3]);
  assert.equal(r.xml, `<code print_z="1" type="1" extruder="1" color="" extra="Hi" gcode=""/>\n<layer top_z="2" extruder="1" color="" gcode="M601"/>\n`);
});

test("a long list of heights is cut short", () => {
  assert.equal(heightList([0.25, 0.45]), "0.25, 0.45");
  assert.equal(heightList([1, 2, 3, 4, 5, 6, 7]), "1, 2, 3, 4, 5, 6, …");
});

test("told before converting: the same heights go, for the same printers, as in the converted file", async () => {
  for (const model of ["Bambu Lab P1S", "Snapmaker U1", "Bambu Lab A1"]) {
    const early = (await analyzeThreeMF(project(model))).heightCode;
    assert.deepEqual(early, { heights: [0.25, 0.45], model });
    for (const target of Object.keys(MACHINES)) {
      const r = await cleanThreeMF(project(model), target as CleanTarget, { notOnOffer: true });
      assert.deepEqual(r.heightCode, early!.model !== MACHINES[target].printerModel ? early!.heights : undefined, `${model} → ${target}`);
    }
  }
});
