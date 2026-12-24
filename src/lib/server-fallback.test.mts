import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { workerFailure } from "./chunk-reload";
import { ThreeMFError } from "./convert";
import { memoryMayHelp, SERVER_FALLBACK, SERVER_UPLOAD_MAX_BYTES, serverMayTake, serverOffAnswer } from "./server-fallback";

test("the server is on; switched off, it is offered for nothing", () => {
  assert.equal(SERVER_FALLBACK, true);
  assert.equal(serverMayTake(1000, false), true);
  assert.equal(serverMayTake(1000, false, false), false);
});

test("never with swap pauses, nor over the upload limit", () => {
  assert.equal(serverMayTake(1000, false, true), true);
  assert.equal(serverMayTake(1000, true, true), false);
  assert.equal(serverMayTake(SERVER_UPLOAD_MAX_BYTES + 1, false, true), false);
});

test("more memory is advised for a browser that gave up, not for a file we refused or could not read", () => {
  for (const e of [new RangeError("Array buffer allocation failed"), new Error("Out of memory")]) assert.equal(memoryMayHelp(e), true, e.message);
  for (const e of [new ThreeMFError("unclear_filaments", 0, 0), new ThreeMFError("too_large", 300, 200), new SyntaxError("Unexpected token"), new Error("invalid zip data"), workerFailure({}), workerFailure({ message: "Uncaught NetworkError: Failed to execute 'importScripts' on 'WorkerGlobalScope': The script at 'https://x/a.js' failed to load." })]) assert.equal(memoryMayHelp(e), false, e.message);
});

test("the page asks this file before it offers the server, and never sends the swap option", () => {
  const page = readFileSync(new URL("../app/[locale]/(converter)/convert/page.tsx", import.meta.url), "utf8");
  assert.match(page, /serverCanTake = !!file && serverMayTake\(file\.size, swapPauses \|\| bandSwap\)/);
  assert.match(page, /async function serverConvert\(\) \{\s*if \(!file \|\| !serverCanTake\) return;/);
  assert.doesNotMatch(page, /swapPauses: swapPauses \? "1"/);
  assert.match(page, /serverMayHelp = serverCanTake && memoryHelps && wanted === "u1" && !lostParts;/);
});

test("switched off, a page still open is told to reload; no other call is touched", () => {
  assert.match(serverOffAnswer("/api/convert", false)!.error, /^Please reload this page/);
  assert.equal(serverOffAnswer("/api/convert"), undefined);
  for (const p of ["/api/convert-count", "/api/report-conversion", "/api/waitlist", "/api/v1/designs", "/convert"]) assert.equal(serverOffAnswer(p, false), undefined, p);
});

test("a worker that ran and died without a word may be out of memory; one whose script is missing isn't", () => {
  assert.equal(memoryMayHelp(workerFailure({ message: "" })), true);
  assert.equal(memoryMayHelp(workerFailure({ message: "Array buffer allocation failed" })), true);
  assert.equal(memoryMayHelp(workerFailure({})), false);
});
