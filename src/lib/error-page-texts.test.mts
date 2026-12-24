// The last-resort error page says what messages/<locale>.json says. Run: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES } from "@/i18n/locales";
import { ERROR_PAGE_TEXTS, localeOfPath } from "./error-page-texts";

test("the same words as the site's own error page, in every language", () => {
  for (const l of LOCALES) {
    const { error } = JSON.parse(readFileSync(new URL(`../../messages/${l}.json`, import.meta.url), "utf8")) as { error: Record<string, string> };
    for (const [k, v] of Object.entries(ERROR_PAGE_TEXTS[l])) assert.equal(v, error[k], `${l}.${k}`);
  }
});

test("the language is the address's; English has none in it", () => {
  assert.deepEqual(["/ar/image/lithophane", "/pt-BR", "/convert", "/", "/arabic", ""].map(localeOfPath), ["ar", "pt-BR", "en", "en", "en", "en"]);
});
