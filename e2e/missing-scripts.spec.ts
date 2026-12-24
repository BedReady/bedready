// A tab left open while the site is updated asks for scripts that are gone. That isn't the file's fault:
// the page says to reload, and a missing 3D preview takes nothing else with it.
import { test, expect, type Page } from "@playwright/test";
import { openDownload, paintedThreeMF } from "./lib/threemf";

const FILE = { name: "model.3mf", mimeType: "model/3mf", buffer: paintedThreeMF(["#112233", "#445566", "#778899", "#AABBCC"]) };
const STALE = /Part of this page didn't load.*Reload the page, then choose your file again/;

/** Scripts asked for once the page is up; `gone` decides which of them the server no longer has. */
async function open(page: Page, path: string, gone: (nth: number, body: string, url: string) => boolean) {
  let up = false, nth = 0;
  await page.route("**/_next/static/**/*.js", async (route) => {
    if (!up) return route.continue();
    const got = await route.fetch();
    if (gone(++nth, await got.text(), route.request().url())) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ response: got });
  });
  await page.goto(path);
  await page.waitForFunction(() => {
    const el = document.querySelector('input[type="file"]');
    return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps"));
  });
  await page.waitForLoadState("networkidle");
  up = true;
}

test("scripts gone: reload is said, and the file isn't blamed", async ({ page }) => {
  await open(page, "/convert", () => true);
  await page.locator('input[type="file"]').first().setInputFiles(FILE);
  await expect(page.getByRole("alert").filter({ hasText: STALE })).toBeVisible();
  await expect(page.getByText(/Couldn't (read|open)/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Send us this file/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Clean for U1/i })).toHaveCount(0);
});

test("only the 3D preview's scripts gone: the file still converts", async ({ page }) => {
  await open(page, "/convert", (_, body) => body.includes("WebGLRenderer"));
  await page.locator('input[type="file"]').first().setInputFiles(FILE);
  await expect(page.getByText("The 3D preview didn't load. You can still get your file.")).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Clean for U1/i }).click()]);
  expect(Object.keys(await openDownload(dl))).toContain("3D/3dmodel.model");
});

test("scripts gone halfway through a batch: what is done is handed over, with the reason", async ({ page }) => {
  const seen = new Set<string>();
  // The converter runs in a fresh worker for each file: the second one finds its script gone.
  await open(page, "/convert", (_, __, url) => seen.has(url) || !seen.add(url));
  await page.locator('input[type="file"][multiple]').last().setInputFiles(["one", "two", "three"].map((n) => ({ ...FILE, name: `${n}.3mf` })));
  const dl = await page.waitForEvent("download");
  expect(Object.keys(await openDownload(dl))).toHaveLength(1);
  await expect(page.getByText(/1 converted, 2 skipped \(two\.3mf, three\.3mf\).*Reload the page/)).toBeVisible();
});
