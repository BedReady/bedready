// The footer's year comes from the date, in every language. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

test("no language types a year into the copyright line", () => {
  const files = readdirSync("messages").filter((f) => f.endsWith(".json"));
  assert.equal(files.length, 9);
  for (const f of files) {
    const line = Object.values(JSON.parse(readFileSync(`messages/${f}`, "utf8"))).map((v) => (v as Record<string, unknown>)?.copyright).find((v) => typeof v === "string") as string;
    assert.match(line, /^© <year><\/year> BedReady/, f);
    assert.doesNotMatch(line, /\d/, f);
  }
  assert.match(readFileSync("src/components/SiteFooter.tsx", "utf8"), /t\.rich\("copyright", \{ year: \(\) => <CopyrightYear/);
});
