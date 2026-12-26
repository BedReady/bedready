// The number boxes read a comma and a point alike. Chrome's own number box dropped the comma: "1,5" became 15.
import { expect, test } from "@playwright/test";
import { gradientPng } from "./lib/threemf";

for (const [path, thinnest, mark, limit] of [
  ["/image/lithophane", "Thinnest", ".", "Up to 5 mm"],
  ["/de/image/lithophane", "Am dünnsten", ",", "Höchstens 5 mm"],
  ["/ar/image/lithophane", "الأرقّ", ".", "الحد الأقصى 5 مم"],
] as const) {
  test(`${path}: 1,5 and 1.5 and ١٫٥ are one and a half, and a limited value says so`, async ({ page }) => {
    await page.goto(path);
    const box = page.getByRole("spinbutton", { name: thinnest, exact: true });
    const type = async (text: string) => { await box.fill(""); await box.pressSequentially(text); await box.press("Tab"); };
    await expect(box).toHaveValue(`0${mark}8`);
    for (const text of ["1,5", "1.5", "١٫٥"]) {
      await type("2");
      await type(text);
      await expect(box).toHaveValue(`1${mark}5`);
      await expect(box).toHaveAttribute("aria-valuenow", "1.5");
    }
    await type("1,5,2"); // no guess: the last good value
    await expect(box).toHaveValue(`1${mark}5`);
    await expect(page.getByText(limit)).toHaveCount(0);
    await type("15");
    await expect(box).toHaveValue(`5${mark}0`);
    await expect(page.getByText(limit)).toBeVisible();
    await expect(box).toHaveAccessibleDescription(limit);
    await box.press("ArrowDown");
    await expect(box).toHaveValue(`4${mark}9`);
    await expect(page.getByText(limit)).toHaveCount(0);
    await box.press("ArrowUp");
    await expect(box).toHaveValue(`5${mark}0`);
  });
}

test("/de/image: size and thickness read a comma too, and say their limits", async ({ page }) => {
  await page.goto("/de/image");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "g.png", mimeType: "image/png", buffer: gradientPng(48, 36) });
  const size = page.getByRole("spinbutton", { name: "Größe (mm, längste Seite)", exact: true });
  const thickness = page.getByRole("spinbutton", { name: "Dicke (mm)", exact: true });
  await expect(thickness).toHaveValue("2,4");
  await thickness.fill("1,5");
  await thickness.press("Tab");
  await expect(thickness).toHaveValue("1,5");
  await expect(thickness).toHaveAttribute("aria-valuenow", "1.5");
  await thickness.press("ArrowUp");
  await expect(thickness).toHaveValue("1,6");
  await size.fill("999");
  await size.press("Tab");
  await expect(size).toHaveValue("250");
  await expect(page.getByText("Höchstens 250 mm")).toBeVisible();
});
