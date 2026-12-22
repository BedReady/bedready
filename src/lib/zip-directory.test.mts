// A zip written in one pass gives an entry's size after its data, marked "PK\x07\x08". A streaming reader
// that looks for the marker stops early when the data holds the same four bytes by chance, as a real
// 7 MB .3mf did (2026-12-22). boundedUnzip reads the zip's own directory instead. Synthetic files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync, zipSync, strToU8, strFromU8 } from "fflate";
import { boundedUnzip, zipDirectory } from "./paint.ts";
import { cleanThreeMF } from "./convert.ts";

type E = { name: string; data: Uint8Array; method?: 0 | 8; level?: 0 | 6 };
const le = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => Math.floor(n / 2 ** (8 * i)) % 256);
const cat = (...p: (Uint8Array | number[])[]) => Uint8Array.from(p.flatMap((x) => Array.from(x)));
/** A zip whose sizes come after the data, as Bambu Studio's newer exports write it. */
function onePass(entries: E[], o: { zip64?: boolean; comment?: string; claim?: (i: number, at: number) => number } = {}) {
  let body: Uint8Array = new Uint8Array(0), dir: Uint8Array = new Uint8Array(0);
  entries.forEach(({ name, data, method = 8, level = 0 }, i) => {
    const n = strToU8(name), z = method === 8 ? deflateSync(data, { level }) : data, at = o.claim?.(i, body.length) ?? body.length;
    const sizes = o.zip64 ? [...le(0xffffffff, 4), ...le(0xffffffff, 4)] : [...le(z.length, 4), ...le(data.length, 4)];
    const extra = o.zip64 ? [...le(1, 2), ...le(16, 2), ...le(data.length, 8), ...le(z.length, 8)] : [];
    body = cat(body, le(0x04034b50, 4), le(20, 2), le(0x808, 2), le(method, 2), le(0, 16), le(n.length, 2), le(0, 2), n, z, le(0x08074b50, 4), le(0, 4), le(z.length, 4), le(data.length, 4));
    dir = cat(dir, le(0x02014b50, 4), le(20, 2), le(20, 2), le(0x808, 2), le(method, 2), le(0, 8), sizes, le(n.length, 2), le(extra.length, 2), le(0, 10), le(at, 4), n, extra);
  });
  const c = strToU8(o.comment ?? "");
  return cat(body, dir, le(0x06054b50, 4), le(0, 4), le(entries.length, 2), le(entries.length, 2), le(dir.length, 4), le(body.length, 4), le(c.length, 2), c);
}
const marker = Uint8Array.from([0x50, 0x4b, 7, 8]);
const tricky = cat(strToU8("before "), marker, strToU8(" and quite a bit more after the marker"));
const read = (z: Uint8Array) => boundedUnzip(z, 1e9).out;

test("data that holds the size marker by chance is read whole, compressed or stored", () => {
  for (const method of [8, 0] as const) {
    const z = onePass([{ name: "a.bin", data: tricky, method }, { name: "b.txt", data: strToU8("next") }]);
    const out = read(z);
    assert.deepEqual(out["a.bin"], tricky, `method ${method}`);
    assert.equal(strFromU8(out["b.txt"]), "next");
  }
});

test("the other two zip markers, a comment and 64-bit sizes are read too", () => {
  for (const last of [[3, 4], [1, 2]]) {
    const data = cat(strToU8("x"), [0x50, 0x4b, ...last], strToU8("y".repeat(60)));
    assert.deepEqual(read(onePass([{ name: "a", data }]))["a"], data);
  }
  assert.deepEqual(read(onePass([{ name: "a", data: tricky }], { zip64: true, comment: "made by a test" }))["a"], tricky);
});

test("a converted project keeps a model whose data holds the marker", async () => {
  const model = `<?xml version="1.0"?><model unit="millimeter"><!-- PK\x07\x08 --><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="5" y="0" z="0"/><vertex x="0" y="5" z="0"/><vertex x="0" y="0" z="5"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const r = await cleanThreeMF(new File([onePass([{ name: "3D/3dmodel.model", data: strToU8(model) }]) as BlobPart], "x.3mf"), "u1");
  assert.ok(r.blob.size > 0);
});

test("the limits hold whatever the directory says", () => {
  const big = new Uint8Array(3_000_000);
  const z = zipSync({ "a": big, "b": big });
  assert.ok(zipDirectory(z));
  assert.equal(boundedUnzip(z, 4_000_000).overflow, true);
  assert.equal(boundedUnzip(z, 1e9, () => 1_000_000).entryOverflow?.name, "a");
  assert.equal(boundedUnzip(z, 1e9, undefined, undefined, { max: 100, minBytes: 1_000_000 }).ratioOverflow?.name, "a");
  // A claimed size of 16 bytes buys nothing: the bytes that come out are counted.
  const lie = z.slice(), d = new DataView(lie.buffer);
  for (let o = 0; o + 46 < lie.length; o++) if (d.getUint32(o, true) === 0x02014b50) d.setUint32(o + 24, 16, true);
  assert.equal(boundedUnzip(lie, 4_000_000).overflow, true);
});

test("a directory that points at the same data again and again is not followed", () => {
  const data = strToU8("z".repeat(500));
  const entries = Array.from({ length: 30 }, (_, i) => ({ name: `e${i}`, data: i ? new Uint8Array(0) : data }));
  const z = onePass(entries, { claim: () => 0 });
  // Each entry now claims the first one's 500 bytes.
  const d = new DataView(z.buffer);
  for (let o = 0; o + 46 < z.length; o++) if (d.getUint32(o, true) === 0x02014b50) d.setUint32(o + 20, 505, true);
  assert.equal(zipDirectory(z), null);
});

test("no directory, or a damaged one: streamed as before", () => {
  const z = zipSync({ "a.txt": strToU8("hello") });
  assert.equal(zipDirectory(z.subarray(0, z.length - 5)), null);
  assert.equal(zipDirectory(strToU8("not a zip")), null);
  assert.deepEqual(read(strToU8("not a zip, and long enough to look at properly")), {});
  const bad = z.slice();
  bad[bad.length - 6] = 0xff; // the directory's place, now wrong
  assert.equal(zipDirectory(bad), null);
  assert.equal(strFromU8(read(bad)["a.txt"]), "hello");
});
