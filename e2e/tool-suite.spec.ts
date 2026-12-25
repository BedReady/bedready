// The tool-suite chrome (Dec 16 2026, Figma 97:727): Tools menu, phone menu sections, tool tabs, and
// the one thin strip that replaced the sponsor bar and the referral carousel.
import { test, expect } from "@playwright/test";

for (const locale of ["en", "ar"]) {
  const pre = locale === "en" ? "" : `/${locale}`;

  test(`Tools menu opens, lists 4 tools + 4 more, closes on Escape · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${pre}/convert`);
    const btn = page.locator("header button[aria-expanded]").first();
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await btn.click();
    await expect(btn).toHaveAttribute("aria-expanded", "true");
    const links = page.locator(`[id="${await btn.getAttribute("aria-controls")}"] a`);
    await expect(links).toHaveCount(8);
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
}
