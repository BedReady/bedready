// iPhone HEIC photos failed on the image tools with a generic error (Dev Hub review, 2026-12-03). Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { heicBrand, isHeic, looksHeic } from "./heic.ts";

const head = (brand: string) => new Uint8Array([0, 0, 0, 24, ...[..."ftyp" + brand].map((c) => c.charCodeAt(0))]);
test("HEIC by brand: heic/heix/mif1 yes; a JPEG, a PNG, an MP4 (isom) no", () => {
  assert.ok(heicBrand(head("heic")) && heicBrand(head("heix")) && heicBrand(head("mif1")));
  assert.ok(!heicBrand(head("isom")) && !heicBrand(head("mp42")));
  assert.ok(!heicBrand(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])));
  assert.ok(!heicBrand(new Uint8Array([0x89, 0x50, 0x4e, 0x47])));
});
test("HEIC by type or name, including Windows Chrome's empty type", () => {
  assert.ok(looksHeic({ type: "image/heic", name: "x" }));
  assert.ok(looksHeic({ type: "", name: "IMG_0042.HEIC" }));
  assert.ok(!looksHeic({ type: "image/jpeg", name: "a.jpg" }));
});
test("isHeic reads the content when the name and type say nothing", async () => {
  const f = new File([head("heic"), new Uint8Array(32)], "photo", { type: "" });
  assert.equal(await isHeic(f), true);
  const g = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])], "photo", { type: "" });
  assert.equal(await isHeic(g), false);
});
