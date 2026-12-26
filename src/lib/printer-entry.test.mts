import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { cleanThreeMF } from "./convert.ts";
import { MACHINES } from "./targets.ts";

const T = '<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles>';
const MODEL = `<?xml version="1.0"?><model><metadata name="Application">Snapmaker_Orca-2.4.3</metadata><resources><object id="1"><mesh>${T}</mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>`;
const four = (s: string) => Array<string>(4).fill(s);
const PARENT = "Snapmaker PLA @U1", MACHINE = "Snapmaker U1 (0.4 nozzle)";
/** A U1 project with somebody's own printer, filament and process presets; `extra` entries too many in its lists. */
const own = (extra: number) => ({
  printer_model: "Snapmaker U1", printer_settings_id: "My U1", printer_variant: "0.4", nozzle_diameter: four("0.4"),
  filament_colour: ["#000000", "#FFFFFF", "#FF0000", "#00FF00"], filament_type: four("PLA"), filament_settings_id: four("My PLA"), print_settings_id: "My process",
  machine_start_gcode: "; SOURCE", machine_end_gcode: "; SOURCE", change_filament_gcode: "; SOURCE", time_lapse_gcode: "; SOURCE", filament_start_gcode: four("; SOURCE"),
  machine_max_acceleration_x: ["12345", "12345"], inherits: MACHINE,
  inherits_group: ["0.20 Standard @Snapmaker U1", ...Array<string>(4 + extra).fill(PARENT), MACHINE],
  different_settings_to_system: ["layer_height", ...Array<string>(4 + extra).fill("machine_start_gcode;nozzle_temperature"), "machine_start_gcode;machine_max_acceleration_x"],
});

// Bambu Studio (load_config_file_config) reads the printer's entry at the number of filaments + 1.
for (const m of Object.values(MACHINES).filter((x) => x.flavour === "bambu" && !x.nozzles))
  for (const extra of [0, 2])
    test(`${m.id}: somebody's own printer preset leaves nothing behind${extra ? ", with lists too long" : ""}`, async () => {
      const file = new File([zipSync({ "Metadata/project_settings.config": strToU8(JSON.stringify(own(extra))), "3D/3dmodel.model": strToU8(MODEL) }) as BlobPart], "t.3mf");
      const out = unzipSync(new Uint8Array(await (await cleanThreeMF(file, m.id as "bambu-p1s")).blob.arrayBuffer()));
      const text = strFromU8(out["Metadata/project_settings.config"]), o = JSON.parse(text);
      const n = o.filament_colour.length;
      assert.equal(o.printer_settings_id, m.printerSettingsId);
      for (const k of ["inherits_group", "different_settings_to_system"]) assert.deepEqual([o[k].length, o[k][n + 1]], [n + 2, ""], k);
      assert.deepEqual(o.inherits_group.slice(1, n + 1), Array(n).fill(PARENT)); // the filaments' own stay
      assert.equal("inherits" in o, false);
      assert.doesNotMatch(text, /SOURCE|12345|machine_(?!max_)/); // machine_max_: the new printer's own limits, see bambu-presets.test.mts
    });
