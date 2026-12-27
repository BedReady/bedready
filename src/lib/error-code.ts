import { isChunkLoadError } from "./chunk-reload";

// What a failed conversion reports to analytics: a short fixed CODE, never the error's message (privacy
// review, Dec 2026). A JSON SyntaxError from a project's settings quotes the file's own text, and a
// library's message can carry a name from inside the file; the old reason sent 120 characters of it.
const RULES: [RegExp, string][] = [
  [/already-sliced G-code/i, "sliced_gcode"],
  [/filament colours? — too many/i, "too_many_colours"],
  [/model graph too large/i, "graph_too_large"],
  [/parseStl|STL triangle count/i, "bad_stl"],
  [/zip|central directory|unexpected EOF|invalid (block|distance|length)/i, "bad_zip"],
  [/too large|exceeds|out of memory|allocation/i, "too_large"],
];

export function errorCode(e: unknown): string {
  if (!(e instanceof Error)) return "unknown";
  // The converter's own typed errors carry a fixed code already (ThreeMFError: too_large, looks_like_zip_bomb…).
  const own = (e as { code?: unknown }).code;
  if (typeof own === "string" && /^[a-z0-9_]{2,30}$/.test(own)) return own;
  if (e.name === "SyntaxError") return "bad_json";
  for (const [re, code] of RULES) if (re.test(e.message)) return code;
  return /^[A-Za-z]{1,30}$/.test(e.name) ? e.name.toLowerCase() : "error";
}

// What the failure count may say: these and nothing else. "error" is an error the reading or converting itself
// ended with; the ones before it are what we know for sure went wrong around the file.
const REASONS = new Set([
  "script_missing", "worker_crashed", "out_of_memory", "error",
  "too_large", "expands_too_large", "not_3mf", "looks_like_zip_bomb", "unclear_filaments", "lost_parts", "no_target", "unclear_heights", "already_sliced",
  "sliced_gcode", "too_many_colours", "graph_too_large", "bad_stl", "bad_zip", "bad_json",
  "typeerror", "rangeerror", "notfounderror", "notreadableerror", "aborterror",
]);

/** The reason in the failure count. Never a guess: anything else is "unknown". */
export function failReason(e: unknown): string {
  if (!(e instanceof Error)) return "unknown";
  if (isChunkLoadError(e)) return "script_missing"; // a tab older than the site, or no connection: they look the same
  const code = errorCode(e);
  if (code === "too_large" && !("code" in e) && /out of memory|allocation/i.test(e.message)) return "out_of_memory";
  if (code === "workercrash") return "worker_crashed";
  return REASONS.has(code) ? code : "unknown";
}

/** The version of the page that is open, as the server wrote it into the page (layout.tsx). */
export const siteVersion = (): string => {
  const v = typeof document === "undefined" ? undefined : document.documentElement.dataset.version;
  return v && /^[0-9a-f]{7}$/.test(v) ? v : "unknown";
};
