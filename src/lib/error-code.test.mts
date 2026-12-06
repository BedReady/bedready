import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { errorCode } from "./error-code.ts";

test("errorCode: a fixed code, never the file's text", () => {
  let json: unknown;
  try { JSON.parse('{"printer_model": "My secret printer"'); } catch (e) { json = e; }
  assert.equal(errorCode(json), "bad_json");
  assert.equal(errorCode(new Error("This looks like an already-sliced G-code file, not an editable 3D model.")), "sliced_gcode");
  assert.equal(errorCode(new Error("This .3mf declares 900 filament colours — too many to process (looks malformed).")), "too_many_colours");
  assert.equal(errorCode(new Error("invalid zip data")), "bad_zip");
  assert.equal(errorCode(new TypeError("Cannot read properties of undefined (reading 'Jane Doe part')")), "typeerror");
  assert.equal(errorCode("x"), "unknown");
  for (const e of [json, new Error("anything at all about Jane's model")]) assert.match(errorCode(e), /^[a-z_]+$/);
});

test("wiring: the converter's failure event sends errorCode, not the message", () => {
  const page = readFileSync(new URL("../app/[locale]/(converter)/convert/page.tsx", import.meta.url), "utf8");
  const fn = page.slice(page.indexOf("function trackFail"), page.indexOf("function trackFail") + 400);
  assert.match(fn, /errorCode\(e\)/);
  assert.doesNotMatch(fn, /\.message/);
});

test("errorCode: the converter's typed errors report their own code", async () => {
  const { ThreeMFError } = await import("./convert.ts");
  assert.equal(errorCode(new ThreeMFError("looks_like_zip_bomb", 60, 0)), "looks_like_zip_bomb");
  assert.equal(errorCode(new ThreeMFError("expands_too_large", 900, 800)), "expands_too_large");
});
