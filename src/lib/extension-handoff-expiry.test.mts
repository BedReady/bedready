// The extension keeps the last intercepted original for the toast's "Edit colours" link. The privacy
// policy promises "at most 30 minutes"; until 0.6.5 nothing deleted an entry nobody took, so it sat in
// IndexedDB until the next download. This runs extension/src/handoff.ts against a minimal in-memory
// IndexedDB (only what that file uses) and a fake alarms API. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

type Req<T> = { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };
const data = new Map<string, unknown>();
const req = <T,>(value: T): Req<T> => {
  const r: Req<T> = {};
  queueMicrotask(() => {
    r.result = value;
    r.onsuccess?.();
  });
  return r;
};
const store = {
  get: (k: string) => req(data.get(k)),
  put: (v: unknown, k: string) => (data.set(k, v), req(k)),
  delete: (k: string) => (data.delete(k), req(undefined)),
};
const db = { transaction: () => ({ objectStore: () => store }), createObjectStore: () => store, close: () => {} };
(globalThis as any).indexedDB = { open: () => req(db) };
const alarms: { name: string; delayInMinutes: number }[] = [];
const manifest: Record<string, unknown> = { externally_connectable: {} };
(globalThis as any).chrome = { runtime: { getManifest: () => manifest }, alarms: { create: (name: string, o: { delayInMinutes: number }) => alarms.push({ name, ...o }) } };

const { stash, sweep, take, TTL_MS, SWEEP_ALARM } = await import("../../extension/src/handoff.ts");

test("every stash schedules a sweep at the 30-minute limit", async () => {
  alarms.length = 0;
  assert.equal(await stash(new Blob(["PK"]), "a.3mf", false), true);
  assert.deepEqual(alarms, [{ name: SWEEP_ALARM, delayInMinutes: TTL_MS / 60_000 }]);
});

test("a sweep deletes an untaken file once it is past the limit, and only then", async () => {
  await stash(new Blob(["PK"]), "a.3mf", false);
  const at = (data.get("pending") as { at: number }).at;
  assert.equal(await sweep(at + TTL_MS - 1), false, "still within 30 minutes: kept");
  assert.ok(data.has("pending"));
  assert.equal(await sweep(at + TTL_MS + 1), true, "past 30 minutes: deleted");
  assert.ok(!data.has("pending"));
  assert.equal(await take(), null);
});

test("where the page can't receive the file (Firefox), nothing is kept; elsewhere only the file, its name and the time", async () => {
  data.clear();
  delete manifest.externally_connectable;
  try {
    assert.equal(await stash(new Blob(["PK"]), "a.3mf", false), false);
    assert.equal(data.size, 0);
  } finally {
    manifest.externally_connectable = {};
  }
  await stash(new Blob(["PK"]), "a.3mf", false);
  assert.deepEqual(Object.keys(data.get("pending") as object).sort(), ["at", "blob", "name"]);
  data.clear();
});

test("from a private window nothing is kept, and an earlier file stays as it is", async () => {
  data.clear();
  alarms.length = 0;
  assert.equal(await stash(new Blob(["PK"]), "p.3mf", true), false);
  assert.deepEqual([data.size, alarms.length], [0, 0]);
  await stash(new Blob(["PK"]), "a.3mf", false);
  await stash(new Blob(["PK"]), "p.3mf", true);
  assert.equal((data.get("pending") as { name: string }).name, "a.3mf");
  data.clear();
});

test("every place that keeps a file says whether its window is private, and the browser's start sweeps", () => {
  const read = (f: string) => readFileSync(new URL(`../../extension/src/${f}.ts`, import.meta.url), "utf8");
  const bg = read("background");
  assert.match(bg, /src, item\.incognito === true \? \{ tab/);
  assert.equal(bg.match(/sender\?\.tab\?\.incognito === true/g)?.length, 2);
  assert.match(bg, /onStartup\?\.addListener\?\.\(\(\) => void sweep\(\)/);
  // In a private window the file never reaches the normal cache, and no notification names it.
  assert.equal(bg.match(/await fetch\(/g)?.length, bg.match(/inPrivate \? \{ cache: "no-store" \}/g)?.length);
  assert.equal(bg.match(/if \(!inPrivate\) notify\(/g)?.length, 5);
  // The page a private file is saved from never gets the link to it.
  assert.match(read("content"), /pageDownload\(msg\.b64, msg\.name, false\)/);
  assert.match(read("popup"), /windows\.getCurrent\(\)/);
});

// Privacy review (Dec 2026): only the tab the extension opened may take the file, within GRANT_MS.
const { grant, GRANT_MS } = await import("../../extension/src/handoff.ts");

test("take: no grant, no file — and the file stays for the right tab", async () => {
  data.clear();
  await stash(new Blob(["PK"]), "a.3mf", false);
  assert.equal(await take(Date.now(), 7), null, "a page the extension did not open gets nothing");
  assert.ok(data.has("pending"), "the file is still kept");
});

test("take: the granted tab gets it once; another tab, or after the window, does not", async () => {
  data.clear();
  const now = Date.now();
  await stash(new Blob(["PK"]), "a.3mf", false);
  await grant(5, now);
  assert.equal(await take(now + 1000, 6), null, "wrong tab");
  assert.equal(await take(now + GRANT_MS + 1, 5), null, "too late");
  await grant(5, now);
  const got = await take(now + 1000, 5);
  assert.equal(got?.name, "a.3mf", false);
  assert.equal(await take(now + 2000, 5), null, "once");
});

test("take: a grant made before the tab id was known lets the first asker take it", async () => {
  data.clear();
  const now = Date.now();
  await stash(new Blob(["PK"]), "b.3mf", false);
  await grant(null, now);
  assert.equal((await take(now + 500, 9))?.name, "b.3mf", false);
});
