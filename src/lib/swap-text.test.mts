// The swap list's sentences are made from the converter's values, in each language, and say what its English label says.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTranslator } from "next-intl";
import { shownNumber } from "./shown-number.ts";
import { singleNozzleColourChanges, type SwapInstruction } from "./swap-pauses.ts";
import { swapLine } from "./swap-text.ts";

const LOCALES = ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh"];
const sayer = (l: string) => createTranslator({ locale: l, namespace: "convert", messages: JSON.parse(readFileSync(`messages/${l}.json`, "utf8")) }) as unknown as Parameters<typeof swapLine>[2];
const line = (s: SwapInstruction, heads: boolean, l: string) => swapLine(s, heads, sayer(l), shownNumber(l)).replace(/[\u2066\u2069]/g, "");
const swap = (o: Partial<SwapInstruction>): SwapInstruction => ({ z: 40.25, toolhead: 2, fromSlot: 1, toSlot: 5, fromColour: "#FF0000", toColour: "#FF00FF", label: "", ...o });

test("a printer with several heads: head, height and both colours, and the plate when there are several", () => {
  assert.equal(line(swap({}), true, "en"), "T2: change #FF0000 to #FF00FF at 40.25 mm");
  assert.equal(line(swap({ plate: 3 }), true, "de"), "Platte 3 · T2: bei 40,25 mm von #FF0000 auf #FF00FF wechseln");
  assert.equal(line(swap({ fromColour: "", toColour: "" }), true, "en"), "T2: change ? to ? at 40.25 mm");
});
test("one nozzle: the converter's own values, with and without a colour or a height", () => {
  const xml = '<layer top_z="1.2" type="2" extruder="2" color="#00FF00"/><layer top_z="3" type="2" extruder="3" color=""/><layer top_z="x" type="2" extruder="1" color=""/>';
  const { instructions } = singleNozzleColourChanges(xml, ["#111111", "#00FF00"], 1);
  assert.deepEqual(instructions.map((s) => line(s, false, "en")), ["At 1.20 mm: change to #00FF00", "At 3.00 mm: change to filament 3", "At ? mm: change to #111111"]);
  assert.deepEqual(instructions.map((s) => line(s, false, "de"))[0], "Bei 1,20 mm: auf #00FF00 wechseln");
  assert.equal(line(swap({ fromSlot: 1, toSlot: 1, toColour: "" }), false, "en"), "At 40.25 mm: change to the next filament"); // a one-tool Prusa
});
test("every language names the height, the head and the colours", () => {
  for (const l of LOCALES) {
    const heads = line(swap({}), true, l), nozzle = line(swap({}), false, l), mm = shownNumber(l).n(40.25);
    for (const part of ["T2", "#FF0000", "#FF00FF", mm]) assert.ok(heads.includes(part), `${l}: ${heads}`);
    for (const part of ["#FF00FF", mm]) assert.ok(nozzle.includes(part), `${l}: ${nozzle}`);
    if (l !== "en") assert.doesNotMatch(heads + nozzle, /change|\bat\b/, l);
  }
});
