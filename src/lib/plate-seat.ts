// Where a plate taken out of a project stands, and where its prime tower does.
//
// A project draws its plates on one grid: plate k starts at column/row × 1.2 × the bed (Snapmaker/OrcaSlicer
// v2.4.1 PartPlate.cpp). Taken back to its own start, a plate stands exactly as its maker left it. The prime
// tower is not in the build: wipe_tower_x/_y hold one place per plate, counted from that plate's corner. So
// parts moved any other way no longer fit their tower's place, and the person is told (2026-12-23). The same rules as Khayt's
// lib/plates.js (seatShift, towerOfPlate; vectors in plate-tower-vectors.json).
import { bedOrigin, bedSize } from "./convert";
import { plateColumns } from "./plate-grid";

type Move = [number, number];

/** The plate's own place on the grid, or null when the project doesn't say how big its bed is. `index` from 1. */
export function plateStart(area: unknown, index: number, count: number): Move | null {
  const bed = bedSize(area);
  if (!bed) return null;
  const cols = plateColumns(Math.max(count, 1)), k = index - 1;
  return [(k % cols) * 1.2 * bed[0], 0 - Math.floor(k / cols) * 1.2 * bed[1]];
}

/** Whether every item, by the middle its transform gives, is on the bed once the plate is back at its start. */
export function standsOnGrid(items: string[], area: unknown, start: Move): boolean {
  const bed = bedSize(area), [ox, oy] = bedOrigin(area);
  if (!bed || !items.length) return false;
  return items.every((tag) => {
    const t = (/\btransform="([^"]*)"/.exec(tag)?.[1] ?? "").trim().split(/\s+/).map(Number);
    const at = t.length >= 12 && t.every(Number.isFinite) ? [t[9], t[10]] : [0, 0];
    return [ox, oy].every((o, i) => at[i] - start[i] >= o - bed[i] * 0.05 && at[i] - start[i] <= o + bed[i] * 1.05);
  });
}

/**
 * project_settings.config with only plate `index`'s own prime tower place, byte for byte otherwise. A list too
 * short, or no number there, leaves the first place, as the slicers read it, and is `unclear`. Anything but a list
 * (one text, a bare number) stays as it is: it is one place, unclear for any plate but the first.
 */
export function towerOfPlate(text: string, index: number): { text: string; unclear: boolean } {
  let unclear = false;
  const isPlace = (v: string | undefined): v is string => /^("?)-?\d+(\.\d+)?(e[+-]?\d+)?\1$/i.test(v ?? "");
  const next = text.replace(/("wipe_tower_[xy]"\s*:\s*)(\[[^\][]*\]|"[^"]*"|-?[\d.]+)/g, (whole, key: string, value: string) => {
    const all = value.startsWith("[") ? value.slice(1, -1).split(",").map((v) => v.trim()) : [value];
    const own = all[index - 1];
    if (!isPlace(own)) unclear = true;
    if (all.length < 2) return whole;
    return `${key}[${isPlace(own) ? own : (all.find(isPlace) ?? all[0])}]`;
  });
  const colours = /"filament_colou?r"\s*:\s*\[([^\]]*)\]/.exec(text);
  if (colours && (colours[1].match(/"[^"]*"/g) ?? []).length < 2) unclear = false; // one filament: no tower
  return { text: next, unclear };
}

/** Whether the project prints a prime tower: more than one filament, a place for it, and not switched off. */
export function hasTower(text: string): boolean {
  const colours = /"filament_colou?r"\s*:\s*\[([^\]]*)\]/.exec(text);
  return /"wipe_tower_x"\s*:/.test(text) && !/"enable_prime_tower"\s*:\s*"?(0|false)\b/.test(text) && (!colours || (colours[1].match(/"[^"]*"/g) ?? []).length > 1);
}
