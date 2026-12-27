import { test } from "node:test";
import assert from "node:assert/strict";
import { drawnByProcessor, pictureQueue } from "./picture-queue";
import { PATIENCE_MS } from "./gpu-settled";

function fake(most: 1 | 3 = 1) {
  const s = { answer: 4 as number | null, lost: false, throws: false, noFence: false, made: 0, deleted: 0, t: 0 };
  const gl = {
    SYNC_GPU_COMMANDS_COMPLETE: 1, SYNC_STATUS: 2, SIGNALED: 3, UNSIGNALED: 4,
    fenceSync: () => { if (s.throws) throw new Error("made up"); if (s.noFence) return null; s.made++; return {}; },
    flush: () => {}, deleteSync: () => { s.deleted++; }, getSyncParameter: () => s.answer, isContextLost: () => s.lost,
  } as unknown as Parameters<typeof pictureQueue>[0];
  return { s, one: pictureQueue(gl, most, () => s.t) };
}

test("the first picture starts at once, the next when it is finished", () => {
  const { s, one } = fake();
  assert.equal(one.free(), true);
  one.ordered();
  assert.equal(one.free(), false);
  assert.equal(one.free(), false);
  s.answer = 3;
  assert.equal(one.free(), true);
  assert.deepEqual([s.made, s.deleted], [1, 1]);
});
test("with a graphics card two more may wait, never a fourth", () => {
  const { s, one } = fake(3);
  one.ordered();
  one.ordered();
  assert.equal(one.free(), true);
  one.ordered();
  assert.equal(one.free(), false);
  s.answer = 3;
  assert.equal(one.free(), true);
  assert.deepEqual([s.made, s.deleted], [3, 3]);
});
test("no answer: it goes on after the limit, and waits as long again for the next", () => {
  const { s, one } = fake();
  one.ordered();
  s.t = PATIENCE_MS - 1;
  assert.equal(one.free(), false);
  s.t = PATIENCE_MS;
  assert.equal(one.free(), true);
  one.ordered();
  assert.equal(one.free(), false);
});
test("a hidden tab asks nothing for a while: the first question after it is answered", () => {
  const { s, one } = fake();
  one.ordered();
  s.t = 3_600_000;
  assert.equal(one.free(), true);
});
test("graphics lost, or lost and back between two questions: it goes on", () => {
  const { s, one } = fake();
  one.ordered();
  s.lost = true;
  assert.equal(one.free(), true);
  s.lost = false;
  one.ordered();
  s.answer = null;
  assert.equal(one.free(), true);
});
test("nothing to wait with: every turn draws", () => {
  const { s, one } = fake();
  s.throws = true; one.ordered(); assert.equal(one.free(), true);
  s.throws = false; s.noFence = true; one.ordered(); assert.equal(one.free(), true);
});
test("the page is closed or another file comes: nothing is left behind", () => {
  const { s, one } = fake();
  one.ordered();
  one.forget();
  one.forget();
  assert.deepEqual([s.made, s.deleted], [1, 1]);
});

const named = (plain: string | null, real?: string) => ({
  RENDERER: 1, getExtension: () => (real === undefined ? null : { UNMASKED_RENDERER_WEBGL: 2 }), getParameter: (k: number) => (k === 1 ? plain : real),
}) as unknown as Parameters<typeof drawnByProcessor>[0];
test("the processor draws: only when the name says so, anything unclear is normal graphics", () => {
  for (const name of ["ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)", "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)", "llvmpipe (LLVM 15.0.7, 256 bits)"]) {
    assert.equal(drawnByProcessor(named("WebKit WebGL", name)), true, name);
    assert.equal(drawnByProcessor(named(name)), true, name);
  }
  for (const name of ["ANGLE (Apple, ANGLE Metal Renderer: Apple M5, Unspecified Version)", "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)", "Adreno (TM) 740", ""]) assert.equal(drawnByProcessor(named("WebKit WebGL", name)), false, name);
  assert.equal(drawnByProcessor(named("WebKit WebGL")), false);
  assert.equal(drawnByProcessor(named("Apple GPU")), false);
  assert.equal(drawnByProcessor(named(null)), false);
});
