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
  if (typeof own === "string" && /^[a-z_]{2,30}$/.test(own)) return own;
  if (e.name === "SyntaxError") return "bad_json";
  for (const [re, code] of RULES) if (re.test(e.message)) return code;
  return /^[A-Za-z]{1,30}$/.test(e.name) ? e.name.toLowerCase() : "error";
}
