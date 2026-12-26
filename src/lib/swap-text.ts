// The swap list after a conversion, in the reader's language. The converter hands over values (SwapInstruction);
// its own English `label` stays as it is and is not shown on the page. Nothing here goes into a file.
import type { ShownNumber } from "./shown-number";
import type { SwapInstruction } from "./swap-pauses";

type Say = (key: "plateN" | "swapOnHead" | "swapOnNozzle" | "swapFilamentN" | "swapFilamentNext", values?: Record<string, string | number>) => string;

// A colour code keeps its "#" in front inside an Arabic sentence.
const code = (c: string) => `\u2066${c}\u2069`;

/** One line. `heads`: the printer has several heads (the U1), so the line says on which one the spool changes. */
export function swapLine(s: SwapInstruction, heads: boolean, t: Say, shown: ShownNumber): string {
  const height = heads ? shown.n(Math.round(s.z * 100) / 100) : s.z > 0 ? shown.n(s.z, 2) : "?";
  const line = heads
    ? t("swapOnHead", { head: s.toolhead, from: s.fromColour ? code(s.fromColour) : "?", to: s.toColour ? code(s.toColour) : "?", height })
    : t("swapOnNozzle", { to: s.toColour ? code(s.toColour) : s.toSlot === s.fromSlot ? t("swapFilamentNext") : t("swapFilamentN", { n: s.toSlot }), height });
  return s.plate ? `${t("plateN", { index: s.plate })} · ${line}` : line;
}
