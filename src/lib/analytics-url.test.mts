import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyticsUrl, errorPagePath } from "./analytics-url.ts";

test("analytics: the model page and any other query never leave; utm tags stay; no hash", () => {
  assert.equal(
    analyticsUrl("https://bedready.io/convert?to=bambu-x1c&src=https%3A%2F%2Fmakerworld.com%2Fen%2Fmodels%2F123#x"),
    "https://bedready.io/convert",
  );
  assert.equal(
    analyticsUrl("https://bedready.io/de/image?utm_source=reddit&utm_medium=post&ext=abc&utm_campaign=u1"),
    "https://bedready.io/de/image?utm_source=reddit&utm_medium=post&utm_campaign=u1",
  );
  assert.equal(analyticsUrl("/convert?src=x"), "/convert");
});

test("error reports name the path only", () => {
  assert.equal(errorPagePath({ pathname: "/convert" }), "/convert");
});

// Every route renders the layout's analytics; it must be the filtered one, and the error boundaries
// must not send location.href (src/app/[locale]/error.tsx, src/app/global-error.tsx).
test("wiring: the layout uses SiteAnalytics, and no error boundary sends location.href", () => {
  const layout = readFileSync(new URL("../app/[locale]/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /<SiteAnalytics \/>/);
  assert.doesNotMatch(layout, /<Analytics\b/);
  for (const f of ["../app/[locale]/error.tsx", "../app/global-error.tsx"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /location\.href/, f);
    assert.match(src, /errorPagePath\(location\)/, f);
  }
});
