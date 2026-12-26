// Bambu Studio fills in every value that isn't marked as changed from the preset the project NAMES, start and end code
// included. A file for another Bambu printer therefore has to name that printer's own presets (Dec 2026: with the
// source's names and the code left blank, the chamber fan of a P1S never started).
import table from "./bambu-presets.json";

/** The preset's name ending, then its numbers in the order of NUMBERS, and the plates' first layers where one differs; -1 where it has none. */
type Filament = [suffix: string, ...numbers: number[]];
/** What a person hears about, with the difference that counts. The bed's is that of the plate the file is set to. */
const NUMBERS: [key: string, from: number][] = [
  ["nozzle_temperature_initial_layer", 1e-6], ["nozzle_temperature", 1e-6], ["filament_flow_ratio", 1e-6], ["filament_max_volumetric_speed", 1e-6],
  ["textured_plate_temp", 10], ["hot_plate_temp", 10], ["eng_plate_temp", 10], ["cool_plate_temp", 10], ["supertack_plate_temp", 10],
];
/** Without an entry of their own in the list of changes, these count as the maker's when they aren't the source preset's. */
const WEIGHED = 4, LIMIT = 3; // the first four; the fastest flow belongs to a nozzle size
const PLATES = NUMBERS.slice(WEIGHED).map(([k]) => k);
const PRESETS = table as unknown as Record<string, { filament: Record<string, Filament>; process: Record<string, string>; limits: Record<string, string[]> }>;

/** "Bambu PLA Basic @BBL X1C" → "Bambu PLA Basic"; undefined for a name that is no preset of Bambu's own ("… - Copy", "… @System"). */
const baseOf = (name: unknown): string | undefined => /^(.*?)(?: @BBL [A-Z0-9]+(?: 0\.\d nozzle)?)?$/.exec(String(name ?? ""))?.[1] || undefined;
const has = (o: object | undefined, k: string | undefined): k is string => !!o && k !== undefined && Object.hasOwn(o, k);

/** A preset of Bambu's by its full name, whatever printer the file is for: an X1E project names X1C presets. */
let named: Map<string, Filament> | undefined;
const presetNamed = (name: string): Filament | undefined => {
  named ??= new Map(Object.values(PRESETS).flatMap((m) => Object.entries(m.filament).map(([base, row]) => [base + row[0], row] as const)));
  const p1s = / @BBL P1S 0\.4 nozzle$/.exec(name); // a new name, in the table by its old one
  return named.get(name) ?? (p1s ? PRESETS["Bambu Lab P1S 0.4 nozzle"]?.filament[name.slice(0, p1s.index)] : undefined);
};

/**
 * Name the target's own filament presets, in place. A preset of the person's own keeps its name and gets the new parent.
 * What the maker didn't change gets the new preset's value: Bambu Studio's window uses that one whatever the file says, its
 * command line and other slicers the file's.
 * `listed`: the file's list of changes fits its filaments. Bambu Studio leaves it out when nothing was changed, but so may
 * a program that changed something: then a nozzle temperature, flow or limit that isn't the source preset's stays, marked.
 * `nozzle`: the source's, since a limit for another size is no wish for this one. Nor is a higher one from a preset we don't
 * know: an H2C's own 25 is more than a P1S melts.
 * `own[i]`: slot i now has one. `differs`: at least one of them has another nozzle or bed temperature, flow or fastest
 * flow than the file, where the maker didn't change it. `bed`: the temperature setting of the file's plate, if known.
 */
export function nameBambuFilaments(o: Record<string, unknown>, machine: string, bed?: string, { listed = true, nozzle }: { listed?: boolean; nozzle?: number } = {}): { own: boolean[]; differs: boolean } {
  const known = PRESETS[machine]?.filament;
  const ids = Array.isArray(o.filament_settings_id) ? [...(o.filament_settings_id as unknown[])] : [];
  const parents = Array.isArray(o.inherits_group) ? [...(o.inherits_group as unknown[])] : [];
  const marks = Array.isArray(o.different_settings_to_system) ? (o.different_settings_to_system as unknown[]) : [];
  const valueOf = (k: string, i: number): number => {
    const v = Array.isArray(o[k]) ? (o[k] as unknown[]) : [];
    return v.length === ids.length && v[i] != null ? Number(v[i]) : NaN; // one entry per filament (collapseFilamentVariants)
  };
  const put = (k: string, i: number, value: number) => {
    const v = valueOf(k, i);
    if (value >= 0 && Number.isFinite(v) && v !== value) o[k] = (o[k] as unknown[]).map((x, j) => (j === i ? String(value) : x));
  };
  const sameNozzle = nozzle === undefined || machine.endsWith(` ${nozzle} nozzle`), keep: string[][] = ids.map(() => []);
  let differs = false;
  const own = ids.map((id, i) => {
    const parent = !!parents[i + 1], name = String((parent ? parents[i + 1] : id) ?? ""), base = baseOf(name);
    if (!has(known, base) || (!parent && name === base && !presetNamed(name))) return false; // "Bambu PETG HF" alone is a person's
    const [suffix, ...values] = known[base];
    if (parent) parents[i + 1] = base + suffix;
    else ids[i] = base + suffix;
    const changed = listed ? String(marks[i + 1] ?? "").split(";") : [], source = presetNamed(name);
    NUMBERS.forEach(([k, from], n) => {
      if (values[n] < 0 || changed.includes(k)) return;
      const v = valueOf(k, i), other = Math.abs(v - values[n]) >= from;
      if (!listed && n < WEIGHED && other && (n !== LIMIT || (sameNozzle && (source || v < values[n]))) && !(Math.abs(v - Number(source?.[n + 1])) < from)) return void keep[i].push(k);
      if (other && (!k.endsWith("_plate_temp") || k === bed)) differs = true;
      put(k, i, values[n]);
    });
    PLATES.forEach((k, n) => {
      if (!changed.includes(`${k}_initial_layer`)) put(`${k}_initial_layer`, i, values[NUMBERS.length + n] ?? values[WEIGHED + n]);
    });
    return true;
  });
  if (own.some(Boolean)) {
    o.filament_settings_id = ids;
    if (parents.length) o.inherits_group = parents;
  }
  if (keep.some((k) => k.length))
    o.different_settings_to_system = Array.from({ length: ids.length + 2 }, (_, j) => [...new Set([...String(marks[j] ?? "").split(";").filter(Boolean), ...(keep[j - 1] ?? [])])].join(";"));
  return { own, differs };
}

/** The same for the process ("0.20mm Standard @BBL X1C" → "… @BBL A1"), where the target has one of that layer height and name. True: it has a new name. */
export function nameBambuProcess(o: Record<string, unknown>, machine: string): boolean {
  const parents = Array.isArray(o.inherits_group) ? [...(o.inherits_group as unknown[])] : [];
  const before = parents[0] || o.print_settings_id, name = bambuPresetName("process", before, machine);
  if (!name || name === before) return false;
  if (parents[0]) o.inherits_group = [name, ...parents.slice(1)];
  else o.print_settings_id = name;
  // The purge tower was placed with the file's own size, and the presets differ (35 mm wide on the X1C, 60 on the P2S):
  // it stays that size, or it could grow into a model.
  o.prime_tower_width ??= "35"; // what the placing takes when the file doesn't say
  const marks = Array.isArray(o.different_settings_to_system) ? [...(o.different_settings_to_system as unknown[])] : [];
  const filaments = Array.isArray(o.filament_settings_id) ? o.filament_settings_id.length : 1;
  while (marks.length < filaments + 2) marks.push("");
  const first = String(marks[0] ?? "").split(";").filter(Boolean);
  marks[0] = [...new Set([...first, ...["prime_tower_width", "prime_tower_brim_width"].filter((k) => k in o)])].join(";");
  o.different_settings_to_system = marks;
  return true;
}

/**
 * The printer's own limits for speed and acceleration, in place; nothing for one we have no preset of. Bambu Studio's window
 * takes them from the preset it has itself. Its command line knows only the file, and a general printer's when they are missing:
 * those are slower than the printer, in the G-code (M201 to M205) and so in the time. A start code is never written without
 * these in the same step. Never listed as changed, or an old value would win there.
 */
export function setBambuLimits(o: Record<string, unknown>, machine: string): void {
  for (const [k, v] of Object.entries(PRESETS[machine]?.limits ?? {})) o[k] = v.slice();
}

/**
 * A project without the names of its print and filament presets gets them empty, in place: Bambu Studio's window reads an
 * empty name like a missing one, and its command line crashes on a missing one. A name that is there stays, in its place.
 * No preset is chosen for anybody.
 * True: the file names no print profile, and the person has to choose one.
 */
export function emptyMissingNames(o: Record<string, unknown>): boolean {
  const names = (v: unknown) => (v == null ? [] : [v].flat()).map((x) => (typeof x === "string" || typeof x === "number" ? String(x) : ""));
  const process = names(o.print_settings_id), filaments = names(o.filament_settings_id);
  if (typeof o.print_settings_id !== "string") o.print_settings_id = process.find((x) => x.trim()) ?? "";
  const n = Math.max(1, filaments.length, Array.isArray(o.filament_colour) ? o.filament_colour.length : 0);
  o.filament_settings_id = Array.from({ length: n }, (_, i) => filaments[i] ?? "");
  return !process.some((x) => x.trim());
}

/** The target's own name of a preset of Bambu's, or undefined. */
export function bambuPresetName(kind: "filament" | "process", name: unknown, machine: string): string | undefined {
  const known = PRESETS[machine]?.[kind], base = baseOf(name);
  return has(known, base) ? base + [known[base]].flat()[0] : undefined;
}
