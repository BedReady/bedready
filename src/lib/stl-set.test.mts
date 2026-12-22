// Several STLs / a Printables ZIP into one multicolour 3MF (Dev Hub item 3, 2026-12-03). Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { stlsFromZip, stlSetTo3MF } from "./stl-set.ts";
import { stlTo3MF } from "./stl.ts";
import { analyzeThreeMF, cleanThreeMF } from "./convert.ts";

/** An ASCII STL box from (x0,y0,z0) to (x1,y1,z1). */
function boxStl(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Uint8Array {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const facets = f.map((t) => `facet normal 0 0 0\n outer loop\n${t.map((i) => `  vertex ${v[i].join(" ")}`).join("\n")}\n endloop\nendfacet`).join("\n");
  return strToU8(`solid box\n${facets}\nendsolid box\n`);
}
const SLOTS = ["#202020", "#C21807", "#1F4FD8", "#F5F5F5"];

test("a Printables ZIP gives its STLs in name order; images, __MACOSX and ._ files are skipped", () => {
  const z = zipSync({
    "model/part10.stl": boxStl(0, 0, 0, 1, 1, 1), "model/part2.stl": boxStl(0, 0, 0, 1, 1, 1),
    "model/photo.jpg": strToU8("x"), "__MACOSX/model/._part2.stl": strToU8("x"), "model/README.pdf": strToU8("x"),
  });
  assert.deepEqual(stlsFromZip(z).map((p) => p.name), ["part2", "part10"]);
});
test("keep: a set designed to fit keeps its relative positions, and each part is on its slot", async () => {
  // A base 40×40×3 and a cap 20×20 on top of it at x 10..30, both offset far from the origin.
  const parts = [{ name: "base", bytes: boxStl(100, 100, 50, 140, 140, 53) }, { name: "cap", bytes: boxStl(110, 110, 53, 130, 130, 55) }];
  const bytes = stlSetTo3MF(parts, [0, 1], SLOTS, "keep", "set")!;
  const e = unzipSync(bytes);
  const ms = strFromU8(e["Metadata/model_settings.config"]);
  assert.deepEqual([...ms.matchAll(/<part[\s\S]*?key="extruder" value="(\d+)"/g)].map((m) => m[1]), ["1", "2"]);
  const mesh = strFromU8(e["3D/Objects/object_1.model"]);
  const zs = [...mesh.matchAll(/z="([^"]+)"/g)].map((m) => +m[1]);
  assert.equal(Math.min(...zs), 0, "lifted to the bed");
  assert.equal(Math.max(...zs), 5, "the cap still sits on the base");
  // The converter reads it as a two-colour project, and converts it for another printer.
  const f = new File([bytes], "set.3mf");
  const a = await analyzeThreeMF(f);
  assert.equal(a.colors.length >= 2, true);
  const r = await cleanThreeMF(f, "bambu-x1c");
  assert.ok(r.blob.size > 0);
});
test("row: unrelated parts are laid side by side, 5 mm apart, each on the bed", () => {
  const parts = [{ name: "a", bytes: boxStl(0, 0, 0, 10, 10, 10) }, { name: "b", bytes: boxStl(0, 0, 0, 10, 10, 10) }];
  const e = unzipSync(stlSetTo3MF(parts, [0, 2], SLOTS, "row")!);
  const xs = [...strFromU8(e["3D/Objects/object_1.model"]).matchAll(/x="([^"]+)"/g)].map((m) => +m[1]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [0, 25]);
});
test("nothing parseable gives null", () => {
  assert.equal(stlSetTo3MF([{ name: "x", bytes: strToU8("not an stl") }], [0], SLOTS, "keep"), null);
});
test("a part whose STL cannot be read is named, not dropped in silence", () => {
  const parts = [{ name: "a", bytes: boxStl(0, 0, 0, 10, 10, 10) }, { name: "b", bytes: strToU8("not an stl") }, { name: "c", bytes: boxStl(0, 0, 0, 10, 10, 10) }];
  const unreadable: string[] = [];
  assert.ok(stlSetTo3MF(parts, [0, 1, 2], SLOTS, "row", "set", unreadable));
  assert.deepEqual(unreadable, ["b"]);
});
test("a ZIP of 20 STLs gives all 20 names, so the page can say which did not fit", () => {
  const z = zipSync(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}.stl`, boxStl(0, 0, 0, 1, 1, 1)])));
  assert.equal(stlsFromZip(z).length, 20);
});
test("an STL with no triangles is an error, not an empty 3MF", () => {
  assert.throws(() => stlTo3MF(new Uint8Array(84)), /no triangles|unrecognized/);
  assert.throws(() => stlTo3MF(strToU8("solid x\nfacet normal 0 0 0\n")), /no triangles|unrecognized/);
});
