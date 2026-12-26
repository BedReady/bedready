import { test } from "node:test";
import assert from "node:assert/strict";
import { gpuSettled, PATIENCE_MS } from "./gpu-settled";

function fake(answers: { signaledAfter?: number; lostAfter?: number; noFence?: boolean }) {
  let asked = 0, deleted = 0;
  const gl = {
    SYNC_GPU_COMMANDS_COMPLETE: 1, SYNC_STATUS: 2, SIGNALED: 3,
    fenceSync: () => (answers.noFence ? null : {}), flush: () => {}, deleteSync: () => { deleted++; },
    getSyncParameter: () => (++asked > (answers.signaledAfter ?? Infinity) ? 3 : 4),
    isContextLost: () => asked >= (answers.lostAfter ?? Infinity),
  } as unknown as Parameters<typeof gpuSettled>[0];
  return { gl, asked: () => asked, deleted: () => deleted };
}
const yes = () => true, no = () => false;

test("waits until the drawing is done, then until the programs are built", async () => {
  const f = fake({ signaledAfter: 3 });
  let looks = 0;
  await gpuSettled(f.gl, () => ++looks > 2, no);
  assert.equal(looks, 3);
  assert.equal(f.asked(), 6);
  assert.equal(f.deleted(), 1);
});
test("stops when the picture is gone, the graphics are lost, or there is nothing to wait with", async () => {
  await gpuSettled(fake({}).gl, yes, yes);
  const lost = fake({ lostAfter: 2 });
  await gpuSettled(lost.gl, yes, no);
  assert.equal(lost.deleted(), 1);
  await gpuSettled(fake({ noFence: true }).gl, no, no);
});
test("never holds the picture back for good", async () => {
  let t = 0;
  await gpuSettled(fake({}).gl, no, no, () => (t += PATIENCE_MS / 4));
});
