// The whole model is in the 3D preview, in the middle, whatever its shape. A tall one sat too high by its own height, so
// its top was cut off (Dec 2026).
import { test, expect, type Page } from "@playwright/test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { paintedThreeMF } from "./lib/threemf";

type Box = { at: [number, number, number]; size: [number, number, number] };
/** A file with one box per plate, all in one strong color. */
function boxes(list: Box[]) {
  const files = unzipSync(new Uint8Array(paintedThreeMF(["#FF00FF", "#FF00FF", "#FF00FF", "#FF00FF"])));
  const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const objects = list.map(({ at: [x, y, z], size: [w, d, h] }, n) => {
    const corners = [0, h].flatMap((up) => [[0, 0], [w, 0], [w, d], [0, d]].map(([a, b]) => `<vertex x="${x + a}" y="${y + b}" z="${z + up}"/>`));
    return `<object id="${n + 1}" type="model"><mesh><vertices>${corners.join("")}</vertices><triangles>${faces.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh></object>`;
  });
  files["3D/3dmodel.model"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objects.join("")}</resources><build>${list.map((_, n) => `<item objectid="${n + 1}"/>`).join("")}</build></model>`);
  files["Metadata/model_settings.config"] = strToU8(`<config>${list.map((_, n) => `<object id="${n + 1}"><metadata key="name" value="p${n + 1}"/><metadata key="extruder" value="1"/></object>`).join("")}${list.map((_, n) => `<plate><metadata key="plater_id" value="${n + 1}"/><model_instance><metadata key="object_id" value="${n + 1}"/><metadata key="instance_id" value="0"/></model_instance></plate>`).join("")}</config>`);
  return { name: "shape.3mf", mimeType: "model/3mf", buffer: Buffer.from(zipSync(files)) };
}
/** Where the model is in the picture, as shares of it: left, top, right, bottom. The backdrop has hardly any color. */
const where = (page: Page) => page.evaluate(() => new Promise<number[]>((done) => {
  const from = document.querySelector<HTMLCanvasElement>("canvas[aria-label^='3D preview']")!, c = document.createElement("canvas"), g = c.getContext("2d", { willReadFrequently: true })!;
  const look = () => {
    c.width = from.width; c.height = from.height;
    g.drawImage(from, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    if (!d[3]) return void requestAnimationFrame(look); // no picture in this turn
    let l = 1, t = 1, r = 0, b = 0;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) < 60) continue;
      l = Math.min(l, x / c.width); r = Math.max(r, (x + 1) / c.width); t = Math.min(t, y / c.height); b = Math.max(b, (y + 1) / c.height);
    }
    done([l, t, r, b]);
  };
  requestAnimationFrame(look);
}));
async function open(page: Page, list: Box[]) {
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles(boxes(list));
  await expect(page.getByRole("img", { name: /3D preview/ })).toBeVisible();
}
async function inTheMiddle(page: Page) {
  const [l, t, r, b] = await where(page);
  for (const edge of [l, t]) expect(edge).toBeGreaterThan(0.02);
  for (const edge of [r, b]) expect(edge).toBeLessThan(0.98);
  expect(Math.abs((l + r) / 2 - 0.5)).toBeLessThan(0.08);
  expect(Math.abs((t + b) / 2 - 0.5)).toBeLessThan(0.08);
}

const SHAPES: Record<string, Box> = {
  flat: { at: [0, 0, 0], size: [100, 100, 1] },
  tall: { at: [0, 0, 0], size: [15, 15, 200] },
  wide: { at: [0, 0, 0], size: [300, 10, 10] },
  "very small": { at: [0, 0, 0], size: [0.6, 0.4, 0.5] },
  "far off and above the bed": { at: [400, -200, 80], size: [40, 40, 60] },
};
for (const [name, box] of Object.entries(SHAPES)) test(`a ${name} model is whole and in the middle`, async ({ page }) => {
  await open(page, [box]);
  await inTheMiddle(page);
});

test("several plates: each one alone, and all together", async ({ page }) => {
  await open(page, [{ at: [0, 0, 0], size: [30, 30, 120] }, { at: [150, 0, 0], size: [60, 60, 2] }]);
  const widths: number[] = [];
  for (const shown of ["plate:0", "plate:1", "all"]) {
    await page.getByRole("combobox").filter({ has: page.locator(`option[value="${shown}"]`) }).selectOption(shown);
    await expect(page.getByRole("img", { name: /3D preview/ })).toBeVisible();
    await page.waitForTimeout(500);
    const [l, t, r, b] = await where(page);
    widths.push(r - l);
    // Together they are a tall one beside a flat one: whole, but the middle of what is seen isn't the picture's.
    if (shown === "all") expect(Math.min(l, t, 1 - r, 1 - b)).toBeGreaterThan(0.02);
    else await inTheMiddle(page);
  }
  expect(widths[2]).toBeGreaterThan(widths[0] * 1.5); // really both
});

test("a view turned by hand stays when a color changes", async ({ page }) => {
  await open(page, [{ at: [0, 0, 0], size: [80, 20, 40] }]);
  const box = (await page.getByRole("img", { name: /3D preview/ }).boundingBox())!, before = await where(page);
  await page.mouse.move(box.x + 100, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + 190, { steps: 8 });
  await page.mouse.up();
  let turned = await where(page);
  await expect.poll(async () => { await page.waitForTimeout(400); const now = await where(page), same = now.join() === turned.join(); turned = now; return same; }).toBe(true);
  expect(turned.join()).not.toBe(before.join());
  const slots = page.locator('input[type="color"]');
  for (let i = 0; i < 4; i++) await slots.nth(i).fill("#00ffff");
  await page.waitForTimeout(800);
  const after = await where(page);
  after.forEach((edge, i) => expect(Math.abs(edge - turned[i])).toBeLessThan(0.01));
});
