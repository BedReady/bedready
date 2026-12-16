// The bugs from the Dec 13 design review of bedready.io, each pinned where a visitor meets it.
// Figma 85:439 (unreadable file, localised 404).
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

const hexes = (s: string) => [...new Set((s.match(/#[0-9A-Fa-f]{6}/g) ?? []).map((h) => h.toUpperCase()))];
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

test.describe("unreadable file on /convert", () => {
  for (const locale of ["en", "ar"]) {
    test(`says so, offers next steps, and shows no outputs · ${locale}`, async ({ page }) => {
      await page.goto(locale === "en" ? "/convert" : `/${locale}/convert`);
      await page.locator('input[type="file"][accept=".3mf,.stl,.zip"]').setInputFiles({
        name: "broken.3mf",
        mimeType: "model/3mf",
        buffer: Buffer.from("this is not a zip file at all\n"),
      });
      const alert = page.locator(".notice-error[role=alert]");
      await expect(alert).toBeVisible();
      // The plate no longer claims "Ready — choose an output below".
      await expect(page.getByText(/Ready — choose an output below/)).toHaveCount(0);
      // Two actions: choose another file, send it to us.
      await expect(alert.getByRole("button")).toHaveCount(2);
      // Nothing acts on the file: no primary convert button, no settings panel.
      await expect(page.locator("button.btn-primary.btn-lg")).toHaveCount(0);
    });
  }
});

test.describe("/image with a loaded picture", () => {
  test("does not scroll sideways on a 390 px phone (en, ar)", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ["/image", "/ar/image"]) {
      await page.goto(path);
      await page.locator('input[type="file"]').setInputFiles("e2e/fixtures/logo-4-colors.png");
      await expect(page.getByTestId("flat-palette")).toBeVisible();
      const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(extra, `${path}: page is ${extra}px wider than the screen`).toBe(0);
    }
  });

  test("a four-colour logo keeps red, blue, yellow and white, each once", async ({ page }) => {
    await page.goto("/image");
    await page.locator('input[type="file"]').setInputFiles({
      name: "logo.png",
      mimeType: "image/png",
      buffer: readFileSync("e2e/fixtures/logo-4-colors.png"),
    });
    const palette = page.getByTestId("flat-palette");
    await expect(palette).toBeVisible();
    const shown = await palette.locator(":scope > span").allInnerTexts();
    const list = shown.map((s) => hexes(s)[0]!).filter(Boolean);
    expect(list.length, `palette ${list.join(" ")}`).toBe(new Set(list).size);
    // Each of the file's colours has a swatch within a small distance of it (edges are resampled).
    for (const [name, want] of [["white", [255, 255, 255]], ["red", [220, 30, 60]], ["blue", [20, 60, 200]], ["yellow", [250, 210, 0]]] as const) {
      const near = list.some((h) => rgb(h).every((c, i) => Math.abs(c - want[i]!) <= 40));
      expect(near, `${name} missing from ${list.join(" ")}`).toBe(true);
    }
  });
});

test.describe("unknown URLs", () => {
  for (const [path, lang, heading] of [["/no-such-page", "en", "Page not found"], ["/ar/no-such-page", "ar", "الصفحة غير موجودة"]] as const) {
    test(`${path} gets the localised 404 inside the site chrome`, async ({ page }) => {
      const res = await page.goto(path);
      expect(res?.status()).toBe(404);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await expect(page.locator("header")).toBeVisible();
      await expect(page.locator("footer")).toBeVisible();
      // The four tools.
      await expect(page.locator("main ul li a")).toHaveCount(4);
    });
  }
});
