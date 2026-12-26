// A project that changes color by height, more than four, on two plates: each plate gets its own swap pauses, and the page says which.
import { expect, test } from "@playwright/test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { openDownload, paintedThreeMF, text } from "./lib/threemf";

const C = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF"];
const plate = (id: number, more = "") => `<plate><plate_info id="${id}"/>${[2, 3, 4, 5, 6].map((e) => `<layer top_z="${e * 2 + 0.2}" type="2" extruder="${e}" color="${C[e - 1]}" extra="" gcode="tool_change"/>`).join("")}${more}<mode value="MultiAsSingle"/></plate>`;
const V = [[0, 0, 0], [30, 0, 0], [30, 30, 0], [0, 30, 0], [0, 0, 14], [30, 0, 14], [30, 30, 14], [0, 30, 14]];
const T = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
const instance = (n: number) => `<plate><metadata key="plater_id" value="${n + 1}"/><model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="${n}"/></model_instance></plate>`;

test("two plates: the pauses of each, and the file's own on a swap's layer", async ({ page }) => {
  const base = unzipSync(new Uint8Array(paintedThreeMF()));
  const buffer = Buffer.from(zipSync({
    "[Content_Types].xml": base["[Content_Types].xml"],
    "_rels/.rels": base["_rels/.rels"],
    "3D/3dmodel.model": strToU8(`<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">BambuStudio-02.05.00.66</metadata><resources><object id="1" type="model"><mesh><vertices>${V.map((v) => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`).join("")}</vertices><triangles>${T.map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join("")}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/><item objectid="1" transform="1 0 0 0 1 0 0 0 1 407 100 0"/></build></model>`),
    "Metadata/project_settings.config": strToU8(JSON.stringify({ printer_model: "Bambu Lab P1S", printable_area: ["0x0", "256x0", "256x256", "0x256"], nozzle_diameter: ["0.4"], layer_height: "0.2", initial_layer_print_height: "0.2", filament_colour: C, filament_type: C.map(() => "PLA"), filament_settings_id: C.map(() => "Generic PLA") })),
    "Metadata/model_settings.config": strToU8(`<config><object id="1"><metadata key="name" value="p"/><metadata key="extruder" value="1"/></object>${instance(0)}${instance(1)}</config>`),
    "Metadata/custom_gcode_per_layer.xml": strToU8(`<custom_gcodes_per_layer>${plate(1, `<layer top_z="10.2" type="1" extruder="1" color="" extra="Insert magnets" gcode="M400 U1"/>`)}${plate(2)}</custom_gcodes_per_layer>`),
  }));
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "by-layer.3mf", mimeType: "model/3mf", buffer });
  await page.getByRole("checkbox", { name: /M600 spool-swap pauses/ }).check();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Clean for U1" }).first().click()]);
  await expect(page.getByText(/falls on or right next to the layer of a filament change.*Height: 10\.2 mm/)).toBeVisible();
  await expect(page.getByText(/^Plate 1 · T1: change .?#FF0000.? to .?#FF00FF.? at 10\.2 mm/)).toBeVisible();
  await expect(page.getByText(/^Plate 2 · T1: change .?#FF0000.? to .?#FF00FF.? at 10\.2 mm/)).toBeVisible();
  await expect(page.getByText(/put the first four spools back on their heads/)).toHaveCount(2); // with the plan and with the result
  const plates = text(await openDownload(dl), "Metadata/custom_gcode_per_layer.xml").split("</plate>");
  expect(plates[0].match(/gcode="M600"/g)).toHaveLength(1);
  expect(plates[0]).toContain("Insert magnets");
  expect(plates[1].match(/gcode="M600"/g)).toHaveLength(1);
});
