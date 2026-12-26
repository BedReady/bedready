// A page, or the part of it that does the work, that is slow to arrive: the visitor's file is not lost, and the page says so.
import { expect, test } from "@playwright/test";
import { openDownload, paintedThreeMF } from "./lib/threemf";

const FILE = { name: "model.3mf", mimeType: "model/3mf", buffer: paintedThreeMF(["#112233", "#445566", "#778899", "#AABBCC"]) };

test("the converting part never arrives: said after ten seconds, and Try again finishes the same file", async ({ page }) => {
  let hold = false, held = 0;
  await page.route("**/_next/static/**/*.js", (route) => { if (hold) held++; else return route.continue(); }); // held: never answered
  await page.goto("/convert", { waitUntil: "networkidle" });
  hold = true;
  await page.locator('input[type="file"]').first().setInputFiles(FILE);
  const line = page.getByText(/unusually long to start/), again = page.getByRole("button", { name: "Try again" });
  await expect(page.getByText(/Reading/).first()).toBeVisible();
  await expect(line).toHaveCount(0);
  await expect(line).toBeVisible({ timeout: 15_000 });
  expect(held).toBeGreaterThan(0);
  hold = false;
  await again.click();
  await expect(line).toHaveCount(0);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Clean for U1/i }).first().click()]);
  expect(Object.keys(await openDownload(dl)).length).toBeGreaterThan(0);
  await expect(line).toHaveCount(0);
});

for (const [path, file, shown] of [
  ["/convert", FILE, /Clean for U1/i],
  ["/image", { name: "photo.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") }, /Download/i],
] as const) test(`${path}: a file chosen before the page's script is ready is taken once it is`, async ({ page }) => {
  let go = () => {}; const ready = new Promise<void>((r) => { go = r; });
  await page.route("**/_next/static/**/*.js", async (route) => { await ready; await route.continue(); });
  await page.goto(path, { waitUntil: "commit" });
  const input = page.locator('input[type="file"]').first();
  await input.setInputFiles({ ...file });
  await page.waitForTimeout(500);
  go();
  await expect(page.getByRole("button", { name: shown }).first()).toBeEnabled();
  expect(await input.evaluate((el: HTMLInputElement) => el.files!.length)).toBe(0);
});
