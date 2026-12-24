// A whole project converted for another printer's bed: where its plates, parts and prime tower end up, and what is said.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { cleanThreeMF, outlineStrips, type CleanTarget } from "./convert.ts";

const bed = (w: number, d = w) => ["0x0", `${w}x0`, `${w}x${d}`, `0x${d}`];
type Part = { box: [number, number, number, number]; plate?: number; attrs?: string; bare?: boolean };
/** Each part is a box of its size around its own middle, placed where `box` says. `at` = what the file writes. */
function file(area: string[], parts: Part[], { unit = "", scale = 1, cfg = {} }: { unit?: string; scale?: number; cfg?: Record<string, unknown> } = {}) {
  const objects = parts.map(({ box: [a, b, c, d], bare }, i) => {
    const [w, h, x, y] = [(c - a) / 2, (d - b) / 2, bare ? (a + c) / 2 : 0, bare ? (b + d) / 2 : 0].map((v) => v / scale);
    return `<object id="${i + 1}"><mesh><vertices>${[[-w, -h, 0], [w, -h, 0], [w, h, 0], [-w, h, 0], [0, 0, 5]].map((v) => `<vertex x="${v[0] + x}" y="${v[1] + y}" z="${v[2]}"/>`).join("")}</vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/><triangle v1="0" v2="1" v3="4"/><triangle v1="1" v2="2" v3="4"/><triangle v1="2" v2="3" v3="4"/><triangle v1="3" v2="0" v3="4"/></triangles></mesh></object>`;
  }).join("");
  const items = parts.map(({ box: [a, b, c, d], attrs = "", bare }, i) => `<item objectid="${i + 1}"${bare ? "" : ` transform="1 0 0 0 1 0 0 0 1 ${(a + c) / 2 / scale} ${(b + d) / 2 / scale} 0"`}${attrs}/>`).join("");
  const plates = [...new Set(parts.map((p) => p.plate ?? 0))].filter(Boolean).sort();
  const settings = `<config>${plates.map((n) => `<plate><metadata key="plater_id" value="${n}"/>${parts.map((p, i) => (p.plate === n ? `<model_instance><metadata key="object_id" value="${i + 1}"/><metadata key="instance_id" value="0"/></model_instance>` : "")).join("")}</plate>`).join("")}</config>`;
  return new File([zipSync({
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model${unit && ` unit="${unit}"`}><metadata name="Application">BambuStudio-02.00.00.00</metadata><resources>${objects}</resources><build>${items}</build></model>`),
    "Metadata/model_settings.config": strToU8(settings),
    "Metadata/project_settings.config": strToU8(JSON.stringify({ printer_model: "Some printer", printable_area: area, layer_height: "0.2", enable_prime_tower: "0", filament_colour: ["#FF0000", "#00FF00"], filament_type: ["PLA", "PLA"], ...cfg })),
  }) as BlobPart], "a.3mf");
}
async function convert(f: File, target: string) {
  const r = await cleanThreeMF(f, target as CleanTarget, { mode: "preserve" });
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const at = [...strFromU8(e["3D/3dmodel.model"]).matchAll(/<item\b[^>]*>/g)].map(([t]) => (/transform="([^"]+)"/.exec(t)?.[1] ?? "").split(" ").map(Number).slice(9, 11).map((v) => +v.toFixed(3)));
  const cfg = JSON.parse(strFromU8(e["Metadata/project_settings.config"])) as Record<string, string[]>;
  return { at, notes: (r.retargetNotes ?? []).filter((n) => /^warn(Plate|Tower)/.test(n)), tower: [cfg.wipe_tower_x, cfg.wipe_tower_y].map((v) => [v].flat().map(Number)), diff: r.diff };
}

test("an A1 mini project goes to the middle of the U1's bed, and nothing needs checking", async () => {
  const r = await convert(file(bed(180), [{ box: [80, 80, 100, 100] }]), "u1");
  assert.deepEqual([r.at, r.notes, r.diff?.centred, r.diff?.bedShift], [[[135.5, 136]], [], true, null]);
});

test("a plate that only fits by moving all of it: one block, and it is said", async () => {
  const r = await convert(file(bed(256), [{ box: [150, 100, 200, 190] }, { box: [210, 100, 250, 140] }]), "bambu-a1-mini");
  assert.deepEqual([r.at, r.notes], [[[65, 90], [120, 65]], ["warnPlateMoved"]]); // 150..250 to 40..140, 100..190 to 45..135
});

test("a plate that doesn't fit at all stays, and it is said", async () => {
  const r = await convert(file(bed(256), [{ box: [20, 20, 220, 60] }]), "bambu-a1-mini");
  assert.deepEqual([r.at, r.notes], [[[120, 40]], ["warnPlateOff"]]);
});

test("a part parked beside the bed doesn't count for the plate, and stays beside it", async () => {
  const parts: Part[] = [{ box: [150, 100, 250, 190], plate: 1 }, { box: [300, 10, 340, 50], plate: 1 }];
  const { at: [part, parked], notes } = await convert(file(bed(256), parts), "bambu-a1-mini");
  assert.deepEqual([part, notes], [[90, 90], ["warnPlateMoved"]]);
  assert.ok(parked[0] - 20 >= 180, `parked at ${parked}`);
  // The same one on a bigger bed, where the plate goes to the middle.
  const u1 = await convert(file(bed(256), parts), "u1");
  assert.deepEqual([u1.at[0], u1.notes], [[207.5, 153], []]);
  assert.ok(u1.at[1][0] - 20 >= 270.5, `parked at ${u1.at[1]}`);
});

test("an X1 Carbon's front left corner stays free", async () => {
  const { at: [[x, y]], notes } = await convert(file(["0.5x1", "270.5x1", "270.5x271", "0.5x271"], [{ box: [5.5, 6, 235.5, 246] }]), "bambu-x1c");
  assert.ok(x - 115 >= 17.99 && x + 115 <= 256.01 && y - 120 >= -0.01 && y + 120 <= 256.01, `middle at ${x}, ${y}`);
  assert.deepEqual(notes, ["warnPlateMoved"]);
});

test("the prime tower goes with its parts, on each plate", async () => {
  const cfg = { enable_prime_tower: "1", prime_tower_width: "35", wipe_tower_x: ["20", "150"], wipe_tower_y: ["100", "30"] };
  const r = await convert(file(bed(256), [{ box: [100, 100, 140, 140], plate: 1 }, { box: [307.2 + 50, 50, 307.2 + 90, 90], plate: 2 }], { cfg }), "u1");
  assert.deepEqual([r.at, r.tower, r.notes], [[[127.5, 128], [324 + 77.5, 78]], [[27.5, 157.5], [108, 38]], []]);
});

test("a model in inches moves by the same millimetres; one without a transform moves too", async () => {
  const inch = await convert(file(bed(180), [{ box: [80, 80, 100, 100] }], { unit: "inch", scale: 25.4 }), "u1");
  assert.deepEqual(inch.at[0].map((v) => +(v * 25.4).toFixed(1)), [135.5, 136]);
  const bare = await convert(file(bed(180), [{ box: [80, 80, 100, 100], bare: true }]), "u1");
  assert.deepEqual(bare.at, [[45.5, 46]]); // its mesh already stands at 90, 90
});

test("a part whose shape can't be read: nothing moves off its place, and it is said", async () => {
  const e = unzipSync(new Uint8Array(await file(bed(256), [{ box: [150, 100, 250, 190] }]).arrayBuffer()));
  e["3D/3dmodel.model"] = strToU8(strFromU8(e["3D/3dmodel.model"]).replace(/<object id="1">.*?<\/object>/s, `<object id="1"><components><component p:path="/3D/Objects/gone.model" objectid="1"/></components></object>`).replace("<resources>", `<resources><object id="9"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>`));
  const r = await convert(new File([zipSync(e) as BlobPart], "a.3mf"), "bambu-a1-mini");
  assert.deepEqual([r.at, r.notes], [[[200, 145]], ["warnPlateUnread"]]);
});

test("the same size of bed: the maker's place stays", async () => {
  const r = await convert(file(bed(256), [{ box: [150, 100, 250, 190] }]), "bambu-x1c");
  assert.deepEqual([r.at, r.notes], [[[200, 145]], []]);
});

test("nothing stands in that corner, though the plate as a whole reaches over it: the middle", async () => {
  const u1 = ["0.5x1", "270.5x1", "270.5x271", "0.5x271"];
  const r = await convert(file(u1, [{ box: [10, 50, 253, 90] }, { box: [100, 12, 253, 40] }, { box: [100, 100, 200, 250] }]), "bambu-x1c");
  assert.deepEqual([r.at[0], r.notes], [[124, 62], []]); // 7.5 and 8 less, as from middle to middle
});

test("a file that doesn't name its bed: onto the new one as a block when it lies off it", async () => {
  for (const [target, mid] of [["bambu-a1-mini", [90, 90]], ["u1", [135.5, 136]]] as const) {
    const off = await convert(file([], [{ box: [-25, -15, 28, 20] }]), target);
    assert.deepEqual(off.at, [mid], target);
    assert.deepEqual((await convert(file([], [{ box: [-25, -15, 28, 20], bare: true }]), target)).at, [[mid[0] - 1.5, mid[1] - 2.5]], `${target}, no transform`);
  }
  assert.deepEqual((await convert(file([], [{ box: [50, 50, 60, 60] }]), "bambu-a1-mini")).at, [[55, 55]]);
});

/** A flat ring of `r` around x, y as one part. */
const disc = (w: number, h: number, cx: number, cy: number) => {
  const f = file(["0.5x1", "270.5x1", "270.5x271", "0.5x271"], [{ box: [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2] }]);
  return f.arrayBuffer().then((b) => {
    const e = unzipSync(new Uint8Array(b)), n = 72, pts = Array.from({ length: n }, (_, i) => [(w / 2) * Math.cos((i * 2 * Math.PI) / n), (h / 2) * Math.sin((i * 2 * Math.PI) / n)]);
    const mesh = `<mesh><vertices>${pts.map((p) => `<vertex x="${p[0]}" y="${p[1]}" z="0"/>`).join("")}<vertex x="0" y="0" z="5"/></vertices><triangles>${pts.map((_, i) => `<triangle v1="${i}" v2="${(i + 1) % n}" v3="${n}"/>`).join("")}</triangles></mesh>`;
    e["3D/3dmodel.model"] = strToU8(strFromU8(e["3D/3dmodel.model"]).replace(/<mesh>[\s\S]*<\/mesh>/, mesh));
    return new File([zipSync(e) as BlobPart], "disc.3mf");
  });
};

test("a round part clears an X1 Carbon's corner though its box doesn't", async () => {
  const round = await convert(await disc(250, 250, 135.5, 136), "bambu-x1c");
  assert.deepEqual([round.at[0], round.notes], [[128, 128], []]);
  const square = await convert(file(["0.5x1", "270.5x1", "270.5x271", "0.5x271"], [{ box: [5, 5, 255, 255] }]), "bambu-x1c");
  assert.deepEqual(square.notes, ["warnPlateOff"]);
});

test("strips cover the shape: every corner and edge of it lies in one", () => {
  const shape: [number, number][] = [[0, 30], [50, 0], [100, 40], [60, 90], [55, 20]], s = outlineStrips(shape, 8);
  const inside = ([x, y]: [number, number]) => s.some((b) => x >= b[0] - 1e-9 && x <= b[2] + 1e-9 && y >= b[1] - 1e-9 && y <= b[3] + 1e-9);
  for (let i = 0; i < 4; i++) for (let t = 0; t <= 1; t += 0.01) {
    const a = shape[i], b = shape[(i + 1) % 4];
    assert.ok(inside([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]));
  }
  assert.ok(!inside([2, 2]) && !inside([98, 88]));
  assert.deepEqual(outlineStrips([[3, 4]]), [[3, 4, 3, 4]]);
});

test("a tower the parts moved away from goes to a free corner when they came to stand on it, and a moved tower is always said", async () => {
  const tower = (x: number, y: number) => ({ cfg: { enable_prime_tower: "1", prime_tower_width: "35", wipe_tower_x: [String(x)], wipe_tower_y: [String(y)] } });
  const under = await convert(file(bed(256), [{ box: [150, 150, 250, 210] }], tower(10, 70)), "bambu-a1-mini");
  assert.deepEqual([under.at, under.tower, under.notes], [[[90, 90]], [[8], [136]], ["warnPlateMoved", "warnTowerCheck"]]);
  const alone = await convert(file(bed(256), [{ box: [20, 20, 120, 120] }], tower(165, 216)), "bambu-a1-mini");
  assert.deepEqual([alone.at, alone.tower, alone.notes], [[[70, 70]], [[8], [136]], ["warnTowerCheck"]]);
  // No corner is free: it stays where it was, and that is said as before.
  const full = await convert(file(bed(256), [{ box: [60, 60, 230, 230] }], tower(10, 70)), "bambu-a1-mini");
  assert.deepEqual([full.tower, full.notes], [[[10], [70]], ["warnPlateMoved", "warnTowerCheck"]]);
  // One color prints no tower.
  const one = await convert(file(bed(256), [{ box: [20, 20, 120, 120] }], { cfg: { ...tower(165, 216).cfg, filament_colour: ["#FF0000"], filament_type: ["PLA"] } }), "bambu-a1-mini");
  assert.deepEqual(one.notes, []);
});

test("a plate left over the bed's edge is said: from a bed nobody knows, or in a U1 project where nothing moves", async () => {
  const U = ["0.5x1", "270.5x1", "270.5x271", "0.5x271"], notes = async (area: string[], parts: Part[], target = "u1") => (await convert(file(area, parts), target)).notes;
  for (const target of ["u1", "bambu-x1c"]) {
    assert.deepEqual(await notes([], [{ box: [0, 0, 330, 80] }], target), ["warnPlateOff"], target); // too wide to be moved onto it
    assert.deepEqual(await notes([], [{ box: [280, 0, 330, 80] }], target), [], target);
    assert.deepEqual(await notes([], [{ box: [50, 50, 90, 90] }, { box: [400, 50, 440, 90] }], target), [], target); // on another bed, as in PrusaSlicer
  }
  assert.deepEqual(await notes(U, [{ box: [50, -4, 220, 210] }]), ["warnPlateOff"]);
  assert.deepEqual(await notes(U, [{ box: [1, 2, 270, 270] }]), []);
  assert.deepEqual(await notes(U, [{ box: [50, 50, 90, 90] }, { box: [300, 50, 340, 90] }]), []); // one parked beside the plate
  const second = (x: number): Part[] => [{ box: [50, 50, 90, 90], plate: 1 }, { box: [324 + x, 50, 324 + x + 40, 90], plate: 2 }];
  assert.deepEqual([await notes(U, second(50)), await notes(U, second(-10))], [[], ["warnPlateOff"]]);
});
