// The Bambu Lab H2D has two nozzles. The converter writes for it, but not with flexible filament, and the image tools
// don't offer it yet: each says so, and no wrong file comes out.
import { expect, test } from "@playwright/test";
import { unzipSync, strFromU8 } from "fflate";
import { readFileSync } from "node:fs";
import { paintedThreeMF } from "./lib/threemf";

const bambuThreeMF = (types: string[]) => paintedThreeMF(["#E53935", "#1E88E5"], {
  printer_model: "Bambu Lab X1 Carbon", printer_settings_id: "Bambu Lab X1 Carbon 0.4 nozzle", print_settings_id: "0.20mm Standard @BBL X1C",
  filament_type: types, filament_settings_id: types.map((t) => `Generic ${t} @BBL X1C`),
});

test("/convert?to= the H2D: a file for both nozzles", async ({ page }) => {
  await page.goto("/convert?to=bambu-h2d");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "two.3mf", mimeType: "model/3mf", buffer: bambuThreeMF(["PLA", "PETG"]) });
  await expect(page.locator("#target-printer")).toHaveValue("bambu-h2d");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Bambu Lab H2D/ }).first().click()]);
  expect(dl.suggestedFilename()).toContain("bambu-h2d");
  const cfg = JSON.parse(strFromU8(unzipSync(new Uint8Array(readFileSync(await dl.path())))["Metadata/project_settings.config"]));
  expect(cfg.extruder_type).toEqual(["Direct Drive", "Direct Drive"]);
});

test("TPU for the H2D: the reason, nothing saved, and no server offer; another printer works", async ({ page }) => {
  let saved = 0;
  page.on("download", () => saved++);
  await page.goto("/convert?to=bambu-h2d");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "soft.3mf", mimeType: "model/3mf", buffer: bambuThreeMF(["PLA", "TPU"]) });
  await page.getByRole("button", { name: /Bambu Lab H2D/ }).first().click();
  await expect(page.getByText(/This file has flexible filament, such as TPU/)).toBeVisible();
  await expect(page.getByRole("button", { name: /on our server/i })).toHaveCount(0);
  expect(saved).toBe(0);
  await page.locator("#target-printer").selectOption("bambu-p1s");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Bambu Lab P1S/ }).first().click()]);
  expect(dl.suggestedFilename()).toContain("bambu-p1s");
});

for (const path of ["/image", "/image/lithophane"]) {
  test(`${path}: a saved H2D becomes the U1, with a word about it`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("bedready:imageTarget", "bambu-h2d"));
    await page.goto(path);
    await expect(page.getByText(/Bambu Lab H2D: BedReady can't make files for this printer yet\. Choose another printer/)).toBeVisible();
    await expect(page.locator('option[value="bambu-h2d"]')).toHaveCount(0);
  });
}
