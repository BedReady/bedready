// Splitting a project into one file per plate: each plate keeps its own place and its own prime tower.
import { expect, test } from "@playwright/test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { json, openDownload, paintedThreeMF, text } from "./lib/threemf";

/** Two 256 mm plates, one part on each; `towers`: how many of them the project gives a tower place. */
function twoPlates(towers: number): Buffer {
  const files = unzipSync(new Uint8Array(paintedThreeMF(undefined, {
    printable_area: ["0x0", "256x0", "256x256", "0x256"], wipe_tower_x: ["15", "150"].slice(0, towers), wipe_tower_y: ["200", "30"].slice(0, towers),
  })));
  const root = text(files, "3D/3dmodel.model");
  const object = /<object id="1"[\s\S]*?<\/object>/.exec(root)![0];
  files["3D/3dmodel.model"] = strToU8(root.replace(object, object + object.replace('id="1"', 'id="2"'))
    .replace('<item objectid="1"/>', '<item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 60 0"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 347.2 180 0"/>'));
  files["Metadata/model_settings.config"] = strToU8(`<config>${[1, 2].map((n) => `<object id="${n}"><metadata key="name" value="p${n}"/><metadata key="extruder" value="1"/></object>`).join("")}${[1, 2].map((n) => `<plate><metadata key="plater_id" value="${n}"/><model_instance><metadata key="object_id" value="${n}"/><metadata key="instance_id" value="0"/></model_instance></plate>`).join("")}</config>`);
  return Buffer.from(zipSync(files));
}

for (const towers of [2, 1]) {
  test(`split by plate, ${towers} tower place(s) for two plates`, async ({ page }) => {
    await page.goto("/convert");
    await page.locator('input[type="file"]').first().setInputFiles({ name: "two.3mf", mimeType: "model/3mf", buffer: twoPlates(towers) });
    await page.getByText("Split into separate files").click();
    await page.getByRole("button", { name: "Plate (2)" }).click();
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Convert & split" }).click()]);
    const second = unzipSync((await openDownload(dl))["two_plate-2.u1.3mf"]);
    const at = /<item\b[^>]*transform="([^"]+)"/.exec(text(second, "3D/3dmodel.model"))![1].split(/\s+/).map(Number);
    // 40, 180 on its own plate; from the middle of 256 to the middle of the U1's bed it is 7.5 and 8 more, for the tower too.
    expect([at[9], at[10]].map((v) => Math.round(v * 10) / 10)).toEqual([47.5, 188]);
    await expect(page.getByText(/Done — 2 files/)).toBeVisible();
    const told = page.getByText(/In two_plate-2\.u1\.3mf, the prime tower may stand on the model\./);
    await expect(told).toHaveCount(towers === 1 ? 1 : 0);
    if (towers === 1) return;
    const settings = json<Record<string, unknown>>(second, "Metadata/project_settings.config");
    expect([settings.wipe_tower_x, settings.wipe_tower_y].flat().map(Number)).toEqual([157.5, 38]);
  });
}

// The U1's own settings name one corner for the tower. A plate's part can stand there: the maker's place has to win.
test("with the tested U1 profile, whole project: every plate's tower goes with its parts", async ({ page }) => {
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "two.3mf", mimeType: "model/3mf", buffer: twoPlates(2) });
  await page.getByRole("button", { name: /Use tested U1 profile/ }).click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Clean for U1" }).click()]);
  const settings = json<Record<string, unknown>>(await openDownload(dl), "Metadata/project_settings.config");
  expect([settings.wipe_tower_x, settings.wipe_tower_y].map((v) => [v].flat().map(Number))).toEqual([[22.5, 157.5], [208, 38]]);
  await expect(page.getByText(/prime tower may stand/)).toHaveCount(0);
});

test("a plate that has to move as a whole onto a smaller bed: the page says so", async ({ page }) => {
  const files = unzipSync(new Uint8Array(twoPlates(2)));
  files["3D/3dmodel.model"] = strToU8(text(files, "3D/3dmodel.model").replace("1 0 0 0 1 0 0 0 1 100 60 0", "1 0 0 0 1 0 0 0 1 235 60 0"));
  await page.goto("/convert?to=bambu-a1-mini");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "off.3mf", mimeType: "model/3mf", buffer: Buffer.from(zipSync(files)) });
  await page.getByRole("button", { name: /A1 mini/ }).last().click();
  await expect(page.getByText(/didn't fit in the middle of the Bambu Lab A1 mini's bed/)).toBeVisible();
});
