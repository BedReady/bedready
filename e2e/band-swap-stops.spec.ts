// Keeping every colour with filament swaps: the page says what happens to the file's own pauses BEFORE converting.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { json, openDownload, paintedThreeMF, text } from "./lib/threemf";

/** A tower of five 10 mm stretches, each one colour: walls only between them, so no layer holds two. */
function banded(extra: Record<string, string> = {}): Buffer {
  const verts: string[] = [];
  const tris: string[] = [];
  ["4", "8", "0C", "1C", "2C"].forEach((code, i) => {
    const b = i * 8;
    for (const z of [i * 10, i * 10 + 10]) for (const [x, y] of [[0, 0], [20, 0], [20, 20], [0, 20]]) verts.push(`<vertex x="${x}" y="${y}" z="${z}"/>`);
    for (const [p, q, r] of [...(i === 0 ? [[0, 2, 1], [0, 3, 2]] : []), ...(i === 4 ? [[4, 5, 6], [4, 6, 7]] : []), [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]])
      tris.push(`<triangle v1="${b + p}" v2="${b + q}" v3="${b + r}" paint_color="${code}"/>`);
  });
  const files = unzipSync(new Uint8Array(paintedThreeMF(["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF"], { filament_type: Array(5).fill("PLA") })));
  files["3D/3dmodel.model"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`);
  files["Metadata/custom_gcode_per_layer.xml"] = strToU8(`<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="5" type="1" extruder="1" color="" extra="Magnet" gcode="M400 U1"/><layer top_z="40.2" type="0" extruder="1" color="" extra="" gcode=""/></plate></custom_gcodes_per_layer>`);
  for (const [path, body] of Object.entries(extra)) files[path] = strToU8(body);
  return Buffer.from(zipSync(files));
}

test("a clash on a swap layer is named by the option before converting, and again with the result", async ({ page }) => {
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "bands.3mf", mimeType: "model/3mf", buffer: banded() });
  const lost = page.getByText(/falls on or right next to the layer of a filament change\. A layer can hold only one, so it is left out\. Height: 40\.2 mm/);
  const option = page.getByLabel(/Print all 5 colors exactly/);
  await expect(option).toBeVisible();
  await expect(lost).toHaveCount(0);
  await option.check();
  await expect(lost).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Clean for U1" }).first().click()]);
  await expect(lost).toHaveCount(2);
  const xml = text(await openDownload(dl), "Metadata/custom_gcode_per_layer.xml");
  expect([...xml.matchAll(/top_z="([\d.]+)" type="(\d)"/g)].map((m) => `${+(+m[1]).toFixed(2)}:${m[2]}`)).toEqual(["5:1", "40.25:1"]); // the U1's first layer is 0.25
  expect(xml).toContain('extra="Magnet"');
});

test("uneven layers: a stop close to a swap is named before converting, and the swap stays", async ({ page }) => {
  const own = `<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="40.32" type="0" extruder="1" color="" extra="" gcode=""/></plate></custom_gcodes_per_layer>`;
  const heights = "object_id=1|0.000000;0.200000;4.000000;0.200000;4.000000;0.280000;50.000000;0.280000\n";
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "uneven.3mf", mimeType: "model/3mf", buffer: banded({ "Metadata/custom_gcode_per_layer.xml": own, "Metadata/layer_heights_profile.txt": heights }) });
  await page.getByLabel(/Print all 5 colors exactly/).check();
  const lost = page.getByText(/right next to the layer of a filament change\. A layer can hold only one, so it is left out\. Height: 40\.32 mm/);
  await expect(lost).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Clean for U1" }).first().click()]);
  await expect(lost).toHaveCount(2);
  const xml = text(await openDownload(dl), "Metadata/custom_gcode_per_layer.xml");
  expect([...xml.matchAll(/top_z="([\d.]+)" type="(\d)"/g)].map((m) => `${+(+m[1]).toFixed(2)}:${m[2]}`)).toEqual(["40.1:1"]);
  await expect(page.getByText(/uneven layer heights, so a filament change may come one layer early/)).toHaveCount(2);
});

test("supports in a filament of their own: no swap on their head, and the page says why the option is missing", async ({ page }) => {
  const why = page.getByText(/Filament-swap pauses are not offered for this file: with the filaments it uses, some parts would print in the wrong color/);
  const option = page.getByLabel(/Print all 5 colors exactly/);
  for (const [filament, offered] of [["4", true], ["1", false]] as const) {
    const files = unzipSync(new Uint8Array(banded()));
    const settings = JSON.parse(new TextDecoder().decode(files["Metadata/project_settings.config"]));
    files["Metadata/project_settings.config"] = strToU8(JSON.stringify({ ...settings, enable_support: "1", support_filament: filament }));
    await page.goto("/convert");
    await page.locator('input[type="file"]').first().setInputFiles({ name: "supports.3mf", mimeType: "model/3mf", buffer: Buffer.from(zipSync(files)) });
    await expect(offered ? option : why).toBeVisible();
    await expect(offered ? why : option).toHaveCount(0);
  }
});

test("object by object, or on a raft: no swaps, and the page says why", async ({ page }) => {
  for (const [key, value, why] of [["print_sequence", "by object", /prints one object after another/], ["raft_layers", "3", /prints on a raft/]] as const) {
    const files = unzipSync(new Uint8Array(banded()));
    files["Metadata/project_settings.config"] = strToU8(JSON.stringify({ ...json<Record<string, unknown>>(files, "Metadata/project_settings.config"), [key]: value }));
    await page.goto("/convert");
    await page.locator('input[type="file"]').first().setInputFiles({ name: "bands.3mf", mimeType: "model/3mf", buffer: Buffer.from(zipSync(files)) });
    await expect(page.getByText(why)).toBeVisible();
    await expect(page.getByLabel(/Print all 5 colors exactly/)).toHaveCount(0);
  }
});

/** A zip without the times it was made at (in each file's header and in the directory): the only bytes two runs may differ in. */
function timeless(zip: Buffer): Buffer {
  const out = Buffer.from(zip);
  for (const [mark, at] of [["PK\x03\x04", 10], ["PK\x01\x02", 12]] as const)
    for (let i = out.indexOf(mark, 0, "latin1"); i >= 0; i = out.indexOf(mark, i + 4, "latin1")) out.fill(0, i + at, i + at + 4);
  return out;
}

test("the page's language changes what is read, never the file: German and English give the same bytes", async ({ page }) => {
  for (const [target, button] of [["u1", /^(Clean for U1|Für U1 aufbereiten)/], ["bambu-p1s", /Bambu Lab P1S/]] as const) {
    const got: Buffer[] = [];
    for (const [path, box, height] of [["/convert", /Print all 5 colors exactly/, "10.0–20.0 mm"], ["/de/convert", /Alle 5 Farben exakt drucken/, "10,0–20,0 mm"]] as const) {
      await page.goto(target === "u1" ? path : `${path}?to=${target}`);
      await page.locator('input[type="file"]').first().setInputFiles({ name: "bands.3mf", mimeType: "model/3mf", buffer: banded() });
      if (target === "u1") {
        await page.getByLabel(box).check();
        await expect(page.getByText(height)).toBeVisible();
      }
      const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: button }).first().click()]);
      if (target === "u1") await expect(page.locator("ol.list-decimal li")).toHaveText(path === "/convert" ? /T1: change .*#FF0000.* to .*#FF00FF.* at 40\.25 mm/ : /T1: bei 40,25 mm von .*#FF0000.* auf .*#FF00FF.* wechseln/);
      got.push(timeless(readFileSync((await dl.path())!)));
    }
    expect(got[0].length).toBeGreaterThan(500);
    expect(got[1].equals(got[0]), target).toBe(true);
  }
});

test("a loaded file, its swap list and the Full Spectrum settings fit a 320 px phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const extra = () => page.evaluate("document.documentElement.scrollWidth - innerWidth");
  for (const path of ["/fr/convert", "/tr/convert", "/ar/convert"]) { // the longest words, and right to left
    await page.goto(path);
    await page.locator('input[type="file"]').first().setInputFiles({ name: "bands.3mf", mimeType: "model/3mf", buffer: banded() });
    const box = page.locator("div", { hasText: "M600" }).locator('input[type="checkbox"]').last();
    await expect(box).toBeVisible();
    expect(await extra(), `${path} loaded`).toBeLessThanOrEqual(0);
    await page.locator("label", { hasText: "Full Spectrum" }).locator('input[type="checkbox"]').first().check();
    await expect(page.locator("#mlh, #mlh-cfs").first()).toBeVisible();
    expect(await extra(), `${path} Full Spectrum`).toBeLessThanOrEqual(0);
  }
});
