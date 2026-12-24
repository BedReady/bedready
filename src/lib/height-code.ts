// G-code a project inserts at a height, when the project moves to another printer model.
//
// Metadata/custom_gcode_per_layer.xml (Bambu Studio, OrcaSlicer) and PrusaSlicer's own file of the same
// kind hold four things by height: a colour change (type 0), a pause (1), a filament change (2) and raw
// G-code someone typed or a calibration test wrote (4). The slicer writes the first three with the chosen
// printer's own commands, so they stay. Raw code goes into the print as it is: a pressure-advance
// pattern made for one bed drives the nozzle to that bed's coordinates on any other (2026-12-22).

const FILE = /(^|\/)(custom_gcode_per_layer|prusa_slicer_custom_gcode_per_print_z)\.xml$/i;
const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(tag)?.[1];

/** Files from before types were written say it by their code: the slicer's own reading (bbs_3mf.cpp, 3mf.cpp). */
const typeOf = (tag: string) =>
  attr(tag, "type") ?? ({ M600: "0", M601: "1", tool_change: "2" } as Record<string, string>)[attr(tag, "gcode") ?? ""] ?? "4";

/** One such file without raw G-code, and the heights (mm) it was at. Pauses keep their message, not the other printer's command. */
export function withoutHeightCode(xml: string): { xml: string; heights: number[] } {
  const heights: number[] = [];
  const out = xml.replace(/[ \t]*<(layer|code)\b(?:[^<>"]|"[^"]*")*?(?:\/>|>\s*<\/\1>)[ \t]*\r?\n?/g, (tag) => {
    const type = parseInt(typeOf(tag), 10); // the slicers read a number: "04" is raw code too
    if (type === 1) return attr(tag, "type") ? tag.replace(/(\bgcode\s*=\s*")[^"]*/, "$1") : tag;
    if (type !== 4) return tag;
    const z = parseFloat(attr(tag, "top_z") ?? attr(tag, "print_z") ?? "");
    const code = attr(tag, "extra") || (attr(tag, "type") ? "" : (attr(tag, "gcode") ?? ""));
    if (Number.isFinite(z) && code.trim()) heights.push(+z.toFixed(2));
    return "";
  });
  return { xml: out, heights };
}

/** The heights (mm) a project has raw G-code at, lowest first, each once. */
export const heightCodeAt = (entries: Record<string, Uint8Array>, dec: (b: Uint8Array) => string) => dropHeightCode({ ...entries }, dec, () => new Uint8Array());

/** Take raw G-code at a height out of a project, in place; the heights it was at, lowest first, each once. */
export function dropHeightCode(entries: Record<string, Uint8Array>, dec: (b: Uint8Array) => string, enc: (s: string) => Uint8Array): number[] {
  const at = new Set<number>();
  for (const path of Object.keys(entries)) {
    if (!FILE.test(path)) continue;
    const r = withoutHeightCode(dec(entries[path]));
    entries[path] = enc(r.xml);
    for (const z of r.heights) at.add(z);
  }
  return [...at].sort((a, b) => a - b);
}

/** Whether the project pauses, or changes color or filament, at a height (raw G-code is not counted). */
export const hasStops = (entries: Record<string, Uint8Array>, dec: (b: Uint8Array) => string) =>
  Object.keys(entries).some((path) => FILE.test(path) && /<(layer|code)\b/.test(withoutHeightCode(dec(entries[path])).xml));

/** Those heights for a sentence: "0.25, 0.45, 0.65", and "…" after the sixth. */
export const heightList = (heights: number[]) => heights.slice(0, 6).join(", ") + (heights.length > 6 ? ", …" : "");
