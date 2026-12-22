// Every share-image route must ship the files it reads from disk.
//
// On Vercel each route is a function holding only the files in its trace (.nft.json). Locally the whole
// checkout is there, so a card that will be a 500 in production renders perfectly under `npm start`:
// that is how the filament cards stayed broken from Nov 2 to Dec 22 2026. So the first test reads the
// traces of the build under test rather than asking the server.
import { test, expect } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = process.cwd();
const SERVER = join(ROOT, ".next/server");
const json = (f: string) => JSON.parse(readFileSync(f, "utf8"));

/** Repo-relative paths of the files a built route ships with, and those its code reads from cwd. */
function filesOf(routeFile: string) {
  const entry = join(SERVER, routeFile);
  const traced: string[] = json(`${entry}.nft.json`).files.map((f: string) => relative(ROOT, resolve(dirname(entry), f)));
  const code = [entry, ...traced.filter((f) => /^\.next\/server\/.*\.js$/.test(f)).map((f) => join(ROOT, f))];
  const reads = new Set<string>();
  for (const f of code) {
    for (const m of readFileSync(f, "utf8").matchAll(/process\.cwd\(\),\s*["'`]([^"'`$]+\.[a-z0-9]+)["'`]/g)) reads.add(m[1]);
  }
  return { traced: new Set(traced), reads: [...reads].sort() };
}

const imageRoutes = () =>
  Object.entries(json(join(SERVER, "app-paths-manifest.json")) as Record<string, string>).filter(([route]) =>
    /\/(opengraph|twitter)-image[^/]*\/route$/.test(route),
  );

test("every share-image route ships the files it reads", () => {
  const routes = imageRoutes();
  expect(routes.length).toBeGreaterThanOrEqual(3);
  const missing: string[] = [];
  for (const [route, file] of routes) {
    const { traced, reads } = filesOf(file);
    for (const f of reads) {
      expect(existsSync(join(ROOT, f)), `${route} reads ${f}, which is not in the repository`).toBe(true);
      if (!traced.has(f)) missing.push(`${route} reads ${f}`);
    }
  }
  expect(missing, "pin these in next.config.mjs outputFileTracingIncludes").toEqual([]);
});

test("the check above sees the filament card's reads", () => {
  const card = imageRoutes().find(([route]) => route.includes("/orca-filaments/[slug]/"));
  // If a bundler change hides the literals, the test above would pass by finding nothing.
  expect(filesOf(card![1]).reads).toEqual(
    expect.arrayContaining([
      "public/orca-filaments/manifest.json",
      "src/assets/og-fonts/NotoSans-400.ttf",
      "src/assets/og-fonts/NotoSans-800.ttf",
      "src/assets/og-fonts/NotoSansArabic-400.ttf",
      "src/assets/og-fonts/NotoSansArabic-800.ttf",
    ]),
  );
});

test("a filament card that is not prebuilt renders on request, with the page's own content (en, ar)", async ({ request }) => {
  const prebuilt = Object.keys(json(join(ROOT, ".next/prerender-manifest.json")).routes);
  for (const locale of ["en", "ar"]) {
    const html = await (await request.get(`/${locale}/orca-filaments/petg`)).text();
    const url = new URL(html.match(/property="og:image" content="([^"]+)"/)![1]);
    expect(prebuilt).not.toContain(url.pathname);
    const card = await request.get(url.pathname);
    expect(card.status(), url.pathname).toBe(200);
    expect(card.headers()["content-type"]).toBe("image/png");
    // An unknown slug gets the unnamed card, which is also what a missing manifest produces.
    const unnamed = await request.get(url.pathname.replace("/petg/", "/no-such-filament/"));
    expect((await card.body()).equals(await unnamed.body())).toBe(false);
  }
});
