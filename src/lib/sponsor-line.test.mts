import { test } from "node:test";
import assert from "node:assert/strict";
import { sponsorLine, sponsorName } from "./sponsor.ts";

test("a sponsor's line is shown only in a language it exists in, once it has languages", () => {
  const s = { tagline: "Print shop software", taglines: { de: " Software für Druckereien ", ja: "  " } };
  assert.equal(sponsorLine(s, "en"), "Print shop software");
  assert.equal(sponsorLine(s, "de"), "Software für Druckereien");
  for (const l of ["ja", "ar", "constructor"]) assert.equal(sponsorLine(s, l), null);
  assert.equal(sponsorLine({ tagline: "Old", taglines: { en: "New" } }, "en"), "New");
  assert.equal(sponsorLine({ tagline: "One line" }, "de"), "One line");
  assert.equal(sponsorLine({ tagline: "One line", taglines: {} }, "de"), "One line");
  assert.equal(sponsorLine({ tagline: null, taglines: { de: 5 as unknown as string } }, "de"), null);
});

test("a sponsor's name is written the way the page's language writes it", () => {
  const s = { name: "Khayt", names: { ar: "خيط", ja: " " } };
  assert.equal(sponsorName(s, "ar"), "خيط");
  for (const l of ["en", "ja", "constructor"]) assert.equal(sponsorName(s, l), "Khayt");
  assert.equal(sponsorName({ name: "Khayt" }, "ar"), "Khayt");
});
