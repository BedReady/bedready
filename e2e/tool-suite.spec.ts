// The tool-suite chrome (Dec 16 2026, Figma 97:727): Tools menu, phone menu sections, tool tabs, and
// the one thin strip that replaced the sponsor bar and the referral carousel.
import { test, expect } from "@playwright/test";

for (const locale of ["en", "ar"]) {
  const pre = locale === "en" ? "" : `/${locale}`;

  test(`Tools menu opens, lists 4 tools + 5 more, closes on Escape · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${pre}/convert`);
    const btn = page.locator("header button[aria-expanded]").first();
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await btn.click();
    await expect(btn).toHaveAttribute("aria-expanded", "true");
    const links = page.locator(`[id="${await btn.getAttribute("aria-controls")}"] a`);
    await expect(links).toHaveCount(9);
    await page.keyboard.press("Escape");
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await expect(btn).toBeFocused();
  });

  test(`tool tabs: current one marked, HueForge switches in place · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${pre}/image`);
    const tabs = page.locator("main nav.tool-tabs a");
    await expect(tabs).toHaveCount(4);
    await expect(tabs.nth(1)).toHaveAttribute("aria-current", "page");
    await tabs.nth(2).click();
    await expect(tabs.nth(2)).toHaveAttribute("aria-current", "page");
    await expect(page).toHaveURL(/mode=hueforge/);
    await tabs.nth(3).click();
    await expect(page).toHaveURL(/\/image\/lithophane/);
    await expect(page.locator("main nav.tool-tabs a").nth(3)).toHaveAttribute("aria-current", "page");
  });

  test(`top strip on a phone is two lines, 24 px each, with one referral, no images; no carousel · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${pre}/convert`);
    const strip = page.locator("header + aside");
    await expect(strip).toBeVisible();
    const box = await strip.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(48);
    expect(box!.height).toBeLessThanOrEqual(50);
    await expect(strip.locator("img")).toHaveCount(0);
    await expect(strip.locator('a[rel="sponsored noopener"]')).toHaveCount(1);
    await expect(page.locator(".ref-banner")).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test(`phone menu: Tools, More tools, Site sections · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${pre}/convert`);
    await page.locator("header .nav\\:hidden button").click();
    const nav = page.locator("header nav").last();
    await expect(nav.locator("a")).toHaveCount(4 + 4 + 4 + 1); // tools, more, site, source
    await expect(nav.locator('a[aria-current="page"]')).toHaveCount(1);
  });

  test(`front page lists what else is here, beside or below the plate, until a file is picked · ${locale}`, async ({ page }) => {
    const list = page.locator('main nav[aria-labelledby="also-here"]');
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`${pre}/convert`);
      await expect(list.locator("a")).toHaveCount(6);
      await expect(list.locator("a").first()).toHaveAttribute("href", `${pre}/extension`);
      // The first row is in sight without scrolling.
      const row = (await list.locator("a").first().boundingBox())!;
      expect(row.y + row.height).toBeLessThanOrEqual(height);
      const plate = (await page.locator("main .plate").boundingBox())!;
      if (width > 1000) expect(row.y).toBeLessThan(plate.y + plate.height);
      else expect(row.y).toBeGreaterThan(plate.y + plate.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    }
    await page.setInputFiles('main .plate input[type="file"]', { name: "made-up.stl", mimeType: "model/stl", buffer: Buffer.from("solid a\nendsolid a\n") });
    await expect(list).toHaveCount(0);
  });

  // The query was read as part of the page's name, so these links went to makerrun.com and came back.
  test(`HueForge links stay on this site and open HueForge, also from the image page · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${pre}/convert`);
    const hrefs = await page.locator('a[href*="mode=hueforge"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    expect(hrefs.length).toBeGreaterThanOrEqual(2); // the strip and the Tools menu
    expect([...new Set(hrefs)]).toEqual([`${pre}/image?mode=hueforge`]);

    await page.goto(`${pre}/image`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("header .nav\\:hidden button").click();
    await page.locator('header nav a[href*="mode=hueforge"]').last().click();
    await expect(page).toHaveURL(new RegExp(`${pre}/image\\?mode=hueforge$`));
    await expect(page.locator("main nav.tool-tabs a").nth(2)).toHaveAttribute("aria-current", "page");
    await expect(page.locator("header .nav\\:hidden button")).toHaveAttribute("aria-expanded", "false");
  });
}

test("a page's own link to the converter with a printer chosen stays on this site", async ({ page }) => {
  await page.goto("/u1-to-bambu");
  const hrefs = await page.locator('a[href*="?to=bambu-x1c"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  expect(hrefs.length).toBeGreaterThan(0);
  expect([...new Set(hrefs)]).toEqual(["/convert?to=bambu-x1c"]);
});
