// Reading and stepping for the number boxes (components/NumberField).
//
// The browser's own box for numbers is not used: Chrome set to English drops the comma while typing, so
// "1,5" became 15 and the page never saw it. The boxes are text boxes that read what was typed here.
//
// They keep what is typed and limit it only when it is committed (blur or Enter): limiting on each keystroke made
// "150" untypable, "1" went to 20 at once (Dev Hub review, 2026-12-03).

export type NumberRange = { min: number; max: number };

// Digits as keyboards type them: Arabic, Persian, and the full-width ones of Japanese and Chinese input.
const ZEROS = [0x0660, 0x06f0, 0xff10];
const digit = (c: string) => {
  const zero = ZEROS.find((z) => c.charCodeAt(0) >= z && c.charCodeAt(0) <= z + 9);
  return zero === undefined ? c : String(c.charCodeAt(0) - zero);
};

/** What was typed, as a number. One separator is always the decimal mark, whichever it is; with two of them there is
 *  no telling what was meant, so that is null, like any other text that is no plain number. */
export function readNumber(raw: string): number | null {
  const s = raw
    .replace(/[\u200e\u200f\u061c\u2066-\u2069]/g, "") // direction marks, pasted from Arabic text
    .trim()
    .replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, digit)
    .replace(/[,\u066b\u060c\uff0c\uff0e]/g, ".");
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : null;
}

/** The value while typing: the number when `raw` is one and in range, otherwise null (keep the last). */
export function liveNumber(raw: string, { min, max }: NumberRange): number | null {
  const n = readNumber(raw);
  return n !== null && n >= min && n <= max ? n : null;
}

/** The value on commit: `raw` limited to the range, or `fallback` when it is not a number. */
export function commitNumber(raw: string, { min, max }: NumberRange, fallback: number): number {
  const n = readNumber(raw);
  return n === null ? fallback : Math.min(max, Math.max(min, n));
}

/** One press of the up or down arrow: the next step counted from `min`, as the browser's own box does. */
export function stepNumber(from: number, dir: 1 | -1, step: number, { min, max }: NumberRange): number {
  const at = (from - min) / step;
  const next = dir > 0 ? Math.floor(at + 1e-6) + 1 : Math.ceil(at - 1e-6) - 1;
  return Math.min(max, Math.max(min, Number((min + next * step).toFixed(6))));
}
