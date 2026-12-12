// Paths, folders and commands stay in one piece on right-to-left pages.
// Run: `npm test`.
//
// A snippet that starts with a neutral character ("~/Library", "%APPDATA%\…") is reordered by the
// Unicode bidi algorithm when it sits in an Arabic sentence: the "~/" or "%" jumps to the other end,
// and "Windows:" shows as ":Windows". Dec 2026, /ar/orca-filaments. Two fixes, one per kind of string:
//   - markup: <code> is `direction: ltr; unicode-bidi: isolate` in globals.css, so a t.rich <code>
//     tag is enough;
//   - plain text (FAQ answers, which also feed JSON-LD): wrap the snippet in LRI … PDI (U+2066,
//     U+2069), the plain-text form of <bdi dir="ltr">.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rtlLocales } from "../i18n/routing.ts";

const LRI = "⁦";
const PDI = "⁩";
// A home-relative or environment-variable path, or a Windows drive path.
const SNIPPET = /(?:~\/|%[A-Z]+%|\b[A-Z]:\\)\S*/g;

function strings(node: unknown, prefix = ""): [string, string][] {
  if (typeof node === "string") return [[prefix, node]];
  if (node && typeof node === "object") {
    return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => strings(v, prefix ? `${prefix}.${k}` : k));
  }
  return [];
}

/** Snippets in `text` that are neither inside a <code> tag nor inside an LRI … PDI isolate. */
export function bareSnippets(text: string): string[] {
  const outside = text.replace(/<code>[\s\S]*?<\/code>/g, "").replace(new RegExp(`${LRI}[^${PDI}]*${PDI}`, "g"), "");
  return outside.match(SNIPPET) ?? [];
}

test("every path in a right-to-left language is isolated as left-to-right text", () => {
  const bad: string[] = [];
  for (const locale of rtlLocales) {
    const messages = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8"));
    for (const [key, text] of strings(messages)) {
      for (const s of bareSnippets(text)) bad.push(`${locale} ${key}: ${s}`);
    }
  }
  assert.deepEqual(bad, [], "wrap each in <code>…</code> (rich text) or \\u2066…\\u2069 (plain text)");
});

test("the rule catches a bare path and accepts both fixes", () => {
  assert.deepEqual(bareSnippets("في ~/Library و%APPDATA%"), ["~/Library", "%APPDATA%"]);
  assert.deepEqual(bareSnippets(`في ${LRI}~/Library${PDI} و<code>%APPDATA%</code>`), []);
});

test("<code> is a left-to-right isolate site-wide", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  const rule = css.match(/\ncode \{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /direction:\s*ltr/);
  assert.match(rule, /unicode-bidi:\s*isolate/);
});
