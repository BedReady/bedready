// A build run on somebody's own machine, or by the browser tests, forwards /api to MakerRun (next.config.mjs). Reading
// from there is fine. Anything that leaves a trace on the live site is not: error and policy reports, the public count
// of conversions (both were filled by test runs, Dec 26 2026), and the calls that store a file or an address. From a
// local address those are answered here. Told by the address asked for, so nothing depends on how a build was made.
const QUIET = new Set(["/api/client-error", "/api/convert-count"]); // sent by the page itself: nobody waits for an answer
const ASKED = new Set(["/api/convert", "/api/report-conversion", "/api/waitlist"]); // somebody pressed a button: say it failed

/** The status to answer a local request with, or null to forward it. */
export function localAnswer(host: string | null, pathname: string): 204 | 503 | null {
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? "")) return null;
  return QUIET.has(pathname) ? 204 : ASKED.has(pathname) ? 503 : null;
}
