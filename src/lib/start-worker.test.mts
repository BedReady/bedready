import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LATE_MS, lateWorkers, READY, runInWorker, startAgain, watchLateWorkers } from "./start-worker.ts";

class Fake {
  onmessage: ((e: { data: unknown }) => void) | null = null; onerror: ((e: { message?: string }) => void) | null = null;
  sent: unknown[] = []; ended = false;
  postMessage(m: unknown) { this.sent.push(m); }
  terminate() { this.ended = true; }
}
const setup = () => { const made: Fake[] = []; return { made, make: () => { const w = new Fake(); made.push(w); return w as unknown as Worker; } }; };

test("the job is sent once the worker says it is ready, and its answer comes back", async () => {
  const { made, make } = setup(), got = runInWorker<{ n: number }>(make, { job: 1 }, []);
  assert.deepEqual(made[0].sent, []);
  made[0].onmessage!({ data: READY });
  assert.deepEqual(made[0].sent, [{ job: 1 }]);
  made[0].onmessage!({ data: { n: 2 } });
  assert.deepEqual(await got, { n: 2 });
  assert.ok(made[0].ended);
});

test("a worker that doesn't start in time is told, and Try again gives the same job to a new one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { made, make } = setup(), seen: number[] = [], off = watchLateWorkers(() => seen.push(lateWorkers()));
  const got = runInWorker<string>(make, "job", []);
  t.mock.timers.tick(LATE_MS - 1); assert.equal(lateWorkers(), 0);
  t.mock.timers.tick(1); assert.equal(lateWorkers(), 1);
  startAgain();
  assert.equal(lateWorkers(), 0); assert.ok(made[0].ended); assert.equal(made.length, 2);
  t.mock.timers.tick(LATE_MS); assert.equal(lateWorkers(), 1);
  made[1].onmessage!({ data: READY }); assert.equal(lateWorkers(), 0); // it came after all
  t.mock.timers.tick(LATE_MS * 9); assert.equal(lateWorkers(), 0); // started: a big file may take its time
  made[1].onmessage!({ data: "done" });
  assert.equal(await got, "done"); assert.deepEqual(made[1].sent, ["job"]); assert.deepEqual(seen, [1, 0, 1, 0]); off();
});

test("a worker whose script is gone fails at once and leaves nothing behind", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { made, make } = setup(), got = runInWorker(make, 1, []);
  made[0].onerror!({});
  await assert.rejects(got, { name: "ChunkLoadError" });
  t.mock.timers.tick(LATE_MS * 2); assert.equal(lateWorkers(), 0);
});

test("every worker started this way says it is ready, after it listens", () => {
  for (const f of ["clean", "mesh", "fullcolour"]) {
    const src = readFileSync(new URL(`./${f}.worker.ts`, import.meta.url), "utf8");
    assert.ok(src.lastIndexOf("postMessage(READY)") > src.indexOf("self.onmessage"), f);
  }
});
