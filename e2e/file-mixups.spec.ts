// One page, two files: what is on screen, and what downloads, must be the LAST file's.
import { test, expect, type Page } from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { SERVER_FALLBACK } from "../src/lib/server-fallback";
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

/** Conversions end the way a browser that runs out of memory ends them, until the page has `enoughMemory`. */
const runOutOfMemory = (page: Page) => page.addInitScript(() => {
  const Real = window.Worker;
  window.Worker = class extends Real {
    postMessage(msg: unknown, ...rest: unknown[]) {
      if ((msg as { kind?: string })?.kind === "clean" && !("enoughMemory" in window)) setTimeout(() => this.onmessage?.(new MessageEvent("message", { data: { ok: false, error: "Array buffer allocation failed" } })));
      else (super.postMessage as (...a: unknown[]) => void)(msg, ...rest);
    }
  } as typeof Worker;
});

for (const swaps of [false, true]) test(`a file this browser has no memory for, ${swaps ? "with" : "without"} swap pauses: ${swaps ? "says what can help, and offers no upload" : "offers our server, and uploads nothing by itself"}`, async ({ page }) => {
  const calls: string[] = [];
  page.on("request", (r) => { if (/\/api\/convert\?/.test(r.url())) calls.push(r.url()); });
  await runOutOfMemory(page);
  await page.goto("/convert");
  const parts = unzipSync(new Uint8Array(paintedThreeMF(swaps ? ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666"] : undefined)));
  if (swaps) for (const p of Object.keys(parts)) if (p.endsWith(".model")) parts[p] = strToU8(strFromU8(parts[p]).replace(/ paint_color="\w+"/g, ""));
  if (swaps) parts["Metadata/custom_gcode_per_layer.xml"] = strToU8(`<custom_gcodes_per_layer><plate><plate_info id="1"/>${[1, 2, 3, 4, 5].map((e) => `<layer top_z="${e * 2 + 0.2}" type="2" extruder="${e}" color="#${e}${e}${e}${e}${e}${e}" extra="" gcode="tool_change"/>`).join("")}</plate></custom_gcodes_per_layer>`);
  await page.locator('input[type="file"]').first().setInputFiles({ name: "big.3mf", mimeType: "model/3mf", buffer: Buffer.from(zipSync(parts)) });
  if (swaps) await page.getByRole("checkbox", { name: /M600 spool-swap pauses/ }).check();
  await page.getByRole("button", { name: /Clean for U1/i }).first().click();
  const advice = page.getByText("Big files can be slow or run out of memory in the browser. A desktop browser with more memory can help, or converting without filament-swap pauses.", { exact: true });
  const offer = page.getByRole("button", { name: /Try converting on our server/i });
  await expect(swaps ? advice : offer).toBeVisible();
  await expect(swaps ? offer : advice).toHaveCount(0);
  await expect(page.getByText(/Too big for the server/)).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("a file the converter refuses: its own reason, no advice about memory, no upload", async ({ page }) => {
  const unclear = paintedThreeMF(undefined, { nozzle_temperature: Array.from({ length: 10 }, (_, i) => String(200 + i)) });
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "mixed.3mf", mimeType: "model/3mf", buffer: unclear });
  await page.getByRole("button", { name: /Clean for U1/i }).first().click();
  await expect(page.getByRole("alert").filter({ hasText: /We can't tell which temperature/ })).toBeVisible();
  await expect(page.getByText(/more memory can help/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /on our server/i })).toHaveCount(0);
});

test("converted on our server: the file, and what to check in the visitor's language", async ({ page }) => {
  let asked = "";
  await page.route("**/api/convert?*", async (r) => {
    asked = new URL(r.request().url()).search;
    await r.fulfill({ status: 200, body: paintedThreeMF(), headers: { "content-type": "model/3mf", "x-bedready-notes": "height_code;mm=0.25/14.2,plate_moved,code_from_next_year" } });
  });
  await runOutOfMemory(page);
  await page.goto("/de/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "big.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  await page.getByRole("button", { name: /Für U1 aufbereiten/ }).first().click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Server/ }).click()]);
  expect(dl.suggestedFilename()).toBe("big.u1.3mf");
  expect(asked).toBe("?mode=preserve&fullSpectrum=0");
  const note = page.locator(".notice-warn").filter({ hasText: "14,2" }).last();
  await expect(note).toContainText("0,25; 14,2"); // the server sends points, the German page shows commas
  await expect(note).toContainText("Die Anordnung einer Platte");
  await expect(note).not.toContainText("code_from_next_year");
});

test("the server is busy: asked once more by itself, then said in the visitor's language", async ({ page }) => {
  test.skip(!SERVER_FALLBACK, "the server is off: lib/server-fallback.ts");
  let asked = 0;
  let busyFor = 1;
  await page.route("**/api/convert?*", async (r) => {
    if (++asked > busyFor) return r.fulfill({ status: 200, body: paintedThreeMF(), headers: { "content-type": "model/3mf" } });
    await r.fulfill({ status: 503, body: JSON.stringify({ error: "Busy.", code: "busy" }), headers: { "content-type": "application/json", "retry-after": "5" } });
  });
  await runOutOfMemory(page);
  await page.goto("/de/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "big.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  await page.getByRole("button", { name: /Für U1 aufbereiten/ }).first().click();
  const server = page.getByRole("button", { name: /Server/ });
  await Promise.all([page.waitForEvent("download"), server.click()]);
  expect(asked).toBe(2);

  // Busy both times: no third try.
  await page.reload();
  asked = 0;
  busyFor = 9;
  await page.locator('input[type="file"]').first().setInputFiles({ name: "big.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  await page.getByRole("button", { name: /Für U1 aufbereiten/ }).first().click();
  await server.click();
  await expect(page.getByText("Unser Server wandelt gerade eine andere Datei um")).toBeVisible({ timeout: 15_000 });
  expect(asked).toBe(2);
});

test("the server is offered for a failed U1 conversion only: it makes nothing but U1 files", async ({ page }) => {
  test.skip(!SERVER_FALLBACK, "the server is off: lib/server-fallback.ts");
  await runOutOfMemory(page);
  await page.goto("/convert?to=creality-k2");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "big.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  const offer = page.getByRole("button", { name: /Try converting on our server/i });
  const note = page.getByText(/Optional fallback for files the browser can't handle/);
  await page.getByRole("button", { name: "Convert for Creality K2 Plus", exact: true }).click();
  await expect(page.getByText(/A desktop browser with more memory can help/)).toBeVisible();
  await expect(offer).toHaveCount(0);
  await expect(note).toHaveCount(0);
  // The same page, asked for a U1 file after all.
  await page.getByRole("button", { name: /Clean for U1/i }).click();
  await expect(offer).toBeVisible();
  await expect(note).toBeVisible();
});

test("a server conversion that comes back after another file was picked is dropped", async ({ page }) => {
  test.skip(!SERVER_FALLBACK, "the server is off: lib/server-fallback.ts");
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
  await runOutOfMemory(page);
  await page.goto("/convert");
  const input = page.locator('input[type="file"]').first();
  await input.setInputFiles({ name: "first.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  await page.getByRole("button", { name: /Clean for U1/i }).click();
  await page.getByRole("button", { name: /Try converting on our server/i }).click();
  await expect.poll(() => asked).toBe(true);
  await page.evaluate(() => { Object.assign(window, { enoughMemory: true }); });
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
