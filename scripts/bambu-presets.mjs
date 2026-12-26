// Writes src/lib/bambu-presets.json from Bambu Studio's public profiles: node scripts/bambu-presets.mjs <BambuStudio>/resources/profiles/BBL
// Names only, plus the numbers a person should hear about when they differ. No G-code.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const root = process.argv[2];
const PRINTERS = ["Bambu Lab P1S", "Bambu Lab P2S", "Bambu Lab X1 Carbon", "Bambu Lab A1", "Bambu Lab A1 mini"];
const kinds = Object.fromEntries(["filament", "process", "machine"].map((kind) => [kind, new Map(
  readdirSync(`${root}/${kind}`, { recursive: true }).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(`${root}/${kind}/${f}`, "utf8"))).map((j) => [j.name, j]),
)]));
const full = (kind, name) => {
  const j = kinds[kind].get(name);
  if (!j) throw new Error(`${kind}: no ${name}`);
  return { ...(j.inherits ? full(kind, j.inherits) : {}), ...j };
};
// Since Studio 2.4 six P1S filaments have a name of their own. A slicer older than that (and OrcaSlicer before 2.5) doesn't know
// it, and one that does turns the old name into it when it opens a project. So the old one is written. Only for the 0.4 nozzle,
// the one we convert for: there the old presets named the P1S (checked in 1.10 and 2.3; the map has the six in 2.4 to 2.9).
const renamed = JSON.parse(readFileSync(`${root}/filament/filament_name_map.json`, "utf8"));
const written = (machine, nozzle, name) => (nozzle === "0.4" && Object.entries(renamed[machine] ?? {}).find(([, to]) => to === name)?.[0]) || name;
const NUMBERS = ["nozzle_temperature_initial_layer", "nozzle_temperature", "filament_flow_ratio", "filament_max_volumetric_speed", "textured_plate_temp", "hot_plate_temp", "eng_plate_temp", "cool_plate_temp", "supertack_plate_temp"];
// A plate's first layer, for the few presets where one differs from the rest.
const first = (p) => {
  const plates = NUMBERS.slice(4), v = plates.map((k) => Number([p[`${k}_initial_layer`]].flat()[0] ?? p[k]?.[0] ?? -1));
  return plates.some((k, i) => v[i] !== Number(p[k]?.[0] ?? -1)) ? v : [];
};
const out = {};
for (const printer of PRINTERS) for (const nozzle of ["0.2", "0.4", "0.6", "0.8"]) {
  const machine = `${printer} ${nozzle} nozzle`, filament = {}, process_ = {};
  for (const kind of ["filament", "process"]) for (const name of [...kinds[kind].keys()].sort()) {
    const p = full(kind, name);
    if (p.instantiation !== "true" || !(p.compatible_printers ?? []).includes(machine)) continue;
    const base = name.split(" @")[0], suffix = (kind === "filament" ? written(machine, nozzle, name) : name).slice(base.length), to = kind === "filament" ? filament : process_;
    if (base in to) throw new Error(`${machine}: two presets called ${base}`);
    to[base] = kind === "filament"
      ? [suffix, ...NUMBERS.map((k) => Number(p[k]?.[0] ?? -1)), ...first(p)]
      : suffix;
  }
  // The printer's own limits for speed and acceleration, normal and silent, as its preset has them for the standard hot end.
  const m = full("machine", machine), row = m.printer_extruder_variant.indexOf("Direct Drive Standard");
  if (row < 0) throw new Error(`${machine}: no standard hot end`);
  const limits = Object.fromEntries(Object.entries(m).filter(([k, v]) => k.startsWith("machine_max_") && Array.isArray(v)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => {
    if (v.length !== 2 * m.printer_extruder_variant.length) throw new Error(`${machine}: ${k} has ${v.length}`);
    // One row is taken for all: a preset whose hot ends differ needs every row in the file, never a shortened list.
    if (v.some((x, i) => x !== v[i % 2])) throw new Error(`${machine}: ${k} differs between its hot ends`);
    return [k, v.slice(2 * row, 2 * row + 2)];
  }));
  out[machine] = { filament, process: process_, limits };
}
const lines = Object.entries(out).map(([m, v]) => `${JSON.stringify(m)}:{"filament":{\n${Object.entries(v.filament).map(([k, x]) => `${JSON.stringify(k)}:${JSON.stringify(x)}`).join(",\n")}},\n"process":${JSON.stringify(v.process)},\n"limits":${JSON.stringify(v.limits)}}`);
writeFileSync(new URL("../src/lib/bambu-presets.json", import.meta.url), `{${lines.join(",\n")}}\n`);
