// "Convert on our server": the button for a file this browser has no memory for. /api/convert is
// MakerRun's copy of our engine: 0.6.42 since Dec 24 2026, compared file by file with ours (at 0.6.41)
// before it was switched back on. If that copy falls behind in what it writes, switch it off here: the page and the
// texts follow, and a page still open is told to reload.
import { isChunkLoadError } from "./chunk-reload";
import { errorCode } from "./error-code";

export const SERVER_FALLBACK: boolean = true;

/** The most the server takes: Vercel's request body limit (4.5 MB), less a margin for the form around the file. */
export const SERVER_UPLOAD_MAX_BYTES = 4_400_000;

/** May this conversion be offered to the server? Never with filament-swap pauses: it can't send back the plan of which spool goes in at which height. */
export const serverMayTake = (bytes: number, swaps: boolean, on = SERVER_FALLBACK) => on && !swaps && bytes <= SERVER_UPLOAD_MAX_BYTES;

/** A page opened before the button went still calls the server: what it gets while that is off, and shows as it is. */
export const serverOffAnswer = (path: string, on = SERVER_FALLBACK) =>
  path === "/api/convert" && !on
    ? { error: "Please reload this page and convert again. Converting on our server is switched off for now, and nothing was converted.", code: "server_convert_off" }
    : undefined;

// Failures of the file itself: the same in any browser.
const FILE_AT_FAULT = new Set(["sliced_gcode", "too_many_colours", "graph_too_large", "bad_stl", "bad_zip", "bad_json"]);

/** Could a browser with more memory convert it? Not when the converter refused the file, or could not read it. */
export const memoryMayHelp = (e: unknown) => (e as { name?: unknown } | null)?.name !== "ThreeMFError" && !isChunkLoadError(e as Error) && !FILE_AT_FAULT.has(errorCode(e));
