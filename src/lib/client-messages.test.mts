// Every namespace a client component reads is in the list the layout sends to the browser, and the
// list holds nothing else. Run: `npm test`.
//
// "Client component" means the whole client import graph: a "use client" file AND every module it
// imports, directive or not, because those run in the browser too and their useTranslations() calls
// read the same client-side messages. A namespace missing from CLIENT_NAMESPACES does not fail the
// build; next-intl renders the raw key ("convert.dropTitle") in production. This test is the only
// thing that would notice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { CLIENT_NAMESPACES, SHARED_NAMESPACES, pickClientMessages } from "./client-messages.ts";

const SRC = "src";

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const full = join(dir, e);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx|ts)$/.test(e) && !/\.test\./.test(e)) out.push(full);
  }
  return out;
}

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null; // a package: not ours to scan
  for (const c of [base, `${base}.tsx`, `${base}.ts`, join(base, "index.tsx"), join(base, "index.ts")]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

/** Every module that runs in the browser: the "use client" files and their import closure. */
function clientGraph(): Set<string> {
  const seen = new Set<string>();
  const queue = walk(SRC).filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")));
  assert.ok(queue.length > 10, "found the client components");
  while (queue.length) {
    const f = queue.pop()!;
    const key = resolve(f);
    if (seen.has(key)) continue;
    seen.add(key);
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)) {
      const r = resolveImport(f, m[1] ?? m[2]);
      if (r) queue.push(r);
    }
  }
  return seen;
}

test("every namespace a client component uses is sent to the client, and nothing more", () => {
  const used = new Set<string>();
  const unreadable: string[] = [];
  for (const f of clientGraph()) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/\buseTranslations\(([^)]*)\)/g)) {
      const lit = m[1].trim().match(/^["']([^"']+)["']$/);
      if (!lit) unreadable.push(`${f}: useTranslations(${m[1]})`);
      else used.add(lit[1].split(".")[0]);
    }
    if (/\buseMessages\(/.test(src)) unreadable.push(`${f}: useMessages()`);
  }
  // A non-literal namespace (or none, or useMessages) cannot be checked against the list.
  assert.deepEqual(unreadable, [], "use a literal namespace so this test can see it");
  const listed = new Set<string>(CLIENT_NAMESPACES);
  assert.deepEqual([...used].filter((n) => !listed.has(n)).sort(), [], "add these to CLIENT_NAMESPACES");
  assert.deepEqual([...listed].filter((n) => !used.has(n)).sort(), [], "no client component uses these any more");
});

test("every listed namespace exists in the catalogue", () => {
  const en = JSON.parse(readFileSync("messages/en.json", "utf8"));
  for (const ns of CLIENT_NAMESPACES) assert.ok(ns in en, ns);
  const picked = pickClientMessages(en, CLIENT_NAMESPACES); // a route asking for all of them
  assert.deepEqual(Object.keys(picked).sort(), [...CLIENT_NAMESPACES].sort());
  // The point of the exercise: a fraction of the catalogue, not all of it. This was a size ratio
  // (< 60%) until the dead-key cleanup (Dec 2026) shrank the catalogue by a third and left the client
  // share unchanged in bytes. The claim that matters is which namespaces stay on the server.
  for (const ns of Object.keys(en).filter((n) => !(CLIENT_NAMESPACES as readonly string[]).includes(n))) {
    assert.ok(!(ns in picked), `${ns} is server-only and must not reach the client`);
  }
  assert.ok(JSON.stringify(picked).length < JSON.stringify(en).length);
});

test("the locale layout passes the picked messages to the provider", () => {
  const src = readFileSync("src/app/[locale]/layout.tsx", "utf8");
  assert.match(src, /pickClientMessages\(await getMessages\(\)\)/);
  assert.match(src, /<NextIntlClientProvider messages=\{messages\}>/);
});

// ── PER ROUTE ────────────────────────────────────────────────────────────────────────────────────
// The site layout sends only SHARED_NAMESPACES; a route adds its own with <RouteMessages namespaces>
// in its layout. For every page, error and not-found file: each namespace its client import graph
// reads is sent by the shared set or by a RouteMessages in a layout on its path. Otherwise next-intl
// renders raw keys on that page in production.
const APP = "src/app/[locale]";

/** Namespaces read by client code reachable from an entry (server files are walked, not counted). */
function clientNamespacesFrom(entry: string): Set<string> {
  const ns = new Set<string>();
  const seen = new Set<string>();
  const queue: [string, boolean][] = [[entry, false]];
  while (queue.length) {
    const [f, inClient] = queue.pop()!;
    const key = `${resolve(f)}|${inClient}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const src = readFileSync(f, "utf8");
    const client = inClient || /^\s*["']use client["']/.test(src);
    if (client) for (const m of src.matchAll(/useTranslations\(\s*["']([A-Za-z]+)/g)) ns.add(m[1]);
    for (const m of src.matchAll(/(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)) {
      const r = resolveImport(f, m[1] ?? m[2]);
      if (r) queue.push([r, client]);
    }
  }
  return ns;
}

/** Namespaces the layouts from [locale] down to `dir` send: the shared set plus every RouteMessages. */
function providedAt(dir: string): Set<string> {
  const out = new Set<string>(SHARED_NAMESPACES);
  let d = resolve(dir);
  const top = resolve(APP);
  for (;;) {
    const layout = join(d, "layout.tsx");
    if (existsSync(layout)) {
      for (const m of readFileSync(layout, "utf8").matchAll(/<RouteMessages\s+namespaces=\{\[([^\]]*)\]\}/g)) {
        for (const n of m[1].matchAll(/["']([A-Za-z]+)["']/g)) out.add(n[1]);
      }
    }
    if (d === top || !d.startsWith(top)) break;
    d = dirname(d);
  }
  return out;
}

test("every page gets the client messages its components read, from the site layout or its own", () => {
  const entries = walk(APP).filter((f) => /\/(page|error|not-found|layout)\.tsx$/.test(f));
  assert.ok(entries.length > 20, `found ${entries.length} entries`);
  const missing: string[] = [];
  for (const f of entries) {
    const have = providedAt(dirname(f));
    for (const ns of clientNamespacesFrom(f)) if (!have.has(ns)) missing.push(`${f}: "${ns}"`);
  }
  assert.deepEqual(missing, [], "a page reads a namespace no layout on its path sends");
});

test("the site layout sends only the shared namespaces (the converter's strings stay on its pages)", () => {
  const all = Object.fromEntries(CLIENT_NAMESPACES.map((n) => [n, { k: n }]));
  assert.deepEqual(Object.keys(pickClientMessages(all)).sort(), [...SHARED_NAMESPACES].sort());
  assert.ok(!SHARED_NAMESPACES.includes("convert" as never), "convert is 29 KB: per route only");
});

// Every <RouteMessages> passes its route's locale, and RouteMessages sets it before reading messages.
// Without that next-intl reads the locale from the request headers, which makes the route dynamic:
// /convert and /orca-filaments were rendered on every request (~430 ms) while listed as prerendered
// (bedready review, 2026-12-03).
test("every RouteMessages gets the route's locale, and sets it before reading messages", () => {
  const missing = walk("src/app").filter((f) => {
    const src = readFileSync(f, "utf8");
    return [...src.matchAll(/<RouteMessages\b[^>]*>/g)].some((m) => !/\blocale=\{/.test(m[0]));
  });
  assert.deepEqual(missing, [], "pass locale={locale} (from the layout's params)");
  const rm = readFileSync("src/components/RouteMessages.tsx", "utf8");
  assert.match(rm, /setRequestLocale\(locale\)[\s\S]*getMessages\(\{ locale \}\)/);
});
