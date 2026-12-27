// Is the open page older than the live site? Asked only after a failure whose cause isn't known: the fix may be
// live already, and the person's file isn't to blame. Said once per visit (sessionStorage: this tab). If the page
// is still old after the reload, or can't remember that it was said, the person gets the true message instead.
import { failReason, siteVersion } from "./error-code";

const SAID = "old-page-said";
// Known for sure, and no newer page changes it.
const KNOWN = new Set(["script_missing", "out_of_memory", "sliced_gcode", "notfounderror", "notreadableerror", "aborterror"]);

/** True at most once per visit. `wanted`: is the answer still for the file on screen? */
export async function sayPageIsOld(e: unknown, wanted: () => boolean): Promise<boolean> {
  const mine = siteVersion();
  if (mine === "unknown" || (e as { name?: unknown } | null)?.name === "ThreeMFError" || KNOWN.has(failReason(e))) return false;
  try {
    if (sessionStorage.getItem(SAID)) return false;
    const res = await fetch("/version.txt", { cache: "no-store", signal: AbortSignal.timeout(2000) });
    const live = res.ok ? (await res.text()).trim() : "";
    if (!/^[0-9a-f]{7}$/.test(live) || live === mine || !wanted()) return false;
    sessionStorage.setItem(SAID, "1");
    return true;
  } catch {
    return false; // no answer in time, or storage blocked
  }
}
