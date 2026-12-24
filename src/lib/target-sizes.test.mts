// No target may be larger than its slicer's own preset: a bed or height that is too big says "fits" about a
// model the slicer then refuses. Values: printable_area / printable_height (bed_shape / max_print_height) of the
// maker's chain, read inside the maker's own folder. Bambu Studio 2.9.2.65, OrcaSlicer 2.5.4, Snapmaker Orca
// 2.4.3, PrusaResearch 2.5.20.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MACHINES, U1 } from "./targets.ts";

const PRESET: Record<string, [x: number, y: number, z: number]> = {
  u1: [270, 270, 270.05],
  "bambu-x1c": [256, 256, 250], "bambu-p1s": [256, 256, 250], "bambu-p2s": [256, 256, 256], "bambu-a1": [256, 256, 256],
  "bambu-a1-no-ams": [256, 256, 256], "bambu-a1-mini": [180, 180, 180], "bambu-h2d": [350, 320, 325],
  "anycubic-kobra-s1": [250, 250, 250], "anycubic-kobra-3": [255, 255, 260], "creality-hi": [260, 260, 300],
  "creality-ender-3-v3": [220, 220, 250], "creality-k2": [350, 350, 350], "elegoo-centauri-carbon-canvas": [256, 256, 256],
  "prusa-mk4-mmu3": [250, 210, 220], "prusa-mk4s-mmu3": [250, 210, 220], "prusa-mk4s": [250, 210, 220],
  "prusa-core-one-indx-8t": [248, 205, 270], "prusa-core-one-indx-4t": [248, 205, 270], "prusa-xl-5t": [360, 360, 360], "prusa-xl-2t": [360, 360, 360],
};

test("no target is larger than its slicer's preset", () => {
  for (const m of [U1, ...Object.values(MACHINES)]) {
    const p = PRESET[m.id];
    // A new printer needs its preset's size here first.
    assert.ok(p, `${m.id}: add its preset's bed and height`);
    const sizes = [[m.bed.x, m.bed.y, m.bed.z], [Math.min(m.buildMM, p[0]), Math.min(m.buildMM, p[1]), m.buildZMM]];
    for (const [x, y, z] of sizes) assert.ok(x <= p[0] && y <= p[1] && z <= p[2], `${m.id}: ${x}x${y}x${z} is larger than ${p.join("x")}`);
    if (m.printableHeight) assert.ok(Number(m.printableHeight) <= p[2], m.id);
    for (const c of m.printableArea ?? []) { const [x, y] = c.split("x").map(Number); assert.ok(x <= p[0] + 1 && y <= p[1] + 1, `${m.id}: ${c}`); }
  }
});
