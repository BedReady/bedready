// What the extension's one-click paths say about a saved file (extension/src/saved-text.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { cleanThreeMF } from "./convert.ts";
import { mergedText, savedNotes, savedText } from "../../extension/src/saved-text.ts";
import { DEFAULTS, quickOpts, type Settings } from "../../extension/src/settings.ts";

const T = '<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles>';
const file = (colors: number, types = "PLA") => {
  const ids = Array.from({ length: colors }, (_, i) => i + 1);
  return new File([zipSync({
    "Metadata/project_settings.config": strToU8(JSON.stringify({
      printer_model: "Bambu Lab X1 Carbon", printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle",
      filament_colour: ids.map((i) => `#${(i * 40).toString(16).padStart(2, "0")}0000`), filament_type: ids.map((i) => (i === 2 ? types : "PLA")),
    })),
    "Metadata/model_settings.config": strToU8(`<config>${ids.map((i) => `<object id="${i}"><metadata key="extruder" value="${i}"/></object>`).join("")}</config>`),
    "3D/3dmodel.model": strToU8(`<?xml version="1.0"?><model><resources>${ids.map((i) => `<object id="${i}"><mesh>${T}</mesh></object>`).join("")}</resources><build>${ids.map((i) => `<item objectid="${i}" transform="1 0 0 0 1 0 0 0 1 ${60 + 10 * i} 100 0"/>`).join("")}</build></model>`),
  }) as BlobPart], "t.3mf");
};
async function run(f: File, settings: Settings) {
  const r = await cleanThreeMF(f, settings.target, quickOpts(settings));
  const bytes = new Uint8Array(await r.blob.arrayBuffer());
  return { r, notes: savedNotes(r, settings, bytes).join(" "), text: savedText(r, settings, bytes, "t.out.3mf", "toastDone") };
}

for (const target of ["bambu-p1s", "anycubic-kobra-s1"] as const)
  test(`${target}: merged colors are said, and not "ready to slice"`, async () => {
    const six = await run(file(6), { ...DEFAULTS, target });
    assert.match(six.text, /^Converted with 4 of 6 colors; the others merged into their nearest match\. t\.out\.3mf is in Downloads\./);
    assert.doesNotMatch(six.text, /ready to slice/);
    const four = await run(file(4), { ...DEFAULTS, target });
    assert.equal(mergedText(four.r), null);
    assert.match(four.text, /ready to slice/);
  });

test("u1: Full Spectrum keeps all six, so nothing is called merged", async () => {
  const six = await run(file(6), DEFAULTS);
  assert.equal(mergedText(six.r), null);
  assert.match(six.text, /ready to slice for your U1\. Kept all 6 colors via Full Spectrum\./);
});

test("the tower and nozzle notes are in the toast", async () => {
  assert.match((await run(file(2, "PETG"), DEFAULTS)).text, /mixes PLA \+ PETG filaments/);
  assert.doesNotMatch((await run(file(2), DEFAULTS)).text, /mixes|nobody has printed/);
  assert.match((await run(file(2), { ...DEFAULTS, nozzle: 0.6 })).text, /nobody has printed this one yet/);
  // Another printer: the sentence about the U1's tower isn't for it.
  assert.doesNotMatch((await run(file(2, "PETG"), { ...DEFAULTS, target: "bambu-p1s" })).text, /prime\/wipe tower/);
});
