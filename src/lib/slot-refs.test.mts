// Colour changes by height and height ranges name filaments too, so a merge or reorder must move them;
// and only per-filament lists may be reindexed. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { analyzeThreeMF, cleanThreeMF, type CleanOpts, type CleanTarget } from "./convert.ts";

const MESH = `<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles>`;
const MODEL = `<?xml version="1.0"?><model><resources><object id="1"><mesh>${MESH}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 128 128 0"/></build></model>`;
const SIX = ["#FF0000", "#00FF00", "#0000FF", "#FFFFFF", "#000000", "#FF8800"];
const BED = ["0x0", "256x0", "256x256", "0x256"];
const SWAP: CleanOpts = { slots: [SIX[1], SIX[0], SIX[2], SIX[3]], assign: [1, 0, 2, 3] };

const settings = (x = "", ext = 1) => ({ "Metadata/model_settings.config": `<config><object id="1"><metadata key="extruder" value="${ext}"/></object><plate>\n${x}<metadata key="plater_id" value="1"/></plate></config>` });

function source(n: number, files: Record<string, string> = {}, cfg: Record<string, unknown> = {}): File {
  const colours = SIX.slice(0, n);
  const z = zipSync({
    "3D/3dmodel.model": strToU8(MODEL),
    "Metadata/model_settings.config": strToU8(`<config><object id="1"><metadata key="extruder" value="1"/></object></config>`),
    "Metadata/project_settings.config": strToU8(JSON.stringify({
      printer_model: "Bambu Lab X1 Carbon", printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle", printable_area: BED, layer_height: "0.2",
      filament_colour: colours, filament_type: colours.map(() => "PLA"), nozzle_temperature: colours.map((_, i) => String(211 + i)), ...cfg,
    })),
    ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])),
  });
  return new File([z as BlobPart], "t.3mf");
}
const changes = (n: number) => ({
  "Metadata/custom_gcode_per_layer.xml": `<custom_gcodes_per_layer><plate><plate_info id="1"/>${SIX.slice(1, n).map((c, i) => `<layer top_z="${(i + 1) * 2}" type="2" extruder="${i + 2}" color="${c}" extra="" gcode="tool_change"/>`).join("")}<layer top_z="20" type="1" extruder="1" color="" extra="" gcode="M400 U1"/></plate></custom_gcodes_per_layer>`,
});
const ranges = (...slots: number[]) => ({
  "Metadata/layer_config_ranges.xml": `<objects><object id="1">${slots.map((s, i) => `<range min_z="${i}" max_z="${i + 1}"><option opt_key="extruder">${s}</option><option opt_key="support_filament">${s}</option><option opt_key="layer_height">0.2</option></range>`).join("")}</object></objects>`,
});
async function out(f: File, target: CleanTarget, opts?: CleanOpts) {
  const r = await cleanThreeMF(f, target, { ...opts, notOnOffer: true });
  const e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const text = (p: string) => (e[`Metadata/${p}`] ? strFromU8(e[`Metadata/${p}`]) : "");
  const layers = [...text("custom_gcode_per_layer.xml").matchAll(/type="(\d)" extruder="(\d+)" color="([^"]*)"/g)].map((m) => ({ type: m[1], slot: Number(m[2]), colour: m[3] }));
  const opt = (k: string) => [...text("layer_config_ranges.xml").matchAll(new RegExp(`"${k}">(\\d+)<`, "g"))].map((m) => Number(m[1]));
  return { r, ms: text("model_settings.config"), cfg: JSON.parse(text("project_settings.config")) as Record<string, string[]>, changes: layers.filter((l) => l.type === "2"), pauses: layers.filter((l) => l.type === "1"), opt };
}

for (const target of ["u1", "bambu-a1", "creality-k2"] as CleanTarget[]) {
  test(`${target}: slots 1 and 2 swapped, every height keeps its colour`, async () => {
    const o = await out(source(4, { ...changes(4), ...ranges(1, 2, 3, 0) }), target, SWAP);
    assert.deepEqual(o.changes.map((c) => c.slot), [1, 3, 4]);
    assert.deepEqual(o.changes.map((c) => o.cfg.filament_colour[c.slot - 1]), SIX.slice(1, 4));
    assert.deepEqual(o.opt("extruder"), [2, 1, 3, 0]); // 0 is "the object's own"
    assert.deepEqual(o.opt("support_filament"), [2, 1, 3, 0]);
    assert.equal(o.pauses.length, 1);
  });

  test(`${target}: six colours by height merge to four, and nothing names a fifth`, async () => {
    const o = await out(source(6, { ...changes(6), ...ranges(1, 5, 6) }), target);
    assert.equal(o.cfg.filament_colour.length, 4);
    for (const s of [...o.changes.map((c) => c.slot), ...o.opt("extruder")]) assert.ok(s >= 1 && s <= 4, `slot ${s}`);
    for (const c of o.changes) assert.equal(c.colour, o.cfg.filament_colour[c.slot - 1]);
    const at = (hex: string) => o.cfg.filament_colour.indexOf(hex) + 1; // a colour that was kept is still its own band
    for (const [i, hex] of SIX.slice(1).entries()) if (at(hex)) assert.equal(o.changes[i].slot, at(hex));
  });
}

test("U1 with pauses: colours 5 and 6 load on the heads the pause names, under their own colour", async () => {
  const { r, changes: c } = await out(source(6, changes(6)), "u1", { swapPauses: true });
  assert.deepEqual(c.map((x) => x.slot), [2, 3, 4, 1, 2]);
  assert.deepEqual(c.map((x) => x.colour), SIX.slice(1));
  assert.deepEqual(r.swaps.map((s) => s.toolhead), [1, 2]);
});

test("U1 with pauses: the file's own pauses stay, and one on a swap's layer is said by the swap; each plate is planned by itself", async () => {
  const ch = (z: number, e: number) => `<layer top_z="${z}" type="2" extruder="${e}" color="${SIX[e - 1]}" extra="" gcode="tool_change"/>`;
  const own = (z: number, says: string) => `<layer top_z="${z}" type="1" extruder="1" color="" extra="${says}" gcode="M400 U1"/>`;
  const plate = (id: number, more: string) => `<plate><plate_info id="${id}"/>${[2, 3, 4, 5, 6].map((e) => ch(e * 2 + 0.2, e)).join("")}${more}<mode value="MultiAsSingle"/></plate>`;
  const xml = `<custom_gcodes_per_layer>${plate(1, own(5, "Look") + own(10.2, "Insert magnets"))}${plate(2, "")}</custom_gcodes_per_layer>`;
  const r = await cleanThreeMF(source(6, { "Metadata/custom_gcode_per_layer.xml": xml }), "u1", { swapPauses: true });
  const out = strFromU8(unzipSync(new Uint8Array(await r.blob.arrayBuffer()))["Metadata/custom_gcode_per_layer.xml"]);
  const plates = [...out.matchAll(/<plate>[\s\S]*?<\/plate>/g)].map(([b]) => [...b.matchAll(/<layer top_z="([^"]*)" type="1"[^>]*extra="([^"]*)" gcode="([^"]*)"/g)].map((m) => [Math.round(Number(m[1]) * 100) / 100, m[2], m[3]]));
  assert.deepEqual(plates, [[[5, "Look", "M600"], [10.25, "Insert magnets", "M600"]], [[10.25, "", "M600"]]]); // the U1 profile's first layer is 0.25
  assert.equal([...out.matchAll(/type="2"/g)].length, 10);
  assert.deepEqual(r.swaps.map((s) => [s.plate, s.toolhead, s.label.split("@ ")[1]]), [[1, 1, "10.25mm"], [1, 2, "10.25mm"], [2, 1, "10.25mm"], [2, 2, "10.25mm"]]);
  assert.deepEqual(r.ownStops, { kept: 1, joined: ["10.2"], lost: [] });
  // Plate 2 starts with the first spools again: said when a plate with swaps has one after it, and only then.
  const noted = async (...plates: string[]) => {
    const f = unzipSync(new Uint8Array(await source(6, { "Metadata/custom_gcode_per_layer.xml": `<custom_gcodes_per_layer>${plates.join("")}</custom_gcodes_per_layer>` }).arrayBuffer()));
    f["Metadata/model_settings.config"] = strToU8(strFromU8(f["Metadata/model_settings.config"]).replace(/<plate>[\s\S]*<\/plate>/, "").replace("</config>", `${[1, 2].map((n) => `<plate><metadata key="plater_id" value="${n}"/></plate>`).join("")}</config>`));
    return !!(await cleanThreeMF(new File([zipSync(f) as BlobPart], "a.3mf"), "u1", { swapPauses: true })).retargetNotes?.includes("warnRespool");
  };
  assert.deepEqual([await noted(plate(1, ""), plate(2, "")), await noted(plate(1, "")), await noted(plate(2, ""))], [true, true, false]);
});

test("colors named by height count: the page offers the pauses exactly when the converter makes them", async () => {
  const xml = (slots: number[]) => ({ "Metadata/custom_gcode_per_layer.xml": `<custom_gcodes_per_layer><plate><plate_info id="1"/>${slots.map((e, i) => `<layer top_z="${i * 2 + 2.2}" type="2" extruder="${e}" color="${SIX[e - 1]}" extra="" gcode="tool_change"/>`).join("")}</plate></custom_gcodes_per_layer>` });
  for (const [slots, colors, offered] of [[[2, 3], 3, false], [[2, 3, 4], 4, false], [[2, 3, 4, 5], 5, true], [[2, 3, 4, 5, 6], 6, true]] as [number[], number, boolean][]) {
    const f = source(6, xml(slots)), a = await analyzeThreeMF(f);
    assert.equal(a.colors.length, colors, slots.join());
    assert.equal(!!a.swapPauses, offered, slots.join());
    assert.equal((await cleanThreeMF(f, "u1", { swapPauses: true })).swaps.length > 0, offered, slots.join());
  }
});

const parts = (...objects: string[]) => ({ "Metadata/model_settings.config": `<config>${objects.map((o, i) => `<object id="${i + 1}">${o}</object>`).join("")}</config>` });
const on = (slot: number) => `<metadata key="extruder" value="${slot}"/>`;
const part = (slot?: number) => `<part id="1" subtype="normal_part">${slot === undefined ? "" : on(slot)}</part>`;
const mode = (value: string) => ({ "Metadata/custom_gcode_per_layer.xml": changes(6)["Metadata/custom_gcode_per_layer.xml"].replace("</plate>", `<mode value="${value}"/></plate>`) });

const sup = (v: number) => `<metadata key="enable_support" value="${v}"/>`, own = (s: number) => `<metadata key="support_filament" value="${s}"/>`;

test("color changes the slicers ignore get no pauses and count as no colors", async () => {
  const cases: [string, File, boolean, number][] = [
    ["one filament", source(6, { ...changes(6), ...parts(on(1), on(1)) }), true, 6],
    ["two objects, two filaments", source(6, { ...changes(6), ...parts(on(1), on(2)) }), false, 2],
    ["an object that names none prints with 1", source(6, { ...changes(6), ...parts("", on(2)) }), false, 2],
    ["a part on another filament", source(6, { ...changes(6), ...parts(on(1) + part() + part(3)) }), false, 3],
    ["every part on 2, whatever the object says", source(6, { ...changes(6), ...parts(on(1) + part(2) + part(2)) }), true, 6],
    ["a height range on another filament", source(6, { ...changes(6), ...ranges(2) }), false, 2],
    ["walls in another filament", source(6, changes(6), { wall_filament: "2" }), false, 6],
    ["OrcaSlicer 2.5's names for them", source(6, changes(6), { outer_wall_filament_id: "2" }), false, 6],
    ["infill of one object in another filament", source(6, { ...changes(6), ...parts(on(1) + `<metadata key="sparse_infill_filament" value="2"/>`) }), false, 1],
    ["1 in the project is the part's own", source(6, changes(6), { wall_filament: "1", sparse_infill_filament: "1" }), true, 6],
    ["supports on a head that gets another spool", source(6, changes(6), { enable_support: "1", support_filament: "2" }), false, 6],
    ["supports on a head that keeps its spool", source(6, changes(6), { enable_support: "1", support_interface_filament: "4" }), true, 6],
    ["a support filament, but no supports", source(6, changes(6), { enable_support: "0", support_filament: "2" }), true, 6],
    ["supports turned on by one object", source(6, { ...changes(6), ...parts(on(1) + sup(1)) }, { enable_support: "0", support_filament: "2" }), false, 6],
    ["an object's own support filament instead of the project's", source(6, { ...changes(6), ...parts(on(1) + sup(1) + own(3)) }, { enable_support: "0", support_filament: "2" }), true, 6],
    ["an object's own support filament on a swapped head", source(6, { ...changes(6), ...parts(on(1) + own(5)) }, { enable_support: "1" }), false, 6],
    ["an object's support filament, its supports off", source(6, { ...changes(6), ...parts(on(1) + sup(0) + own(5)) }, { enable_support: "1" }), true, 6],
    ["supports off, enforced layers in the project", source(6, { ...changes(6), ...parts(on(1) + sup(0) + own(5)) }, { enforce_support_layers: "3" }), false, 6],
    ["supports off, enforced layers on the object", source(6, { ...changes(6), ...parts(on(1) + own(5) + `<metadata key="enforce_support_layers" value="3"/>`) }), false, 6],
    ["supports off, a raft in the second spool of a head", source(6, { ...changes(6), ...parts(on(1) + own(5)) }, { raft_layers: "2" }), false, 6],
    ["supports off, and the object's 0 replaces the project's layers", source(6, { ...changes(6), ...parts(on(1) + own(5) + `<metadata key="enforce_support_layers" value="0"/>`) }, { enforce_support_layers: "3" }), true, 6],
    ["the slicer's own mode", source(6, mode("MultiAsSingle")), true, 6],
    ["a list kept from another mode", source(6, mode("MultiExtruder")), false, 1],
    ["a list kept from one extruder", source(6, mode("SingleExtruder")), false, 1],
  ];
  for (const [name, file, offered, colors] of cases) {
    const a = await analyzeThreeMF(file), o = await out(file, "u1", { swapPauses: true });
    assert.equal(!!a.swapPauses, offered, name);
    assert.equal(!!a.swapsWithheld, /^(walls|OrcaSlicer|infill|supports on a head that gets|supports turned on|supports off, (enforced|a raft)|an object's own support filament on)/.test(name), name);
    assert.equal(a.colors.length, colors, name);
    assert.equal(o.r.swaps.length > 0, offered, name);
    assert.equal(o.pauses.length, offered ? 2 : 1, name); // the file's own, and ours for 5 and 6
  }
});

test("a painted file names the filaments its swaps must leave on: supports and an object's own, not the project's", async () => {
  const f = unzipSync(new Uint8Array(await source(6, parts(on(1) + `<metadata key="sparse_infill_filament" value="3"/>`), { wall_filament: "2", enable_support: "1", support_filament: "4" }).arrayBuffer()));
  f["3D/3dmodel.model"] = strToU8(MODEL.replace("<triangle ", '<triangle paint_color="8" '));
  const a = await analyzeThreeMF(new File([zipSync(f) as BlobPart], "a.3mf"));
  assert.deepEqual([a.painted, a.features, a.swapPauses, a.swapsWithheld], [true, [3, 4], undefined, undefined]);
});

test("no pauses when nothing uses head 1: Snapmaker Orca ignores the changes then", async () => {
  const f = (...slots: number[]) => ({ ...parts(on(2)), "Metadata/custom_gcode_per_layer.xml": `<custom_gcodes_per_layer><plate><plate_info id="1"/>${slots.map((s, i) => `<layer top_z="${i * 2 + 2.2}" type="2" extruder="${s}" color="#123456" extra="" gcode="tool_change"/>`).join("")}</plate></custom_gcodes_per_layer>` });
  const seven = [...SIX, "#112233"];
  const offered = async (...slots: number[]) => !!(await analyzeThreeMF(source(6, f(...slots), { filament_colour: seven, filament_type: seven.map(() => "PLA") }))).swapPauses;
  assert.deepEqual([await offered(3, 4, 6, 7), await offered(3, 4, 5, 6)], [false, true]);
});

test("color changes written out of height order are planned by height", async () => {
  const line = (z: number, slot: number) => `<layer top_z="${z}" type="2" extruder="${slot}" color="${SIX[slot - 1]}" extra="" gcode="tool_change"/>`;
  const file = (list: string) => source(5, { "Metadata/custom_gcode_per_layer.xml": `<custom_gcodes_per_layer><plate><plate_info id="1"/>${list}</plate></custom_gcodes_per_layer>` });
  const lines = [line(2, 2), line(4, 3), line(6, 4), line(8, 5), line(12, 1)];
  const swaps = async (list: string[]) => (await out(file(list.join("")), "u1", { swapPauses: true })).r.swaps.map((s) => [s.z, s.toSlot]);
  const sorted = await swaps(lines);
  assert.deepEqual(sorted.map(([, slot]) => slot), [5, 1]);
  assert.deepEqual(await swaps([lines[4], lines[1], lines[3], lines[0], lines[2]]), sorted);
});

test("nothing moved: colour changes and height ranges are byte-identical, but for the pause's old command", async () => {
  const files = { ...changes(4), ...ranges(1, 2) };
  const e = unzipSync(new Uint8Array(await (await cleanThreeMF(source(4, files), "bambu-a1")).blob.arrayBuffer()));
  for (const [p, v] of Object.entries(files)) assert.equal(strFromU8(e[p]), v.replace('gcode="M400 U1"', 'gcode=""')); // height-code.ts
});

test("a merge reindexes per-filament lists only, whatever length the others are", async () => {
  const four = ["1", "2", "3", "4"];
  const cfg = { bed_exclude_area: BED, machine_max_speed_x: four, outer_wall_speed: four, hot_plate_temp: ["50", "51", "52", "53"], filament_flow_ratio: ["0.91", "0.92", "0.93", "0.94"] };
  const one = (await out(source(4, {}, cfg), "bambu-a1-no-ams")).cfg;
  assert.equal(one.printable_area.length, 4);
  assert.deepEqual(one.outer_wall_speed, four);
  assert.equal(one.nozzle_temperature.length, 1);
  const swapped = (await out(source(4, {}, cfg), "bambu-a1", SWAP)).cfg;
  assert.equal(swapped.printable_area.length, 4);
  assert.equal(swapped.printable_area[0], "0x0"); // the corners stay in order
  assert.deepEqual(swapped.outer_wall_speed, four);
  assert.deepEqual(swapped.hot_plate_temp, ["51", "50", "52", "53"]);
  assert.deepEqual(swapped.filament_flow_ratio, ["0.92", "0.91", "0.93", "0.94"]);
  assert.deepEqual(swapped.nozzle_temperature, ["212", "211", "213", "214"]);
});

test("the list of settings kept over each preset moves with its filament", async () => {
  const c = (await out(source(4, {}, { different_settings_to_system: ["layer_height", "nozzle_temperature", "", "", "", "x"] }), "bambu-a1", SWAP)).cfg;
  const code = "filament_start_gcode;filament_end_gcode"; // another model: see printer-gcode.test.mts
  assert.deepEqual(c.different_settings_to_system, ["layer_height", code, `nozzle_temperature;${code}`, code, code, ""]);
});

test("the output has the target's hotends, not the source's", async () => {
  const from = (nozzles: number) => source(4, {}, { nozzle_diameter: Array(nozzles).fill("0.4") });
  for (const n of [1, 2, 4]) {
    assert.deepEqual((await out(from(n), "bambu-p1s")).cfg.nozzle_diameter, ["0.4"]);
    assert.deepEqual((await out(from(n), "bambu-a1-no-ams")).cfg.nozzle_diameter, ["0.4"]);
    assert.deepEqual((await out(from(n), "bambu-h2d")).cfg.nozzle_diameter, ["0.4", "0.4"]);
  }
});

test("OrcaSlicer's first-layer fan speed moves with its filament", async () => {
  const c = (await out(source(4, {}, { initial_layer_fan_speed: ["10", "20", "30", "40"] }), "creality-k2", SWAP)).cfg;
  assert.deepEqual(c.initial_layer_fan_speed, ["20", "10", "30", "40"]);
});

for (const target of ["u1", "bambu-a1", "creality-k2"] as CleanTarget[]) {
  test(`${target}: a manual spool change moves with its slot and keeps the new spool's colour`, async () => {
    const xml = `<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="2" type="0" extruder="1" color="#123456" extra="" gcode="M600"/><layer top_z="4" type="4" extruder="1" color="" extra="" gcode="G4"/></plate></custom_gcodes_per_layer>`;
    const e = unzipSync(new Uint8Array(await (await cleanThreeMF(source(4, { "Metadata/custom_gcode_per_layer.xml": xml }), target, SWAP)).blob.arrayBuffer()));
    const got = strFromU8(e["Metadata/custom_gcode_per_layer.xml"]);
    assert.match(got, /type="0" extruder="2" color="#123456"/);
    assert.doesNotMatch(got, /type="4"/); // raw G-code was the other printer's (height-code.ts)
  });

  test(`${target}: a filament number past the palette goes where filament 1 went`, async () => {
    const xml = `<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="2" type="2" extruder="9" color="" extra="" gcode="tool_change"/></plate></custom_gcodes_per_layer>`;
    const o = await out(source(4, { ...settings("", 7), ...ranges(9), "Metadata/custom_gcode_per_layer.xml": xml }), target, SWAP);
    assert.match(o.ms, /key="extruder" value="2"/);
    assert.deepEqual(o.opt("extruder"), [2]);
    assert.deepEqual(o.changes.map((x) => x.slot), [2]);
  });
}

// Purge volume from filament a to b, readable at a glance: 100·a + b (1-based), plus 1000 per extra nozzle.
const purge = (n: number, nozzles = 1) => Array.from({ length: nozzles }, (_, k) => Array.from({ length: n * n }, (_, i) => {
  const a = Math.floor(i / n) + 1, b = (i % n) + 1;
  return a === b ? "0" : String(1000 * k + 100 * a + b);
})).flat();

test("purge volumes move with their filaments, on one nozzle and two", async () => {
  const cfg = { flush_volumes_matrix: purge(4), flush_volumes_vector: ["1", "2", "3", "4", "5", "6", "7", "8"], flush_multiplier: ["1"] };
  const c = (await out(source(4, {}, cfg), "bambu-a1", SWAP)).cfg;
  assert.deepEqual(c.flush_volumes_matrix, ["0", "201", "203", "204", "102", "0", "103", "104", "302", "301", "0", "304", "402", "401", "403", "0"]);
  assert.deepEqual(c.flush_volumes_vector, ["3", "4", "1", "2", "5", "6", "7", "8"]);
  const h = (await out(source(4, {}, { flush_volumes_matrix: purge(4, 2), flush_multiplier: ["1", "1"], nozzle_diameter: ["0.4", "0.4"] }), "bambu-h2d", SWAP)).cfg;
  assert.equal(h.flush_volumes_matrix.length, 32);
  assert.deepEqual(h.flush_volumes_matrix.slice(0, 4), ["0", "201", "203", "204"]);
  assert.deepEqual(h.flush_volumes_matrix.slice(16, 20), ["0", "1201", "1203", "1204"]);
});

test("purge volumes after a merge are the kept colours' own", async () => {
  const c = (await out(source(6, {}, { flush_volumes_matrix: purge(6) }), "bambu-a1")).cfg;
  const id = c.filament_colour.map((x) => SIX.indexOf(x) + 1);
  assert.equal(c.flush_volumes_matrix.length, 16);
  c.flush_volumes_matrix.forEach((v, k) => {
    const a = id[Math.floor(k / 4)], b = id[k % 4];
    assert.equal(v, a === b ? "0" : String(100 * a + b));
  });
});

test("a colour changed in the editor, or a matrix that cannot be read, never gets less than the default purge", async () => {
  const edit = (await out(source(4, {}, { flush_volumes_matrix: purge(4) }), "bambu-a1", { slots: ["#ABCDEF", ...SIX.slice(1, 4)], assign: [0, 1, 2, 3] })).cfg;
  assert.deepEqual(edit.flush_volumes_matrix.slice(0, 8), ["0", "280", "280", "280", "280", "0", "203", "204"]);
  const odd = (await out(source(4, {}, { flush_volumes_matrix: ["0", "1", "2"] }), "bambu-a1", SWAP)).cfg;
  assert.deepEqual(odd.flush_volumes_matrix, Array.from({ length: 16 }, (_, i) => (i % 5 ? "280" : "0")));
});

// Bambu Studio divides the matrix by the printer's nozzles, and flush_multiplier by its own length: neither is checked.
for (const target of ["bambu-p1s", "bambu-a1-mini", "creality-k2"] as CleanTarget[]) {
  test(`two nozzles' purge volumes become one table on ${target}, each pair keeping the larger`, async () => {
    const [left, right] = [purge(3), purge(3)];
    right[1] = "50"; // 1 → 2 purges more on the left nozzle, 1 → 3 on the right
    right[2] = "900";
    const cfg = {
      flush_volumes_matrix: [...left, ...right], flush_multiplier: ["1", "1.3"], flush_multiplier_fast: ["1.4", "1.2"], nozzle_diameter: ["0.4", "0.4"],
      nozzle_volume_type: ["Standard", "High Flow"], extruder_ams_count: ["1#0|4#1", "1#0|4#0"], extruder_nozzle_stats: ["High Flow#1", "Standard#1"],
    };
    const c = (await out(source(3, {}, cfg), target)).cfg;
    assert.deepEqual(c.flush_volumes_matrix, ["0", "102", "900", "201", "0", "203", "301", "302", "0"]);
    assert.deepEqual([c.flush_multiplier, c.flush_multiplier_fast, c.nozzle_diameter], [["1.3"], ["1.4"], ["0.4"]]);
    assert.deepEqual([c.nozzle_volume_type, c.extruder_ams_count, c.extruder_nozzle_stats], [["Standard"], ["1#0|4#1"], ["Standard#1"]]);
    assert.deepEqual((await out(source(3, {}, cfg), target)).r.retargetNotes, target === "u1" ? ["warnStandardFlow"] : ["warnStandardFlow", "warnPickFilament"]);
  });
}

test("one nozzle's purge volumes are written for both nozzles of an H2D", async () => {
  for (const [given, want] of [[["1.2"], ["1.2", "1.2"]], ["0.3", ["0.3", "0.3"]], [undefined, ["1", "1"]]] as const) {
    const c = (await out(source(3, {}, { flush_volumes_matrix: purge(3), ...(given ? { flush_multiplier: given } : {}) }), "bambu-h2d")).cfg;
    assert.deepEqual(c.flush_volumes_matrix, [...purge(3), ...purge(3)]);
    assert.deepEqual(c.flush_multiplier, want);
  }
});

test("a one-nozzle file on a one-nozzle printer keeps its purge settings as they are", async () => {
  const c = (await out(source(3, {}, { flush_volumes_matrix: purge(3), flush_multiplier: "0.3" }), "bambu-p1s")).cfg;
  assert.deepEqual([c.flush_volumes_matrix, c.flush_multiplier], [purge(3), "0.3"]);
  const none = (await out(source(3), "bambu-p1s")).cfg;
  assert.deepEqual([none.flush_volumes_matrix, none.flush_multiplier], [undefined, undefined]);
  // Two nozzles need a table each: with none in the file, the slicer's own is for a single one.
  const two = (await out(source(3), "bambu-h2d")).cfg;
  assert.deepEqual([two.flush_volumes_matrix.length, two.flush_multiplier], [18, ["1", "1"]]);
});

// Real files hold such tables: every U1 project (four heads, one table), and older BedReady ones (7 × 7 for four filaments).
test("a table for more filaments than the file has is read as that table, not as several nozzles'", async () => {
  // 16 numbers for 2 filaments divide into four 2 × 2 tables, but they are one 4 × 4: 1 → 2 is 102.
  for (const mult of [{}, { flush_multiplier: "0.3" }, { flush_multiplier: ["1"] }]) {
    const f = () => source(2, {}, { flush_volumes_matrix: purge(4), ...mult });
    const one = await out(f(), "bambu-p1s"), two = await out(f(), "bambu-h2d");
    assert.deepEqual(one.cfg.flush_volumes_matrix, ["0", "102", "201", "0"]);
    assert.deepEqual(two.cfg.flush_volumes_matrix, ["0", "102", "201", "0", "0", "102", "201", "0"]);
    assert.deepEqual(two.r.retargetNotes, ["warnPickFilament"]);
  }
});

test("a U1's one table is not divided among its four heads, and a smaller one keeps the pairs it has", async () => {
  const u1 = { nozzle_diameter: Array(4).fill("0.4") };
  assert.deepEqual((await out(source(4, {}, { ...u1, flush_volumes_matrix: purge(4) }), "bambu-p1s")).cfg.flush_volumes_matrix, purge(4));
  const old = (await out(source(4, {}, { ...u1, flush_volumes_matrix: purge(7), flush_multiplier: "0.3" }), "bambu-p1s")).cfg;
  assert.deepEqual(old.flush_volumes_matrix, purge(4));
  const small = (await out(source(3, {}, { ...u1, flush_volumes_matrix: purge(2) }), "bambu-p1s")).cfg;
  assert.deepEqual(small.flush_volumes_matrix, ["0", "102", "280", "201", "0", "280", "280", "280", "0"]);
});

test("a table that cannot be read becomes the default, and the person is told", async () => {
  for (const target of ["bambu-p1s", "bambu-h2d"] as CleanTarget[]) {
    const o = await out(source(3, {}, { flush_volumes_matrix: purge(3).slice(1) }), target);
    assert.ok(o.cfg.flush_volumes_matrix.every((v, i) => v === (i % 9 % 4 ? "280" : "0")));
    assert.deepEqual(o.r.retargetNotes, ["warnPurgeReset", "warnPickFilament"]);
  }
});

test("only two spools of one colour and one material may have a purge of 0", async () => {
  const m = ["0", "0", "nil", "-5", "0", "0", "150", "0", "0"];
  const f = (colours: string[]) => source(3, {}, { filament_colour: colours, flush_volumes_matrix: m });
  assert.deepEqual((await out(f(SIX.slice(0, 3)), "bambu-p1s")).cfg.flush_volumes_matrix, ["0", "280", "280", "280", "0", "280", "150", "280", "0"]);
  assert.deepEqual((await out(f([SIX[0], SIX[1], SIX[1]]), "bambu-p1s")).cfg.flush_volumes_matrix, ["0", "280", "280", "280", "0", "0", "150", "0", "0"]);
  // Black PLA to black PETG still has to be purged, and so does a material the file does not name.
  for (const filament_type of [["PLA", "PLA", "PETG"], ["PLA", "", ""], undefined]) {
    const c = (await out(source(3, {}, { filament_colour: [SIX[0], SIX[1], SIX[1]], filament_type, flush_volumes_matrix: m }), "bambu-p1s")).cfg;
    assert.deepEqual(c.flush_volumes_matrix, ["0", "280", "280", "280", "0", "280", "150", "280", "0"]);
  }
});

test("a file that names no filaments gets no purge table at all", async () => {
  const c = (await out(source(0, {}, { filament_colour: undefined, flush_volumes_matrix: purge(2) }), "bambu-h2d")).cfg;
  assert.ok(!("flush_volumes_matrix" in c));
});

test("an H2D project on one nozzle names only that nozzle; on an H2D another printer's list goes, so the slicer decides", async () => {
  const f = () => source(4, settings(`<metadata key="filament_maps" value="1 2 1 1"/>\n`), { filament_map: ["1", "2", "1", "1"], nozzle_diameter: ["0.4", "0.4"] });
  for (const target of ["bambu-p1s", "creality-k2"] as CleanTarget[]) {
    const one = await out(f(), target);
    assert.deepEqual(one.cfg.filament_map, ["1", "1", "1", "1"]);
    assert.doesNotMatch(one.ms, /filament_maps/);
    assert.match(one.ms, /plater_id/);
  }
  const two = await out(f(), "bambu-h2d", SWAP);
  assert.deepEqual([two.cfg.filament_map_mode, two.cfg.filament_map], ["Auto For Flush", ["1", "1", "1", "1"]]);
  assert.doesNotMatch(two.ms, /filament_maps/);
});

test("U1: a number past the palette stays when it is one of the file's own mixes", async () => {
  const o = await out(source(4, { ...settings("", 5), ...ranges(5) }, { mixed_filament_definitions: "1,2,1,1,50" }), "u1", SWAP);
  assert.match(o.ms, /key="extruder" value="5"/);
  assert.deepEqual(o.opt("extruder"), [5]);
});
