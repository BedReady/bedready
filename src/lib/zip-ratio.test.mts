// The zip-bomb guard by compression ratio (2026-12 privacy/security review, item 6). Real .3mf files were
// measured first (382 files, 1,462 entries over 1 MB, Dec 2026): the most compressible entry is 12.1×,
// none over 50 MB passes 20×. The guard refuses past 100× and 50 MB. No real data is committed: the
// largest real sizes are checked as numbers, and the streaming path with generated archives.
import test from "node:test";
import assert from "node:assert/strict";
import { zipSync } from "fflate";
import { exceedsRatio, ratioBase, ZIP_BOMB_RATIO, MAX_PREVIEW_INFLATED } from "./paint.ts";
import { safeUnzip, ThreeMFError } from "./convert.ts";

const MB = 1024 * 1024;

test("must pass: the largest real entries, by their measured sizes and ratios", () => {
  for (const [inflatedMB, ratio, what] of [
    [168, 12.1, "most compressible real entry"],
    [416, 9.5, "the common 416 MB object_1.model (44 MB file)"],
    [118, 3, "largest non-text entry"],
    [75, 10.3, "a 75 MB entry at 10.3×"],
  ] as const) {
    const inflated = inflatedMB * MB, compressed = inflated / ratio;
    assert.equal(exceedsRatio(inflated, ratioBase(compressed, 200 * MB), ZIP_BOMB_RATIO), false, what);
  }
  assert.ok(790 * MB < MAX_PREVIEW_INFLATED, "a ~790 MB total is still under the unchanged 800 MB cap");
});

test("must fail: a bomb, whatever its header claims", () => {
  assert.equal(exceedsRatio(60 * MB, 60 * 1024, ZIP_BOMB_RATIO), true, "60 MB from 60 KB (1000×)");
  // A header claiming a huge compressed size is clamped to the archive: 150 MB out of a 1 MB file.
  assert.equal(exceedsRatio(150 * MB, ratioBase(10_000 * MB, 1 * MB), ZIP_BOMB_RATIO), true);
  // Small entries never trip it, however compressible (an all-zero thumbnail is fine).
  assert.equal(exceedsRatio(40 * MB, 1, ZIP_BOMB_RATIO), false);
});

test("streaming: a 60 MB all-zero entry is refused as a zip bomb, early", () => {
  const z = zipSync({ "3D/3dmodel.model": new Uint8Array(60 * MB) }, { level: 9 });
  assert.ok(z.length < 1 * MB, `the bomb is ${z.length} bytes`);
  assert.throws(() => safeUnzip(z), (e: unknown) => e instanceof ThreeMFError && e.code === "looks_like_zip_bomb");
});

test("streaming: a 60 MB entry at a real model's ratio (~10×) still opens", () => {
  // The shape real 3MF model XML has — vertex lines with random coordinates — which deflate packs to
  // about what real models reach (measured 9–12×).
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  let n = 0, x = 12345;
  const rnd = () => ((x = (x * 1103515245 + 12345) >>> 0) / 4294967296);
  while (n < 60 * MB) {
    let block = "";
    for (let k = 0; k < 2000; k++) block += `<vertex x="${(rnd() * 200 - 100).toFixed(4)}" y="${(rnd() * 200 - 100).toFixed(4)}" z="${(rnd() * 50).toFixed(4)}"/>\n`;
    const b = enc.encode(block);
    parts.push(b);
    n += b.length;
  }
  const u = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { u.set(p, o); o += p.length; }
  const z = zipSync({ "3D/3dmodel.model": u }, { level: 6 });
  const r = n / z.length;
  assert.ok(r > 2 && r < 30, `generated ratio ${r.toFixed(1)}× should be model-like`);
  const out = safeUnzip(z);
  assert.equal(out["3D/3dmodel.model"].length, n);
});
