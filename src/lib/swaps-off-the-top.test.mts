// Filament swaps on an object whose layer-height profile doesn't end at its top: the slicers print it with even layers, so its
// pauses are planned for even layers. Planned as uneven, they came a layer early (Snapmaker Orca 2.4.3, OrcaSlicer 2.5.4, 2026-12-24).
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { analyzeThreeMF, cleanThreeMF } from "./convert";
import { encodeSolidPaint } from "./paint";

const C = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF"];
const F = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
/** A tower of bands, 14 mm high; the last color starts at `at`. */
const tower = (id: number, at: number, painted: boolean) => {
  const seq = painted ? [1, 2, 3, 4, 1, 5] : [1], zs = painted ? [0, 2, 4, 6, 8, at, 14] : [0, 14];
  const v = zs.flatMap((z) => [[0, 0], [20, 0], [20, 20], [0, 20]].map(([x, y]) => `<vertex x="${x}" y="${y}" z="${z}"/>`));
  const t = seq.flatMap((s, i) => F.filter((_q, n) => !((n < 2 && i) || (n > 1 && n < 4 && i < seq.length - 1)))
    .map((q) => `<triangle v1="${i * 4 + q[0]}" v2="${i * 4 + q[1]}" v3="${i * 4 + q[2]}"${painted ? ` paint_color="${encodeSolidPaint(s)}"` : ""}/>`));
  return `<object id="${id}" type="model"><mesh><vertices>${v.join("")}</vertices><triangles>${t.join("")}</triangles></mesh></object>`;
};
const OFF = "0;0.2;0.2;0.2;6;0.08;14;0.08;18;0.28;28;0.28"; // of a model twice as high
const FIT = "0;0.2;0.2;0.2;6;0.2;8;0.12;14;0.12";
type Given = { profiles: string[]; at?: number; byHeight?: number; head?: string; lift?: number };
/** `lift`: each object is built from two parts, and stands this far (mm) above the bed. */
const project = ({ profiles, at = 10, byHeight, head = "", lift }: Given) => {
  const n = profiles.map((_p, i) => i + 1);
  const object = (i: number) => lift === undefined ? tower(i, at, !byHeight)
    : `${tower(i + 10, at, true)}${tower(i + 20, at, true)}<object id="${i}" type="model"><components><component objectid="${i + 10}"/><component objectid="${i + 20}" transform="1 0 0 0 1 0 0 0 1 30 0 0"/></components></object>`;
  const parts = (i: number) => lift === undefined ? "" : [10, 20].map((p) => `<part id="${i + p}" subtype="normal_part"><metadata key="extruder" value="1"/></part>`).join("");
  return new File([zipSync({
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.05.00.66</metadata><resources>${n.map(object).join("")}</resources><build>${n.map((i) => `<item objectid="${i}" transform="1 0 0 0 1 0 0 0 1 ${100 + (i - 1) * 307.2} 100 ${lift ?? 0}"/>`).join("")}</build></model>`),
    "Metadata/project_settings.config": strToU8(JSON.stringify({ printer_model: "Bambu Lab P1S", printable_area: ["0x0", "256x0", "256x256", "0x256"], nozzle_diameter: ["0.4"], layer_height: "0.2", initial_layer_print_height: "0.2", filament_colour: C, filament_type: C.map(() => "PLA") })),
    "Metadata/model_settings.config": strToU8(`<config>${n.map((i) => `<object id="${i}"><metadata key="extruder" value="1"/>${parts(i)}</object>`).join("")}${n.map((i) => `<plate><metadata key="plater_id" value="${i}"/><model_instance><metadata key="object_id" value="${i}"/><metadata key="instance_id" value="0"/></model_instance></plate>`).join("")}</config>`),
    "Metadata/layer_heights_profile.txt": strToU8(head + profiles.map((p, i) => `object_id=${i + 1}|${p}\n`).join("")),
    ...(byHeight ? { "Metadata/custom_gcode_per_layer.xml": strToU8(`<custom_gcodes_per_layer><plate><plate_info id="1"/>${[[2, 2], [4, 3], [6, 4], [8, 1], [byHeight, 5]].map(([z, e]) => `<layer top_z="${z}" type="2" extruder="${e}" color="${C[e - 1]}" extra="" gcode="tool_change"/>`).join("")}</plate></custom_gcodes_per_layer>`) } : {}),
  }) as BlobPart], "t.3mf");
};
const swap = async (g: Given, opts: object = { bandSwap: true }) => {
  const r = await cleanThreeMF(project(g), "u1", { mode: "preserve", ...opts } as never);
  const out = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const xml = strFromU8(out["Metadata/custom_gcode_per_layer.xml"]);
  return { pauses: [...xml.matchAll(/top_z="([^"]*)" type="1"/g)].map((m) => Number(m[1])), rough: !!r.ownStops?.rough, first: Number(JSON.parse(strFromU8(out["Metadata/project_settings.config"])).initial_layer_print_height) };
};

test("heights that don't fit: the pause is on the first layer in the new color, and nothing is said about a layer early", async () => {
  for (const [at, z] of [[10, 10.2], [10.03, 10.2], [10.06, 10.2], [10.15, 10.4]]) assert.deepEqual(await swap({ profiles: [OFF], at }), { pauses: [z], rough: false, first: 0.2 }, `${at}`);
});
test("heights that fit are still planned as uneven, with the note", async () => {
  assert.deepEqual(await swap({ profiles: [FIT] }), { pauses: [10.06], rough: true, first: 0.2 });
});
test("two plates, one with heights that fit: as uneven, whichever it is", async () => {
  for (const profiles of [[OFF, FIT], [FIT, OFF]]) assert.deepEqual(await swap({ profiles }), { pauses: [10.06, 10.06], rough: true, first: 0.2 });
  assert.deepEqual(await swap({ profiles: [OFF, OFF] }), { pauses: [10.2, 10.2], rough: false, first: 0.2 });
});
test("an end within a hair of the slicers' 0.001 mm stays uneven: which way they go can't be told", async () => {
  for (const [end, z] of [["14.0009", 10.06], ["14.0015", 10.06], ["13.9985", 10.06], ["14.0025", 10.2]] as const) assert.deepEqual((await swap({ profiles: [FIT.replace("14;", `${end};`)] })).pauses, [z], end);
});
test("an object built from parts isn't put on the bed: heights that end at its top above the bed fit", async () => {
  // Snapmaker Orca 2.4.3 prints these; the first layer in the new color ends at 10.1698. Left out, the pause came at 10.2 or 10.25.
  const profile = "0;0.2;0.2;0.2;6;0.08;14.05;0.08";
  for (const mode of ["preserve", "stamp"]) {
    const { pauses: [z, ...more], rough } = await swap({ profiles: [profile], lift: 0.05 }, { bandSwap: true, mode });
    assert.ok(z > 10 && z < 10.17 && rough && !more.length, `${mode}: ${z}`);
  }
  // At neither height: even layers, from 10.05 above the bed.
  assert.deepEqual(await swap({ profiles: [OFF], lift: 0.05 }), { pauses: [10.2], rough: false, first: 0.2 });
});
test("color by height: the pause goes to the layer its change starts on", async () => {
  // Made with 0.08 mm layers, printed with the U1's own: 0.25 mm, then 0.2.
  const g = { profiles: [OFF], byHeight: 10.12 };
  assert.deepEqual(await swap(g, { swapPauses: true, mode: "stamp" }), { pauses: [10.25], rough: false, first: 0.25 });
  // Heights that fit: the list was made with them, so its pauses stay where they are.
  assert.deepEqual((await swap({ ...g, profiles: [FIT] }, { swapPauses: true, mode: "stamp" })).pauses, [10.12]);
});
test("a first layer only counts from heights that fit", async () => {
  const first = async (profiles: string[]) => (await swap({ profiles }, { bandSwap: true, mode: "stamp" })).first;
  assert.deepEqual([await first([OFF]), await first([FIT]), await first([OFF.replace("0.2;0.2;0.2", "0.3;0.3;0.3"), FIT])], [0.25, 0.2, 0.2]);
});
test("the page plans with the same heights as the conversion, also when they are listed by the object's id", async () => {
  for (const head of ["", "layer_heights_profile_format_version=2\n"]) {
    assert.equal((await analyzeThreeMF(project({ profiles: [OFF], head }))).ownStops?.uneven, undefined, head);
    assert.deepEqual((await analyzeThreeMF(project({ profiles: [FIT], head }))).ownStops?.uneven?.asIs, [0.12, 0.2], head);
  }
});
