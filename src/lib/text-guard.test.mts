import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { analyzeThreeMF, cleanThreeMF, ThreeMFError } from "./convert.ts";
import { extractMeshFromBuffer } from "./paint.ts";
import { measureText, readableText, MAX_BLANKS, MAX_UNCLOSED } from "./text-guard.ts";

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
  const plates = (n: number) => strToU8(`<config>${"<plate>".repeat(n)}</config>`), blanks = (n: number) => strToU8(`{"a":${" ".repeat(n)}1}`);
  assert.ok(readableText("a.config", plates(MAX_UNCLOSED)) && !readableText("a.config", plates(MAX_UNCLOSED + 1)));
  assert.ok(readableText("a.config", blanks(MAX_BLANKS)) && !readableText("a.config", blanks(MAX_BLANKS + 1)));
  assert.ok(readableText("a.config", new Uint8Array(0)) && readableText("a.config", strToU8("   ")));
});
