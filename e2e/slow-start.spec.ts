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

test("converting never starts: pressing Try again twice gives one file, counted once, with the script fetched again", async ({ page }) => {
  let hold = false, counted = 0; const asked: string[] = [], downloads: string[] = [];
  page.on("download", (d) => downloads.push(d.suggestedFilename()));
  await page.route("**/api/convert-count", (route) => { if (route.request().method() === "POST") counted++; return route.fulfill({ status: 204 }); });
  await page.route("**/_next/static/**/*.js", (route) => { asked.push(route.request().url()); if (!hold) return route.continue(); });
  await page.goto("/convert", { waitUntil: "networkidle" });
  await page.locator('input[type="file"]').first().setInputFiles(FILE);
  const go = page.getByRole("button", { name: /Clean for U1/i }).first(), again = page.getByRole("button", { name: "Try again" });
  await expect(go).toBeEnabled();
  await page.waitForLoadState("networkidle");
  hold = true; asked.length = 0;
  await go.click();
  await expect(again).toBeVisible({ timeout: 15_000 });
  const first = asked[0], before = asked.filter((u) => u === first).length;
  hold = false;
  await again.dblclick();
  await expect.poll(() => downloads.length).toBe(1);
  await page.waitForTimeout(1500);
  expect(downloads.length).toBe(1);
  expect(counted).toBe(1);
  expect(asked.filter((u) => u === first).length).toBe(before + 1);
});

test("Try again when the script is really gone: the page says to reload", async ({ page }) => {
  let how: "ok" | "hold" | "gone" = "ok";
  await page.route("**/_next/static/**/*.js", (route) => { if (how === "ok") return route.continue(); if (how === "gone") return route.fulfill({ status: 404, body: "" }); });
  await page.goto("/convert", { waitUntil: "networkidle" });
  how = "hold";
  await page.locator('input[type="file"]').first().setInputFiles(FILE);
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible({ timeout: 15_000 });
  how = "gone";
  await again.click();
  await expect(page.getByRole("alert").filter({ hasText: /Reload the page, then choose your file again/ })).toBeVisible();
  await expect(again).toHaveCount(0);
});

test("lithophane: said at once that the photo is read, after ten seconds that it is slow, and Try again goes on with the same photo", async ({ page }) => {
  let hold = false;
  await page.route("**/_next/static/**/*.js", (route) => { if (!hold) return route.continue(); });
  await page.goto("/image/lithophane", { waitUntil: "networkidle" });
  const photo = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 40; const g = c.getContext("2d")!; g.fillStyle = "#c33"; g.fillRect(0, 0, 40, 20); return c.toDataURL("image/png").split(",")[1]; });
  hold = true;
  await page.locator('input[type="file"]').first().setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: Buffer.from(photo, "base64") });
  await expect(page.getByText(/Reading/).first()).toBeVisible({ timeout: 3000 });
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible({ timeout: 15_000 });
  hold = false;
  await again.click();
  const get = page.getByRole("button", { name: /^Download/ }).first();
  await expect(get).toBeEnabled();
  await Promise.all([page.waitForEvent("download"), get.click()]);
  await expect(again).toHaveCount(0);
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
