// Has a file really arrived on disk? Starting a download says nothing: the browser may ask first, and refuse.
const START_MS = 60_000; // page-download.ts keeps the bytes as long
const FINISH_MS = 600_000; // the person may be asked where to save it
const FIREFOX_START_MS = 10_000; // it never asks first
/** Only Firefox has this call. Whether it lists a page's own downloads the same way hasn't been seen, so there we don't claim to know. */
export const isFirefox = (api: any): boolean => typeof api?.runtime?.getBrowserInfo === "function";

/**
 * Start a download with `start`, which returns its id or its address, and wait. "saved" only when the browser reports
 * that very download complete; other downloads that begin meanwhile are not taken for it. "unseen": Firefox was asked,
 * and hasn't listed it.
 */
export async function arrives(api: any, start: () => Promise<{ id?: number; url?: string } | null>): Promise<"saved" | "no" | "unseen"> {
  const made: { id: number; url?: string }[] = [];
  const seen = (d: { id: number; url?: string }) => void made.push({ id: d.id, url: d.url });
  api.downloads.onCreated.addListener(seen); // before the start: the event can be here before the answer is
  try {
    const want = await start();
    if (!want) return "no";
    for (const t0 = Date.now(); ; await new Promise((go) => setTimeout(go, 250))) {
      const id = want.id ?? made.find((d) => !!want.url && d.url === want.url)?.id;
      // Some call every time, also before the download is listed: it keeps the worker awake.
      const state = id === undefined ? void (await api.runtime.getPlatformInfo()) : (await api.downloads.search({ id }))[0]?.state;
      if (state === "complete") return "saved";
      if (state === "interrupted") return "no";
      if (id === undefined && isFirefox(api)) {
        if (Date.now() - t0 > FIREFOX_START_MS) return "unseen";
      } else if (Date.now() - t0 > (id === undefined ? START_MS : FINISH_MS)) return "no";
    }
  } catch {
    return "no"; // no page to save it, too large for a message, or a name the browser refuses
  } finally {
    api.downloads.onCreated.removeListener(seen);
  }
}
