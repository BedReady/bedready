// A printer that is no longer on offer (targets.ts, canTarget), still chosen by a link or a saved setting:
// the page says so, and no file comes out for it.
import { expect, test } from "@playwright/test";
import { paintedThreeMF } from "./lib/threemf";

const SAYS = /can't convert to this printer yet\. Open the file in Bambu Studio/;

test("/convert?to= a printer not on offer: told before and after the click, and nothing is saved", async ({ page }) => {
  let saved = 0;
  page.on("download", () => saved++);
  await page.goto("/convert?to=bambu-h2d");
  await expect(page.getByText(SAYS)).toBeVisible(); // beside the several-files box, before any file
  await page.locator('input[type="file"]').first().setInputFiles({ name: "painted.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  const picker = page.locator("#target-printer");
  await expect(picker).toHaveValue("bambu-h2d");
  await expect(page.getByText(SAYS)).toHaveCount(1);
  await page.getByRole("button", { name: /Bambu Lab H2D/ }).first().click();
  await expect(page.getByText(SAYS)).toHaveCount(2);
  expect(saved).toBe(0);
  await picker.selectOption("bambu-p1s");
  await expect(picker.locator('option[value="bambu-h2d"]')).toHaveCount(0);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Bambu Lab P1S/ }).first().click()]);
  expect(dl.suggestedFilename()).toContain("bambu-p1s");
});

for (const path of ["/image", "/image/lithophane"]) {
  test(`${path}: a saved printer not on offer becomes the U1, with a word about it`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("bedready:imageTarget", "bambu-h2d"));
    await page.goto(path);
    await expect(page.getByText(/Bambu Lab H2D: BedReady can't make files for this printer yet\. Choose another printer/)).toBeVisible();
    await expect(page.locator('option[value="bambu-h2d"]')).toHaveCount(0);
  });
}
