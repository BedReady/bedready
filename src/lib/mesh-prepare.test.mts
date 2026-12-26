// What the worker measures for the page is exactly what the page measured itself. Made-up models only.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { paintedThreeMF } from "../../e2e/lib/threemf";
import { detectColorBandsForMesh } from "./color-bands";
import { fitVerdict } from "./fit";
import { boxesOnly, flatNormals, prepareMesh, readPreview } from "./mesh-prepare";
import { extractMeshFromBuffer, overhangReport, type MeshData } from "./paint";

/** What a worker's message does to it. */
const sent = <T,>(v: T): T => structuredClone(v);
const ours = new Uint8Array(paintedThreeMF());

/** A made-up model: `parts` are lists of boxes [x, y, z, width, depth, height, color]. */
type Box = [number, number, number, number, number, number, number];
function model(parts: Box[][], plates: number[][] = []): MeshData {
  const pos: number[] = [], st: number[] = [], ends: number[] = [];
  for (const boxes of parts) {
    for (const [x, y, z, w, d, h, s] of boxes) {
      const p = (i: number) => [x + (i & 1 ? w : 0), y + (i & 2 ? d : 0), z + (i & 4 ? h : 0)];
      for (const [a, b, c, e] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) {
        pos.push(...p(a), ...p(b), ...p(c), ...p(a), ...p(c), ...p(e));
        st.push(s, s);
      }
    }
    ends.push(st.length);
  }
  const positions = new Float32Array(pos), faceState = new Uint8Array(st);
  return {
    positions, faceState, mmPerUnit: 1, palette: ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666"], usage: [], statesPresent: [...new Set(st)].filter(Boolean),
    baseState: 1, triangleCount: st.length, skipped: false, sampled: false,
    parts: ends.map((end, i) => ({ name: `p${i}`, objectId: i + 1, positions: positions.subarray((ends[i - 1] ?? 0) * 9, end * 9), faceState: faceState.subarray(ends[i - 1] ?? 0, end), triangleCount: end - (ends[i - 1] ?? 0) })),
    plates: plates.map((partIndices, i) => ({ name: `plate ${i + 1}`, partIndices })),
  };
}
/** Slim, so that the flat tops between two colors weigh little and it counts as banded. */
const tower = (x: number, colors: number[], step = 10): Box[] => colors.map((s, i) => [x, 0, i * step, 2, 2, step, s]);
const models: Record<string, MeshData> = {
  "the browser tests' file": extractMeshFromBuffer(ours),
  "one color": model([tower(0, [1])]),
  "many bands": model([tower(0, [1, 2, 3, 4, 5, 6, 1, 2])]),
  "colors at equal heights": model([[...tower(0, [1, 2, 3]), ...tower(40, [4, 5, 6])]]),
  "bands at equal heights on two plates": model([tower(0, [1, 2, 3, 4, 5]), tower(300, [1, 2, 3, 4, 5])], [[0], [1]]),
  "plates that disagree": model([tower(0, [1, 2, 3, 4, 5]), tower(300, [1, 2, 3, 4, 5], 7)], [[0], [1]]),
  "very thin": model([[[0, 0, 0, 80, 80, 0.12, 1], [0, 0, 0.12, 80, 80, 0.08, 2]]]),
  "flat, no height at all": model([[[0, 0, 0, 80, 80, 0, 1]]]),
  "too big, in two parts": model([tower(0, [1]), [[400, 0, 0, 20, 20, 10, 2]]]),
};

for (const [name, m] of Object.entries(models)) {
  test(`the worker measures what the page did: ${name}`, () => {
    const w = sent(prepareMesh(m));
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
    g.computeVertexNormals();
    g.computeBoundingBox();
    assert.deepEqual(w.normals, g.getAttribute("normal").array);
    assert.deepEqual([w.extent!.min, w.extent!.max], [g.boundingBox!.min.toArray(), g.boundingBox!.max.toArray()]);
    m.parts.forEach((p, i) => assert.deepEqual(w.parts[i].normals, flatNormals(p.positions)));
    assert.deepEqual(w.overhang, overhangReport(m.positions));
    for (const [xy, z] of [[270, 270], [180, 180], [15, 5]]) assert.deepEqual(fitVerdict(boxesOnly(w), xy, z), fitVerdict(m, xy, z));
  });
}

for (const [name, m] of Object.entries(models)) {
  test(`the worker finds the bands the page did: ${name}`, () => {
    const page = detectColorBandsForMesh(m, m.baseState);
    assert.deepEqual(sent(prepareMesh(m)).bands, page);
    assert.equal(JSON.stringify(sent(prepareMesh(m)).bands), JSON.stringify(page));
  });
}

test("the made-up models cover banded and not banded, many bands and few", () => {
  const banded = Object.fromEntries(Object.entries(models).map(([n, m]) => [n, detectColorBandsForMesh(m, m.baseState)]));
  assert.equal(banded["many bands"].bands.length, 8);
  assert.equal(banded["one color"].bands.length, 1);
  assert.equal(banded["colors at equal heights"].banded, false);
  assert.equal(banded["bands at equal heights on two plates"].bands.length, 5);
  assert.equal(banded["plates that disagree"].banded, false);
});

test("odd triangles get the same direction as in three", () => {
  let seed = 7;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const p = Float32Array.from({ length: 9 * 5000 }, (_, i) => (r() - 0.5) * 10 ** (Math.floor(i / 9) % 7 - 3));
  p.fill(3, 0, 9); // no area at all
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(p, 3));
  g.computeVertexNormals();
  assert.deepEqual(flatNormals(p), g.getAttribute("normal").array);
});

test("if measuring fails, the page still gets the model and measures it itself", () => {
  const plain = readPreview(ours, undefined, () => { throw new RangeError("Array buffer allocation failed"); });
  assert.deepEqual(plain, extractMeshFromBuffer(ours));
  assert.equal(plain.overhang, undefined);
  assert.equal(plain.bands, undefined);
});
