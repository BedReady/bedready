// A Bambu printer with two nozzles (an H2D). Bambu Studio takes the project's settings only when they name each nozzle's
// extruder, and it lays the values marked as changed over its own preset by nozzle and hot end. What a file for one
// nozzle says is said for both here. Facts from Bambu Studio 2.9.2.62 (Preset.cpp, PrintConfig.cpp) and its H2D profiles.
import { materialFromPresetName } from "./convert";

/** Process settings with one entry per nozzle and hot end (print_options_with_variant). */
const PER_NOZZLE = [
  "initial_layer_speed", "initial_layer_infill_speed", "outer_wall_speed", "inner_wall_speed", "small_perimeter_speed", "small_perimeter_threshold",
  "sparse_infill_speed", "internal_solid_infill_speed", "vertical_shell_speed", "top_surface_speed", "enable_overhang_speed", "overhang_1_4_speed",
  "overhang_2_4_speed", "overhang_3_4_speed", "overhang_4_4_speed", "overhang_totally_speed", "enable_height_slowdown", "slowdown_start_height",
  "slowdown_start_speed", "slowdown_start_acc", "slowdown_end_height", "slowdown_end_speed", "slowdown_end_acc", "bridge_speed", "gap_infill_speed",
  "support_speed", "support_interface_speed", "travel_speed", "travel_speed_z", "default_acceleration", "travel_acceleration",
  "travel_short_distance_acceleration", "initial_layer_travel_acceleration", "initial_layer_acceleration", "outer_wall_acceleration",
  "inner_wall_acceleration", "sparse_infill_acceleration", "top_surface_acceleration", "top_solid_infill_flow_ratio",
];
const STANDARD = "Direct Drive Standard", HIGH_FLOW = "Direct Drive High Flow", TPU_FLOW = "Direct Drive TPU High Flow", E3D = "Direct Drive E3D High Flow";
/** The hot ends an H2D's process presets have values for, per nozzle. A value marked as changed counts only for the ones the file names. */
const HOT_ENDS: [nozzle: string, kind: string][] = [["1", STANDARD], ["1", HIGH_FLOW], ["1", E3D], ["2", STANDARD], ["2", HIGH_FLOW], ["2", TPU_FLOW], ["2", E3D]];
/** Said by the material, or by a name whatever the material says ("NinjaFlex", "Soft 95A"). A hardness is 60A to 98A: "15A" and "2.85A" are not one. */
const FLEXIBLE = /TPU|TPE|TPC|TPR|TPV|PEBA|SEBS|flex|elast|rubber\b|ninjatek|varioshore|\bsoft\b(?![ -]?touch)|(?:^|[^\d.])(?:[6-8]\d|9[0-8]) ?A\b/i;
/** Names that only sound like it: a color, and the opposite. */
const NOT_FLEXIBLE = /\b(?:reflex|inflex)/gi;

/** Only the left nozzle prints these on an H2D (`filament_printable` 1). A filament without a preset of the target's has no such guard. */
const LEFT_ONLY = new Set(["PPA-CF", "PPS-CF", "PET-CF"]);

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const material = (o: Record<string, unknown>, i: number): string => String(list(o.filament_type)[i] || materialFromPresetName(list(o.filament_settings_id)[i]) || "");

/** Flexible filament: some may only go in the right nozzle, and nobody has seen such a file open and slice yet. */
export function hasFlexible(o: Record<string, unknown>): boolean {
  const n = Math.max(list(o.filament_type).length, list(o.filament_settings_id).length);
  // The preset one of the person's own comes from has its name in inherits_group, after the process's.
  return Array.from({ length: n }, (_, i) => [material(o, i), list(o.filament_settings_id)[i], list(o.inherits_group)[i + 1]].join(" ")).some((s) => FLEXIBLE.test(s.replace(NOT_FLEXIBLE, "")));
}

/** The settings of another printer's file, for two nozzles, in place. */
export function forTwoNozzles(o: Record<string, unknown>): void {
  const ids = list(o.print_extruder_id).map(Number), hotends = list(o.print_extruder_variant).map(String);
  const named = ids.length > 0 && ids.length === hotends.length;
  const first = named ? ids.flatMap((id, i) => (id === 1 ? [i] : [])) : [];
  const rows = first.length ? first : [0];
  // Each hot end gets what the file says for one of its kind on the first nozzle, else what it says first.
  const from = HOT_ENDS.map(([, kind]) => rows.find((i) => named && hotends[i] === kind) ?? rows[0]);
  for (const k of PER_NOZZLE) {
    if (o[k] === undefined) continue;
    const v = Array.isArray(o[k]) ? (o[k] as unknown[]) : [o[k]], any = v.find((x) => x !== null);
    if (any === undefined) delete o[k];
    else o[k] = from.map((i) => v[i] ?? any);
  }
  o.print_extruder_id = HOT_ENDS.map(([nozzle]) => nozzle);
  o.print_extruder_variant = HOT_ENDS.map(([, kind]) => kind);
  delete o.extruder_ams_count; // the other printer's AMS units, by its nozzles
  const n = list(o.filament_colour).length;
  // Which nozzle prints which filament is the slicer's to decide: "Auto For Flush", said the way Bambu Studio saves it. A
  // list left from the other printer, or no word about it, puts everything on the left nozzle.
  for (const k of ["filament_volume_map", "filament_nozzle_map"]) delete o[k];
  o.filament_map_mode = "Auto For Flush";
  o.filament_map = Array<string>(Math.max(n, 1)).fill("1");
  if (n) o.filament_printable = Array.from({ length: n }, (_, i) => (LEFT_ONLY.has(material(o, i).toUpperCase()) ? "1" : "3"));
  if (n && !Array.isArray(o.flush_volumes_matrix)) {
    // One table per nozzle: with none, the slicer's own is for a single one.
    o.flush_volumes_matrix = Array.from({ length: 2 * n * n }, (_, i) => ((i % (n * n)) % (n + 1) ? "280" : "0"));
    o.flush_multiplier = ["1", "1"];
  }
}

/** A plate's own assignment goes as well: it would come before the project's. */
export const withoutPlateNozzles = (xml: string): string => xml.replace(/[ \t]*<metadata key="filament_(?:map_mode|maps|volume_maps)" value="[^"]*"\s*\/>[ \t]*\r?\n?/g, "");
