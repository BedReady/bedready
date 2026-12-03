// A number field that lets people type. The /image size field clamped on every keystroke: typing
// "150" went "1" → 20, "15" → 20, so no size outside 20..29 could be typed at all; the thickness
// field did the same (Dev Hub review, 2026-12-03). Clamping belongs to the moment the value is
// committed (blur or Enter); while typing, the field shows what was typed and the value follows it
// only while it is a valid number in range.

export type NumberRange = { min: number; max: number };

/** The value while typing: the number when `raw` is a finite number in range, otherwise null (keep the last). */
export function liveNumber(raw: string, { min, max }: NumberRange): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/** The value on commit: `raw` clamped to the range, or `fallback` when it is not a number. */
export function commitNumber(raw: string, { min, max }: NumberRange, fallback: number): number {
  const n = raw.trim() === "" ? NaN : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
