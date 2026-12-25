// A file for a Bambu printer with two nozzles, by Bambu Studio 2.9.2's own rules for opening and reading one. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { ThreeMFError, cleanThreeMF, type CleanTarget } from "./convert.ts";
import { reachesInto, type Box4 } from "./bed-centring.ts";
import { MACHINES } from "./targets.ts";

const X1C = "Bambu PLA Basic @BBL X1C";
type Cfg = Record<string, unknown>;
type Part = [x: number, y: number, w: number, d: number];

function project(cfg: Cfg = {}, parts: Part[] = [[118, 118, 20, 20]], plate = ""): File {
  const ids = (cfg.filament_settings_id as string[]) ?? [X1C, X1C], n = ids.length;
  const mesh = (w: number, d: number) => `<mesh><vertices>${[[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, 9], [w, 0, 9], [w, d, 9], [0, d, 9]].map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("")}</vertices><triangles>${[[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]].map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh>`;
  const o = {
    printer_model: "Bambu Lab X1 Carbon", printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle", print_settings_id: "0.20mm Standard @BBL X1C", nozzle_diameter: ["0.4"], layer_height: "0.2",
    printable_area: ["0x0", "256x0", "256x256", "0x256"], enable_prime_tower: "1", prime_tower_width: "35", wipe_tower_x: ["165"], wipe_tower_y: ["200"],
    filament_colour: ids.map((_, i) => `#0000F${i}`), filament_type: ids.map(() => "PLA"), filament_settings_id: ids, nozzle_temperature: ids.map(() => "220"),
    different_settings_to_system: Array(n + 2).fill(""), inherits_group: Array(n + 2).fill(""), ...cfg,
  };
  return new File([zipSync({
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model unit="millimeter"><metadata name="Application">BambuStudio-02.09.02.62</metadata><resources>${parts.map((p, i) => `<object id="${i + 1}" type="model">${mesh(p[2], p[3])}</object>`).join("")}</resources><build>${parts.map((p, i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${p[0]} ${p[1]} 0" printable="1"/>`).join("")}</build></model>`),
    "Metadata/model_settings.config": strToU8(`<?xml version="1.0"?><config>${parts.map((_, i) => `<object id="${i + 1}"><metadata key="extruder" value="${(i % n) + 1}"/></object>`).join("")}<plate><metadata key="plater_id" value="1"/>${plate}${parts.map((_, i) => `<model_instance><metadata key="object_id" value="${i + 1}"/><metadata key="instance_id" value="0"/></model_instance>`).join("")}</plate></config>`),
    "Metadata/project_settings.config": strToU8(JSON.stringify(o)),
  }) as BlobPart], "t.3mf");
}
async function h2d(f: File, target = "bambu-h2d") {
  const r = await cleanThreeMF(f, target as CleanTarget), e = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
  const text = (k: string) => strFromU8(e[k]);
  return { cfg: JSON.parse(text("Metadata/project_settings.config")) as Record<string, string[]>, notes: r.retargetNotes ?? [], ms: text("Metadata/model_settings.config"), at: [...text("3D/3dmodel.model").matchAll(/transform="[^"]*? (\S+) (\S+) \S+" printable/g)].map((m) => [Number(m[1]), Number(m[2])]) };
}
/** check_project_config: the two conditions under which the window keeps a project's settings. */
function opens(c: Record<string, string[]>): boolean {
  const variants = c.filament_extruder_variant?.length ?? 1, self = c.filament_self_index?.length ?? 1;
  return c.extruder_type?.length === c.nozzle_diameter.length && variants === self && variants >= c.filament_colour.length;
}
const tpu = (e: unknown) => e instanceof ThreeMFError && e.code === "tpu_two_nozzles";

test("Bambu Studio keeps the settings, from one nozzle, four heads, another make and an H2D's own file", async () => {
  const from: Cfg[] = [{}, { nozzle_diameter: Array(4).fill("0.4"), printer_model: "Snapmaker U1", filament_settings_id: ["Snapmaker PLA", "Snapmaker PLA"] }, { printer_model: "Creality K2 Plus", filament_settings_id: ["Generic PLA"] },
    { printer_model: "Bambu Lab H2D", nozzle_diameter: ["0.4", "0.4"], extruder_type: ["Direct Drive", "Direct Drive"], printable_area: ["0x0", "350x0", "350x320", "0x320"], filament_settings_id: ["Bambu PLA Basic @BBL H2D"], flush_volumes_matrix: ["0", "0"], flush_multiplier: ["1", "1"] },
    { filament_self_index: ["1", "1", "2", "2"], filament_extruder_variant: ["Direct Drive Standard", "Direct Drive High Flow", "Direct Drive Standard", "Direct Drive High Flow"], nozzle_temperature: ["220", "225", "220", "225"] }];
  for (const cfg of from) {
    const { cfg: c } = await h2d(project(cfg));
    assert.ok(opens(c), JSON.stringify(cfg));
    assert.deepEqual([c.extruder_type, c.printer_settings_id, c.printable_area], [["Direct Drive", "Direct Drive"], "Bambu Lab H2D 0.4 nozzle", ["0x0", "350x0", "350x320", "0x320"]]);
    // Without these its command line refuses the file, or prints everything on the left nozzle (seen with 2.9.2.65).
    assert.deepEqual([c.extruder_printable_area.length, c.extruder_printable_height, c.printer_extruder_id, c.extruder_max_nozzle_count], [2, ["320", "325"], ["1", "2"], ["1", "1"]]);
    const n = c.filament_colour.length;
    assert.equal(c.flush_volumes_matrix.length, 2 * n * n);
    assert.equal(c.flush_multiplier.length, 2);
  }
});

test("its own presets, and no code of ours", async () => {
  const { cfg: c, notes } = await h2d(project());
  assert.deepEqual([c.filament_settings_id, c.print_settings_id], [["Bambu PLA Basic @BBL H2D", "Bambu PLA Basic @BBL H2D"], "0.20mm Standard @BBL H2D"]);
  assert.ok(!("filament_start_gcode" in c));
  assert.ok(!notes.includes("warnPickFilament"));
});

/** What Bambu Studio's window ends up with for a marked setting: the preset's row, unless the file names that hot end (update_non_diff_values_to_base_config). */
const HOT_ENDS = [["1", "Standard"], ["1", "High Flow"], ["1", "E3D High Flow"], ["2", "Standard"], ["2", "High Flow"], ["2", "TPU High Flow"], ["2", "E3D High Flow"]];
const inWindow = (c: Record<string, string[]>, k: string): string[] => HOT_ENDS.map(([id, kind]) => {
  const i = c.print_extruder_variant.findIndex((v, j) => v === `Direct Drive ${kind}` && c.print_extruder_id[j] === id);
  return i < 0 ? "preset" : c[k][i];
});

test("a speed the maker changed counts for both nozzles and every kind of hot end", async () => {
  const marks = { different_settings_to_system: ["outer_wall_speed;travel_speed", "", "", ""] };
  const one = (await h2d(project({ ...marks, outer_wall_speed: ["77"], travel_speed: "300" }))).cfg;
  assert.equal(one.print_extruder_id.length, one.print_extruder_variant.length);
  assert.deepEqual([inWindow(one, "outer_wall_speed"), inWindow(one, "travel_speed")], [Array(7).fill("77"), Array(7).fill("300")]);
  const two = (await h2d(project({ ...marks, print_extruder_id: ["1", "1"], print_extruder_variant: ["Direct Drive Standard", "Direct Drive High Flow"], outer_wall_speed: ["77", "88"], travel_speed: ["300"] }))).cfg;
  assert.deepEqual([inWindow(two, "outer_wall_speed"), inWindow(two, "travel_speed")], [["77", "88", "77", "77", "88", "77", "77"], Array(7).fill("300")]);
  // An X2D's second nozzle is a slow Bowden one: what the first says counts for both of the H2D's.
  const x2d = (await h2d(project({ ...marks, printer_model: "Bambu Lab X2D", nozzle_diameter: ["0.4", "0.4"], print_extruder_id: ["1", "2"], print_extruder_variant: ["Direct Drive Standard", "Bowden Standard"], outer_wall_speed: ["200", "50"] }))).cfg;
  assert.deepEqual(inWindow(x2d, "outer_wall_speed"), Array(7).fill("200"));
  const empty = (await h2d(project({ outer_wall_speed: [], inner_wall_speed: [null], travel_speed: null }))).cfg;
  for (const k of ["outer_wall_speed", "inner_wall_speed", "travel_speed"]) assert.ok(!(k in empty), k);
});

test("one entry per filament, its own standard one: entry 2 is filament 2 however the slicer reads the lists", async () => {
  const kind = (k: string) => `Direct Drive ${k}`, S = kind("Standard"), H = kind("High Flow"), T = kind("TPU High Flow"), E = kind("E3D High Flow");
  const cases: [string[][], string[]][] = [[[[S], [S]], ["220", "240"]], [[[S, H], [S, H]], ["220", "240"]], [[[H, S], [H, S]], ["220", "240"]], [[[S, H, E], [S, H, T, E]], ["220", "240"]], [[[S, H], [S]], ["220", "240"]]];
  for (const [kinds, temps] of cases) {
    const lists = { filament_self_index: kinds.flatMap((v, i) => v.map(() => String(i + 1))), filament_extruder_variant: kinds.flat(), nozzle_temperature: kinds.flatMap((v, i) => v.map((k, j) => (k === S ? temps[i] : `${290 + j}`))) };
    const { cfg: c } = await h2d(project({ filament_settings_id: [X1C, "SomeBrand PETG"], filament_type: ["PLA", "PETG"], ...lists }));
    assert.deepEqual([c.filament_self_index, c.filament_extruder_variant, c.nozzle_temperature], [["1", "2"], [S, S], temps]);
    assert.ok(!("extruder_variant_list" in c));
  }
});

test("the slicer decides which nozzle prints what, whatever the file said for its own printer", async () => {
  const plate = `<metadata key="filament_map_mode" value="Manual"/>\n<metadata key="filament_maps" value="1 1"/>\n<metadata key="filament_volume_maps" value="0 0"/>\n`;
  const { cfg: c, ms } = await h2d(project({ filament_map: ["1", "1"], filament_map_mode: "Manual", filament_nozzle_map: ["0", "0"], filament_volume_map: ["0", "0"] }, undefined, plate));
  for (const k of ["filament_nozzle_map", "filament_volume_map"]) assert.ok(!(k in c), k);
  assert.deepEqual([c.filament_map_mode, c.filament_map], ["Auto For Flush", ["1", "1"]]);
  assert.doesNotMatch(ms, /filament_/);
  assert.match(ms, /plater_id/);
});

test("TPU is refused, by type, by name, by the preset's name alone; on one nozzle it converts", async () => {
  const files = [
    { filament_type: ["PLA", "TPU"] }, { filament_type: ["PLA", "TPU-AMS"] }, { filament_type: ["PLA", "PEBA"] },
    { filament_settings_id: [X1C, "Bambu TPU 95A HF @BBL X1C"], filament_type: undefined }, { filament_settings_id: [X1C, "My TPU"], filament_type: ["PLA", "PLA"] },
  ];
  for (const cfg of files) {
    await assert.rejects(h2d(project(cfg)), tpu, JSON.stringify(cfg));
    await h2d(project(cfg), "bambu-p1s");
  }
  await h2d(project({ filament_type: ["PLA", "PETG"] }));
});

test("flexible by its name, whatever the material says; the usual names are not", async () => {
  const flexible: Cfg[] = [...["NinjaFlex 85A", "Filaflex 82A", "Overture Soft 95A", "Soft PLA", "Shore 60 A", "PolyFlex TPU", "EasyFlex", "Reflex Flex 98A"].map((n) => ({ filament_settings_id: [X1C, n] })), ...["TPC", "TPR", "SEBS"].map((t) => ({ filament_type: ["PLA", t] })),
    { filament_settings_id: [X1C, "My red"], inherits_group: ["", "", "Generic TPU @BBL X1C", ""] }];
  for (const cfg of flexible) await assert.rejects(h2d(project(cfg)), tpu, JSON.stringify(cfg));
  for (const name of ["Bambu PLA Silk+ @BBL A1", "Generic PETG @BBL A1M 0.4 nozzle", "PolyTerra PLA @BBL X1C", "eSUN PLA+ 1.75", "Bambu PAHT-CF @BBL X1C", "Snapmaker PLA SnapSpeed", "Fiberon PA6-CF20", "Reflex Blue PLA", "Inflexible PLA", "PLA Soft Touch", "PLA Soft-Touch", "Generic PA6-CF 15A", "PETG 2.85A", "ABS Rubberized", "Bambu PETG Translucent @BBL P2S"])
    await h2d(project({ filament_settings_id: [X1C, name] }));
});

test("every filament preset of Bambu's for the H2D: refused only when it is flexible", async () => {
  const names = Object.keys((JSON.parse(readFileSync(new URL("./bambu-presets.json", import.meta.url), "utf8")) as Record<string, { filament: object }>)["Bambu Lab H2D 0.4 nozzle"].filament);
  const refused: string[] = [];
  for (const n of names) await h2d(project({ filament_settings_id: [X1C, `${n} @BBL X1C`] })).catch(() => refused.push(n));
  assert.ok(names.length > 50);
  assert.deepEqual(refused.filter((n) => !/TPU|TPE|PEBA/.test(n)), []);
});

test("a tower or a part where one nozzle can't go is said, also when the bed is the same size and nothing moves", async () => {
  const pro = { printer_model: "Bambu Lab H2D Pro", printable_area: ["0x0", "350x0", "350x320", "0x320"], nozzle_diameter: ["0.4", "0.4"] };
  const says = async (cfg: Cfg, part: Part = [150, 100, 20, 20]) => (await h2d(project(cfg, [part, [200, 100, 20, 20]]))).notes.filter((n) => /Tower|Plate/.test(n));
  assert.deepEqual(await says({ ...pro, wipe_tower_x: ["212"], wipe_tower_y: ["248"] }), []);
  assert.deepEqual(await says({ ...pro, wipe_tower_x: ["310"], wipe_tower_y: ["150"] }), ["warnTowerCheck"]);
  assert.deepEqual(await says({ ...pro, wipe_tower_x: ["212"], wipe_tower_y: ["248"] }, [2, 100, 20, 20]), ["warnPlateOff"]);
  assert.deepEqual(await says({ ...pro, wipe_tower_x: ["100"], wipe_tower_y: ["30"] }, [180, 295, 20, 20]), ["warnPlateOff"]);
  // A 60 mm tower from a 256 mm bed ends in the strip at the back.
  assert.deepEqual(await says({ prime_tower_width: "60", wipe_tower_x: ["165"], wipe_tower_y: ["220"] }), ["warnTowerCheck"]);
  // An H2D's own file keeps its own map of nozzles, and its places.
  assert.deepEqual(await says({ ...pro, printer_model: "Bambu Lab H2D", wipe_tower_x: ["310"], wipe_tower_y: ["150"] }, [2, 100, 20, 20]), []);
});

test("the other printer's AMS units don't come along", async () => {
  assert.ok(!("extruder_ams_count" in (await h2d(project({ extruder_ams_count: ["1#0|4#1"] }))).cfg));
});

test("a filament only the left nozzle may print says so, also without a preset of the H2D's", async () => {
  const { cfg: c } = await h2d(project({ filament_type: ["PET-CF", "PLA"], filament_settings_id: ["Mine", X1C] }));
  assert.deepEqual(c.filament_printable, ["1", "3"]);
});

test("models and tower stand where both nozzles reach, or the person is told", async () => {
  const machine = MACHINES["bambu-h2d"], K2 = { printer_model: "Creality K2 Plus", printable_area: ["0x0", "350x0", "350x350", "0x350"] };
  const cases: [Cfg, Part[]][] = [[{}, [[0, 0, 20, 20], [230, 230, 20, 20]]], [K2, [[5, 150, 60, 60]]], [K2, [[100, 325, 120, 20]]], [K2, [[30, 30, 290, 250]]], [{ ...K2, wipe_tower_x: ["180"], wipe_tower_y: ["300"] }, [[150, 150, 40, 40]]], [K2, [[2, 100, 340, 40]]]];
  for (const [i, [cfg, parts]] of cases.entries()) {
    const { at, notes, cfg: c } = await h2d(project(cfg, parts));
    const boxes = at.map(([x, y], k): Box4 => [x, y, x + parts[k][2], y + parts[k][3]]);
    const clear = (b: Box4) => b[0] >= 25 && b[2] <= 325 && b[1] >= 0 && b[3] <= 320 && !machine.excluded!.some((e) => reachesInto(e, b));
    if (i === 5) assert.ok(notes.includes("warnPlateOff"), "340 mm wide: neither nozzle reaches all of it");
    else assert.ok(boxes.every(clear), `${i}: ${JSON.stringify(boxes)}`);
    const x = Number(c.wipe_tower_x[0]), y = Number(c.wipe_tower_y[0]), w = Number(c.prime_tower_width);
    assert.ok(notes.includes("warnTowerCheck") || clear([x, y, x + w, y + w]), `${i}: tower ${x}, ${y}, ${notes}`);
  }
});
