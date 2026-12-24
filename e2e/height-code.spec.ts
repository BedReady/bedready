// Raw G-code a project runs at a height, and the filament reminder: the page says both, and the file is without the code.
import { expect, test } from "@playwright/test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { openDownload, paintedThreeMF, text } from "./lib/threemf";

const XML = `<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="0.25" type="4" extruder="1" color="" extra="G1 X45.461 Y48" gcode=""/><layer top_z="2" type="1" extruder="1" color="" extra="Add the magnet" gcode="M400 U1"/></plate></custom_gcodes_per_layer>`;

test("moved to another printer: the heights are named, the pause stays, and the filament is to be chosen again", async ({ page }) => {
  const buffer = Buffer.from(zipSync({ ...unzipSync(new Uint8Array(paintedThreeMF())), "Metadata/custom_gcode_per_layer.xml": strToU8(XML) }));
  await page.goto("/convert?to=bambu-a1");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "pa.3mf", mimeType: "model/3mf", buffer });
  // Said before converting, for the printer chosen on the page.
  await expect(page.getByText(/Converting for your Bambu Lab A1 removes this project's printer commands \(G-code\) at 0\.25 mm/)).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Bambu Lab A1/ }).first().click()]);
  await expect(page.getByText(/Printer commands \(G-code\) at 0\.25 mm were written for another printer/)).toBeVisible();
  await expect(page.getByText(/Choose your filament again in the slicer/)).toBeVisible();
  const xml = text(await openDownload(dl), "Metadata/custom_gcode_per_layer.xml");
  expect(xml).not.toContain("X45.461");
  expect(xml).toContain("Add the magnet");
  expect(xml).not.toContain("M400 U1");
});

test("import to current printer: the same, in words that name no printer", async ({ page }) => {
  const buffer = Buffer.from(zipSync({ ...unzipSync(new Uint8Array(paintedThreeMF())), "Metadata/custom_gcode_per_layer.xml": strToU8(XML) }));
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "pa.3mf", mimeType: "model/3mf", buffer });
  // Said before converting, under the outputs, and again with the result.
  const slider = page.getByText(/Some slicers drop pauses and color changes from this file/);
  await expect(slider).toHaveCount(1);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Import to current printer/ }).click()]);
  await expect(page.getByText(/at 0\.25 mm were removed, because they only work on the printer they were written for/)).toBeVisible();
  await expect(slider).toHaveCount(2);
  const xml = text(await openDownload(dl), "Metadata/custom_gcode_per_layer.xml");
  expect(xml).not.toContain("X45.461");
  expect(xml).toContain("Add the magnet");
});
