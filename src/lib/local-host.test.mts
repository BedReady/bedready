import test from "node:test";
import assert from "node:assert/strict";
import { localAnswer } from "./local-host.ts";

const QUIET = ["/api/client-error", "/api/convert-count"], ASKED = ["/api/convert", "/api/report-conversion", "/api/waitlist"];
test("from a local address, nothing that leaves a trace reaches the live site", () => {
  for (const host of ["127.0.0.1:3210", "localhost:3000", "localhost", "[::1]:3210", "LOCALHOST:1"]) {
    for (const p of QUIET) assert.equal(localAnswer(host, p), 204, `${host} ${p}`);
    for (const p of ASKED) assert.equal(localAnswer(host, p), 503, `${host} ${p}`);
  }
});
test("the live site and previews forward every call, and a local build still reads from the live site", () => {
  for (const host of ["bedready.io", "www.bedready.io", "bedready-converter-x.vercel.app", "localhost.example.com", "127.0.0.1.example.com", "", null])
    for (const p of [...QUIET, ...ASKED]) assert.equal(localAnswer(host, p), null, `${host} ${p}`);
  for (const p of ["/api/v1/designs", "/api/v1/sponsor", "/api/client-error/x", "/convert"]) assert.equal(localAnswer("127.0.0.1:3210", p), null, p);
});
