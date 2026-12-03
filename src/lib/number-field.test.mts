// The /image size and thickness fields reset on every keystroke: typing "150" went "1" → 20. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { commitNumber, liveNumber } from "./number-field.ts";

const SIZE = { min: 20, max: 250 };
test("typing 150 into the size field: each keystroke keeps the last valid value, the last one is 150", () => {
  // "1" and "15" are below 20: the value stays (null = keep), nothing is clamped mid-typing.
  assert.deepEqual(["1", "15", "150"].map((r) => liveNumber(r, SIZE)), [null, null, 150]);
});
test("commit clamps into range, and an empty or non-number entry keeps the previous value", () => {
  assert.equal(commitNumber("15", SIZE, 100), 20);
  assert.equal(commitNumber("900", SIZE, 100), 250);
  assert.equal(commitNumber("", SIZE, 100), 100);
  assert.equal(commitNumber("abc", SIZE, 100), 100);
  assert.equal(commitNumber("2.4", { min: 1, max: 10 }, 3), 2.4);
});
test("thickness: decimals type through (\"2.\" keeps the value, \"2.6\" sets it)", () => {
  assert.deepEqual(["2", "2.", "2.6"].map((r) => liveNumber(r, { min: 1, max: 10 })), [2, 2, 2.6]);
});
test("no number input clamps inside its onChange (that is what made the size field untypable)", () => {
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const f = join(d, e); if (statSync(f).isDirectory()) walk(f); else if (f.endsWith(".tsx")) files.push(f); } };
  walk("src");
  const bad = files.filter((f) => /type="number"[^>]*onChange=\{[^}]*Math\.(max|min)\(/.test(readFileSync(f, "utf8")));
  assert.deepEqual(bad, [], "use components/NumberField (clamps on blur/Enter)");
});
