import test from "node:test";
import assert from "node:assert/strict";
import { slicerFor } from "./slicer-for.ts";
import { MACHINES } from "./targets.ts";

test("slicerFor: one slicer per printer family; unknown targets say nothing", () => {
  assert.equal(slicerFor("u1"), "Snapmaker Orca");
  assert.equal(slicerFor("bambu-x1c"), "Bambu Studio");
  assert.equal(slicerFor("prusa-mk4-mmu3"), "PrusaSlicer");
  assert.equal(slicerFor("current"), null);
  assert.equal(slicerFor("generic"), null);
  // Every listed printer gets a slicer — a new target must not silently lose the line.
  for (const id of Object.keys(MACHINES)) assert.ok(slicerFor(id), `no slicer for ${id}`);
  const orca = Object.entries(MACHINES).find(([id, m]) => id !== "u1" && m.flavour === "orca");
  assert.ok(orca); assert.equal(slicerFor(orca[0]), "OrcaSlicer");
});
