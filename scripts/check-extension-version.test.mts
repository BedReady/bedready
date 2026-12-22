// The "a changed extension zip takes a new version number" check. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { isHigher, verdict, ZIPS } from "./check-extension-version.mjs";

const on = (v: string) => [v, v];

test("versions compare as numbers, not text", () => {
  assert.ok(isHigher("0.6.10", "0.6.9"));
  assert.ok(isHigher("0.7.0", "0.6.18"));
  assert.ok(!isHigher("0.6.18", "0.6.18"));
  assert.ok(!isHigher("0.6.9", "0.6.10"));
});

test("a changed zip needs a number the base branch has not used", () => {
  const same = verdict({ changed: [ZIPS[0]!], versions: on("0.6.18"), baseVersions: on("0.6.18") });
  assert.equal(same.ok, false);
  assert.match(same.why, /0\.6\.18/);
  assert.equal(verdict({ changed: ZIPS, versions: on("0.6.17"), baseVersions: on("0.6.18") }).ok, false, "not a lower one either");
  assert.equal(verdict({ changed: ZIPS, versions: on("0.6.19"), baseVersions: on("0.6.18") }).ok, true);
});

test("a PR that leaves the zips alone passes, and the two zips must agree", () => {
  assert.equal(verdict({ changed: [], versions: on("0.6.18"), baseVersions: on("0.6.19") }).ok, true);
  assert.equal(verdict({ changed: ZIPS, versions: ["0.6.19", "0.6.18"], baseVersions: on("0.6.17") }).ok, false);
});

test("the check names real files, and the pull request workflow runs it", () => {
  for (const z of ZIPS) assert.ok(existsSync(z), z);
  const wf = readFileSync(".github/workflows/whats-new.yml", "utf8");
  assert.match(wf, /run: node scripts\/check-extension-version\.mjs/);
  assert.match(wf, /fetch-depth: 0/, "it compares with the base branch");
});
