import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ThreeMFError } from "./convert";
import { memoryMayHelp, SERVER_FALLBACK, SERVER_UPLOAD_MAX_BYTES, serverMayTake, staleSwapRequest } from "./server-fallback";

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

test("a page opened before the button went is told to reload when it asks for swap pauses, and nothing else is touched", () => {
  const ask = (path: string, q: string) => staleSwapRequest(path, new URLSearchParams(q));
  assert.match(ask("/api/convert", "mode=preserve&fullSpectrum=0&swapPauses=1")!.error, /reload this page/);
  assert.equal(ask("/api/convert", "swapPauses=1")!.code, "swap_pauses_unavailable");
  for (const [p, q] of [["/api/convert", "swapPauses=0"], ["/api/convert", ""], ["/api/convert-count", "swapPauses=1"], ["/api/v1/designs", "swapPauses=1"], ["/convert", "swapPauses=1"]]) assert.equal(ask(p, q), undefined, p + q);
});
