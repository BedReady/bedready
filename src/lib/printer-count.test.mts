import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MACHINES, OTHER_PRINTER_MODELS, printerModel, RETARGET_MACHINES } from "./targets.ts";

// The converter's headline names a number of printers. A new one in the list must be looked at here: is it a printer of
// its own, or another version of one that is already counted?
test("the headline counts printer models, each once, and only those on offer", () => {
  assert.deepEqual([...new Set(RETARGET_MACHINES.map(printerModel))].sort(), [
    "Anycubic Kobra 3", "Anycubic Kobra S1", "Bambu Lab A1", "Bambu Lab A1 mini", "Bambu Lab P1S", "Bambu Lab P2S",
    "Bambu Lab X1 Carbon", "Creality Ender-3 V3", "Creality Hi", "Creality K2 Plus", "Elegoo Centauri Carbon + CANVAS",
    "Prusa CORE One INDX", "Prusa MK4", "Prusa MK4S", "Prusa XL",
  ]);
  assert.equal(OTHER_PRINTER_MODELS, 15);
  assert.ok(MACHINES["bambu-h2d"] && !RETARGET_MACHINES.includes(MACHINES["bambu-h2d"]), "known, but not on offer: not counted");
});

test("every language takes the number from the list, and the search title names the Snapmaker U1", () => {
  for (const l of ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh"]) {
    const c = JSON.parse(readFileSync(`messages/${l}.json`, "utf8")).convert;
    assert.match(c.promise, /\{count[,}]/, l);
    assert.doesNotMatch(c.promise.replace("U1", ""), /\d/, l);
    for (const k of ["promise", "metaTitle", "metaDescription"]) assert.match(c[k], /Snapmaker[ -]U1/, `${l}.${k}`);
  }
});
