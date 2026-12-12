// Every message key has a call site: nothing in messages/*.json that no page, component or the
// extension can render.
// Run: `npm test`.
//
// ── WHY ─────────────────────────────────────────────────────────────────────────────────────────
//
// This repository was carved out of the library (makerrun.com) and brought the library's copy with
// it: upload, account, design pages, comments, likes, notifications. None of those screens exist here.
// Their ~400 keys were translated into every new language anyway: pt-BR and tr (Dec 2026) paid for
// all of them, and a translator spent time on "commented on" + "a design" for a bell this site has
// never had. i18n-parity's rule 2 checks the other direction: a key a call site names must exist.
//
// ── HOW, AND WHY IT ERRS TOWARD "USED" ──────────────────────────────────────────────────────────
//
// A key is used if anything in the shipped source could name it:
//   - a string literal equal to its full path or any namespace-relative suffix ("convertedCount",
//     "nav.makerrun", a DESC_KEY map value, a ternary's branches)
//   - a template literal whose pattern matches it: t(`groups.${g.key}.items.${k}`) → groups.*.items.*
//   - a property chain ending in it: `ext.storeDescription` in extension/build.mjs
//   - an HTML attribute value: data-i18n="convertFor" in the extension popup
//   - any of the above naming an ANCESTOR: t.raw("sections") keeps sections.0.q alive
// It matches leaf names without knowing which namespace a file binds, so a key can look used because
// another namespace has the same leaf ("title"). That only ever keeps a dead key. A scanner that
// erred the other way would delete copy a page renders, which is the failure that matters.
//
// Tests are not call sites: a test quoting a key does not render it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SOURCE_DIRS = ["src", "extension", "scripts"];
const SOURCE = /\.(tsx?|mts|mjs|html)$/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (!/^(node_modules|dist|_locales)$/.test(e)) sourceFiles(p, out);
    } else if (SOURCE.test(e) && !/\.test\./.test(e)) out.push(p);
  }
  return out;
}

/**
 * String and template literals in JS/TS source, comments skipped.
 *
 * A character scanner, because both regex shortcuts fail here. A `//` inside a URL string is not a
 * comment. A `/` is a regex only where an expression can start: after `(`, `=`, `,` and so on, never
 * after `<` (a JSX closing tag, `</span>`) or after a value (division). The first version of this
 * scanner got that wrong and read `{t("fsDesc1")}</span>` as a regex, which made the key look dead.
 */
export function literals(src: string): { strs: string[]; templates: string[][] } {
  const strs: string[] = [];
  const templates: string[][] = [];
  const n = src.length;
  let i = 0;
  let prev = "";
  const readString = (q: string) => {
    let s = "";
    i++;
    while (i < n && src[i] !== q && src[i] !== "\n") {
      if (src[i] === "\\") { s += src[i + 1]; i += 2; continue; }
      s += src[i++];
    }
    i++;
    return s;
  };
  const readTemplate = (): void => {
    const parts = [""];
    i++;
    while (i < n && src[i] !== "`") {
      if (src[i] === "\\") { parts[parts.length - 1] += src[i + 1]; i += 2; continue; }
      if (src[i] === "$" && src[i + 1] === "{") {
        i += 2;
        let depth = 1;
        while (i < n && depth) {
          const c = src[i];
          if (c === '"' || c === "'") { strs.push(readString(c)); continue; }
          if (c === "`") { readTemplate(); continue; }
          if (c === "{") depth++;
          else if (c === "}") depth--;
          if (depth) i++;
        }
        i++;
        parts.push("");
        continue;
      }
      parts[parts.length - 1] += src[i++];
    }
    i++;
    if (parts.length > 1) templates.push(parts);
    else strs.push(parts[0]!);
  };
  while (i < n) {
    const c = src[i]!;
    const two = src.slice(i, i + 2);
    if (two === "//") { const e = src.indexOf("\n", i); i = e === -1 ? n : e; continue; }
    if (two === "/*") { const e = src.indexOf("*/", i + 2); i = e === -1 ? n : e + 2; continue; }
    if (c === '"' || c === "'") { strs.push(readString(c)); prev = "v"; continue; }
    if (c === "`") { readTemplate(); prev = "v"; continue; }
    if (c === "/" && /^[(,=:[!&|?;{}]?$/.test(prev) && src[i + 1] !== ">") {
      i++;
      let inClass = false;
      while (i < n && src[i] !== "\n") {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === "[") inClass = true;
        else if (src[i] === "]") inClass = false;
        else if (src[i] === "/" && !inClass) break;
        i++;
      }
      i++;
      prev = "v";
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return { strs, templates };
}

/** Every leaf path in a message tree, arrays included. */
function leafKeys(node: unknown, prefix = ""): string[] {
  if (typeof node === "string") return [prefix];
  if (Array.isArray(node)) return node.flatMap((v, i) => leafKeys(v, `${prefix}.${i}`));
  if (node && typeof node === "object") {
    return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k));
  }
  return [];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What the given source texts can name: literal paths, and patterns from template literals. */
export function namesIn(files: { path: string; text: string }[]): { names: Set<string>; patterns: RegExp[] } {
  const names = new Set<string>();
  const patterns: RegExp[] = [];
  for (const { path, text } of files) {
    if (path.endsWith(".html")) {
      for (const m of text.matchAll(/="([^"]*)"/g)) names.add(m[1]!);
      continue;
    }
    const { strs, templates } = literals(text);
    for (const s of strs) names.add(s);
    for (const parts of templates) {
      // `${x}` alone (or with only punctuation around it) would match every key: not a key pattern.
      if (parts.join("").replace(/[^A-Za-z]/g, "").length < 3) continue;
      patterns.push(new RegExp(`(^|\\.)${parts.map(escape).join(".+")}$`));
    }
    for (const m of text.matchAll(/[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+/g)) {
      const segs = m[0].replace(/\?/g, "").split(".");
      for (let s = 1; s < segs.length; s++) names.add(segs.slice(s).join("."));
    }
  }
  return { names, patterns };
}

/** Keys of `messages` that nothing in `names`/`patterns` can reach, itself or through an ancestor. */
export function deadKeys(messages: unknown, { names, patterns }: { names: Set<string>; patterns: RegExp[] }): string[] {
  return leafKeys(messages).filter((key) => {
    const segs = key.split(".");
    // From the leaf up to the namespace's direct child: a raw read of `help.sections` covers its items.
    for (let end = segs.length; end >= 2; end--) {
      const full = segs.slice(0, end).join(".");
      if (names.has(full)) return false;
      for (let s = 1; s < end; s++) if (names.has(segs.slice(s, end).join("."))) return false;
      if (patterns.some((p) => p.test(full))) return false;
    }
    return true;
  });
}

// ────────────────────────────────────────────────────────────────────────────────────────────────

test("every message key has a call site", () => {
  const files = SOURCE_DIRS.flatMap((d) => sourceFiles(d)).map((path) => ({ path, text: readFileSync(path, "utf8") }));
  const en = JSON.parse(readFileSync("messages/en.json", "utf8"));
  const dead = deadKeys(en, namesIn(files));
  assert.deepEqual(
    dead,
    [],
    `${dead.length} key(s) in messages/en.json that no source file can render. Delete them from all ` +
      "9 files (i18n-parity keeps the languages in step), or, if a page does render one, find out how " +
      "and teach this scanner that form.",
  );
});

test("the scanner sees every way this codebase names a key, and still finds a dead one", () => {
  const tree = {
    convert: { fsDesc1: "a", byMap: "b", dead: "c" },
    features: { groups: { free: { items: { langs: "d" } } } },
    help: { sections: [{ q: "e" }] },
    ext: { storeDescription: "f", convertFor: "g" },
  };
  const files = [
    // JSX: `</span>` after a call must not open a regex and swallow the next calls.
    { path: "a.tsx", text: '<p>{t("x")}</span> {t("fsDesc1")}</p>' },
    // A map of keys, rendered later as t(KEYS[id]).
    { path: "b.tsx", text: 'const KEYS = { a: "byMap" } as const;' },
    // Template-built keys.
    { path: "c.tsx", text: "t(`groups.${g.key}.items.${k}`)" },
    // An ancestor read whole.
    { path: "d.tsx", text: 't.raw("sections")' },
    // Property access in the extension build, and the popup's data-i18n.
    { path: "e.mjs", text: "description: { message: ext.storeDescription }" },
    { path: "f.html", text: '<span data-i18n="convertFor"></span>' },
    // A URL in a string is not a comment that hides the rest of the line.
    { path: "g.ts", text: 'const u = "https://x.io"; // t("dead")' },
  ];
  assert.deepEqual(deadKeys(tree, namesIn(files)), ["convert.dead"]);
});
