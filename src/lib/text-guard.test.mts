import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { analyzeThreeMF, cleanThreeMF, ThreeMFError } from "./convert.ts";
import { extractMeshFromBuffer } from "./paint.ts";
import { measureText, readableText, MAX_BLANK_COST, MAX_IDS, MAX_TAG, MAX_UNCLOSED } from "./text-guard.ts";

const T = '<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles>';
const root = (more = "") => `<?xml version="1.0"?><model><resources><object id="1"><mesh>${T}</mesh></object>${more}</resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>`;
const OK = '<config><object id="1"><metadata key="extruder" value="1"/></object>';
const file = (settings: string, model = root(), more: Record<string, string> = {}) =>
  new File([zipSync(Object.fromEntries(Object.entries({
    "Metadata/project_settings.config": JSON.stringify({ printer_model: "Bambu Lab X1 Carbon", filament_colour: ["#000000", "#FFFFFF"], filament_type: ["PLA", "PLA"] }),
    "Metadata/model_settings.config": settings, "3D/3dmodel.model": model, ...more,
  }).map(([k, v]) => [k, strToU8(v)]))) as BlobPart], "t.3mf");
const N = 40_000;

const broken: Record<string, File> = {
  "objects in the settings": file(`${OK}${'<object id="2">'.repeat(N)}</config>`),
  "parts inside one object, with whole ones after it": file(`${OK}<object id="2">${'<part id="2">'.repeat(N)}</object><object id="3"><part id="1"></part></object></config>`),
  plates: file(`${OK}${"<plate>".repeat(N)}</config>`),
  "empty objects": file(`${OK}${'<object id="2"/>'.repeat(N)}</config>`),
  "objects in the model": file(`${OK}</config>`, root('<object id="2">'.repeat(N))),
  "PrusaSlicer volumes": file(`${OK}</config>`, root(), { "Metadata/Slic3r_PE_model.config": `<config><object id="1">${"<volume>".repeat(N)}</object></config>` }),
  "tags that never end": file(`${OK}${'<object id="2" '.repeat(N)}</config>`),
  "blanks before a tag": file(`${OK}${" ".repeat(20 * N)}</config>`),
  "ends the readers don't take": file(`${OK}${'<object id="2"></object >'.repeat(N)}</config>`),
  "the same with plates": file(`${OK}${"<plate></plate >".repeat(N)}</config>`),
  "the same with volumes": file(`${OK}</config>`, root(), { "Metadata/Slic3r_PE_model.config": `<config><object id="1">${"<volume></volume >".repeat(N)}</object></config>` }),
  "a stray byte in front": file(`x${OK}${'<object id="2">'.repeat(N)}</config>`),
  "many runs of blanks": file(`${OK}${`${" ".repeat(19_990)}<x/>`.repeat(100)}</config>`),
  "blanks outside ASCII": file(`${OK}${"\u00a0\u3000\u2003\ufeff".repeat(N)}</config>`),
  "many runs of blank lines in an .ini": file(`${OK}</config>`, root(), { "Metadata/Slic3r_PE.config": `${"\n".repeat(19_990)}x = 1`.repeat(100) }),
  "a layer with one attribute over and over": file(`${OK}</config>`, root(), { "Metadata/custom_gcode_per_layer.xml": `<custom_gcodes_per_layer><plate><layer ${'type="1" '.repeat(N)}/></plate></custom_gcodes_per_layer>` }),
  "an object with its id over and over": file(`${OK}<object ${'id="2" '.repeat(N / 8)}></config>`),
  "many entries of the same name, each within the limit": file(`${OK}</config>`, root(), Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Metadata/d${i}/model_settings.config`, `${OK}${`${" ".repeat(19_990)}<x/>`}</config>`]))),
  "blank lines in an .ini": file(`${OK}</config>`, root(), { "Metadata/Slic3r_PE.config": `; a${"\n".repeat(20 * N)}x = 1` }),
};
for (const [name, f] of Object.entries(broken))
  test(`a damaged file is refused: ${name}`, async () => {
    const t = performance.now();
    const refused = (e: unknown) => e instanceof ThreeMFError && e.code === "not_3mf";
    await assert.rejects(analyzeThreeMF(f), refused);
    for (const target of ["u1", "bambu-p1s"] as const) await assert.rejects(cleanThreeMF(f, target), refused);
    assert.ok(extractMeshFromBuffer(new Uint8Array(await f.arrayBuffer())).skipped);
    assert.ok(performance.now() - t < 3000, `${performance.now() - t} ms`);
  });

test("as many whole objects are read", async () => {
  const f = file(`<config>${Array.from({ length: 5000 }, (_, i) => `<object id="${i + 1}"><metadata key="extruder" value="1"/><part id="1" subtype="normal_part"></part></object>`).join("\n")}</config>`);
  assert.ok((await analyzeThreeMF(f)).colors.length);
  assert.ok((await cleanThreeMF(f, "bambu-p1s")).blob.size);
});

test("what slicers write in a row", () => {
  const count = (s: string, lists?: boolean) => measureText(strToU8(s), lists).unclosed;
  assert.equal(count(`\uFEFF<?xml version="1.0"?>\n${root()}`), 1);
  assert.equal(count(`<config><object id="1">${'<volume firstid="0" lastid="1"><mesh edges_fixed="0"/></volume>'.repeat(200)}</object></config>`), 1); // PrusaSlicer
  const list = `<config><plate>${'<object identify_id="1" name="a"/>'.repeat(200)}</plate></config>`;
  assert.equal(count(list, true), 1);
  assert.ok(readableText("Metadata/slice_info.config", strToU8(list)));
  assert.ok(!readableText("Metadata/model_settings.config", strToU8(list)));
  assert.equal(count(`<config>${"<objects><partial><metadata/>".repeat(200)}</config>`), 0); // other names
});

test("the limits themselves", () => {
  const plates = (n: number) => strToU8(`<config>${"<plate>".repeat(n)}</config>`), blanks = (n: number) => strToU8(`{"a":${" ".repeat(n)}1}`), tag = (n: number, name = "x") => strToU8(`<config><${name} a="${"b".repeat(n - name.length - 7)}"/></config>`);
  const ids = (n: number) => strToU8(`<config><object ${'id="1" '.repeat(n)}></object></config>`), long = Math.sqrt(MAX_BLANK_COST);
  assert.ok(readableText("a.config", plates(MAX_UNCLOSED)) && !readableText("a.config", plates(MAX_UNCLOSED + 1)));
  assert.ok(readableText("a.config", blanks(long)) && !readableText("a.config", blanks(long + 1)));
  assert.ok(readableText("a.config", tag(MAX_TAG)) && !readableText("a.config", tag(MAX_TAG + 1)) && readableText("a.model", tag(2 * MAX_TAG, "triangle")));
  assert.ok(readableText("a.config", ids(MAX_IDS)) && !readableText("a.config", ids(MAX_IDS + 1)));
  assert.ok(readableText("a.config", new Uint8Array(0)) && readableText("a.config", strToU8("   ")));
});

// Whole as XML, so they pass the guard: here the readers themselves must take each place once.
const layers = (body: string) => ({ "Metadata/custom_gcode_per_layer.xml": `<custom_gcodes_per_layer><plate><plate_info id="1"/>${body}<mode value="MultiAsSingle"/></plate></custom_gcodes_per_layer>` });
const odd: Record<string, File> = {
  "a text that repeats an attribute": file(`${OK}</config>`, root(), layers(`<layer top_z="1" type="2" extruder="2" color="#FFFFFF"/>${'type="2" '.repeat(N)}`)),
  "quotes that open in one tag and close in the next": file(`${OK}</config>`, root(), layers('<layer x=">" '.repeat(N))),
  "builds without items": file(`${OK}</config>`, root().replace("<build>", `${"<build></build>".repeat(N)}<build>`)),
  "objects without a filament": file(`<config>${'<object id="2"></object>'.repeat(N)}</config>`, root(), layers('<layer top_z="1" type="2" extruder="2" color="#FFFFFF"/>')),
};
for (const [name, f] of Object.entries(odd))
  test(`an odd file doesn't hold up the readers: ${name}`, async () => {
    const t = performance.now(), done = () => {};
    await analyzeThreeMF(f).then(done, done);
    for (const target of ["u1", "bambu-p1s", "creality-k2"] as const) await cleanThreeMF(f, target).then(done, done);
    extractMeshFromBuffer(new Uint8Array(await f.arrayBuffer()));
    assert.ok(performance.now() - t < 5000, `${Math.round(performance.now() - t)} ms`);
  });

test("settings of any slicer may hold \"<\"", () => {
  const ini = strToU8("; start_gcode = {if layer_z < 5}\n".repeat(40));
  for (const n of ["Slic3r_PE", "SuperSlicer", "PrusaSlicer", "print_profile", "print_setting_1", "process_settings_2"]) assert.ok(readableText(`Metadata/${n}.config`, ini), n);
  assert.ok(!readableText("Metadata/model_settings.config", ini));
});

test("a layer change is read whole, also when a value before its type holds \">\"", async () => {
  const stop = (extra: string) => file(`${OK}</config>`, root(), layers(`<layer top_z="1" ${extra}type="1" gcode="M400 U1"/>`));
  for (const extra of ["", 'extra="a>b" ']) {
    const z = unzipSync(new Uint8Array(await (await cleanThreeMF(stop(extra), "u1")).blob.arrayBuffer()));
    assert.match(strFromU8(z["Metadata/custom_gcode_per_layer.xml"]), /gcode="M600"/, extra);
  }
});

test("a whole project with 20,000 objects converts in a moment", async () => {
  const ids = Array.from({ length: 20_000 }, (_, i) => i + 1), mesh = `<mesh>${T}</mesh>`;
  const f = file(`<config>${ids.map((i) => `<object id="${i}"><metadata key="extruder" value="1"/></object>`).join("")}</config>`,
    `<?xml version="1.0"?><model><resources>${ids.map((i) => `<object id="${i}">${mesh}</object>`).join("")}</resources><build>${ids.map((i) => `<item objectid="${i}" transform="1 0 0 0 1 0 0 0 1 ${i % 200} ${i / 200} 0"/>`).join("")}</build></model>`);
  const t = performance.now();
  await cleanThreeMF(f, "u1");
  assert.ok(performance.now() - t < 5000, `${Math.round(performance.now() - t)} ms`); // 30 s and more when each was searched for from the start
});
