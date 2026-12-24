// "Convert on our server": the button for files this browser can't handle. The engine behind
// /api/convert is MakerRun's copy of ours, and it is behind (0.6.29): filament-swap pauses a layer
// early, no bed centring, none of the later notes. The page can't check what comes back, since it is
// for files this browser couldn't read. So it is OFF until that engine is current (Dec 24 2026).
import { isChunkLoadError } from "./chunk-reload";
import { errorCode } from "./error-code";

export const SERVER_FALLBACK: boolean = false;

/** The most the server takes: Vercel's request body limit (4.5 MB), less a margin for the form around the file. */
export const SERVER_UPLOAD_MAX_BYTES = 4_400_000;

/** May this conversion be offered to the server? Never with filament-swap pauses, on or off. */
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
