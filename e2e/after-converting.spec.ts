// After a conversion: the box at the top says so, and the extension card stays readable in a narrow window.
// And /convert?to=… doesn't promise the U1's slots and slicer to somebody with another printer.
import { test, expect, type Page } from "@playwright/test";
import { paintedThreeMF } from "./lib/threemf";

const pick = (page: Page, name: string) => page.locator('input[type="file"]').first().setInputFiles({ name, mimeType: "model/3mf", buffer: paintedThreeMF() });
async function convert(page: Page, name = "lamp.3mf") {
  await page.goto("/convert");
  await pick(page, name);
  await page.getByRole("button", { name: "Clean for U1" }).first().click();
  await expect(page.getByText("Your file", { exact: true })).toBeVisible();
}

test("the file box says converted and names the new file, until another one is chosen", async ({ page }) => {
  await convert(page);
  const box = page.locator(".plate").first(), said = page.locator('p.sr-only[role="status"]');
  await expect(box).toContainText("Converted");
  await expect(box).toContainText("lamp.u1.3mf");
  await expect(box).not.toContainText("choose an output below");
  await expect(said).toHaveText("Converted: lamp.u1.3mf");
  await pick(page, "vase.3mf");
  await expect(box).toContainText("choose an output below");
  await expect(box).not.toContainText("Converted");
  await expect(said).toHaveText("");
});

for (const width of [320, 390]) {
  test(`a long name stays inside the box, and the card's buttons go below its text (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await convert(page, `${"a-very-long-name-".repeat(6)}lamp.3mf`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const text = (await page.getByText("The free BedReady extension").boundingBox())!, add = (await page.getByRole("link", { name: /^Add to/ }).boundingBox())!;
    expect(text.width).toBeGreaterThan(width * 0.6);
    expect(add.y).toBeGreaterThanOrEqual(text.y + text.height);
  });
}

test("in a wide window the card's buttons stay beside its text", async ({ page }) => {
  await convert(page);
  const text = (await page.getByText("The free BedReady extension").boundingBox())!, add = (await page.getByRole("link", { name: /^Add to/ }).boundingBox())!;
  expect(add.x).toBeGreaterThanOrEqual(text.x + text.width);
});

test("with another printer chosen by the link, the page doesn't speak of the U1's slots or its slicer", async ({ page }) => {
  const how = page.getByRole("listitem").filter({ hasText: "re-slice and print" }), intro = page.getByText("Drop a .3mf from MakerWorld");
  await page.goto("/convert");
  await expect(how).toContainText("Snapmaker Orca");
  await expect(intro).toContainText("Up to four colors stay as they are");
  await page.goto("/convert?to=prusa-mk4-mmu3");
  await expect(how).toContainText("your printer's slicer");
  await expect(intro).toContainText("the slots yours has");
  await expect(intro).not.toContainText("U1");
});
