// Message strings that take a count must actually pluralise. Run: `npm test`.
//
// `design.downloadsCount` was `"{count} downloads"` in every locale, so a design with one download
// read "1 downloads" on its own page, in seven languages. The dashboard had the same bug in a
// hardcoded string and it was fixed there first; this one lived in the message files and survived,
// because nothing checks a translation for grammar.
//
// Formatting each string for real is the only check worth having: a plural block that is malformed
// throws at render time, and "looks like it has a plural in it" would pass a regex while breaking the
// page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IntlMessageFormat } from "intl-messageformat";
import { LOCALES as SITE_LOCALES } from "../i18n/locales.ts";

const LOCALES = [...SITE_LOCALES];

/** Keys that take a count and must read correctly at 1. `path` is dotted into the message file. */
// design.downloadsCount was the first entry; the library page that rendered it never existed here and
// the key went in the dead-key cleanup (Dec 2026). These are counts the converter shows.
const COUNTED = [
  { path: "convert.batchDone", arg: "count" },
  { path: "convert.previewHeader", arg: "count" },
  { path: "convert.swapPlanTitle", arg: "count" },
];

function messageAt(locale: string, path: string): string | undefined {
  const file = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8"));
  return path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], file) as string | undefined;
}

test("every counted string formats without throwing, at every plural boundary", () => {
  for (const { path, arg } of COUNTED) {
    for (const locale of LOCALES) {
      const msg = messageAt(locale, path);
      assert.ok(msg, `${locale}: ${path} is missing`);
      // 0, 1, 2, 5, 11, 100 covers every ICU category Arabic distinguishes, which is the widest set.
      for (const n of [0, 1, 2, 5, 11, 100]) {
        assert.doesNotThrow(
          () => new IntlMessageFormat(msg!, locale).format({ [arg]: n }),
          `${locale}: ${path} failed to format at ${n}`,
        );
      }
    }
  }
});

test("English says '1 file', not '1 files'", () => {
  // The original bug was "1 downloads" on a library page; the same rule, on a string this site renders.
  const msg = messageAt("en", "convert.batchDone")!;
  const one = String(new IntlMessageFormat(msg, "en").format({ count: 1 }));
  const two = String(new IntlMessageFormat(msg, "en").format({ count: 2 }));
  assert.match(one, /\b1 file\b/);
  assert.ok(!/1 files/.test(one), "a singular count with a plural noun");
  assert.match(two, /\b2 files\b/);
});

test("locales without a plural distinction are left alone rather than forced into one", () => {
  // Japanese and Chinese do not inflect for number. Wrapping them in a plural block would add
  // branches that can never differ, and invite a translator to invent a distinction the language
  // does not make.
  for (const locale of ["ja", "zh"]) {
    const msg = messageAt(locale, "convert.batchDone")!;
    assert.ok(!msg.includes("plural"), `${locale} should not carry a plural block`);
  }
});

test("the batch summary agrees with its counts where the language inflects the word", () => {
  // Dec 2026: "1 convertidos" read wrong in pt-BR/es/fr; English "converted" needs no plural.
  const one = (l: string) =>
    String(new IntlMessageFormat(messageAt(l, "convert.batchDonePartial")!, l).format({ done: 1, failed: 1, names: "a.3mf" }));
  for (const l of LOCALES) assert.doesNotThrow(() => one(l), l);
  assert.match(one("pt-BR"), /1 convertido, 1 ignorado /);
  assert.match(one("es"), /1 convertido, 1 omitido /);
  assert.match(one("fr"), /1 converti, 1 ignoré /);
});

test("sentences built around a button or a name are one message, with their tag, in every locale", () => {
  // They were fragments joined in code ("set to" + printer), which fixed the English word order on
  // every language: Turkish and Japanese put the printer before the verb.
  for (const l of LOCALES) {
    assert.match(messageAt(l, "convert.resultSendFix")!, /<send>[^<]+<\/send>/, `${l}: resultSendFix`);
    assert.match(messageAt(l, "convert.diffSetToPrinter")!, /<to>\{printer\}<\/to>/, `${l}: diffSetToPrinter`);
  }
});
