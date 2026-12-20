// The smaller tools on the tool-page template (Dec 20 2026, Figma 107:18): the "More tools" row, the
// title block, the mixer's blends and the calibration card sketch beside the settings from 1024 px,
// and the Orca search plate.
import { test, expect } from "@playwright/test";

const PAGES = [
  { path: "/mixer", current: 0 },
  { path: "/calibrate", current: 1 },
  { path: "/orca-filaments", current: 2 },
  { path: "/stickers", current: 3 },
];

for (const locale of ["en", "ar"]) {
  const pre = locale === "en" ? "" : `/${locale}`;

  for (const p of PAGES) {
    test(`${p.path}: More tools row marks this page, title + promise · ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${pre}${p.path}`);
      const links = page.locator("main nav.tool-tabs a");
      await expect(links).toHaveCount(4);
      await expect(links.nth(p.current)).toHaveAttribute("aria-current", "page");
      await expect(page.locator("main nav.tool-tabs a[aria-current]")).toHaveCount(1);
      await expect(page.locator("main h1")).toHaveCount(1);
      await expect(page.locator("main h1 + p")).not.toBeEmpty();
    });
  }

  test(`mixer: blends sit beside the filaments from 1024 px, below them on a phone · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${pre}/mixer`);
    const bases = page.locator("main section").first();
    const blends = page.getByTestId("blends");
    const [b, a] = [await bases.boundingBox(), await blends.boundingBox()];
    // Side by side: their tops overlap vertically, and LTR puts the blends right (RTL left).
    expect(a!.y).toBeLessThan(b!.y + b!.height);
    if (locale === "en") expect(a!.x).toBeGreaterThan(b!.x + b!.width - 1);
    else expect(a!.x + a!.width).toBeLessThan(b!.x + 1);

    await page.setViewportSize({ width: 390, height: 844 });
    const [b2, a2] = [await bases.boundingBox(), await blends.boundingBox()];
    expect(a2!.y).toBeGreaterThan(b2!.y + b2!.height - 1);
  });

  test(`calibrate: the sketch follows the settings, and Download is in a phone's first screen · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${pre}/calibrate`);
    const sketch = page.getByTestId("card-sketch");
    await expect(sketch.locator("div[aria-hidden] > span")).toHaveCount(14);
    await expect(sketch.locator("li")).toHaveCount(2);
    const btn = page.locator("main button.btn-primary");
    const box = await btn.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);

    await page.locator('main input[type="range"]').fill("8");
    await expect(sketch.locator("div[aria-hidden] > span")).toHaveCount(8);

    // Two colours too close to measure: no plan, so no sketch — just the hint.
    await page.locator("main input:not([type])").nth(1).fill("#111111");
    await expect(sketch.locator("div[aria-hidden] > span")).toHaveCount(0);
    await expect(btn).toBeDisabled();
  });

  test(`orca: search, filters and count in one plate under the title; install note folded · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${pre}/orca-filaments`);
    const search = page.locator('main input[type="search"]');
    await expect(search).toBeVisible();
    const box = await search.boundingBox();
    expect(box!.y).toBeLessThan(400);
    const details = page.locator("main details").first();
    await expect(details).not.toHaveAttribute("open", /.*/);
    await details.locator("summary").click();
    await expect(details.locator("code").first()).toBeVisible();
  });
}
