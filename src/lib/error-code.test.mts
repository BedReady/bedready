import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { errorCode, failReason, siteVersion } from "./error-code.ts";
import { workerFailure } from "./chunk-reload.ts";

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

test("wiring: the converter's failure event sends a reason and the version, not the message", () => {
  const page = readFileSync(new URL("../app/[locale]/(converter)/convert/page.tsx", import.meta.url), "utf8");
  const fn = page.slice(page.indexOf("function trackFail"), page.indexOf("function trackFail") + 400);
  assert.match(fn, /reason: failReason\(e\), version: siteVersion\(\)/);
  assert.doesNotMatch(fn, /\.message/);
});

test("errorCode: the converter's typed errors report their own code", async () => {
  const { ThreeMFError } = await import("./convert.ts");
  assert.equal(errorCode(new ThreeMFError("looks_like_zip_bomb", 60, 0)), "looks_like_zip_bomb");
  assert.equal(errorCode(new ThreeMFError("expands_too_large", 900, 800)), "expands_too_large");
});

test("failReason: tells apart what the page knows for sure, and guesses nothing", async () => {
  const { ThreeMFError } = await import("./convert.ts");
  const named = (name: string, message = "") => Object.assign(new Error(message), { name });
  for (const [e, reason] of [
    [workerFailure({}), "script_missing"], // the worker's own script never came
    [workerFailure({ message: "Uncaught NetworkError: Failed to execute 'importScripts' on 'WorkerGlobalScope': The script at 'https://x/a.js' failed to load." }), "script_missing"],
    [named("ChunkLoadError", "Loading chunk 12 failed."), "script_missing"],
    [workerFailure({ message: "" }), "worker_crashed"],
    [workerFailure({ message: "Uncaught TypeError: x is undefined" }), "worker_crashed"],
    [workerFailure({ message: "Uncaught RangeError: Array buffer allocation failed" }), "out_of_memory"],
    [new RangeError("Array buffer allocation failed"), "out_of_memory"],
    [new ThreeMFError("too_large", 300, 200), "too_large"], // a limit of ours, not the browser's memory
    [new Error("Cannot read properties of undefined"), "error"], // what the worker answers with
    [named("NotReadableError"), "notreadableerror"],
    [named("JaneDoePart"), "unknown"],
    [Object.assign(new Error("x"), { code: "jane_doe" }), "unknown"],
    ["x", "unknown"], [undefined, "unknown"],
  ] as const) assert.equal(failReason(e), reason, String(e));
});

test("failReason knows every code of the converter's typed errors", () => {
  const src = readFileSync(new URL("./convert.ts", import.meta.url), "utf8");
  const codes = [...src.match(/type ThreeMFErrorCode = ([^;]+);/)![1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
  assert.ok(codes.length >= 9);
  for (const code of codes) assert.equal(failReason(Object.assign(new Error("x"), { code })), code);
});

test("siteVersion: the page's own commit, or unknown", () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "document");
  const at = (version?: string) => { Object.defineProperty(globalThis, "document", { value: { documentElement: { dataset: { version } } }, configurable: true }); return siteVersion(); };
  try { assert.deepEqual([at("922fae1"), at(), at(""), at("Jane Doe")], ["922fae1", "unknown", "unknown", "unknown"]); }
  finally { if (had) Object.defineProperty(globalThis, "document", had); else delete (globalThis as { document?: unknown }).document; }
  assert.equal(siteVersion(), "unknown");
  assert.match(readFileSync(new URL("../app/[locale]/layout.tsx", import.meta.url), "utf8"), /data-version=\{process\.env\.VERCEL_GIT_COMMIT_SHA\?\.slice\(0, 7\)\}/);
});
