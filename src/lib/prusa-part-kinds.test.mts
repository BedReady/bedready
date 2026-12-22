// PrusaSlicer parts that are not printed: negative volumes, modifiers, support blockers and enforcers.
// Up to 0.6.22 each became painted solid plastic (Dec 2026 review, A5). The files here are synthetic.
// Run: `npm test`. Sliced for real by scripts/slicer-golden.mjs, u1-prusa-part-kinds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF, type CleanTarget, type CleanOpts } from "./convert.ts";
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
