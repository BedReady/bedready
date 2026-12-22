// The file's own pauses and colour changes next to a band swap's pauses, and layer heights keyed by id.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { analyzeThreeMF, cleanThreeMF, ThreeMFError } from "./convert";
import { encodeSolidPaint } from "./paint";
import { layerHeightsByPlace } from "./plate-heights";
import { bandStopsPreview, mergeOwnStops } from "./swap-pauses";

type Vector = { name: string; plan: string; own: string | null; plates: number[]; layerHeight: number; expect: object };
const vectors = JSON.parse(readFileSync(new URL("./own-stops-vectors.json", import.meta.url), "utf8")) as Vector[];
test("the vectors shared with Khayt are all here", () => assert.equal(vectors.length, 13));
for (const v of vectors) test(`own stops: ${v.name}`, () => assert.deepEqual(mergeOwnStops(v.plan, v.own, v.plates, v.layerHeight), v.expect));

const OWN = "Metadata/custom_gcode_per_layer.xml";
/** Five colours stacked 10 mm each: one manual swap on four heads, one layer below 40 mm. */
function banded(own: string, extra: Record<string, string> = {}): File {
  const verts: string[] = [];
  const tris: string[] = [];
  [1, 2, 3, 4, 5].forEach((s, i) => {
    const z = i * 10, b = i * 3;
    verts.push(`<vertex x="0" y="0" z="${z}"/><vertex x="10" y="0" z="${z}"/><vertex x="0" y="0" z="${z + 10}"/>`);
    tris.push(`<triangle v1="${b}" v2="${b + 1}" v3="${b + 2}" paint_color="${encodeSolidPaint(s)}"/>`);
  });
  const files: Record<string, string> = {
    "3D/3dmodel.model": `<?xml version="1.0"?><model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`,
    "Metadata/project_settings.config": JSON.stringify({ printer_model: "Snapmaker U1", layer_height: 0.2, filament_colour: ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF"] }),
    ...(own ? { [OWN]: `<custom_gcodes_per_layer><plate><plate_info id="1"/>${own}<mode value="MultiExtruder"/></plate></custom_gcodes_per_layer>` } : {}),
    ...extra,
  };
  return new File([zipSync(Object.fromEntries(Object.entries(files).map(([p, t]) => [p, strToU8(t)]))) as BlobPart], "a.3mf");
}
const swapped = async (own: string, extra?: Record<string, string>) => {
  const r = await cleanThreeMF(banded(own, extra), "u1", { bandSwap: true });
  const xml = strFromU8(unzipSync(new Uint8Array(await r.blob.arrayBuffer()))[OWN]);
  return { r, xml, stops: [...xml.matchAll(/<layer\b[^>]*>/g)].map((m) => m[0]) };
};

test("a band swap keeps the maker's pause and colour change, in height order", async () => {
  const plain = await swapped("");
  assert.deepEqual([plain.stops.length, plain.r.ownStops], [1, undefined], "nothing of its own: nothing to say");
  const s = await swapped(`<layer top_z="5" type="1" extruder="1" color="" extra="Put the magnet in" gcode="M601"/><layer top_z="7" type="0" extruder="5" color="#FF00FF" extra="" gcode="M600"/>`);
  assert.deepEqual(s.stops.map((t) => /top_z="([\d.]+)"/.exec(t)![1]), ["5", "7", "39.8"]);
  assert.match(s.stops[0], /extra="Put the magnet in"/);
  assert.match(s.stops[1], /type="0" extruder="1"/, "filament 5 shares head 1");
  assert.deepEqual(s.r.ownStops, { kept: 2, joined: [], lost: [] });
});

test("two stops on one layer become one, and the height is reported", async () => {
  const pause = await swapped(`<layer top_z="39.8" type="1" extruder="1" color="" extra="Magnet" gcode="M601"/>`);
  assert.equal(pause.stops.length, 1);
  assert.match(pause.stops[0], /extra="Magnet" gcode="M600"/);
  assert.deepEqual(pause.r.ownStops, { kept: 0, joined: ["39.8"], lost: [] });
  const colour = await swapped(`<layer top_z="39.8" type="0" extruder="1" color="" extra="" gcode="M600"/>`);
  assert.equal(colour.stops.length, 1);
  assert.match(colour.stops[0], /type="1"/, "the filament has to be swapped there");
  assert.deepEqual(colour.r.ownStops, { kept: 0, joined: [], lost: ["39.8"] });
});

test("what the page says before converting is what the conversion does", async () => {
  const own = `<layer top_z="5" type="1" extruder="1" color="" extra="Magnet" gcode="M601"/><layer top_z="39.8" type="0" extruder="1" color="" extra="" gcode="M600"/>`;
  const a = await analyzeThreeMF(banded(own));
  const bands = [1, 2, 3, 4, 5].map((state, i) => ({ state, z0: i * 10, z1: i * 10 + 10 }));
  assert.deepEqual(bandStopsPreview(bands, a.colors, 1, a.ownStops!), (await swapped(own)).r.ownStops);
  assert.equal((await analyzeThreeMF(banded(""))).ownStops, undefined);
});

test("every plate gets the swap pauses", async () => {
  const plate = (n: number) => `<plate><metadata key="plater_id" value="${n}"/></plate>`;
  const s = await swapped("", { "Metadata/model_settings.config": `<config>${plate(1)}${plate(2)}</config>` });
  assert.deepEqual([...s.xml.matchAll(/<plate_info id="(\d)"\/>\s*<layer top_z="39.8"/g)].map((m) => m[1]), ["1", "2"]);
});

const HEIGHTS = "Metadata/layer_heights_profile.txt";
const V2 = "layer_heights_profile_format_version=2\n";
const curve = (n: number) => `0.000000;0.${n};1.000000;0.${n};2.000000;0.${n}`;
const root = (items: string) => `<?xml version="1.0"?><model unit="millimeter" xmlns:p="p"><resources>${[2, 4, 6].map((i) => `<object id="${i}" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="9"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>`).join("")}</resources><build>${items}</build></model>`;
const BUILD = `<item objectid="6"/><item objectid="2"/><item objectid="4"/><item objectid="2"/>`;
const project = (items = BUILD) => new File([zipSync({
  "3D/3dmodel.model": strToU8(root(items)),
  "Metadata/project_settings.config": strToU8(JSON.stringify({ printer_model: "Snapmaker U1", layer_height: "0.2", filament_colour: ["#FF0000"], filament_type: ["PLA"] })),
  [HEIGHTS]: strToU8(`${V2}object_id=2|${curve(12)}\nobject_id=4|${curve(28)}\n`),
}) as BlobPart], "h.3mf");
const heightsIn = async (target: "u1" | "bambu-a1", file = project()) =>
  strFromU8(unzipSync(new Uint8Array(await (await cleanThreeMF(file, target)).blob.arrayBuffer()))[HEIGHTS]);

test("Snapmaker's layer heights are written by position, which every slicer and every version of its own reads", async () => {
  for (const target of ["bambu-a1", "u1"] as const)
    assert.equal(await heightsIn(target), `object_id=2|${curve(12)}\nobject_id=3|${curve(28)}\n`, target);
});

test("one number for two objects: stopped, not guessed", async () => {
  const twice = project(`<item objectid="2" p:path="/3D/a.model"/><item objectid="2" p:path="/3D/b.model"/>`);
  await assert.rejects(heightsIn("bambu-a1", twice), (e) => e instanceof ThreeMFError && e.code === "unclear_heights");
});

test("heights already by position are left as they are; an object that isn't placed has none", () => {
  const old = `object_id=1|${curve(12)}\n`;
  assert.equal(layerHeightsByPlace(old, root(BUILD)), old);
  assert.equal(layerHeightsByPlace(`${V2}object_id=9|${curve(12)}\nobject_id=6|${curve(28)}\n`, root(BUILD)), `object_id=1|${curve(28)}\n`);
});
