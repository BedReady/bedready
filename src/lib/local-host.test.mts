import test from "node:test";
import assert from "node:assert/strict";
import { staysLocal } from "./local-host.ts";

test("reports and the conversion count from a local address stay there", () => {
  for (const host of ["127.0.0.1:3210", "localhost:3000", "localhost", "[::1]:3210", "LOCALHOST:1"])
    for (const p of ["/api/client-error", "/api/convert-count"]) assert.ok(staysLocal(host, p), `${host} ${p}`);
});
test("the live site, previews and every other call are forwarded as before", () => {
  for (const host of ["bedready.io", "www.bedready.io", "bedready-converter-x.vercel.app", "localhost.example.com", "127.0.0.1.example.com", "", null])
    assert.equal(staysLocal(host, "/api/client-error"), false, String(host));
  for (const p of ["/api/convert", "/api/report-conversion", "/api/waitlist", "/api/v1/designs", "/api/client-error/x", "/convert"])
    assert.equal(staysLocal("127.0.0.1:3210", p), false, p);
});
