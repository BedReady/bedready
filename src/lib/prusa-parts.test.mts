// Bambu/Orca → Prusa: every part keeps its filament, whichever way the file is built. Run: `npm test`.
//
// Snapmaker Orca and older files keep the meshes in the main model file, Bambu Studio in files of their own. Until
// December 2026 only the second kind was read: the first came out in filament 1 on every Prusa printer, without a word.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, sayTooLarge, ThreeMFError, type CleanTarget } from "./convert.ts";
import { MACHINES } from "./targets.ts";
import { toPrusaProject } from "./prusa-project.ts";

const FACES = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]];
/** A small body, recognized again by its size; `paint` goes on its first face. */
const mesh = (size: number, paint = "") => `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="${size}" y="0" z="0"/><vertex x="0" y="${size}" z="0"/><vertex x="0" y="0" z="${size}"/></vertices><triangles>${FACES.map(([a, b, c], i) => `<triangle v1="${a}" v2="${b}" v3="${c}"${paint && !i ? ` paint_color="${paint}"` : ""}/>`).join("")}</triangles></mesh>`;
type Part = { id: number; to?: number; size?: number; filament?: number; kind?: string; paint?: string };
type Obj = { id: number; filament?: number; parts: Part[]; entries?: boolean; listed?: boolean };
type Layout = "main file" | "own files" | "path to the main file";
const filamentXml = (n?: number) => (n === undefined ? "" : `<metadata key="extruder" value="${n}"/>`);

/** Objects of parts. A part with `size` brings its mesh; one with `to` points at another object of the main file. */
function project(objects: Obj[], { layout = "main file" as Layout, extra = "", items = objects.map((o) => o.id), ranges = "" } = {}): Record<string, string> {
  const files: Record<string, string> = {}, main: string[] = [];
  const head = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">`;
  for (const o of objects) {
    const own = o.parts.filter((p) => p.size).map((p) => `<object id="${p.id}" type="model">${mesh(p.size!, p.paint)}</object>`);
    const path = layout === "own files" ? `3D/Objects/object_${o.id}.model` : "3D/3dmodel.model";
    if (layout === "own files") files[path] = `${head}<resources>${own.join("")}</resources><build/></model>`;
    else main.push(...own);
    main.push(`<object id="${o.id}" type="model"><components>${o.parts.map((p) => `<component${layout === "main file" ? "" : ` p:path="/${path}"`} objectid="${p.to ?? p.id}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>`).join("")}</components></object>`);
  }
  files["3D/3dmodel.model"] = `${head}<metadata name="Application">BambuStudio-02.03.00.70</metadata><resources>${extra}${main.join("")}</resources><build>${items.map((id, k) => `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${40 + 30 * k} 90 0"/>`).join("")}</build></model>`;
  files["Metadata/model_settings.config"] = `<config>${objects.filter((o) => o.listed !== false).map((o) => `<object id="${o.id}"><metadata key="name" value="o"/>${filamentXml(o.filament)}${o.entries === false ? "" : o.parts.map((p) => `<part id="${p.to ?? p.id}" subtype="${p.kind ?? "normal_part"}"><metadata key="name" value="p${p.id}"/>${filamentXml(p.filament)}</part>`).join("")}</object>`).join("")}</config>`;
  files["Metadata/project_settings.config"] = JSON.stringify({ printer_model: "Bambu Lab X1 Carbon", nozzle_diameter: ["0.4"], filament_colour: ["#FF0000", "#00FF00", "#0000FF", "#FFFF00"], filament_type: ["PLA", "PLA", "PLA", "PLA"], printable_area: ["0x0", "256x0", "256x256", "0x256"] });
  if (ranges) files["Metadata/layer_config_ranges.xml"] = `<?xml version="1.0"?><objects>${ranges}</objects>`;
  return files;
}
const CODES = ["", "4", "8", "0C", "1C"];
type Got = { size: number; filaments: number[] };
/** What each placed object prints: its bodies by size, with the filament of every face (0 = left unpainted). */
async function convert(files: Record<string, string>, target: CleanTarget = "prusa-xl-5t", opts = {}): Promise<{ placed: Got[][]; config: string; result: Awaited<ReturnType<typeof cleanThreeMF>> }> {
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
  const result = await cleanThreeMF(new File([zip as BlobPart], "t.3mf"), target, opts);
  const out = unzipSync(new Uint8Array(await result.blob.arrayBuffer())), objects = new Map<string, string>();
  for (const [path, data] of Object.entries(out)) if (path.endsWith(".model")) for (const [, id, body] of strFromU8(data).matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) objects.set(`${path}#${id}`, body);
  const root = "3D/3dmodel.model";
  const read = (key: string): Got[] => {
    const body = objects.get(key) ?? "";
    if (!body.includes("<mesh")) return [...body.matchAll(/<component\b([^>]*)\/>/g)].flatMap(([, a]) => read(`${/p:path="\/?([^"]+)"/.exec(a)?.[1] ?? root}#${/objectid="(\d+)"/.exec(a)![1]}`));
    const v = [...body.matchAll(/<vertex x="([\d.]+)"/g)].map((m) => +m[1]), got: Got[] = [];
    for (const [tag, v1] of body.matchAll(/<triangle v1="(\d+)"[^>]*>/g)) {
      const k = Math.floor(+v1 / 4);
      got[k] ??= { size: Math.max(...v.slice(4 * k, 4 * k + 4)), filaments: [] };
      got[k].filaments.push(CODES.indexOf(/mmu_segmentation="(\w+)"/.exec(tag)?.[1] ?? ""));
    }
    return got;
  };
  return { placed: [...strFromU8(out[root]).matchAll(/<item\b[^>]*objectid="(\d+)"/g)].map((m) => read(`${root}#${m[1]}`)), config: out["Metadata/Slic3r_PE_model.config"] ? strFromU8(out["Metadata/Slic3r_PE_model.config"]) : "", result };
}
/** "size:filament" for each body; a body in several filaments lists them. */
const say = (placed: Got[][]) => placed.map((o) => o.map((b) => `${b.size}:${[...new Set(b.filaments)].join("+")}`).join(" "));
const LAYOUTS: Layout[] = ["main file", "own files", "path to the main file"];
const PRUSAS = Object.values(MACHINES).filter((m) => m.flavour === "prusa" && m.toolheads >= 4).map((m) => m.id as CleanTarget);
const one = (order: number[], own: "object" | "part" | "no entries"): Obj[] => order.map((f, k) => ({ id: 10 + k, filament: own === "part" ? 1 : f, entries: own !== "no entries", parts: [{ id: k + 1, size: 5 + k, filament: own === "part" ? f : undefined }] }));

for (const target of PRUSAS) test(`${target}: 2, 3 and 4 filaments, on the object or on its part, in each kind of file`, async () => {
  for (const order of [[1, 2], [2, 1], [3, 1, 2], [4, 3, 2, 1]]) for (const layout of LAYOUTS) for (const own of ["object", "part", "no entries"] as const)
    assert.deepEqual(say((await convert(project(one(order, own), { layout }), target)).placed), order.map((f, k) => `${5 + k}:${f}`), `${order} ${layout} ${own}`);
});

test("two parts: each its own filament, else the object's; 0 means the object's", async () => {
  for (const layout of LAYOUTS) {
    const { placed } = await convert(project([
      { id: 10, filament: 3, parts: [{ id: 1, size: 5, filament: 2 }, { id: 2, size: 6 }] },
      { id: 11, filament: 4, parts: [{ id: 3, size: 7, filament: 0 }, { id: 4, size: 8, filament: 1 }] },
    ], { layout }));
    assert.deepEqual(say(placed), ["5:2 6:3", "7:4 8:1"], layout);
  }
});

test("painted faces keep their paint, the others get the part's filament", async () => {
  for (const layout of LAYOUTS) {
    const { placed } = await convert(project([{ id: 10, filament: 3, parts: [{ id: 1, size: 5, paint: "8" }] }], { layout }));
    assert.deepEqual(placed[0][0].filaments, [2, 3, 3, 3], layout);
  }
});

test("components inside components", async () => {
  // 10 → 20 → mesh 1, 11 → 21 → mesh 2: named by the placed object, or by the part on the way.
  const extra = `<object id="1" type="model">${mesh(5)}</object><object id="2" type="model">${mesh(6)}</object><object id="20" type="model"><components><component objectid="1"/></components></object><object id="21" type="model"><components><component objectid="2"/></components></object>`;
  const { placed } = await convert(project([{ id: 10, filament: 3, entries: false, parts: [{ id: 20, to: 20 }] }, { id: 11, filament: 1, parts: [{ id: 21, to: 21, filament: 4 }] }], { extra }));
  assert.deepEqual(say(placed), ["5:3", "6:4"]);
});

test("one mesh in objects of different filaments: each prints in its own", async () => {
  const extra = `<object id="1" type="model">${mesh(5, "8")}</object><object id="2" type="model">${mesh(6)}</object><object id="20" type="model"><components><component objectid="2"/></components></object>`;
  const at = (id: number, filament: number, to: number): Obj => ({ id, filament, parts: [{ id: to, to }] });
  const direct = await convert(project([at(10, 3, 1), at(11, 4, 1), at(12, 3, 1)], { extra }));
  assert.deepEqual(direct.placed.map((o) => o[0].filaments), [[2, 3, 3, 3], [2, 4, 4, 4], [2, 3, 3, 3]], "the paint stays, the rest follows the object");
  assert.deepEqual(say((await convert(project([at(10, 3, 20), at(11, 4, 20), at(12, 1, 20)], { extra }))).placed), ["6:3", "6:4", "6:1"], "through a component");
  // Two parts, so the converter bakes each object into one mesh.
  const two = (id: number, a: number, b: number): Obj => ({ id, parts: [{ id: 1, to: 1, filament: a }, { id: 2, to: 2, filament: b }] });
  assert.deepEqual(say((await convert(project([two(10, 1, 2), two(11, 3, 4)], { extra }))).placed), ["5:2+1 6:2", "5:2+3 6:4"]);
  // Many objects in two filaments: one copy, not one each. And every object is defined before it is used.
  const many = project(Array.from({ length: 9 }, (_, k) => at(30 + k, 3 + (k % 2), 20)), { extra }), { result, placed } = await convert(many);
  assert.deepEqual(say(placed), Array.from({ length: 9 }, (_, k) => `6:${3 + (k % 2)}`));
  const model = strFromU8(unzipSync(new Uint8Array(await result.blob.arrayBuffer()))["3D/3dmodel.model"]), seen = new Set<string>();
  assert.equal([...model.matchAll(/<mesh>/g)].length, 3);
  for (const [, id, body] of model.matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) {
    for (const [, to] of body.matchAll(/<component\b[^>]*objectid="(\d+)"/g)) assert.ok(seen.has(to), `${id} uses ${to} before it is defined`);
    seen.add(id);
  }
  // The mesh is also placed by itself.
  const itself = project([at(10, 3, 2)], { extra, items: [10, 2] });
  itself["Metadata/model_settings.config"] = itself["Metadata/model_settings.config"].replace("</config>", `<object id="2">${filamentXml(4)}</object></config>`);
  assert.deepEqual(say((await convert(itself)).placed), ["6:3", "6:4"]);
});

test("copies change nothing but the filament: places, names and triangles stay", async () => {
  for (const layout of ["main file", "own files"] as const) for (const parts of [1, 2]) {
    // Four objects of the same two meshes, in four filaments; the mesh file belongs to the first.
    const files = project([1, 2, 3, 4].map((f) => ({ id: 9 + f, filament: f, parts: Array.from({ length: parts }, (_, k) => ({ id: k + 1, size: f === 1 ? 5 + k : undefined, to: k + 1 })) })), { layout });
    if (layout === "own files") {
      for (const f of [2, 3, 4]) delete files[`3D/Objects/object_${9 + f}.model`];
      files["3D/3dmodel.model"] = files["3D/3dmodel.model"].replace(/object_1[1-3]\.model/g, "object_10.model");
    }
    const same = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, k.endsWith("model_settings.config") ? v.replace(/(key="extruder" value=")\d/g, "$11") : v]));
    const [a, b] = [await convert(files), await convert(same)];
    assert.deepEqual(say(a.placed), [1, 2, 3, 4].map((f) => Array.from({ length: parts }, (_, k) => `${5 + k}:${f}`).join(" ")), `${layout} ${parts}`);
    assert.deepEqual(a.placed.map((o) => o.map((p) => p.filaments.length)), b.placed.map((o) => o.map((p) => p.filaments.length)));
    const rest = async (r: typeof a) => {
      const z = unzipSync(new Uint8Array(await r.result.blob.arrayBuffer()));
      return [[...strFromU8(z["3D/3dmodel.model"]).matchAll(/<item\b[^>]*transform="([^"]+)"/g)].map((m) => m[1]), [...r.config.matchAll(/key="name" value="([^"]+)"/g)].map((m) => m[1])];
    };
    assert.deepEqual(await rest(a), await rest(b));
  }
});

test("copies that would make the file too big are refused by name, not run out of memory", async () => {
  // 40 MB of text in one mesh, used in 16 filaments.
  const extra = `<object id="1" type="model">${mesh(5)}<!--${"x".repeat(40e6)}--></object>`;
  const files = project(Array.from({ length: 16 }, (_, k) => ({ id: 10 + k, filament: k + 1, parts: [{ id: 1, to: 1 }] })), { extra });
  await assert.rejects(convert(files), (e: { code?: string }) => e.code === "expands_too_large");
});

test("the same object placed twice stays one object", async () => {
  assert.deepEqual(say((await convert(project(one([3], "object"), { items: [10, 10] }))).placed), ["5:3", "5:3"]);
});

test("modifiers and supports with a filament of their own: kept as what they are, never printed", async () => {
  for (const layout of LAYOUTS) {
    const { placed, config } = await convert(project([{ id: 10, filament: 3, parts: [{ id: 1, size: 5 }, { id: 2, size: 6, kind: "modifier_part", filament: 2 }, { id: 3, size: 7, kind: "support_enforcer", filament: 4 }, { id: 4, size: 8, kind: "negative_part" }] }], { layout }));
    assert.deepEqual(say(placed), ["5:3 6:0 7:0 8:0"], layout);
    assert.deepEqual([...config.matchAll(/key="volume_type" value="(\w+)"/g)].map((m) => m[1]), ["ModelPart", "ParameterModifier", "SupportEnforcer", "NegativeVolume"], layout);
    assert.match(config, /ParameterModifier"\/>\s*<metadata type="volume" key="extruder" value="2"\/>/, layout);
  }
});

test("filaments moved on the page, and more filaments than heads", async () => {
  const files = project(one([3, 1, 2], "object"));
  assert.deepEqual(say((await convert(files, "prusa-xl-5t", { slots: ["#00FF00", "#0000FF", "#FF0000"], assign: [2, 0, 1, 1] })).placed), ["5:2", "6:3", "7:1"]);
  for (const layout of LAYOUTS) assert.deepEqual(say((await convert(project(one([1, 2, 3, 4], "object"), { layout }), "prusa-xl-2t")).placed), say((await convert(project(one([1, 2, 3, 4], "object"), { layout: "own files" }), "prusa-xl-2t")).placed), layout);
});

/** A height range over the n-th placed object; `filament` undefined writes no filament at all. */
const range = (n: number, filament?: string) => `<object id="${n}"><range min_z="0.4" max_z="2">${filament === undefined ? "" : `<option opt_key="extruder">${filament}</option>`}<option opt_key="layer_height">0.12</option></range></object>`;

test("a height range that names no filament leaves every part its own", async () => {
  // Bambu Studio writes 0 for "as the part".
  for (const layout of LAYOUTS) for (const f of [undefined, "", "0"]) {
    const { placed } = await convert(project([{ id: 10, filament: 1, parts: [{ id: 1, size: 5, filament: 2 }, { id: 2, size: 6, filament: 4, paint: "0C" }] }, { id: 11, filament: 3, parts: [{ id: 3, size: 7 }] }], { layout, ranges: range(1, f) + range(2, f) }));
    assert.deepEqual(placed.map((o) => o.map((b) => b.filaments)), [[[2, 2, 2, 2], [3, 4, 4, 4]], [[3, 3, 3, 3]]], `${layout} ${f}`);
  }
});

test("a height range that names a filament: only that object's faces stay unpainted, and painted ones keep their paint", async () => {
  for (const layout of LAYOUTS) for (const f of ["1", "2"]) {
    const files = project([{ id: 10, filament: 1, parts: [{ id: 1, size: 5, paint: "0C" }] }, { id: 11, filament: 3, parts: [{ id: 2, size: 6 }] }, { id: 12, filament: 4, parts: [{ id: 3, size: 7 }] }], { layout, ranges: range(1, f) + range(3, "0") });
    const { placed, result } = await convert(files);
    assert.deepEqual(placed.map((o) => o[0].filaments), [[3, 0, 0, 0], [3, 3, 3, 3], [4, 4, 4, 4]], `${layout} ${f}`);
    const out = strFromU8(unzipSync(new Uint8Array(await result.blob.arrayBuffer()))["Metadata/Prusa_Slicer_layer_config_ranges.xml"]);
    assert.deepEqual([...out.matchAll(/opt_key="extruder">(\d+)/g)].map((m) => m[1]), [f, "0"]);
  }
});

test("one mesh in an object with such a range and in one without", async () => {
  const extra = `<object id="1" type="model">${mesh(5)}</object>`;
  const { placed } = await convert(project([{ id: 10, filament: 1, parts: [{ id: 1, to: 1 }] }, { id: 11, filament: 3, parts: [{ id: 1, to: 1 }] }], { extra, ranges: range(1, "2") }));
  assert.deepEqual(say(placed), ["5:0", "5:3"]);
});

/** An object of `uses` parts, all the same mesh of about `mb` MB of text (few faces, one long attribute, so the test is quick). */
const large = (mb: number, uses: number) => {
  const long = `<triangle v1="0" v2="1" v3="2" note="${"y".repeat(mb * 1048576)}"/>`;
  const parts = Array.from({ length: uses }, (_, k) => k + 1), ids = parts.map((k) => (uses === 2 ? k : 1));
  const small = mesh(5), big = small.replace("</triangles>", `${long}</triangles>`);
  return {
    "3D/3dmodel.model": strToU8(`<model><resources><object id="1" type="model">${big}</object><object id="2" type="model">${small}</object><object id="9" type="model"><components>${ids.map((i) => `<component objectid="${i}"/>`).join("")}</components></object></resources><build><item objectid="9"/></build></model>`),
    "Metadata/model_settings.config": strToU8(`<config><object id="9">${filamentXml(2)}<part id="1" subtype="normal_part">${filamentXml(3)}</part><part id="2" subtype="normal_part"></part></object></config>`),
  };
};

test("a large object of several parts: its old meshes leave as the joined one comes in", () => {
  // 300 MB of mesh: both at once would be 600, more than a string can hold.
  const { out } = toPrusaProject(large(300, 2), MACHINES["prusa-xl-5t"], { map: null, colours: [] });
  const model = strFromU8(out["3D/3dmodel.model"]);
  assert.equal(model.split("<mesh>").length - 1, 1);
  assert.equal(model.split('slic3rpe:mmu_segmentation="0C"').length - 1, 5);
  assert.equal(model.split('slic3rpe:mmu_segmentation="8"').length - 1, 4);
});

test("an object that is too large once it is joined and painted is refused by name", () => {
  assert.throws(() => toPrusaProject(large(200, 3), MACHINES["prusa-xl-5t"], { map: null, colours: [] }), (e: { code?: string; sizeMB?: number; capMB?: number }) => e.code === "expands_too_large" && e.sizeMB! >= 600 && e.capMB === 512);
});

test("a text that turns out too long for a string is refused by name, whatever was estimated", () => {
  const refused = (e: { code?: string; sizeMB?: number; capMB?: number }) => e.code === "expands_too_large" && e.sizeMB! > e.capMB! && e.capMB === 512;
  // The browser's own error, with no estimate and with one that falls short.
  assert.throws(() => sayTooLarge(() => "y".repeat(2 ** 29)), refused);
  assert.throws(() => sayTooLarge(() => "y".repeat(2 ** 29), () => 500 * 1048576), refused);
  for (const text of ["allocation size overflow", "Out of memory"]) assert.throws(() => sayTooLarge(() => { throw new Error(text); }), refused);
  assert.throws(() => sayTooLarge(() => { throw new RangeError("another"); }, () => 600 * 1048576), refused);
  // Every other error stays what it was.
  for (const e of [new RangeError("Maximum call stack size exceeded"), new TypeError("x is undefined"), new ThreeMFError("lost_parts", 0, 0)]) assert.throws(() => sayTooLarge(() => { throw e; }), (got) => got === e);
  assert.equal(sayTooLarge(() => 7), 7);
});
