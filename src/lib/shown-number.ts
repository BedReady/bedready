// Numbers as people read them on a page: "1,5" in German, "1.5" in English.
//
// ONLY for text on the screen. Never for a value that goes into a file, a link, a style or the converter:
// those need the point in every language (shown-number.test.mts keeps this module out of them). The one box people
// type into, components/NumberField, shows its number with this and reads it back with number-field.ts.
//
// Digits stay 0–9 in every language, Arabic included, and thousands are not grouped: that is what these places
// showed before, only the decimal mark follows the language.

export type ShownNumber = {
  /** One number; `digits` fixes the decimals, like toFixed. Text that isn't a number comes back as it is. */
  n: (value: number | string, digits?: number) => string;
  /** Several in a row, the first `max` of them. With a decimal comma they are parted by ";" ("1,2; 3,4"). */
  list: (values: readonly (number | string)[], max?: number) => string;
};

const made = new Map<string, ShownNumber>();

export function shownNumber(locale: string): ShownNumber {
  const known = made.get(locale);
  if (known) return known;
  const format = (digits?: number) =>
    new Intl.NumberFormat(locale, { numberingSystem: "latn", useGrouping: false, minimumFractionDigits: digits ?? 0, maximumFractionDigits: digits ?? 6 });
  const formats = new Map<number | undefined, Intl.NumberFormat>();
  const n = (value: number | string, digits?: number) => {
    const v = typeof value === "number" ? value : value.trim() === "" ? NaN : Number(value);
    if (!Number.isFinite(v)) return String(value);
    let f = formats.get(digits);
    if (!f) formats.set(digits, (f = format(digits)));
    return f.format(digits === undefined ? v : Number(v.toFixed(digits))); // rounded as toFixed does, as before
  };
  const gap = n(0.5).includes(",") ? "; " : ", ";
  const list = (values: readonly (number | string)[], max = Infinity) =>
    values.slice(0, max).map((v) => n(v)).join(gap) + (values.length > max ? `${gap}…` : "");
  const it = { n, list };
  made.set(locale, it);
  return it;
}
