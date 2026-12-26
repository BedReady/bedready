import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { shownNumber } from "./shown-number.ts";
import { claudeBuildsGuideUrl } from "./khayt-guide.ts";
import { heightList } from "./height-code.ts";

const POINT = ["en", "ar", "ja", "zh"], COMMA = ["de", "es", "fr", "pt-BR", "tr"];

test("the decimal mark follows the language, the digits and the rest stay as they were", () => {
  for (const l of POINT) {
    const s = shownNumber(l);
    assert.equal(s.n(1.5), "1.5", l); assert.equal(s.n(0.2, 2), "0.20", l); assert.equal(s.n(1234.5, 1), "1234.5", l);
    assert.equal(s.list([0.25, 0.45]), "0.25, 0.45", l);
  }
  for (const l of COMMA) {
    const s = shownNumber(l);
    assert.equal(s.n(1.5), "1,5", l); assert.equal(s.n(0.2, 2), "0,20", l); assert.equal(s.n(1234.5, 1), "1234,5", l);
    assert.equal(s.list([0.25, 0.45]), "0,25; 0,45", l);
  }
});

test("where the point stays, a list reads exactly as heightList wrote it, and text that is no number is left alone", () => {
  const s = shownNumber("en");
  for (const hs of [[0.25], [1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6, 7]]) assert.equal(s.list(hs, 6), heightList(hs));
  assert.equal(shownNumber("de").list(["40.2", "40.32"]), "40,2; 40,32");
  assert.equal(shownNumber("de").n("?"), "?"); assert.equal(shownNumber("de").n(""), "");
  for (const v of [0.05, 0.25, 1.005, 12.345, 99.95, 2.5, 0.1 + 0.2]) for (const d of [0, 1, 2]) assert.equal(s.n(v, d), v.toFixed(d), `${v} ${d}`);
});

// A comma in a file, a link or an input's value would be wrong output, so only pages and components may use it.
test("only screens use it: no module of the converter, and never in an input's value, a style or a link", () => {
  const users: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.(ts|tsx|mts)$/.test(f.name) && !/\.test\./.test(f.name) && f.name !== "shown-number.ts" && readFileSync(p, "utf8").includes("shown-number")) users.push(p); } };
  walk("src"); walk("extension/src");
  assert.ok(users.length >= 3);
  const inPages = (name: string) => readdirSync("src/lib").filter((f) => /\.ts$/.test(f) && readFileSync(join("src/lib", f), "utf8").includes(`./${name}"`));
  assert.deepEqual(inPages("swap-text"), []); // nor does any module read those sentences
  for (const p of users) {
    if (p !== "src/lib/swap-text.ts") assert.match(p, /^src\/(app|components)\/.*\.tsx$/, p); // the swap list's sentences
    for (const line of readFileSync(p, "utf8").split("\n")) assert.doesNotMatch(line, /\b(value|defaultValue|min|max|step|style|href|src|download|width|height)=\{[^}]*shown\./, `${p}: ${line.trim()}`);
  }
});

test("the guide's address exists for each language as khaytapp.com writes it", () => {
  assert.equal(claudeBuildsGuideUrl("en"), "https://khaytapp.com/help/claude-3d-builds/");
  assert.equal(claudeBuildsGuideUrl("ar"), "https://khaytapp.com/ar/help/claude-3d-builds/");
  assert.equal(claudeBuildsGuideUrl("pt-BR"), "https://khaytapp.com/pt-br/help/claude-3d-builds/");
});
