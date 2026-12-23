/** Swapping filament by height when supports, walls or infill have a filament of their own: Khayt's cases, run on this converter. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { analyzeThreeMF, cleanThreeMF } from "./convert.ts";
import { encodeSolidPaint } from "./paint.ts";
import { bandSpoolsStay } from "./swap-pauses.ts";

type Settings = Record<string, unknown>;
type Case = { name: string; bands: number[]; project: Settings; object: Settings; part: Settings; range: Settings; blocked: boolean };
const cases = JSON.parse(readFileSync(new URL("./band-own-filament-vectors.json", import.meta.url), "utf8")) as Case[];
/** Khayt refuses this one to be safe. Both slicers ignore a filament named by a height range on a painted model, though not its
 *  infill density (Snapmaker Orca 2.4.3 and OrcaSlicer 2.5.4, sliced 2026-12-24), so the swap is right here. */
const RANGE = "own infill filament over a height range";

const tags = (o: Settings) => Object.entries(o).map(([k, v]) => `<metadata key="${k}" value="${v}"/>`).join("");
function painted(v: Pick<Case, "bands" | "project" | "object" | "part" | "range">, more: Record<string, string> = {}): File {
  const vs: string[] = [], ts: string[] = [];
  v.bands.forEach((s, i) => {
    const z = i * 10, b = i * 3;
    vs.push(`<vertex x="0" y="0" z="${z}"/><vertex x="10" y="0" z="${z}"/><vertex x="0" y="0" z="${z + 10}"/>`);
    ts.push(`<triangle v1="${b}" v2="${b + 1}" v3="${b + 2}" paint_color="${encodeSolidPaint(s)}"/>`);
  });
  const range = Object.entries(v.range).map(([k, x]) => `<option opt_key="${k}">${x}</option>`).join("");
  const files: Record<string, string> = {
    "3D/3dmodel.model": `<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>${vs.join("")}</vertices><triangles>${ts.join("")}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`,
    "Metadata/project_settings.config": JSON.stringify({ printer_model: "Snapmaker U1", layer_height: "0.2", initial_layer_print_height: "0.2", filament_colour: ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF"], ...v.project }),
    "Metadata/model_settings.config": `<config><object id="1"><metadata key="extruder" value="1"/>${tags(v.object)}<part id="1" subtype="normal_part">${tags(v.part)}</part></object></config>`,
    ...(range ? { "Metadata/layer_config_ranges.xml": `<objects><object id="1"><range min_z="0" max_z="50">${range}</range></object></objects>` } : {}),
    ...more,
  };
  return new File([zipSync(Object.fromEntries(Object.entries(files).map(([k, x]) => [k, strToU8(x)]))) as BlobPart], "a.3mf");
}

test("a swap is offered and made only when no filament of its own would print from the wrong spool", async () => {
  assert.equal(cases.length, 18);
  for (const v of cases) {
    const blocked = v.blocked && v.name !== RANGE, file = painted(v), a = await analyzeThreeMF(file);
    assert.equal(bandSpoolsStay(a.bandPlan!, 1, a.features ?? []), !blocked, `${v.name}: the page`);
    assert.equal((await cleanThreeMF(file, "u1", { mode: "preserve", bandSwap: true })).swaps.length > 0, !blocked, `${v.name}: the file`);
  }
});

test("uneven layers OrcaSlicer would drop are said: only when our first layer is not the height profile's", async () => {
  const none = { bands: [1, 2], project: {}, object: {}, part: {}, range: {} };
  const notes = async (profile: string, mode: "preserve" | "stamp", more = {}) => (await cleanThreeMF(painted(none, profile ? { "Metadata/layer_heights_profile.txt": profile } : {}), "u1", { mode, ...more })).retargetNotes?.includes("warnLayersMayGo") ?? false;
  const own = "object_id=1|0;0.2;0.2;0.2;10;0.1;20;0.28\n";
  assert.equal(await notes(own, "stamp"), true);
  assert.equal(await notes(own, "preserve"), false, "the file keeps its own first layer");
  assert.equal(await notes(own.replace("0;0.2;0.2;0.2", "0;0.25;0.25;0.25"), "stamp"), false, "the U1 profile's first layer");
  assert.equal(await notes("", "stamp"), false, "even layers");
  assert.equal(await notes(own, "stamp", { vlhGuard: "keep-prime-tower" }), false, "the heights were left out, and the page says that");
});
