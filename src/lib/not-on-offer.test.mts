// A Bambu/Orca printer with two nozzles is converted for only when we know what feeds each: without that Bambu Studio's
// window opens the file as bare geometry. The printer's data decides, not a list of names. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ThreeMFError, cleanThreeMF } from "./convert.ts";
import { IMAGE_TARGETS, imageTarget } from "./image-targets.ts";
import { MACHINES, RETARGET_MACHINES, U1, canTarget } from "./targets.ts";
import { TARGETS, isOurOutput, sanitize } from "../../extension/src/settings.ts";

test("two nozzles without what feeds each: refused", async () => {
  const h2d = MACHINES["bambu-h2d"], known = h2d.eachNozzle;
  assert.equal(canTarget({ ...MACHINES["bambu-p1s"], nozzles: 2 }), false);
  assert.equal(canTarget({ ...h2d, eachNozzle: { extruder_type: ["Direct Drive"] } }), false);
  assert.equal(canTarget(h2d), true);
  try {
    delete h2d.eachNozzle;
    await assert.rejects(cleanThreeMF(new File(["x"], "t.3mf"), "bambu-h2d"), (e) => e instanceof ThreeMFError && e.code === "no_target");
  } finally {
    h2d.eachNozzle = known;
  }
});

test("every printer we know is on offer in the converter and the extension; the image tools leave the H2D out", async () => {
  assert.deepEqual(Object.keys(MACHINES).filter((id) => id !== "u1" && !RETARGET_MACHINES.some((m) => m.id === id)), []);
  assert.ok(TARGETS.some((m) => m.id === "bambu-h2d"));
  assert.ok(!IMAGE_TARGETS.some((m) => m.id === "bambu-h2d"));
  assert.equal(imageTarget("bambu-h2d").id, U1.id);
});

test("a saved choice: the extension keeps it, so it never converts for the U1 instead", () => {
  assert.equal(sanitize({ target: "bambu-h2d" }).target, "bambu-h2d");
  assert.equal(sanitize({ target: "toString" }).target, "u1");
  assert.ok(isOurOutput("vase.bambu-h2d.3mf"));
});
