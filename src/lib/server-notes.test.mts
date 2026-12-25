// The server's note codes against the page's messages. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES } from "@/i18n/locales";
import { refusalKey, serverNotes } from "./server-notes";

// Every code MakerRun's /api/convert sends (its docs/API.md and lib/convert-query.ts, Dec 24 2026), and swaps_tied, agreed for 0.6.42.
const PLAIN = ["part_kinds", "prusa_part_settings", "filament_code", "tower_check", "plate_moved", "plate_off", "plate_unread", "layers_even", "layers_may_go", "respool", "swaps_merged", "swaps_rough"];
const HEIGHTS = ["height_code", "stop_joined", "stop_lost", "swaps_close", "swaps_wrong", "swaps_tied"];

test("every code has a sentence in every language", () => {
  const notes = serverNotes([...PLAIN, ...HEIGHTS.map((c) => `${c};mm=0.25/14.2`)].join(","));
  assert.equal(notes.length, PLAIN.length + HEIGHTS.length);
  assert.deepEqual(notes.at(-1), { key: "warnSwapsTied", heights: [0.25, 14.2] });
  for (const l of LOCALES) {
    const { convert } = JSON.parse(readFileSync(new URL(`../../messages/${l}.json`, import.meta.url), "utf8")) as { convert: Record<string, string> };
    for (const n of notes) assert.equal(typeof convert[n.key], "string", `${l}.${n.key}`);
    for (const c of ["unclear_filaments", "unclear_heights", "lost_parts", "too_slow", "too_large", "busy", "unavailable"]) assert.equal(typeof convert[refusalKey(c)!], "string", `${l}.${c}`);
  }
});

test("nothing, unknown codes and heights that aren't numbers", () => {
  assert.deepEqual([null, "", "new_code,constructor,new_at;mm=2", "height_code", "height_code;mm=x/<b>"].flatMap(serverNotes), []);
  assert.deepEqual(serverNotes("new_code, plate_moved,height_code;mm=1/x"), [{ key: "warnPlateMoved" }, { key: "warnHeightCode", heights: [1] }]);
  assert.deepEqual([undefined, 3, "new_code", "toString"].map(refusalKey), [undefined, undefined, undefined, undefined]);
});
