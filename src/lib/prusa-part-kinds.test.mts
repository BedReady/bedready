// PrusaSlicer parts that are not printed: negative volumes, modifiers, support blockers and enforcers.
// Up to 0.6.22 each became painted solid plastic (Dec 2026 review, A5). The files here are synthetic.
// Run: `npm test`. Sliced for real by scripts/slicer-golden.mjs, u1-prusa-part-kinds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, countPlacedObjects, type CleanTarget, type CleanOpts } from "./convert.ts";
import { applyPrusaVolumePaint, encodeSolidPaint, extractMeshFromBuffer, generateOrcaModelSettings } from "./paint.ts";

const COLOURS = ["#FF0000", "#00FF00", "#0000FF", "#FFFFFF", "#000000"];
type Vol = [kind: string | null, own?: Record<string, string | number>];
/** One tetrahedron per volume, 10 mm apart. */
function prusa(vols: Vol[], extruder: number | null = 1, faces = "", items = 1, colours = COLOURS.slice(0, 3)) {
  const v = vols.map((_, i) => [[0, 0, 0], [5, 0, 0], [0, 5, 0], [0, 0, 5]].map(([x, y, z]) => `<vertex x="${x + i * 10}" y="${y}" z="${z}"/>`).join("")).join("");
  const t = vols.map((_, i) => [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]].map((f) => `<triangle v1="${f[0] + 4 * i}" v2="${f[1] + 4 * i}" v3="${f[2] + 4 * i}"${faces}/>`).join("")).join("");
  const meta = (k: string, x: string | number) => `<metadata type="volume" key="${k}" value="${x}"/>`;
  const files = {
    "3D/3dmodel.model": `<?xml version="1.0"?><model unit="millimeter" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><metadata name="Application">PrusaSlicer-2.9.4</metadata><resources><object id="1" type="model"><mesh><vertices>${v}</vertices><triangles>${t}</triangles></mesh></object></resources><build>${Array.from({ length: items }, (_, i) => `<item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${50 + 60 * i} 100 0"/>`).join("")}</build></model>`,
    "Metadata/Slic3r_PE.config": `; printer_model = MK4S\n; filament_colour = ${colours.join(";")}\n; extruder_colour = ${colours.join(";")}\n; filament_type = ${colours.map(() => "PLA").join(";")}\n; nozzle_diameter = ${colours.map(() => "0.4").join(",")}\n; start_gcode = M862.3 P "MK4S"\n`,
    "Metadata/Slic3r_PE_model.config": `<config><object id="1" instances_count="${items}">${extruder == null ? "" : `<metadata type="object" key="extruder" value="${extruder}"/>`}${vols.map(([kind, own], i) => `<volume firstid="${4 * i}" lastid="${4 * i + 3}">${kind ? meta("volume_type", kind) : ""}${Object.entries(own ?? {}).map(([k, x]) => meta(k, x)).join("")}</volume>`).join("")}</object></config>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, x]) => [k, strToU8(x)])));
}
async function run(bytes: Uint8Array, target: string, opts?: CleanOpts) {
  const r = await cleanThreeMF(new File([bytes as BlobPart], "p.3mf"), target as CleanTarget, opts);
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  return { r, model: strFromU8(e["3D/3dmodel.model"]), ms: e["Metadata/model_settings.config"] ? strFromU8(e["Metadata/model_settings.config"]) : "" };
}
const parts = (ms: string) => [...ms.matchAll(/<part id="(\d+)" subtype="(\w+)">([\s\S]*?)<\/part>/g)].map((m) => ({ id: m[1], kind: m[2], extruder: /key="extruder" value="(\d+)"/.exec(m[3])?.[1] ?? null, xml: m[3] }));
const mesh = (model: string, id: string) => new RegExp(`<object id="${id}"[^>]*>([\\s\\S]*?)</object>`).exec(model)![1];
const paints = (xml: string) => [...xml.matchAll(/<triangle [^>]*>/g)].map((t) => /paint_color="([^"]*)"/.exec(t[0])?.[1] ?? null);
const four = (n: number) => Array(4).fill(encodeSolidPaint(n));
const ALL: Vol[] = [["ModelPart", { extruder: 3 }], ["NegativeVolume"], ["ParameterModifier", { fill_density: "80%", perimeters: 5, fill_pattern: "stars" }], ["SupportBlocker"], ["SupportEnforcer"]];

test("U1: every part keeps its kind, its own mesh, and only the printed one has colour", async () => {
  const { r, model, ms } = await run(prusa(ALL), "u1");
  const p = parts(ms);
  assert.deepEqual(p.map((x) => x.kind), ["normal_part", "negative_part", "modifier_part", "support_blocker", "support_enforcer"]);
  assert.deepEqual([...mesh(model, "1").matchAll(/<component objectid="(\d+)"/g)].map((m) => m[1]), p.map((x) => x.id));
  for (const [i, x] of p.entries()) {
    const m = mesh(model, x.id);
    assert.equal((m.match(/<vertex /g) ?? []).length, 4, "only its own corners");
    assert.match(m, new RegExp(`<vertex x="${i * 10}" y="0" z="0"/>`));
    assert.deepEqual(paints(m), i === 0 ? four(3) : [null, null, null, null], x.kind);
  }
  assert.ok(model.indexOf(`<object id="${p[4].id}"`) < model.indexOf('<object id="1"'), "a part comes before the object using it");
  assert.match(p[2].xml, /sparse_infill_density" value="80%"/);
  assert.match(p[2].xml, /wall_loops" value="5"/);
  assert.match(p[2].xml, /sparse_infill_pattern" value="tri-hexagon"/);
  assert.equal(p[2].extruder, null, "a modifier that names no filament keeps what it covers");
  assert.equal(r.untranslated, undefined);
});

test("U1: a modifier with a filament of its own is not painted over", async () => {
  const { model, ms } = await run(prusa([["ModelPart", { extruder: 0 }], ["ParameterModifier", { extruder: 2 }]], 3), "u1");
  const p = parts(ms);
  assert.deepEqual(paints(mesh(model, p[0].id)), [null, null, null, null]);
  assert.match(ms, /<object id="1">\s*<metadata key="name"[^>]*>\s*<metadata key="extruder" value="3"/);
  assert.deepEqual(p.map((x) => x.extruder), [null, "2"]);
  // …but a face the person painted stays painted.
  const own = await run(prusa([["ModelPart"], ["ParameterModifier", { extruder: 2 }]], 1, ` slic3rpe:mmu_segmentation="${encodeSolidPaint(3)}"`), "u1");
  assert.deepEqual(paints(mesh(own.model, parts(own.ms)[0].id)), four(3));
});

test("U1: when colours merge, a modifier's filament moves with them", async () => {
  const src = prusa([["ModelPart", { extruder: 5 }], ["ParameterModifier", { extruder: 4, infill_extruder: 5 }]], 1, "", 1, COLOURS);
  const { ms } = await run(src, "u1", { slots: ["#000000", "#FFFFFF", "#FF0000", "#00FF00"], assign: [2, 3, 3, 1, 0] });
  const p = parts(ms);
  assert.deepEqual(p.map((x) => x.extruder), ["1", "2"]);
  assert.match(p[1].xml, /sparse_infill_filament" value="1"/);
});

test("a file type without a place for them leaves them out and says so", async () => {
  for (const target of ["generic", "bambu-a1", "current"]) {
    const { r, model } = await run(prusa(ALL), target);
    assert.equal((model.match(/<triangle /g) ?? []).length, 4, target);
    assert.equal((model.match(/<vertex /g) ?? []).length, 4, target);
    assert.deepEqual(r.untranslated, ["part_kinds"], target);
    assert.equal((await run(prusa([["ModelPart"]]), target)).r.untranslated, undefined, target);
  }
});

test("the preview shows the printed part only; an old project's modifier=1 counts as a modifier", () => {
  assert.equal(extractMeshFromBuffer(prusa(ALL)).triangleCount, 4);
  assert.equal(extractMeshFromBuffer(prusa([["ModelPart"], [null, { modifier: 1 }]])).triangleCount, 4);
});

test("a part's extruder 0 means the object's; the object's 0 or none means 1", () => {
  const got = (v: Vol[], obj: number | null) => paints(strFromU8(applyPrusaVolumePaint(unzipSync(prusa(v, obj)))["3D/3dmodel.model"]));
  assert.deepEqual(got([["ModelPart", { extruder: 0 }]], 3), four(3));
  assert.deepEqual(got([["ModelPart"]], 0), four(1));
  // Read from the object itself, not from the first part that names one.
  assert.deepEqual(got([["ModelPart", { extruder: 2 }], ["ModelPart"]], null), [...four(2), ...four(1)]);
});

test("copies of one object are its instances 0, 1, …, described once", async () => {
  const { ms } = await run(prusa(ALL, 1, "", 2), "u1");
  assert.equal((ms.match(/<object id="1">/g) ?? []).length, 1);
  assert.deepEqual([...ms.matchAll(/key="instance_id" value="(\d+)"/g)].map((m) => m[1]), ["0", "1"]);
  assert.equal(generateOrcaModelSettings("<model/>"), "");
});

const tet = (x: number) => `<mesh><vertices><vertex x="${x}" y="0" z="0"/><vertex x="${x + 5}" y="0" z="0"/><vertex x="${x}" y="5" z="0"/><vertex x="${x}" y="0" z="5"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles></mesh>`;
/** A Bambu project: an object with a hole, and two plain ones whose meshes sit in files of their own. */
function bambu() {
  const model = (body: string, build = "") => `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"><resources>${body}</resources><build>${build}</build></model>`;
  const wrap = (id: number, file: number, parts: number[]) => `<object id="${id}" type="model"><components>${parts.map((p) => `<component p:path="/3D/Objects/o${file}.model" objectid="${p}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>`).join("")}</components></object>`;
  const part = (id: number, kind: string) => `<part id="${id}" subtype="${kind}"><metadata key="name" value="p${id}"/></part>`;
  const files: Record<string, string> = {
    "3D/3dmodel.model": model(wrap(10, 1, [1, 2]) + wrap(20, 2, [3]) + wrap(30, 3, [4]), [10, 20, 30].map((id, i) => `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${60 + 50 * i} 100 0" printable="1"/>`).join("")),
    "3D/Objects/o1.model": model(`<object id="1" type="model">${tet(0)}</object><object id="2" type="model">${tet(1)}</object>`),
    "3D/Objects/o2.model": model(`<object id="3" type="model">${tet(0)}</object>`),
    "3D/Objects/o3.model": model(`<object id="4" type="model">${tet(0)}</object>`),
    "3D/_rels/3dmodel.model.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[1, 2, 3].map((i) => `<Relationship Target="/3D/Objects/o${i}.model" Id="r${i}" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>`).join("")}</Relationships>`,
    "Metadata/model_settings.config": `<config><object id="10"><metadata key="name" value="holed"/><metadata key="extruder" value="1"/>${part(1, "normal_part")}${part(2, "negative_part")}</object><object id="20"><metadata key="extruder" value="2"/>${part(3, "normal_part")}</object><object id="30"><metadata key="extruder" value="1"/>${part(4, "normal_part")}</object><plate><metadata key="plater_id" value="1"/>${[10, 20, 30].map((id) => `<model_instance><metadata key="object_id" value="${id}"/><metadata key="instance_id" value="0"/></model_instance>`).join("")}</plate></config>`,
    "Metadata/project_settings.config": JSON.stringify({ printer_model: "Bambu Lab A1", nozzle_diameter: ["0.4"], filament_colour: ["#FF0000", "#00FF00"], filament_type: ["PLA", "PLA"], filament_settings_id: ["a", "b"] }),
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, x]) => [k, strToU8(x)])));
}

test("#215 review: a file saved for a Prusa lists only its holed object; the others survive the next conversion", async () => {
  const src = bambu();
  assert.equal(countPlacedObjects(unzipSync(src)), 3);
  const { r: saved } = await run(src, "prusa-xl-5t");
  const prusaFile = new Uint8Array(await saved.blob.arrayBuffer());
  const e = unzipSync(prusaFile);
  const list = strFromU8(e["Metadata/Slic3r_PE_model.config"]);
  assert.equal((list.match(/<object /g) ?? []).length, 1, "the shape of the reviewed file: one listed object of three");
  assert.match(list, /NegativeVolume/);
  assert.equal(countPlacedObjects(e), 3);
  const plain = Object.keys(e).filter((k) => /Objects\/.*\.model$/.test(k) && /<triangle /.test(strFromU8(e[k])));
  assert.equal(plain.length, 2);
  for (const target of ["u1", "generic", "current", "bambu-a1"]) {
    const { r } = await run(prusaFile, target);
    const out = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
    assert.equal(countPlacedObjects(out), 3, target);
    for (const k of plain) assert.equal((strFromU8(out[k]).match(/<triangle /g) ?? []).length, 4, `${target}: ${k} is whole`);
  }
});

test("a conversion that would lose an object stops instead", async () => {
  // The part list calls everything in the second mesh a hole AND a printed range that holds nothing.
  const files = unzipSync(prusa([["ModelPart"], ["NegativeVolume"]]));
  files["Metadata/Slic3r_PE_model.config"] = strToU8(`<config><object id="1"><volume firstid="0" lastid="7"><metadata type="volume" key="volume_type" value="NegativeVolume"/></volume><volume firstid="90" lastid="99"><metadata type="volume" key="volume_type" value="ModelPart"/></volume></object></config>`);
  await assert.rejects(run(zipSync(files), "generic"), (e: { code?: string }) => e.code === "lost_parts");
  // Counted by what a build item leads to: a wrapper around an empty mesh is nothing.
  const m = (body: string) => ({ "3D/3dmodel.model": strToU8(`<model><resources>${body}</resources><build><item objectid="2"/></build></model>`) });
  assert.equal(countPlacedObjects(m(`<object id="1">${tet(0)}</object><object id="2"><components><component objectid="1"/></components></object>`)), 1);
  assert.equal(countPlacedObjects(m(`<object id="1"><mesh><vertices></vertices><triangles></triangles></mesh></object><object id="2"><components><component objectid="1"/></components></object>`)), 0);
});

test("settings the U1 file does not carry are mentioned, and only those", async () => {
  const said = async (vols: Vol[]) => (await run(prusa(vols), "u1")).r.untranslated;
  assert.equal(await said([["ModelPart"], ["ParameterModifier", { fill_density: "80%", perimeters: 5, infill_extruder: 0, name: "m", source_file: "a.stl" }]]), undefined);
  assert.deepEqual(await said([["ModelPart"], ["ParameterModifier", { fuzzy_skin: "external" }]]), ["prusa_part_settings"]);
  assert.deepEqual(await said([["ModelPart", { ironing: 1 }], ["NegativeVolume"]]), ["prusa_part_settings"]);
  assert.deepEqual(await said([["ModelPart", { perimeters: 5 }]]), ["prusa_part_settings"], "no parts kept apart, so none of a part's settings");
  assert.equal(await said([["ModelPart"], ["SupportBlocker", { fuzzy_skin: "external" }]]), undefined, "a blocker has no use for one");
});
