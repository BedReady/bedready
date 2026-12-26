// A build run on somebody's own machine, or by the browser tests, still forwards /api to MakerRun (next.config.mjs).
// Two of those calls are only about the live site: error and policy reports, and the count of conversions. From a local
// address they are answered here and go no further, or every test run fills MakerRun's log and raises the public count
// (625 reports in 70 minutes, Dec 26 2026). Told by the address asked for, so nothing depends on how a build was made.
const LIVE_ONLY = new Set(["/api/client-error", "/api/convert-count"]);

export function staysLocal(host: string | null, pathname: string): boolean {
  return LIVE_ONLY.has(pathname) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? "");
}
