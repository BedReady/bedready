// A Bambu printer with two nozzles is known, but not converted for: Bambu Studio's window opens such a
// file as bare geometry. The printer's data decides, not a list of names. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ThreeMFError, cleanThreeMF } from "./convert.ts";
import { IMAGE_TARGETS, imageTarget } from "./image-targets.ts";
import { MACHINES, RETARGET_MACHINES, U1, canTarget } from "./targets.ts";
import { TARGETS, isOurOutput, sanitize } from "../../extension/src/settings.ts";

const file = () => new File(["x"], "t.3mf");
const noTarget = (e: unknown) => e instanceof ThreeMFError && e.code === "no_target";

test("two nozzles in the Bambu/Orca family: not on offer anywhere, and refused", async () => {
  const h2d = MACHINES["bambu-h2d"];
  assert.equal(canTarget(h2d), false);
  assert.equal(canTarget({ ...MACHINES["bambu-p1s"], nozzles: 2 }), false);
  for (const list of [RETARGET_MACHINES, IMAGE_TARGETS, TARGETS] as readonly (readonly { id: string }[])[]) assert.ok(!list.some((m) => m.id === "bambu-h2d"));
  await assert.rejects(cleanThreeMF(file(), "bambu-h2d"), noTarget);
});

test("every other printer stays on offer", async () => {
  assert.deepEqual(Object.keys(MACHINES).filter((id) => id !== "u1" && !RETARGET_MACHINES.some((m) => m.id === id)), ["bambu-h2d"]);
  for (const m of [U1, ...RETARGET_MACHINES]) await assert.rejects(cleanThreeMF(file(), m.id as "u1"), (e) => !noTarget(e)); // not a 3MF: a later stop
});

test("a saved choice: the extension keeps it, so it never converts for the U1 instead; the image tools fall back and say so", () => {
  assert.equal(sanitize({ target: "bambu-h2d" }).target, "bambu-h2d");
  assert.equal(sanitize({ target: "toString" }).target, "u1");
  assert.equal(imageTarget("bambu-h2d").id, U1.id);
  assert.ok(isOurOutput("vase.bambu-h2d.3mf")); // files we wrote while it was on offer
});
