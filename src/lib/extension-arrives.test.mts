import test from "node:test";
import assert from "node:assert/strict";
import { arrives } from "../../extension/src/arrives";

type D = { id: number; url: string; state: string };
/** A browser's download list: `begin` adds one and tells the listeners, as the real one does. */
function browser() {
  const list: D[] = [], on = new Set<(d: D) => void>();
  const begin = (id: number, url: string, state = "in_progress") => { const d = { id, url, state }; list.push(d); on.forEach((f) => f(d)); return d; };
  return { begin, on, api: { runtime: { getPlatformInfo: async () => ({}) }, downloads: {
    onCreated: { addListener: (f: (d: D) => void) => on.add(f), removeListener: (f: (d: D) => void) => on.delete(f) },
    search: async ({ id }: { id: number }) => { assert.ok(id >= 0, "never asked without a number"); return list.filter((d) => d.id === id); },
  } } };
}

test("another file that finishes meanwhile is not taken for ours", async () => {
  const b = browser();
  const r = arrives(b.api, async () => { b.begin(1, "blob:other", "complete"); setTimeout(() => b.begin(2, "blob:ours", "interrupted"), 50); return { url: "blob:ours" }; });
  assert.equal(await r, "no");
  assert.equal(b.on.size, 0, "the listener is taken off");
});

test("true only once complete, by address (also when listed before the address is known) and by id", async () => {
  const b = browser();
  let done = false;
  const r = arrives(b.api, async () => { const d = b.begin(3, "blob:a"); setTimeout(() => { d.state = "complete"; done = true; }, 300); return { url: "blob:a" }; });
  assert.equal(await r, "saved");
  assert.ok(done);
  assert.equal(await arrives(b.api, async () => ({ id: b.begin(4, "data:x", "complete").id })), "saved");
});

test("nothing to save it, or a refused start, is no file", async () => {
  const b = browser();
  assert.equal(await arrives(b.api, async () => null), "no");
  assert.equal(await arrives(b.api, async () => { throw new Error("Invalid filename"); }), "no");
  assert.equal(b.on.size, 0);
});

test("Firefox that doesn't list the download: neither saved nor lost; one it does list counts as everywhere", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const run = async (firefox: boolean, ms: number) => {
    const b = browser(), api = firefox ? { ...b.api, runtime: { ...b.api.runtime, getBrowserInfo: async () => ({ name: "Firefox" }) } } : b.api;
    let got: string | undefined;
    void arrives(api, async () => ({ url: "blob:never" })).then((x) => (got = x));
    for (let i = 0; i < ms / 250; i++) { for (let j = 0; j < 8; j++) await Promise.resolve(); t.mock.timers.tick(250); }
    for (let j = 0; j < 8; j++) await Promise.resolve();
    return got;
  };
  assert.equal(await run(true, 9_000), undefined);
  assert.equal(await run(true, 11_000), "unseen");
  assert.equal(await run(false, 59_000), undefined, "Chrome may still be asking the person");
  assert.equal(await run(false, 61_000), "no");
  const b = browser(), fx = { ...b.api, runtime: { ...b.api.runtime, getBrowserInfo: async () => ({}) } };
  assert.equal(await arrives(fx, async () => ({ url: b.begin(1, "blob:a", "complete").url })), "saved");
  assert.equal(await arrives(fx, async () => ({ url: b.begin(2, "blob:b", "interrupted").url })), "no");
});
