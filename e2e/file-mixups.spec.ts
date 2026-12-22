// One page, two files: what is on screen, and what downloads, must be the LAST file's.
import { test, expect } from "@playwright/test";
import { openDownload, json, paintedThreeMF, gradientPng, filamentColours } from "./lib/threemf";

test("a 3MF dropped while another is still loading converts with its own colours", async ({ page }) => {
  // Hold the FIRST file's analysis back until the second has finished, whatever this machine's speed.
  await page.addInitScript(() => {
    const Real = window.Worker;
    let held = false;
    window.Worker = class extends Real {
      postMessage(msg: unknown, ...rest: unknown[]) {
        const m = msg as { kind?: string; name?: string };
        const send = () => (super.postMessage as (...a: unknown[]) => void)(msg, ...rest);
        if (!held && m?.kind === "analyze" && m.name === "first.3mf") {
          held = true;
          (window as unknown as { releaseFirst: () => void }).releaseFirst = send;
        } else send();
      }
    } as typeof Worker;
  });
  await page.goto("/convert");
  const input = page.locator('input[type="file"]').first();
  const first = paintedThreeMF(["#112233", "#445566", "#778899", "#AABBCC"]);
  const second = paintedThreeMF(["#FF0000", "#00FF00", "#0000FF", "#FFFF00"]);
  await input.setInputFiles({ name: "first.3mf", mimeType: "model/3mf", buffer: first });
  await page.waitForFunction(() => "releaseFirst" in window);
  await input.setInputFiles({ name: "second.3mf", mimeType: "model/3mf", buffer: second });
  // The second file is ready; its colours are input values, which getByText does not read.
  await expect(page.getByRole("button", { name: /Clean for U1/i })).toBeEnabled();
  await page.evaluate(() => (window as unknown as { releaseFirst: () => void }).releaseFirst());
  await page.waitForTimeout(2500); // the first file's analysis and preview come back, and must be ignored
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /Clean for U1/i }).click(),
  ]);
  expect(dl.suggestedFilename()).toMatch(/^second/);
  const cfg = json<{ filament_colour: string[] }>(await openDownload(dl), "Metadata/project_settings.config");
  expect(cfg.filament_colour.map((c) => c.toUpperCase().slice(0, 7))).toEqual(["#FF0000", "#00FF00", "#0000FF", "#FFFF00"]);
});

test("a photo that cannot be opened leaves the loaded one, and its name, alone", async ({ page }) => {
  await page.goto("/image");
  const input = page.locator('input[type="file"]').first();
  await input.setInputFiles({ name: "good.png", mimeType: "image/png", buffer: gradientPng() });
  await expect(page.getByTestId("flat-palette")).toBeVisible();
  await input.setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a png") });
  await expect(page.locator(".notice-warn")).toBeVisible();
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /Download U1 file/i }).click(),
  ]);
  expect(dl.suggestedFilename()).toMatch(/^good\./);
  expect(filamentColours(await openDownload(dl)).length).toBeGreaterThan(0);
});

test("a refused report says the file was not sent", async ({ page }) => {
  await page.route("**/api/report-conversion", (r) => r.fulfill({ status: 429, body: "{}", headers: { "access-control-allow-origin": "*" } }));
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "x.3mf", mimeType: "model/3mf", buffer: Buffer.from("not a zip") });
  await page.getByRole("button", { name: /Send us this file/i }).click();
  await expect(page.getByText(/That file wasn't sent/)).toBeVisible();
  await expect(page.getByText(/file sent\. We'll use it/)).toHaveCount(0);
});

test("several files at once: a file skipped for unclear temperatures is named, with the reason", async ({ page }) => {
  await page.goto("/convert");
  // Ten temperatures for four filaments, and nothing saying whose they are.
  const unclear = paintedThreeMF(undefined, { nozzle_temperature: Array.from({ length: 10 }, (_, i) => String(200 + i)) });
  const files = [
    { name: "fine.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() },
    { name: "mixed.3mf", mimeType: "model/3mf", buffer: unclear },
  ];
  const input = page.locator('input[type="file"][accept=".3mf"][multiple]');
  const [dl] = await Promise.all([page.waitForEvent("download"), input.setInputFiles(files)]);
  expect(Object.keys(await openDownload(dl))).toEqual(["fine.u1.3mf"]);
  await expect(page.getByText(/1 skipped \(mixed\.3mf\).*mixed\.3mf: We can't tell which temperature/)).toBeVisible();
  await input.setInputFiles(files.slice(1));
  await expect(page.getByText(/^mixed\.3mf: We can't tell which temperature/)).toBeVisible();
});

test("the server is offered for a failed U1 conversion only: it makes nothing but U1 files", async ({ page }) => {
  const unclear = paintedThreeMF(undefined, { nozzle_temperature: Array.from({ length: 10 }, (_, i) => String(200 + i)) });
  await page.goto("/convert?to=creality-k2");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "mixed.3mf", mimeType: "model/3mf", buffer: unclear });
  const offer = page.getByRole("button", { name: /Try converting on our server/i });
  const note = page.getByText(/Optional fallback for files the browser can't handle/);
  await page.getByRole("button", { name: "Convert for Creality K2 Plus", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: /We can't tell which temperature/ })).toBeVisible();
  await expect(offer).toHaveCount(0);
  await expect(note).toHaveCount(0);
  // The same page, asked for a U1 file after all.
  await page.getByRole("button", { name: /Clean for U1/i }).click();
  await expect(offer).toBeVisible();
  await expect(note).toBeVisible();
});

test("a server conversion that comes back after another file was picked is dropped", async ({ page }) => {
  let answer = () => {};
  const held = new Promise<void>((r) => { answer = r; });
  let asked = false;
  await page.route("**/api/convert?*", async (r) => {
    asked = true;
    await held;
    await r.fulfill({ status: 200, body: paintedThreeMF(), headers: { "access-control-allow-origin": "*", "content-type": "model/3mf" } });
  });
  const downloads: string[] = [];
  page.on("download", (d) => downloads.push(d.suggestedFilename()));
  await page.goto("/convert");
  const input = page.locator('input[type="file"]').first();
  const unclear = paintedThreeMF(undefined, { nozzle_temperature: Array.from({ length: 10 }, (_, i) => String(200 + i)) });
  await input.setInputFiles({ name: "first.3mf", mimeType: "model/3mf", buffer: unclear });
  await page.getByRole("button", { name: /Clean for U1/i }).click();
  await page.getByRole("button", { name: /Try converting on our server/i }).click();
  await expect.poll(() => asked).toBe(true);
  await input.setInputFiles({ name: "second.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  await expect(page.getByRole("button", { name: /Clean for U1/i })).toBeEnabled();
  const back = page.waitForResponse(/\/api\/convert\?/);
  answer();
  await (await back).finished();
  await page.waitForTimeout(1000);
  expect(downloads).toEqual([]);
  // The page still belongs to the second file, and converts it.
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Clean for U1/i }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^second/);
});

test("a photo's file that finishes after another photo was picked is dropped", async ({ page }) => {
  // Hold the first photo's conversion until the second photo is on the page.
  await page.addInitScript(() => {
    const Real = window.Worker;
    let held = false;
    window.Worker = class extends Real {
      postMessage(msg: unknown, ...rest: unknown[]) {
        const send = () => (super.postMessage as (...a: unknown[]) => void)(msg, ...rest);
        if (!held && (msg as { kind?: string })?.kind === "clean") {
          held = true;
          (window as unknown as { releaseFirst: () => void }).releaseFirst = send;
        } else send();
      }
    } as typeof Worker;
  });
  const downloads: string[] = [];
  page.on("download", (d) => downloads.push(d.suggestedFilename()));
  await page.goto("/image");
  const input = page.locator('input[type="file"]').first();
  await input.setInputFiles({ name: "first.png", mimeType: "image/png", buffer: gradientPng() });
  const make = page.getByRole("button", { name: /Download U1 file/i });
  await make.click();
  await page.waitForFunction(() => "releaseFirst" in window);
  await input.setInputFiles({ name: "second.png", mimeType: "image/png", buffer: gradientPng(48, 32) });
  await expect(make).toBeEnabled();
  await page.evaluate(() => (window as unknown as { releaseFirst: () => void }).releaseFirst());
  await page.waitForTimeout(2500);
  expect(downloads).toEqual([]);
  const [dl] = await Promise.all([page.waitForEvent("download"), make.click()]);
  expect(dl.suggestedFilename()).toMatch(/^second\./);
});

test("a file saved for a Prusa says to use Open Project, and not to drag it in", async ({ page }) => {
  await page.goto("/convert?to=prusa-xl-5t");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "painted.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  await page.getByRole("button", { name: "Convert for Prusa XL 5T", exact: true }).click();
  const card = page.getByRole("region", { name: "Open it in PrusaSlicer" });
  await expect(card).toContainText("use File > Open Project for this file. Don't drag it in");
  // The steps for every other slicer offer dragging, which here puts the purge tower inside the model.
  await expect(card).not.toContainText("drag the .3mf onto the window");
  await page.goto("/convert?to=bambu-a1");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "painted.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  await page.getByRole("button", { name: "Convert for Bambu Lab A1", exact: true }).click();
  await expect(page.getByRole("region", { name: /^Open it in/ })).toContainText("drag the .3mf onto the window");
});
