// What a one-click conversion says when it is done: the toast, the notification and the in-page button.
// The popup has room for everything; here goes what changes the print. Until 0.6.51 the one-click paths said
// "ready to slice" for a file whose colors had been merged, and left out what the popup says about the
// prime tower, capped speeds and nozzle sizes nobody has printed.
import { convertWarnings, type CleanResult } from "../../src/lib/convert";
import { loadSheetRows } from "../../src/lib/load-sheet";
import { U1_TESTED_NOZZLE } from "../../src/lib/targets";
import { t, fileNotes, warningText } from "./i18n";
import { machineOf, shortName, type Settings } from "./settings";

/** "Converted with 4 of 6 colors…", or null when every color is still its own, mixes included. */
export function mergedText(r: CleanResult): string | null {
  if (!r.reduced || r.colorsKept >= r.colorsTotal || (r.diff?.fullSpectrumMixes ?? 0) > 0) return null;
  return t("mergedColors", { kept: r.colorsKept, total: r.colorsTotal });
}

/** What to check before printing. `bytes`: the converted file. */
export function savedNotes(r: CleanResult, settings: Settings, bytes: Uint8Array): string[] {
  const u1 = settings.target === "u1";
  const types = u1 ? loadSheetRows(bytes).map((x) => x.type) : [];
  // The same sentence the popup shows; it is about the U1's tower.
  const mixed = convertWarnings({ types, colors: [], painted: false } as unknown as Parameters<typeof convertWarnings>[0]).map((w) => warningText(w));
  return [
    r.diff?.vlhGuard ? t("vlhGuard") : "",
    r.diff?.clamped.length ? t("clamped", { count: r.diff.clamped.length }) : "",
    u1 && settings.nozzle !== U1_TESTED_NOZZLE ? t("nozzleNote", { size: U1_TESTED_NOZZLE }) : "",
    ...mixed,
    ...fileNotes(r, machineOf(settings)?.name ?? shortName(settings)),
  ].filter(Boolean);
}

/** The whole sentence for a saved file: `plain` when no color was merged. */
export function savedText(r: CleanResult, settings: Settings, bytes: Uint8Array, outName: string, plain: "toastDone" | "notifyDone"): string {
  const merged = mergedText(r);
  const mixes = r.diff?.fullSpectrumMixes ?? 0;
  return [
    ...(merged ? [merged, t("savedAs", { out: outName })] : [t(plain, { out: outName, printer: shortName(settings) })]),
    mixes > 0 ? t("fullSpectrumNote", { total: r.colorsTotal }) : "",
    ...savedNotes(r, settings, bytes),
  ].filter(Boolean).join(" ");
}
