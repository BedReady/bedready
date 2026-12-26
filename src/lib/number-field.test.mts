// The /image size and thickness fields reset on every keystroke: typing "150" went "1" → 20. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { commitNumber, liveNumber, readNumber, stepNumber } from "./number-field.ts";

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
test("one separator is the decimal mark, comma or point, in Latin, Arabic, Persian and full-width digits", () => {
  for (const raw of ["1,5", "1.5", " 1,5 ", "1٫5", "١٫٥", "١,٥", "١.٥", "١،٥", "۱٫۵", "１．５", "１，５", "\u200f1,5", "+1.5", "01,50"]) assert.equal(readNumber(raw), 1.5, raw);
  assert.equal(readNumber(",5"), 0.5);
  assert.equal(readNumber("١٥٠"), 150);
  assert.equal(readNumber("1,500"), 1.5); // never thousands
  assert.equal(readNumber("-2"), -2);
});
test("two separators, or no plain number: nothing is guessed, the last good value stays", () => {
  for (const raw of ["1,5,2", "1.5.2", "1.500,5", "1,500.5", "1,,5", "١٫٥٫٢", "1٬500", ",", ".", "", " ", "abc", "1 5", "1e2", "0x10", "5 mm", "--1", "Infinity"]) {
    assert.equal(readNumber(raw), null, raw);
    assert.equal(commitNumber(raw, { min: 1, max: 10 }, 2.4), 2.4, raw);
  }
});
test("the arrow keys go to the next step counted from the smallest value, and stop at the limits", () => {
  const T = { min: 1, max: 10 }, W = { min: 0.4, max: 5 };
  assert.deepEqual([stepNumber(2.4, 1, 0.2, T), stepNumber(2.4, -1, 0.2, T), stepNumber(2.5, 1, 0.2, T), stepNumber(2.5, -1, 0.2, T)], [2.6, 2.2, 2.6, 2.4]);
  assert.deepEqual([stepNumber(0.8, 1, 0.1, W), stepNumber(0.4, -1, 0.1, W), stepNumber(5, 1, 0.1, W), stepNumber(100, 1, 1, { min: 10, max: 270 })], [0.9, 0.4, 5, 101]);
  let v = 0.4; for (let i = 0; i < 46; i++) v = stepNumber(v, 1, 0.1, W);
  assert.equal(v, 5);
});
test("every number box goes through components/NumberField: the browser's own drops a comma it does not expect", () => {
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const f = join(d, e); if (statSync(f).isDirectory()) walk(f); else if (/\.(tsx?|html)$/.test(f)) files.push(f); } };
  walk("src"); walk("extension/src");
  const own = files.filter((f) => /type(=|:)\s*["'{]*number\b["'}]/.test(readFileSync(f, "utf8")));
  assert.deepEqual(own, []);
});
