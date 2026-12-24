// Colour-banding detector tests. Validate detectColorBands on synthetic meshes covering the cases that
// decide whether a model can be printed with a small number of filament-swap pauses. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectColorBands } from "./color-bands.ts";

// Build one vertical triangle spanning [zlo, zhi] with the given face state, as 9 flat floats. Vertical
// so the face's area distributes across the Z bins it overlaps — exactly how real wall geometry behaves.
function wall(zlo: number, zhi: number, x = 0): number[] {
  // verts: (x,0,zlo) (x+1,0,zlo) (x,0,zhi) — a right triangle standing up in the XZ plane.
  return [x, 0, zlo, x + 1, 0, zlo, x, 0, zhi];
}
function mesh(faces: { z: [number, number]; state: number; x?: number }[]) {
  const positions = new Float32Array(faces.flatMap((f) => wall(f.z[0], f.z[1], f.x)));
  const faceState = new Uint8Array(faces.map((f) => f.state));
  return { positions, faceState };
}

test("clean 3-colour stack → banded, 2 changes, no manual swaps (fits 4 heads)", () => {
  const { positions, faceState } = mesh([
    { z: [0, 10], state: 1 },
    { z: [10, 20], state: 2 },
    { z: [20, 30], state: 3 },
  ]);
  const r = detectColorBands(positions, faceState, 1);
  assert.equal(r.banded, true);
  assert.deepEqual(r.bands.map((b) => b.state), [1, 2, 3]);
  assert.equal(r.colorCount, 3);
  assert.equal(r.manualSwaps, 0);
  assert.equal(r.changeHeights.length, 2);
  // Boundaries land at ~10 and ~20 (within one bin height).
  assert.ok(Math.abs(r.changeHeights[0] - 10) < 0.3);
  assert.ok(Math.abs(r.changeHeights[1] - 20) < 0.3);
});

test("in-layer detail (two colours share every layer) → NOT banded", () => {
  // Both colours span the full height on different X — every slice is ~half/half.
  const { positions, faceState } = mesh([
    { z: [0, 30], state: 1, x: 0 },
    { z: [0, 30], state: 2, x: 5 },
  ]);
  const r = detectColorBands(positions, faceState, 1);
  assert.equal(r.banded, false);
  assert.ok(r.purity < 0.9);
});

test("recurring colour A-B-A → 3 bands, 2 distinct colours", () => {
  const { positions, faceState } = mesh([
    { z: [0, 10], state: 1 },
    { z: [10, 20], state: 2 },
    { z: [20, 30], state: 1 },
  ]);
  const r = detectColorBands(positions, faceState, 1);
  assert.equal(r.banded, true);
  assert.deepEqual(r.bands.map((b) => b.state), [1, 2, 1]);
  assert.equal(r.colorCount, 2);
  assert.equal(r.changeHeights.length, 2);
});

test("single colour → banded, one band, zero swaps", () => {
  const { positions, faceState } = mesh([{ z: [0, 30], state: 1 }]);
  const r = detectColorBands(positions, faceState, 1);
  assert.equal(r.banded, true);
  assert.equal(r.bands.length, 1);
  assert.equal(r.colorCount, 1);
  assert.equal(r.changeHeights.length, 0);
});

test("base faces (state 0) resolve to baseState", () => {
  const { positions, faceState } = mesh([
    { z: [0, 10], state: 0 }, // base
    { z: [10, 20], state: 2 },
  ]);
  const r = detectColorBands(positions, faceState, 3); // baseState = 3
  assert.equal(r.banded, true);
  assert.deepEqual(r.bands.map((b) => b.state), [3, 2]);
});

test("a tiny straddling seam face is tolerated (still banded)", () => {
  // Two big clean bands + one small face straddling the boundary — purity stays high.
  const { positions, faceState } = mesh([
    { z: [0, 10], state: 1 },
    { z: [0, 10], state: 1, x: 2 },
    { z: [10, 20], state: 2 },
    { z: [10, 20], state: 2, x: 2 },
    { z: [9, 11], state: 2, x: 9 }, // small straddler
  ]);
  const r = detectColorBands(positions, faceState, 1);
  assert.equal(r.banded, true);
  assert.deepEqual(r.bands.map((b) => b.state), [1, 2]);
});

test(">4 bands → manual swaps = bands − 4 (toolchanger uses 4 heads first)", () => {
  const faces = [1, 2, 3, 4, 5, 6].map((state, i) => ({ z: [i * 10, i * 10 + 10] as [number, number], state }));
  const { positions, faceState } = mesh(faces);
  const r = detectColorBands(positions, faceState, 1);
  assert.equal(r.banded, true);
  assert.equal(r.bands.length, 6);
  assert.equal(r.colorCount, 6);
  assert.equal(r.manualSwaps, 2);
});

test("empty mesh → not banded, graceful", () => {
  const r = detectColorBands(new Float32Array(0), new Uint8Array(0), 1);
  assert.equal(r.banded, false);
  assert.equal(r.bands.length, 0);
});

test("a band begins at its lowest face, whatever order the faces come in", () => {
  // Each wall is cut 0.1 mm above its bottom: one face from the boundary, the next from just over it.
  const faces = [0, 1, 2, 3, 4].flatMap((i) => [{ z: [i * 10, i * 10 + 0.1] as [number, number], state: i + 1 }, { z: [i * 10 + 0.1, i * 10 + 10] as [number, number], state: i + 1 }]);
  for (const list of [faces, [...faces].reverse()]) {
    const { positions, faceState } = mesh(list);
    assert.deepEqual(detectColorBands(positions, faceState, 1).changeHeights, [10, 20, 30, 40]);
  }
});
