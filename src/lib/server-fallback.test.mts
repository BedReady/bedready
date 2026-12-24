import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ThreeMFError } from "./convert";
import { memoryMayHelp, SERVER_FALLBACK, SERVER_UPLOAD_MAX_BYTES, serverMayTake, serverOffAnswer } from "./server-fallback";

test("the server is off, with and without swap pauses", () => {
  assert.equal(SERVER_FALLBACK, false);
  assert.equal(serverMayTake(1000, false), false);
  assert.equal(serverMayTake(1000, true), false);
});

test("once it is back on: never with swap pauses, nor over the upload limit", () => {
  assert.equal(serverMayTake(1000, false, true), true);
  assert.equal(serverMayTake(1000, true, true), false);
  assert.equal(serverMayTake(SERVER_UPLOAD_MAX_BYTES + 1, false, true), false);
});

test("more memory is advised for a browser that gave up, not for a file we refused or could not read", () => {
  for (const e of [new RangeError("Array buffer allocation failed"), new Error("convert worker error"), new Error("Out of memory")]) assert.equal(memoryMayHelp(e), true, e.message);
  for (const e of [new ThreeMFError("unclear_filaments", 0, 0), new ThreeMFError("too_large", 300, 200), new SyntaxError("Unexpected token"), new Error("invalid zip data")]) assert.equal(memoryMayHelp(e), false, e.message);
});

test("the page asks this file before it offers the server, and never sends the swap option", () => {
  const page = readFileSync(new URL("../app/[locale]/(converter)/convert/page.tsx", import.meta.url), "utf8");
  assert.match(page, /serverCanTake = !!file && serverMayTake\(file\.size, swapPauses \|\| bandSwap\)/);
  assert.match(page, /async function serverConvert\(\) \{\s*if \(!file \|\| !serverCanTake\) return;/);
  assert.doesNotMatch(page, /swapPauses: swapPauses \? "1"/);
});

test("a page opened before the button went is told to reload, until the server is back on; no other call is touched", () => {
  assert.match(serverOffAnswer("/api/convert")!.error, /^Please reload this page/);
  assert.equal(serverOffAnswer("/api/convert", true), undefined);
  for (const p of ["/api/convert-count", "/api/report-conversion", "/api/waitlist", "/api/v1/designs", "/convert"]) assert.equal(serverOffAnswer(p), undefined, p);
});
