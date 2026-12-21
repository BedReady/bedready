// The file-name tags MakerRun strips when it titles a file handed over by "Share on MakerRun".
//
// bedready names its output `<base>.<tag>.<printer>.3mf` (e.g. `sunset.hueforge.bambu-x1c.3mf`).
// makerrun.com's upload form turns the handed file's name into a title, and it only knows the tags
// listed below (makerrun #579, agreed with the MakerRun lane 2026-12-21). A new tag word or a new
// printer vendor here would leave titles like "sunset.hueforge.qidi-x" on MakerRun, and nothing
// on either site would show it. So this fails first: when it does, add the word or prefix here AND
// ask the MakerRun lane to add it to its list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MACHINES, RETARGET_MACHINES, U1 } from "./targets.ts";

const MAKERRUN_TAGS = ["u1", "generic", "import", "hueforge", "fullcolor", "painted", "lithophane"];
const MAKERRUN_MACHINE = /^(bambu|prusa|anycubic|creality|elegoo)-[a-z0-9-]+$/;
const strippable = (tag: string) => MAKERRUN_TAGS.includes(tag) || MAKERRUN_MACHINE.test(tag);

test("every printer id that can end up in a file name is one MakerRun strips", () => {
  const ids = new Set([U1.id, ...Object.keys(MACHINES), ...RETARGET_MACHINES.map((m) => m.id)]);
  const slug = (id: string) => (id === U1.id ? "u1" : id); // image-targets.ts targetSlug
  const missed = [...ids].map(slug).filter((s) => !strippable(s));
  assert.deepEqual(missed, [], "new printer id: add its vendor prefix here and tell the MakerRun lane");
});

test("every literal tag in an output file name is one MakerRun strips", () => {
  const pages = [
    "src/app/[locale]/(converter)/convert/page.tsx",
    "src/app/[locale]/(converter)/image/(panel)/page.tsx",
    "src/app/[locale]/(converter)/image/lithophane/page.tsx",
  ];
  const tags = new Set<string>();
  for (const p of pages) {
    const src = readFileSync(p, "utf8");
    // `${base}.hueforge.${…}.3mf`, `${base}.painted.3mf`, ".u1.3mf", ".generic.3mf", …
    for (const m of src.matchAll(/\.([a-z][a-z0-9]*)\.(?:\$\{[^}]+\}\.)?3mf/g)) tags.add(m[1]);
  }
  assert.ok(tags.has("hueforge") && tags.has("u1"), `the scan found too little: ${[...tags]}`);
  assert.deepEqual([...tags].filter((t) => !strippable(t)), [], "new tag word: add it here and tell the MakerRun lane");
});
