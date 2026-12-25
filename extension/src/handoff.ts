// Hands the file in the popup (or the one just intercepted) to bedready.io/convert's full editor.
//
// ── WHY ──────────────────────────────────────────────────────────────────────────────────────────
// The popup converts in one step; choosing which colour goes in which slot, Full Spectrum bases, M600
// swaps and the 3D preview all live on /convert. Until 0.5.0 the popup's link opened that page EMPTY,
// so a visitor holding the file had to go and find it in Downloads again. The competing U1 extension's
// strongest feature is exactly that colour mapping; rebuilding it in a 320px popup would be a second
// editor to keep in step. Handing the file over gets the whole editor for one function.
//
// ── HOW, AND WHY THIS WAY ────────────────────────────────────────────────────────────────────────
// The bytes are kept in THIS extension's IndexedDB (popup and background share the extension origin),
// then bedready.io/convert?ext=<our id> opens and the PAGE asks for them with
// `runtime.sendMessage(id, …)` — allowed by `externally_connectable` for https://bedready.io only.
// That costs no permission and no install warning, where a content script on bedready.io would add a
// host permission and make Chrome disable the extension until every user re-approved it.
//
// One file, one take: `take` deletes the entry, and an entry older than TTL_MS is never handed out.
//
// ── AND NEVER KEPT PAST TTL_MS — FIXED NOV 7 ─────────────────────────────────────────────────────
// The policy says the file is kept "for at most 30 minutes", but until 0.6.5 nothing deleted an entry
// that was never taken: the background stashes every intercepted original for the toast's "Edit
// colours" link, so the last model sat in IndexedDB until the next download replaced it — days, for
// someone who converts once. Now every stash sets an alarm for TTL + 1 min that runs `sweep`, and the
// background sweeps each time it wakes (the alarm can be lost if the browser closes).
// Firefox has no `externally_connectable`, so there the page simply opens empty, as it did before.
import { sourcePage } from "../../src/lib/source-page";

const DB = "bedready-handoff";
const STORE = "file";
const KEY = "pending";
export const TTL_MS = 30 * 60 * 1000;
// Extension messages are JSON in Chrome (64 MB cap); base64 is 4/3 of the bytes. Stay well under it.
export const MAX_HANDOFF_BYTES = 40 * 1024 * 1024;

type Entry = { name: string; blob: Blob | null; at: number; src?: string | null };

// Only the editor tab the extension itself just opened may take the file (privacy review, Dec 2026).
// `externally_connectable` lets any bedready.io/convert page ask, and before 0.6.16 one opened by hand
// or by another site got the kept original without the person doing anything. Now opening the editor
// — always after a click, in the popup or the toast — writes a grant naming that tab, and `take` hands
// the file only to that tab within GRANT_MS. Anyone else gets nothing, and the file stays for the right tab.
const GRANT_KEY = "grant";
export const GRANT_MS = 2 * 60 * 1000;
type Grant = { at: number; tab: number | null };

/**
 * Allow one take: call before opening the editor (tab unknown yet, `null`) and again with the new
 * tab's id. A null tab allows any tab, so only the short window before the id is known is unbound.
 */
export async function grant(tab: number | null | undefined, now = Date.now()): Promise<void> {
  await run("readwrite", (s) => s.put({ at: now, tab: tab ?? null } satisfies Grant, GRANT_KEY));
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export const SWEEP_ALARM = "bedready-handoff-sweep";

/**
 * Keep `file` for the editor, with the model page it came from (kept only if `sourcePage` accepts it).
 * Returns false when it is too large to hand over by message. Where the page can't ask for the file (Firefox),
 * the file isn't kept, only the model page's address, which the editor's link carries.
 * From a private window nothing is kept, not even the address: this store is the normal profile's, on disk, and
 * closing the private window wouldn't empty it. The button then isn't offered, as for a file that is too large.
 */
export async function stash(file: Blob, name: string, src: string | null | undefined, privateWindow: boolean): Promise<boolean> {
  if (privateWindow || file.size > MAX_HANDOFF_BYTES) return false;
  const ext = (globalThis as any).browser ?? (globalThis as any).chrome;
  await run("readwrite", (s) => s.put({ name, blob: canHandOff(ext) ? file : null, at: Date.now(), src: sourcePage(src) } satisfies Entry, KEY));
  try {
    // Re-creating an alarm with the same name replaces it, so the newest stash sets the deadline.
    ext?.alarms?.create?.(SWEEP_ALARM, { delayInMinutes: TTL_MS / 60_000 });
  } catch {
    // No alarms (an old build without the permission): the wake-up sweep still covers it.
  }
  return true;
}

/** Delete the kept file once it is older than TTL_MS. Returns whether anything was deleted. */
export async function sweep(now = Date.now()): Promise<boolean> {
  const e = (await run<Entry | undefined>("readonly", (s) => s.get(KEY))) ?? null;
  if (!e || now - e.at < TTL_MS) return false;
  await run("readwrite", (s) => s.delete(KEY));
  return true;
}

/** The model page of the kept file, without taking it (for the editor link), if it is fresh. */
export async function keptSource(now = Date.now()): Promise<string | null> {
  const e = (await run<Entry | undefined>("readonly", (s) => s.get(KEY))) ?? null;
  return e && now - e.at <= TTL_MS ? sourcePage(e.src) : null;
}

/**
 * The kept file, once, if it is fresh — and only for the tab `grant` named, within GRANT_MS. A request
 * without a matching grant gets null and leaves the file where it is.
 */
export async function take(now = Date.now(), tab?: number | null): Promise<{ name: string; blob: Blob } | null> {
  const g = (await run<Grant | undefined>("readonly", (s) => s.get(GRANT_KEY))) ?? null;
  if (!g || now - g.at > GRANT_MS || now < g.at || (g.tab !== null && g.tab !== tab)) return null;
  await run("readwrite", (s) => s.delete(GRANT_KEY));
  const e = (await run<Entry | undefined>("readonly", (s) => s.get(KEY))) ?? null;
  await run("readwrite", (s) => s.delete(KEY));
  if (!e || !(e.blob instanceof Blob) || now - e.at > TTL_MS) return null;
  return { name: e.name, blob: e.blob };
}

/** Does this build let bedready.io ask for the file? (Chrome/Edge/Safari yes, Firefox no.) */
export function canHandOff(api: any): boolean {
  try {
    return !!api?.runtime?.getManifest?.()?.externally_connectable;
  } catch {
    return false;
  }
}

/**
 * The editor's address: the chosen printer, plus our id when the page can fetch the file from us, plus
 * `#src`, the model page the file came from, when one is known: after the `#`, so it stays in the browser and
 * never reaches bedready.io's server. It passes through `sourcePage` here,
 * so no caller can hand the editor anything but a cleaned MakerWorld / Printables / Thingiverse model
 * page (the done screen uses it to look up a verified MakerRun profile for that model).
 */
export function editorUrl(api: any, target: string, withFile: boolean, src?: string | null): string {
  const u = new URL("https://bedready.io/convert");
  u.searchParams.set("to", target);
  if (withFile && canHandOff(api) && api?.runtime?.id) u.searchParams.set("ext", api.runtime.id);
  const page = sourcePage(src);
  if (page) u.hash = new URLSearchParams({ src: page }).toString();
  return u.toString();
}

export function bytesToBase64(u8: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < u8.length; i += CHUNK) bin += String.fromCharCode(...u8.subarray(i, i + CHUNK));
  return btoa(bin);
}
