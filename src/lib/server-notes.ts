// What the server's converter has to say about a file it converted: codes in the X-BedReady-Notes header,
// agreed with MakerRun (its lib/convert-query.ts), e.g. "height_code;mm=0.25/0.45,plate_moved". The page
// shows them in the visitor's language, with the same sentences as for a conversion in the browser.

/** Settings a file loses on the way: the engine's `untranslated`, which the server sends under the same names. */
export const UNTRANSLATED = {
  per_height_colors: "untranslatedPerHeightColors",
  height_ranges: "untranslatedHeightRanges",
  part_settings: "untranslatedPartSettings",
  part_kinds: "warnPartKinds",
  prusa_part_settings: "warnPartSettings",
} as const;

const PLAIN = {
  ...UNTRANSLATED,
  filament_code: "warnFilamentCode",
  tower_check: "warnTowerCheck",
  plate_moved: "warnPlateMoved",
  plate_off: "warnPlateOff",
  plate_unread: "warnPlateUnread",
  layers_even: "warnLayersGo",
  layers_may_go: "warnLayersMayGo",
  closest: "warnClosest",
  thick_filament: "warnThickFilament",
  preset_values: "warnPresetValues",
  respool: "warnRespool",
  swaps_merged: "warnSwapsMerged",
  swaps_rough: "warnSwapsRough",
} as const;

const AT_HEIGHTS = {
  height_code: "warnHeightCode",
  stop_joined: "warnStopJoined",
  stop_lost: "warnStopLost",
  swaps_close: "warnSwapsClose",
  swaps_wrong: "warnSwapsWrong",
  swaps_tied: "warnSwapsTied",
} as const;

export type ServerNote =
  | { key: (typeof PLAIN)[keyof typeof PLAIN]; heights?: undefined }
  | { key: (typeof AT_HEIGHTS)[keyof typeof AT_HEIGHTS]; heights: number[] };

const has = <T extends object>(o: T, k: string): k is Extract<keyof T, string> => Object.hasOwn(o, k);

/** The header as message keys. A code this page doesn't know is left out: an open page can be older than the server. */
export function serverNotes(header: string | null): ServerNote[] {
  return (header ?? "").split(",").flatMap((part): ServerNote[] => {
    const [code, mm] = part.trim().split(";mm=");
    if (has(PLAIN, code)) return [{ key: PLAIN[code] }];
    const heights = (mm ?? "").split("/").filter((h) => /^\d+(\.\d+)?$/.test(h)).map(Number);
    return has(AT_HEIGHTS, code) && heights.length ? [{ key: AT_HEIGHTS[code], heights }] : [];
  });
}

const REFUSED = { unclear_filaments: "msgUnclearFilaments", unclear_heights: "msgUnclearHeights", lost_parts: "msgLostParts", too_slow: "msgTooSlow", too_large: "msgServerTooLarge", busy: "msgServerBusy", unavailable: "msgServerUnavailable", already_sliced: "msgAlreadySliced" } as const;

/** The sentence for a file the server refused, when it is one the page has. */
export const refusalKey = (code: unknown) => (typeof code === "string" && has(REFUSED, code) ? REFUSED[code] : undefined);
