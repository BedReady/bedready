#!/usr/bin/env node
// Slicer golden check: converter output through REAL slicers.
//
// Unit tests read our own output with our own parser, so they agree with whatever we wrote. Three
// classes of bug got past them in Nov 2026 and showed up the moment a real slicer opened the file:
//   - the HueForge U1 template carried ABS values under a "Generic PLA" label, so Snapmaker Orca
//     sliced every HueForge export at M104 S270 with a 90 °C bed (#100);
//   - PLA Orca filament profiles had no bed temperature, so the bed was 0 °C (#99) — the same
//     class of fault, and what the bed assertion below exists for;
//   - retarget bugs that changed a printer's extruder count or tool mapping (#102/#104/#106/#110).
//
// This builds a handful of outputs from synthetic fixtures through the real converter code
// (cleanThreeMF, imageToHueForgeU1 → buildU1_3mf, buildFlatU1_3mf), slices each with the Snapmaker
// Orca CLI (and PrusaSlicer for Prusa retargets), and asserts on the G-code:
//   - the slicer exits 0 and prints no "Invalid values" / "not compatible" error;
//   - every tool the print uses heats to a PLA nozzle temperature (M104 S200–S249, never S260+);
//   - the bed (M140/M190) is 50–70 °C;
//   - the number of tools used equals the number of slots the fixture paints;
//   - a Prusa MMU3 retarget keeps its five extruders.
//
// Run:  npx tsx scripts/slicer-golden.mjs [case-name ...]
// Slicers are found from ORCA_BIN / PRUSA_BIN, then ./.slicers/{orca,prusa}/AppRun (where the
// nightly workflow unpacks its AppImages), then the macOS apps in /Applications (stable PrusaSlicer
// before an alpha: the 3.0 alphas abort on CLI export). A slicer that is not found is a failure,
// unless SLICER_GOLDEN_SKIP_MISSING=1 (then its cases are reported as skipped).
// Output goes to SLICER_GOLDEN_OUT (default: ./slicer-golden-out); failing cases keep their input
// 3MF, G-code and slicer log under <out>/failed/<case>/ for the workflow to upload.
//
// Not part of `npm test`: it needs two desktop slicers and takes a minute or two.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { join, resolve } from "node:path";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";

import { cleanThreeMF } from "../src/lib/convert.ts";
import { MACHINES, u1NozzleVariant } from "../src/lib/targets.ts";
import { encodeSolidPaint } from "../src/lib/paint.ts";
import { buildFlatU1_3mf } from "../src/lib/hueforge-3mf.ts";
import { imageToHueForgeU1 } from "../src/lib/hueforge-pipeline.ts";
import { planLithophane } from "../src/lib/lithophane.ts";
import { quantize, buildPanelMesh, buildImage3MF } from "../src/lib/image-model.ts";
import { stlSetTo3MF } from "../src/lib/stl-set.ts";
import { lithophaneTo3MF } from "../src/lib/lithophane-3mf.ts";
import { planFullColour } from "../src/lib/fullcolour.ts";
import { fullColourTo3MF } from "../src/lib/fullcolour-3mf.ts";

const OUT = resolve(process.env.SLICER_GOLDEN_OUT || "slicer-golden-out");
const SKIP_MISSING = process.env.SLICER_GOLDEN_SKIP_MISSING === "1";
const TIMEOUT_MS = Number(process.env.SLICER_GOLDEN_TIMEOUT_MS) || 10 * 60 * 1000;
const ONLY = process.argv.slice(2).filter((a) => !a.startsWith("-"));

// ---------- slicers ----------

function findBin(envName, candidates) {
  const fromEnv = process.env[envName];
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
  return candidates.find((p) => existsSync(p)) ?? null;
}

/** Installed macOS apps named `prefix*.app`, stable releases before alphas/betas, newest name first. */
function macApps(prefix, inner) {
  try {
    const pre = (n) => (/alpha|beta|rc\d/i.test(n) ? 1 : 0);
    return readdirSync("/Applications")
      .filter((n) => n.startsWith(prefix) && n.endsWith(".app"))
      .sort((a, b) => pre(a) - pre(b) || b.localeCompare(a))
      .map((n) => join("/Applications", n, inner));
  } catch {
    return [];
  }
}

// Where the nightly workflow unpacks the AppImages (and where a local copy can go too; gitignored).
const LOCAL = resolve(".slicers");
const ORCA = findBin("ORCA_BIN", [
  join(LOCAL, "orca/AppRun"),
  "/Applications/Snapmaker Orca.app/Contents/MacOS/Snapmaker_Orca",
]);
const PRUSA = findBin("PRUSA_BIN", [
  join(LOCAL, "prusa/AppRun"),
  ...macApps("PrusaSlicer", "Contents/MacOS/PrusaSlicer"),
  // Prusa's own macOS installer puts it in a folder of its own.
  "/Applications/Original Prusa Drivers/PrusaSlicer.app/Contents/MacOS/PrusaSlicer",
]);

// Upstream OrcaSlicer, when installed: every Orca case must ALSO slice there. It reads U1 files
// differently from Snapmaker Orca: it refuses a purge matrix that is not n×n, and it keeps a file's
// own start G-code (which it cannot parse) unless the file names a slicer it knows and declares a
// difference. Each of those broke a whole family of outputs without any Snapmaker Orca run noticing
// (#152, #155, image tools 2026-12-01). Optional: skipped when absent, as on CI.
const UPSTREAM_ORCA = findBin("UPSTREAM_ORCA_BIN", [
  join(LOCAL, "orcaslicer/AppRun"),
  "/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer",
]);

// Bambu Studio, when installed: the proof slicer for the Bambu targets (X1C, P1S, A1, A1 mini).
// OrcaSlicer cannot stand in for it: it rejects values Bambu Studio writes and reads, such as
// raft_first_layer_expansion -1. Its cases are skipped when it is absent (CI does not install it).
const BAMBU = findBin("BAMBU_BIN", [
  join(LOCAL, "bambu/AppRun"),
  "/Applications/BambuStudio.app/Contents/MacOS/BambuStudio",
]);

/**
 * The printer preset a project names, as the Bambu Studio APP sees it. A converted file names the
 * target's system preset ("Bambu Lab A1 mini 0.4 nozzle") and leaves out the printer keys it does not
 * change, start and tool-change G-code included (retargetPrinterIdentity). Opening it, the app fills
 * every such key from that system preset (PresetCollection::load_external_preset →
 * update_non_diff_values_to_base_config). The CLI does not: it fills them from built-in defaults, so a
 * two-colour file slices with "G28" for a start and no tool changes at all. So this builds the
 * system preset from the app's own bundle (inherits chain + its "<name> template <key>.json" G-code
 * files) and hands it to the CLI with --load-settings, which outranks the 3MF's values.
 */
function bambuSystemPrinter(input, dir) {
  const machineDir = resolve(BAMBU, "../../Resources/profiles/BBL/machine");
  const cfg = JSON.parse(strFromU8(unzipSync(new Uint8Array(readFileSync(input)))["Metadata/project_settings.config"]));
  const name = cfg.printer_settings_id;
  if (!name || !existsSync(join(machineDir, `${name}.json`))) return null;
  const chain = [];
  for (let n = name; n && existsSync(join(machineDir, `${n}.json`)); ) {
    const j = JSON.parse(readFileSync(join(machineDir, `${n}.json`), "utf8"));
    chain.unshift(j);
    n = j.inherits;
  }
  const out = {};
  for (const j of chain) Object.assign(out, j);
  for (const j of chain) {
    for (const f of readdirSync(machineDir).filter((f) => f.startsWith(`${j.name} template `))) {
      const t = JSON.parse(readFileSync(join(machineDir, f), "utf8"));
      for (const [k, v] of Object.entries(t)) if (k !== "name" && k !== "instantiation") out[k] = v;
    }
  }
  Object.assign(out, { name, from: "system", instantiation: "true" });
  delete out.inherits;
  const path = join(dir, "bambu-printer.json");
  writeFileSync(path, JSON.stringify(out));
  return path;
}

/** Bambu Studio: slice one plate (1 by default) with the app's printer preset; returns that plate's G-code. */
function sliceBambu(input, dir, plate = 1) {
  const sub = join(dir, "bambu");
  mkdirSync(sub, { recursive: true });
  const printer = bambuSystemPrinter(input, sub);
  const r = run(BAMBU, ["--datadir", join(sub, "data"), "--allow-newer-file", ...(printer ? ["--load-settings", printer] : []), "--slice", String(plate), "--outputdir", sub, input], sub);
  if (!printer) r.log = `bambuSystemPrinter: no system preset named by the file\n${r.log}`;
  const gcodePath = join(sub, `plate_${plate}.gcode`);
  return { ...r, gcodePath, gcode: existsSync(gcodePath) ? readFileSync(gcodePath, "utf8") : null };
}

/** Upstream OrcaSlicer: slice plate 1 in its own folder; returns the plate G-code. */
function sliceUpstreamOrca(input, dir) {
  const sub = join(dir, "upstream-orca");
  mkdirSync(sub, { recursive: true });
  const r = run(UPSTREAM_ORCA, ["--allow-newer-file", "--slice", "1", "--outputdir", sub, input], sub);
  const gcodePath = join(sub, "plate_1.gcode");
  return { ...r, gcodePath, gcode: existsSync(gcodePath) ? readFileSync(gcodePath, "utf8") : null };
}

// `cwd`: Snapmaker Orca writes ~1,400 local-z-plan-*.svg debug files into its working directory when
// it slices Full Spectrum's subdivided layers, so each run happens in its own case folder.
function run(bin, args, cwd) {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024, cwd });
  const log = `$ ${[bin, ...args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}\n` +
    `exit=${r.status} signal=${r.signal ?? ""}${r.error ? ` error=${r.error.message}` : ""}\n` +
    `--- stdout ---\n${r.stdout ?? ""}\n--- stderr ---\n${r.stderr ?? ""}`;
  return { status: r.status, log };
}

/** Snapmaker Orca: slice one plate (1 by default) of a project file; returns that plate's G-code. */
function sliceOrca(input, dir, plate = 1) {
  const r = run(ORCA, ["--allow-newer-file", "--slice", String(plate), "--outputdir", dir, input], dir);
  const gcodePath = join(dir, `plate_${plate}.gcode`);
  return { ...r, gcodePath, gcode: existsSync(gcodePath) ? readFileSync(gcodePath, "utf8") : null };
}

/** Snapmaker Orca: load a project and save it again as a 3MF, the way the app does; returns that file's entries. */
function exportOrca(input, dir) {
  const out = join(dir, "reexport.3mf");
  const r = run(ORCA, ["--allow-newer-file", "--outputdir", dir, "--export-3mf", "reexport.3mf", input], dir);
  return { ...r, entries: existsSync(out) ? unzipSync(new Uint8Array(readFileSync(out))) : null };
}

/** An empty data folder, so a run never reads or writes the profiles of the person whose machine this is. */
function prusaData(dir) {
  const d = join(dir, "prusa-data");
  mkdirSync(d, { recursive: true });
  return d;
}

/** PrusaSlicer: load a project and save it again as a 3MF, without re-arranging; returns that file's entries. */
function exportPrusa(input, dir) {
  const out = join(dir, "prusa-reexport.3mf");
  const r = run(PRUSA, ["--datadir", prusaData(dir), "--dont-arrange", "--export-3mf", "--output", out, input], dir);
  return { ...r, entries: existsSync(out) ? unzipSync(new Uint8Array(readFileSync(out))) : null };
}

/**
 * PrusaSlicer: export G-code from a project file. A converted file names no printer and carries no
 * settings (lib/prusa-project.ts), so the profile the person would have selected is passed beside it:
 * a stand-in with that printer's identity, bed and tools, and a bed temperature nothing else uses.
 */
const CHOSEN_BED = 61;
const CHOSEN_START = "M117 CHOSEN PROFILE";
function slicePrusa(input, dir, target) {
  const gcodePath = join(dir, "out.gcode");
  const m = MACHINES[target];
  const { x, y, z } = m.bed;
  const each = (v, sep = ",") => Array(m.toolheads).fill(v).join(sep);
  const profile = join(dir, "chosen-profile.ini");
  writeFileSync(profile, [
    `printer_settings_id = ${m.printerSettingsId}`, `printer_model = ${m.printerModel}`,
    `bed_shape = 0x0,${x}x0,${x}x${y},0x${y}`, `max_print_height = ${z}`, `nozzle_diameter = ${each(m.nozzle)}`,
    `filament_diameter = ${each(1.75)}`, `filament_type = ${each("PLA", ";")}`,
    `start_gcode = G28\\n${CHOSEN_START}`,
    `temperature = ${each(215)}`, `first_layer_temperature = ${each(215)}`,
    `bed_temperature = ${each(CHOSEN_BED)}`, `first_layer_bed_temperature = ${each(CHOSEN_BED)}`,
  ].join("\n") + "\n");
  const r = run(PRUSA, ["--datadir", prusaData(dir), "--load", profile, "--export-gcode", "--output", gcodePath, input], dir);
  return { ...r, gcodePath, gcode: existsSync(gcodePath) ? readFileSync(gcodePath, "utf8") : null };
}

// ---------- G-code reading ----------

/** Errors a slicer prints while still exiting 0, or before refusing the file. */
const SLICER_ERRORS = /invalid values?|not compatible|incompatible|cannot be sliced|nothing to be sliced|failed to slice/i;

/**
 * Tool numbers the print actually selects, from T commands in the body (ignoring the start block's
 * own housekeeping by reading only after the first layer change), plus the tool the print starts on.
 */
function toolsUsed(gcode) {
  const used = new Set();
  const lines = gcode.split("\n");
  let current = null;
  let printing = false;
  for (const raw of lines) {
    const line = raw.split(";")[0].trim();
    const comment = raw.trim();
    if (!printing && /^;\s*(LAYER_CHANGE|CHANGE_LAYER|LAYER:\s*0|layer num\/total_layer_count: 1\/)/i.test(comment)) printing = true;
    const t = /^T(\d+)\b/.exec(line);
    if (t) current = Number(t[1]);
    // An extrusion move while printing: the current tool lays plastic.
    if (printing && current !== null && /^G[123]\b/.test(line) && /\bE\d*\.?\d*[1-9]/.test(line) && !/\bE-/.test(line)) {
      used.add(current);
    }
  }
  return [...used].sort((a, b) => a - b);
}

/** Every nozzle temperature set per tool: M104/M109 S<n> [T<k>] (no T = the current tool). */
function nozzleTemps(gcode) {
  const byTool = new Map();
  let current = 0;
  for (const raw of gcode.split("\n")) {
    const line = raw.split(";")[0].trim();
    const t = /^T(\d+)\b/.exec(line);
    if (t) current = Number(t[1]);
    const m = /^M10[49]\b(.*)$/.exec(line);
    if (!m) continue;
    const s = /\bS(\d+(?:\.\d+)?)/.exec(m[1]);
    if (!s) continue;
    const tk = /\bT(\d+)/.exec(m[1]);
    const tool = tk ? Number(tk[1]) : current;
    if (!byTool.has(tool)) byTool.set(tool, []);
    byTool.get(tool).push(Number(s[1]));
  }
  return byTool;
}

function bedTemps(gcode) {
  return [...gcode.matchAll(/^M1(?:40|90)\b[^;\n]*\bS(\d+(?:\.\d+)?)/gm)].map((m) => Number(m[1]));
}

/** A key from the config block the slicer appends to the G-code (`; key = value`). */
function gcodeConfig(gcode, key) {
  const m = new RegExp(`^;\\s*${key}\\s*=\\s*(.*)$`, "m").exec(gcode);
  return m ? m[1].trim() : null;
}

// ---------- fixtures (built here, so no third-party model ships in the repo) ----------

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="png" ContentType="image/png"/></Types>`;
const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;

/** A closed box as 3MF vertices/triangles; `paint` gives a paint_color per side (front, right, back, left). */
function boxMesh([x0, y0, z0], [x1, y1, z1], paint = {}) {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const faces = [
    [[0, 2, 1], [0, 3, 2], null], // bottom
    [[4, 5, 6], [4, 6, 7], null], // top
    [[0, 1, 5], [0, 5, 4], paint.front],
    [[1, 2, 6], [1, 6, 5], paint.right],
    [[2, 3, 7], [2, 7, 6], paint.back],
    [[3, 0, 4], [3, 4, 7], paint.left],
  ];
  const verts = v.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("");
  const tris = faces.flatMap(([a, b, p]) => [a, b].map(([i, j, k]) => `<triangle v1="${i}" v2="${j}" v3="${k}"${p ? ` paint_color="${p}"` : ""}/>`)).join("");
  return `<mesh><vertices>${verts}</vertices><triangles>${tris}</triangles></mesh>`;
}

/** The same box as the assembler's triangle list. */
function boxTriangles([x0, y0, z0], [x1, y1, z1]) {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const idx = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return idx.map((t) => t.map((i) => v[i]));
}

function zipFile(entries, name) {
  const files = Object.fromEntries(Object.entries(entries).map(([k, s]) => [k, typeof s === "string" ? strToU8(s) : s]));
  return new File([zipSync(files, { level: 6 })], name);
}

function bambuProject(objects, cfg) {
  const resources = objects.map((o, i) => `<object id="${i + 1}" type="model">${o.mesh}</object>`).join("");
  const items = objects.map((o, i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${o.at[0]} ${o.at[1]} 0" printable="1"/>`).join("");
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">BambuStudio-02.01.01.52</metadata><resources>${resources}</resources><build>${items}</build></model>`;
  const settings = `<?xml version="1.0" encoding="UTF-8"?><config>${objects.map((o, i) => `<object id="${i + 1}"><metadata key="name" value="${o.name}"/><metadata key="extruder" value="${o.extruder ?? 1}"/></object>`).join("")}<plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value=""/>${objects.map((_, i) => `<model_instance><metadata key="object_id" value="${i + 1}"/><metadata key="instance_id" value="0"/></model_instance>`).join("")}</plate></config>`;
  return {
    "[Content_Types].xml": CONTENT_TYPES,
    "_rels/.rels": ROOT_RELS,
    "3D/3dmodel.model": model,
    "Metadata/model_settings.config": settings,
    "Metadata/project_settings.config": JSON.stringify(cfg),
  };
}

const P1S_PLA = (colors) => ({
  printer_model: "Bambu Lab P1S",
  printer_settings_id: "Bambu Lab P1S 0.4 nozzle",
  print_settings_id: "0.20mm Standard @BBL X1C",
  // What a real Bambu export carries. Snapmaker Orca refuses a process whose list does not name its
  // printer ("process not compatible with printer", exit 239), which every preserve-mode Bambu
  // conversion hit until 2026-11-26 because this fixture left the key out.
  print_compatible_printers: ["Bambu Lab X1 Carbon 0.4 nozzle", "Bambu Lab X1 0.4 nozzle", "Bambu Lab P1S 0.4 nozzle", "Bambu Lab X1E 0.4 nozzle"],
  upward_compatible_machine: ["Bambu Lab P1P 0.4 nozzle", "Bambu Lab A1 0.4 nozzle"],
  printable_area: ["0x0", "256x0", "256x256", "0x256"],
  layer_height: "0.2",
  filament_colour: colors,
  filament_type: colors.map(() => "PLA"),
  // Every real Bambu export carries it; Bambu Studio 2.9.2's CLI dereferences it unchecked and
  // segfaults without it (get_min_flush_volumes, 2026-12-01).
  filament_diameter: colors.map(() => "1.75"),
  // Bambu Studio's CLI refuses a project whose filament_is_support count differs from its colours
  // (CLI_CONFIG_FILE_ERROR, exit 251); every real export carries both, and a full purge matrix.
  filament_is_support: colors.map(() => "0"),
  flush_volumes_matrix: colors.flatMap((_, i) => colors.map((__, j) => (i === j ? "0" : "280"))),
  filament_settings_id: colors.map(() => "Bambu PLA Basic @BBL X1C"),
  nozzle_temperature: colors.map(() => "220"),
  hot_plate_temp: colors.map(() => "55"),
});

/** A gradient with distinct hues, so the HueForge planner has a reason to use every filament. */
function gradientImage(w = 48, h = 32) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const t = x / (w - 1), u = y / (h - 1);
      data[i] = Math.round(255 * t);
      data[i + 1] = Math.round(255 * u * (1 - t));
      data[i + 2] = Math.round(255 * (1 - u));
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

/**
 * A PrusaSlicer MK4 MMU3 project: three boxes on extruders 1, 3 and 5. `xl` lays it out as a Prusa XL
 * 5T project instead, with the boxes near the back of its 360 mm bed (y 300), off the U1's 270 mm.
 */
/**
 * One PrusaSlicer object of four parts (synthetic): a 40 mm block at the middle of the bed, a 12 mm
 * negative volume through it, a modifier on extruder 2 with 100% infill in one corner, and a support
 * blocker standing beside the block. Only the block is printed.
 */
function prusaPartKindsProject() {
  const parts = [
    ["ModelPart", [-20, -20, 0], [20, 20, 6], { extruder: 1 }],
    ["NegativeVolume", [-6, -6, -1], [6, 6, 7], {}],
    ["ParameterModifier", [8, 8, 0], [20, 20, 6], { extruder: 2, fill_density: "100%" }],
    ["SupportBlocker", [30, -5, 0], [40, 5, 6], {}],
  ];
  const FACES = 12, CORNERS = 8;
  const meshes = parts.map(([, lo, hi]) => boxMesh(lo, hi));
  const vertices = meshes.map((m) => /<vertices>(.*)<\/vertices>/.exec(m)[1]).join("");
  const triangles = meshes.map((m, i) => /<triangles>(.*)<\/triangles>/.exec(m)[1].replace(/(v[123]=")(\d+)/g, (_m, k, n) => k + (+n + i * CORNERS))).join("");
  const meta = (type, k, v) => `<metadata type="${type}" key="${k}" value="${v}"/>`;
  return {
    "[Content_Types].xml": CONTENT_TYPES,
    "_rels/.rels": ROOT_RELS,
    "3D/3dmodel.model": strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><metadata name="slic3rpe:Version3mf">1</metadata><metadata name="Application">PrusaSlicer-2.9.4</metadata><resources><object id="1" type="model"><mesh><vertices>${vertices}</vertices><triangles>${triangles}</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 125 105 0" printable="1"/></build></model>`),
    "Metadata/Slic3r_PE.config": strToU8(`; printer_model = MK4SMMU3\n; printer_settings_id = Original Prusa MK4S MMU3 0.4 nozzle\n; nozzle_diameter = 0.4,0.4\n; extruder_colour = #FF0000;#0000FF\n; filament_colour = #FF0000;#0000FF\n; filament_type = PLA;PLA\n; layer_height = 0.2\n; fill_density = 15%\n; perimeters = 2\n; temperature = 215,215\n; first_layer_temperature = 215,215\n; bed_temperature = 60,60\n; first_layer_bed_temperature = 60,60\n; start_gcode = M862.3 P "MK4S"\n`),
    "Metadata/Slic3r_PE_model.config": strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<config><object id="1" instances_count="1">${meta("object", "name", "block")}${parts.map(([kind, , , own], i) => `<volume firstid="${i * FACES}" lastid="${(i + 1) * FACES - 1}">${meta("volume", "name", kind)}${meta("volume", "volume_type", kind)}${Object.entries(own).map(([k, v]) => meta("volume", k, v)).join("")}</volume>`).join("")}</object></config>`),
  };
}

/** Points along every extruding move of the model (not its prime tower) between two heights: [x, y, tool], one each 0.5 mm. */
function printedPoints(gcode, z0, z1) {
  let x = 0, y = 0, z = 0, tool = 0, last = 0, relative = false, tower = false;
  const out = [];
  for (const line of gcode.split("\n")) {
    const t = /^T(\d+)\b/.exec(line);
    if (t) tool = +t[1];
    if (/^;\s*(TYPE|FEATURE):/.test(line)) tower = /tower/i.test(line);
    if (/^M83\b/.test(line)) relative = true;
    if (/^M82\b/.test(line)) relative = false;
    if (/^G92\b.*E0/.test(line)) last = 0;
    if (!/^G[0123]\b/.test(line)) continue;
    const v = (k) => { const m = new RegExp(`\\s${k}(-?[\\d.]+)`).exec(line); return m ? +m[1] : null; };
    const nx = v("X") ?? x, ny = v("Y") ?? y, e = v("E");
    z = v("Z") ?? z;
    if (!tower && e != null && (relative ? e : e - last) > 0 && z >= z0 && z <= z1 && (nx !== x || ny !== y)) {
      const n = Math.max(1, Math.ceil(Math.hypot(nx - x, ny - y) / 0.5));
      for (let i = 0; i <= n; i++) out.push([x + ((nx - x) * i) / n, y + ((ny - y) * i) / n, tool]);
    }
    if (e != null) last = e;
    x = nx; y = ny;
  }
  return out;
}

function prusaMmu3Project({ xl = false } = {}) {
  const y = xl ? 300 : 100;
  const objects = [
    { mesh: boxMesh([0, 0, 0], [15, 15, 8]), at: [80, y], extruder: 1 },
    { mesh: boxMesh([0, 0, 0], [15, 15, 8]), at: [120, y], extruder: 3 },
    { mesh: boxMesh([0, 0, 0], [15, 15, 8]), at: [160, y], extruder: 5 },
  ];
  const resources = objects.map((o, i) => `<object id="${i + 1}" type="model">${o.mesh}</object>`).join("");
  const items = objects.map((o, i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${o.at[0]} ${o.at[1]} 0" printable="1"/>`).join("");
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><metadata name="slic3rpe:Version3mf">1</metadata><metadata name="Application">PrusaSlicer-2.9.0</metadata><resources>${resources}</resources><build>${items}</build></model>`;
  const modelCfg = `<?xml version="1.0" encoding="UTF-8"?><config>${objects.map((o, i) => `<object id="${i + 1}" instances_count="1"><metadata type="object" key="name" value="box${i + 1}"/><metadata type="object" key="extruder" value="${o.extruder}"/><volume firstid="0" lastid="11"><metadata type="volume" key="name" value="box${i + 1}"/><metadata type="volume" key="volume_type" value="ModelPart"/></volume></object>`).join("")}</config>`;
  const five = (v) => Array(5).fill(v).join(",");
  const colors = "#FF8000;#DB5182;#3EC0FF;#FF4F4F;#FBEB7D";
  const ini = [
    "; generated by PrusaSlicer 2.9.0",
    xl ? "; printer_model = XL5IS" : "; printer_model = MK4ISMMU3",
    xl ? "; printer_settings_id = Original Prusa XL - 5T Input Shaper 0.4 nozzle" : "; printer_settings_id = Original Prusa MK4 MMU3 0.4 nozzle",
    "; printer_variant = 0.4",
    "; printer_technology = FFF",
    "; gcode_flavor = marlin2",
    xl ? "; bed_shape = 0x0,360x0,360x360,0x360" : "; bed_shape = 0x0,250x0,250x210,0x210",
    xl ? "; max_print_height = 360" : "; max_print_height = 220",
    "; single_extruder_multi_material = 1",
    "; wipe_tower = 1",
    "; use_relative_e_distances = 1",
    "; layer_gcode = G92 E0",
    "; wipe_tower_x = 170",
    "; wipe_tower_y = 140",
    `; nozzle_diameter = ${five("0.4")}`,
    `; extruder_colour = ${colors}`,
    `; filament_colour = ${colors}`,
    `; filament_type = ${Array(5).fill("PLA").join(";")}`,
    `; temperature = ${five("215")}`,
    `; first_layer_temperature = ${five("215")}`,
    `; bed_temperature = ${five("60")}`,
    `; first_layer_bed_temperature = ${five("60")}`,
    `; retract_length = ${five("0.8")}`,
    `; extruder_offset = ${Array(5).fill("0x0").join(",")}`,
    "; layer_height = 0.2",
    "; first_layer_height = 0.2",
    "",
  ].join("\n");
  return {
    "[Content_Types].xml": CONTENT_TYPES,
    "_rels/.rels": ROOT_RELS,
    "3D/3dmodel.model": model,
    "Metadata/Slic3r_PE.config": ini,
    "Metadata/Slic3r_PE_model.config": modelCfg,
  };
}

/**
 * A painted PrusaSlicer project (one mesh per object, slic3rpe:mmu_segmentation): small tiles in four
 * colours FIRST, then a big body painted black. Each object's triangles index its own vertices, from 0.
 * Measured over the whole file, the body's triangles hit the first tile's vertices, so the body counted
 * as small and black merged away (#157's fallback; Glory read a colour as 0.0% that covers 2.3%).
 */
function prusaPaintedProject() {
  const code = { 1: "4", 2: "8", 3: "0C", 4: "1C", 5: "2C" };
  const all = (st) => ({ front: code[st], right: code[st], back: code[st], left: code[st] });
  const tile = (x, y, st) => ({ mesh: boxMesh([0, 0, 0], [10, 10, 0.6], all(st)), at: [30 + x * 14, 30 + y * 14], extruder: st });
  const objects = [
    tile(0, 0, 1), tile(1, 0, 1), tile(2, 0, 1), tile(0, 1, 2), tile(1, 1, 2), tile(2, 1, 2),
    tile(0, 2, 3), tile(1, 2, 3), tile(0, 3, 4), tile(1, 3, 4), tile(2, 3, 4),
    { mesh: boxMesh([0, 0, 0], [80, 80, 30], all(5)), at: [120, 80], extruder: 5 },
  ].map((o) => ({ ...o, mesh: o.mesh.replace(/paint_color=/g, "slic3rpe:mmu_segmentation=") }));
  const resources = objects.map((o, i) => `<object id="${i + 1}" type="model">${o.mesh}</object>`).join("");
  const items = objects.map((o, i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${o.at[0]} ${o.at[1]} 0" printable="1"/>`).join("");
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><metadata name="slic3rpe:Version3mf">1</metadata><metadata name="slic3rpe:MmPaintingVersion">1</metadata><metadata name="Application">PrusaSlicer-2.9.0</metadata><resources>${resources}</resources><build>${items}</build></model>`;
  const modelCfg = `<?xml version="1.0" encoding="UTF-8"?><config>${objects.map((o, i) => `<object id="${i + 1}" instances_count="1"><metadata type="object" key="name" value="part${i + 1}"/><metadata type="object" key="extruder" value="${o.extruder}"/><volume firstid="0" lastid="11"><metadata type="volume" key="name" value="part${i + 1}"/><metadata type="volume" key="volume_type" value="ModelPart"/></volume></object>`).join("")}</config>`;
  const five = (v) => Array(5).fill(v).join(",");
  const colors = "#26221F;#C5502E;#D6944E;#EFEAD4;#000000";
  const ini = [
    "; generated by PrusaSlicer 2.9.0", "; printer_model = XLIS", "; printer_settings_id = Original Prusa XL - 5T 0.4 nozzle",
    "; printer_variant = 0.4", "; printer_technology = FFF", "; gcode_flavor = marlin2", "; bed_shape = 0x0,360x0,360x360,0x360",
    "; max_print_height = 360", `; nozzle_diameter = ${five("0.4")}`, `; extruder_colour = ${colors}`, `; filament_colour = ${colors}`,
    `; filament_type = ${Array(5).fill("PLA").join(";")}`, `; temperature = ${five("215")}`, `; first_layer_temperature = ${five("215")}`,
    `; bed_temperature = ${five("60")}`, `; first_layer_bed_temperature = ${five("60")}`, "; layer_height = 0.2", "; first_layer_height = 0.2", "",
  ].join("\n");
  return { "[Content_Types].xml": CONTENT_TYPES, "_rels/.rels": ROOT_RELS, "3D/3dmodel.model": model, "Metadata/Slic3r_PE.config": ini, "Metadata/Slic3r_PE_model.config": modelCfg };
}

/**
 * A Bambu Studio project laid out like the real ones (Business Card BC001, MakerWorld): the object is
 * a component of two parts in 3D/Objects/object_1.model, a base plate and a text part, and the text
 * part carries Bambu's <text_info> in model_settings.config. The text "mesh" is a box: Orca does not
 * re-check a stored text mesh against its text when it loads one.
 */
function bambuTextProject(cfg) {
  const part = (id, mesh) => `<object id="${id}" type="model">${mesh}</object>`;
  const objects = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${part(1, boxMesh([-20, -12, 0], [20, 12, 1.2]))}${part(2, boxMesh([-9, -2, 0], [11, 4, 0.5]))}</resources><build/></model>`;
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"><metadata name="Application">BambuStudio-02.03.00.70</metadata><resources><object id="3" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/><component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 -5 3 1.2"/></components></object></resources><build><item objectid="3" transform="1 0 0 0 1 0 0 0 1 128 128 0" printable="1"/></build></model>`;
  const settings = `<?xml version="1.0" encoding="UTF-8"?><config><object id="3"><metadata key="name" value="card"/><metadata key="extruder" value="1"/><part id="1" subtype="normal_part"><metadata key="name" value="base"/><metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/><metadata key="extruder" value="1"/></part><part id="2" subtype="normal_part"><metadata key="name" value="Your Name"/><metadata key="matrix" value="1 0 0 -5 0 1 0 3 0 0 1 1.2 0 0 0 1"/><metadata key="extruder" value="2"/><text_info text="Your Name" font_name="HarmonyOS Sans SC" font_version="2.3" style_name="Zalecane" boldness="0" skew="0" font_index="-1" font_size="7.4" thickness="0.5" embeded_depth="0" rotate_angle="0" text_gap="0" bold="0" italic="0" surface_type="1" hit_mesh="0" hit_position="0 0 0" hit_normal="0 0 0" /></part></object><plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value=""/><model_instance><metadata key="object_id" value="3"/><metadata key="instance_id" value="0"/></model_instance></plate></config>`;
  return {
    "[Content_Types].xml": CONTENT_TYPES,
    "_rels/.rels": ROOT_RELS,
    "3D/3dmodel.model": model,
    "3D/_rels/3dmodel.model.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/Objects/object_1.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
    "3D/Objects/object_1.model": objects,
    "Metadata/model_settings.config": settings,
    "Metadata/project_settings.config": JSON.stringify(cfg),
  };
}

/** A triangle split once (two children) painted `a` and `b`, in the slicer's encoding (chunked states). */
function splitPaint(a, b) {
  const bits = [1, 0, 0, 0]; // one split side, special side 0
  for (const st of [b, a]) { // children are written last-first
    bits.push(0, 0);
    if (st < 3) bits.push(st & 1, (st >> 1) & 1);
    else { bits.push(1, 1); let n = st - 3; while (n >= 15) { bits.push(1, 1, 1, 1); n -= 15; } for (let i = 0; i < 4; i++) bits.push((n >> i) & 1); }
  }
  while (bits.length % 4) bits.push(0);
  let h = "";
  for (let i = 0; i < bits.length; i += 4) h = (bits[i] | bits[i + 1] << 1 | bits[i + 2] << 2 | bits[i + 3] << 3).toString(16).toUpperCase() + h;
  return h;
}

/** Every leaf state in a paint_color code (chunked reader, as Orca's TriangleSelector::deserialize). */
function paintStates(h) {
  const b = [];
  for (let j = h.length - 1; j >= 0; j--) for (let k = 0; k < 4; k++) b.push((parseInt(h[j], 16) >> k) & 1);
  let p = 0;
  const rd = (n) => { let v = 0; for (let i = 0; i < n; i++) v |= (b[p++] || 0) << i; return v; };
  const out = [];
  (function tri() {
    const ss = rd(2);
    if (ss) { rd(2); for (let c = 0; c <= ss; c++) tri(); return; }
    const lo = rd(2);
    if (lo !== 3) { out.push(lo); return; }
    let ch = rd(4), extra = 0;
    while (ch === 15) { extra += 15; ch = rd(4); }
    out.push(ch + extra + 3);
  })();
  return out;
}

/**
 * A Bambu project with `n` filaments: one object made of n small cubes in a row, cube k painted
 * entirely with filament k (state k). With 18+ states this exercises the paint codec's continuation
 * chunks (TriangleSelector: "11" then (state − 3) in 4-bit chunks, 1111 = "+15, continue").
 */
function bambuManyColourProject(n) {
  const verts = [], tris = [];
  const hues = [];
  for (let k = 0; k < n; k++) {
    const x0 = (k % 8) * 12 - 45, y0 = Math.floor(k / 8) * 12 - 15;
    const base = verts.length;
    for (const [x, y, z] of [[0, 0, 0], [8, 0, 0], [8, 8, 0], [0, 8, 0], [0, 0, 8], [8, 0, 8], [8, 8, 8], [0, 8, 8]]) verts.push(`<vertex x="${x0 + x}" y="${y0 + y}" z="${z}"/>`);
    const code = encodeSolidPaint(k + 1);
    // The top face's first triangle is SPLIT in two: half state k+1, half state 1. A state past 17
    // written as one chunk swallows its sibling's bits, which a solid triangle cannot show.
    const split = splitPaint(k + 1, 1);
    for (const [i, [a, b, c]] of [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]].entries())
      tris.push(`<triangle v1="${base + a}" v2="${base + b}" v3="${base + c}" paint_color="${i === 2 ? split : code}"/>`);
    const h = Math.round((k * 360) / n);
    hues.push(`#${[0, 8, 4].map((o) => Math.round(127 + 127 * Math.cos(((h + o * 30) * Math.PI) / 180)).toString(16).padStart(2, "0")).join("").toUpperCase()}`);
  }
  const mesh = `<mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh>`;
  return bambuProject([{ name: "swatches", at: [128, 128], extruder: 1, mesh }], { ...P1S_PLA(hues) });
}

async function blobBytes(r) {
  return new Uint8Array(await r.blob.arrayBuffer());
}

// Each case: build() -> { bytes, expectTools } ; slicer; checks.
const PLA = { nozzle: [200, 249], bed: [50, 70] };

const CASES = [
  {
    name: "u1-stamp-painted-4",
    what: "Bambu P1S project, one cube painted in four colors → U1, stamp mode",
    slicer: "orca",
    pla: true,
    async build() {
      const cols = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00"];
      const files = bambuProject(
        [{ name: "cube", at: [128, 128], mesh: boxMesh([-15, -15, 0], [15, 15, 20], { front: "4", right: "8", back: "0C", left: "1C" }) }],
        P1S_PLA(cols),
      );
      const r = await cleanThreeMF(zipFile(files, "painted.3mf"), "u1", { mode: "stamp" });
      return { bytes: await blobBytes(r), expectTools: 4 };
    },
  },
  {
    name: "u1-stamp-objects-2",
    what: "Bambu P1S project, two cubes on slots 1 and 3 → U1, stamp mode",
    slicer: "orca",
    pla: true,
    async build() {
      const cols = ["#FF0000", "#00FF00", "#0000FF"];
      const files = bambuProject(
        [
          { name: "a", at: [100, 128], extruder: 1, mesh: boxMesh([-10, -10, 0], [10, 10, 10]) },
          { name: "b", at: [156, 128], extruder: 3, mesh: boxMesh([-10, -10, 0], [10, 10, 10]) },
        ],
        P1S_PLA(cols),
      );
      const r = await cleanThreeMF(zipFile(files, "objects.3mf"), "u1", { mode: "stamp" });
      return { bytes: await blobBytes(r), expectTools: 2 };
    },
  },
  {
    // A Lightbox Maker box (MakerWorld): the picture is many small parts in 4 colours, the body that
    // blocks the light is a few big parts in a 5th. Colour reduction merged the body away, because
    // "least used" counted parts (2026-11-30, user report). It must keep the body and merge a minor
    // picture colour (tan → orange) instead.
    name: "u1-five-colours-keeps-body",
    what: "Bambu project, 5 colours: a big black body + small picture tiles → U1 keeps black, merges tan",
    slicer: "orca",
    pla: true,
    async build() {
      const cols = ["#26221F", "#C5502E", "#D6944E", "#EFEAD4", "#000000"];
      const tile = (x, y, ext) => ({ name: `t${x}${y}`, at: [60 + x * 14, 60 + y * 14], extruder: ext, mesh: boxMesh([0, 0, 0], [10, 10, 0.6]) });
      const files = bambuProject(
        [
          { name: "body", at: [180, 160], extruder: 5, mesh: boxMesh([-40, -40, 0], [40, 40, 30]) },
          tile(0, 0, 1), tile(1, 0, 1), tile(2, 0, 1),
          tile(0, 1, 2), tile(1, 1, 2), tile(2, 1, 2),
          tile(0, 2, 3), tile(1, 2, 3),
          tile(0, 3, 4), tile(1, 3, 4), tile(2, 3, 4),
        ],
        P1S_PLA(cols),
      );
      const r = await cleanThreeMF(zipFile(files, "lightbox.3mf"), "u1");
      return { bytes: await blobBytes(r), expectTools: 4 };
    },
    check(gcode, fail) {
      const cols = (/^; filament_colour = (.*)$/m.exec(gcode)?.[1] ?? "").split(";").map((c) => c.trim().toUpperCase());
      if (!cols.includes("#000000")) fail(`the black body's colour was merged away: ${cols.join(" ")}`);
      if (cols.includes("#D6944E")) fail(`tan (the least material) was kept: ${cols.join(" ")}`);
    },
  },
  {
    // The painted form of u1-five-colours-keeps-body. Painted usage was the number of painted TRIANGLES:
    // a big flat body is a few large triangles and detail is many small ones, so the body counted as the
    // least used and merged away. By surface area the body stays and tan (the smallest area) merges.
    name: "u1-five-colours-painted-keeps-body",
    what: "Bambu project, 5 painted colours: a big black body (few triangles) + small painted tiles → U1 keeps black",
    slicer: "orca",
    pla: true,
    async build() {
      const cols = ["#26221F", "#C5502E", "#D6944E", "#EFEAD4", "#000000"];
      const code = { 1: "4", 2: "8", 3: "0C", 4: "1C", 5: "2C" };
      const all = (s) => ({ front: code[s], right: code[s], back: code[s], left: code[s] });
      const tile = (x, y, s) => ({ name: `t${x}${y}`, at: [60 + x * 14, 60 + y * 14], extruder: s, mesh: boxMesh([0, 0, 0], [10, 10, 0.6], all(s)) });
      const files = bambuProject(
        [
          { name: "body", at: [180, 160], extruder: 5, mesh: boxMesh([-40, -40, 0], [40, 40, 30], all(5)) },
          tile(0, 0, 1), tile(1, 0, 1), tile(2, 0, 1),
          tile(0, 1, 2), tile(1, 1, 2), tile(2, 1, 2),
          tile(0, 2, 3), tile(1, 2, 3),
          tile(0, 3, 4), tile(1, 3, 4), tile(2, 3, 4),
        ],
        P1S_PLA(cols),
      );
      const r = await cleanThreeMF(zipFile(files, "lightbox-painted.3mf"), "u1");
      return { bytes: await blobBytes(r), expectTools: 4 };
    },
    check(gcode, fail) {
      const cols = (/^; filament_colour = (.*)$/m.exec(gcode)?.[1] ?? "").split(";").map((c) => c.trim().toUpperCase());
      if (!cols.includes("#000000")) fail(`the black body's colour was merged away: ${cols.join(" ")}`);
      if (cols.includes("#D6944E")) fail(`tan (the smallest area) was kept: ${cols.join(" ")}`);
    },
  },
  {
    name: "u1-prusa-painted-keeps-body",
    what: "PrusaSlicer painted project, 5 colours: small tiles then a big black body → U1 keeps black, merges tan",
    slicer: "orca",
    pla: false, // the PrusaSlicer fixture's own 215 °C passes through
    async build() {
      const r = await cleanThreeMF(zipFile(prusaPaintedProject(), "prusa-painted.3mf"), "u1");
      return { bytes: await blobBytes(r), expectTools: 4 };
    },
    check(gcode, fail) {
      const cols = (/^; filament_colour = (.*)$/m.exec(gcode)?.[1] ?? "").split(";").map((c) => c.trim().toUpperCase());
      if (!cols.includes("#000000")) fail(`the black body's colour was merged away: ${cols.join(" ")}`);
      if (cols.includes("#D6944E")) fail(`tan (the smallest area) was kept: ${cols.join(" ")}`);
    },
  },
  {
    name: "u1-prusa-part-kinds",
    what: "PrusaSlicer project (synthetic): a block with a negative volume, a modifier on filament 2 and a support blocker → U1",
    slicer: "orca",
    pla: false,
    async build() {
      const r = await cleanThreeMF(zipFile(prusaPartKindsProject(), "part-kinds.3mf"), "u1");
      return { bytes: await blobBytes(r), expectTools: 2 };
    },
    check(gcode, fail) {
      // Measured from the block's own left and front edges: the slicer may move the object on the bed.
      const pts = printedPoints(gcode, 2, 4), cx = Math.min(...pts.map((q) => q[0])) + 20, cy = Math.min(...pts.map((q) => q[1])) + 20;
      const at = (x0, y0, x1, y1) => pts.filter(([x, y]) => x > cx + x0 && x < cx + x1 && y > cy + y0 && y < cy + y1);
      const tools = (p) => [...new Set(p.map((q) => q[2]))].sort().join("+") || "none";
      if (!at(-19, -19, -8, 19).length) fail("the block itself was not found where it should print");
      if (at(-5, -5, 5, 5).length) fail("the hole is filled: plastic inside the negative volume");
      if (at(31, -4, 39, 4).length) fail("the support blocker printed as a solid block");
      const corner = tools(at(10, 10, 18, 18)), rest = tools(at(-19, -19, -8, 19));
      if (corner !== "1" || rest !== "0") fail(`the modifier's corner printed with tool ${corner} and the rest with ${rest}, expected 1 and 0`);
    },
  },
  {
    name: "u1-preserve-objects-2",
    what: "Bambu P1S project, two cubes on slots 1 and 3 → U1, preserve mode (the default)",
    slicer: "orca",
    pla: true,
    async build() {
      const cols = ["#FF0000", "#00FF00", "#0000FF"];
      const files = bambuProject(
        [
          { name: "a", at: [100, 128], extruder: 1, mesh: boxMesh([-10, -10, 0], [10, 10, 10]) },
          { name: "b", at: [156, 128], extruder: 3, mesh: boxMesh([-10, -10, 0], [10, 10, 10]) },
        ],
        P1S_PLA(cols),
      );
      const r = await cleanThreeMF(zipFile(files, "objects.3mf"), "u1");
      return { bytes: await blobBytes(r), expectTools: 2 };
    },
  },
  {
    name: "u1-preserve-editable-text",
    what: "Bambu P1S project, a plate with a Bambu text part → U1, preserve mode: the text stays editable",
    slicer: "orca",
    pla: true,
    editableText: 1,
    async build() {
      const r = await cleanThreeMF(zipFile(bambuTextProject(P1S_PLA(["#FFFFFF", "#000000"])), "card.3mf"), "u1");
      return { bytes: await blobBytes(r), expectTools: 2 };
    },
  },
  {
    name: "prusa-xl-5t-painted",
    target: "prusa-xl-5t",
    what: "Bambu P1S project, one cube painted in four colors → Prusa XL 5T project: each colour on its own tool",
    slicer: "prusa",
    pla: false, // a PrusaSlicer target carries its own temperatures
    async build() {
      const cols = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00"];
      const files = bambuProject(
        [{ name: "cube", at: [128, 128], mesh: boxMesh([-15, -15, 0], [15, 15, 20], { front: "4", right: "8", back: "0C", left: "1C" }) }],
        P1S_PLA(cols),
      );
      const r = await cleanThreeMF(zipFile(files, "painted.3mf"), "prusa-xl-5t");
      return { bytes: await blobBytes(r), expectTools: 4, expectExtruders: 5 };
    },
    check(gcode, fail) {
      const pm = gcodeConfig(gcode, "printer_model");
      if (pm !== "XL5IS") fail(`printer_model is ${pm ?? "(missing)"}, expected XL5IS`);
      const ps = gcodeConfig(gcode, "printer_settings_id");
      if (ps !== "Original Prusa XL - 5T Input Shaper 0.4 nozzle") fail(`preset is ${ps ?? "(missing)"}`);
      const nd = gcodeConfig(gcode, "nozzle_diameter");
      if ((nd ?? "").split(",").length !== 5) fail(`nozzle_diameter = ${nd ?? "(missing)"}, expected 5 tools`);
    },
  },
  {
    // #154: a one-plate layout from a bigger bed moves onto the U1 bed as one block. Upstream
    // OrcaSlicer refused the off-bed original ("CLI_OBJECTS_PARTLY_INSIDE"); Snapmaker Orca showed
    // the parts hanging off the plate. Both slicers slice this case, so both catch a regression.
    name: "u1-prusa-xl-layout-recentred",
    what: "PrusaSlicer XL 5T project, three boxes at y 300 (off the U1's 270 mm bed) → U1: moved onto the bed",
    slicer: "orca",
    pla: false, // the PrusaSlicer fixture's own 215 °C passes through
    async build() {
      const r = await cleanThreeMF(zipFile(prusaMmu3Project({ xl: true }), "xl.3mf"), "u1");
      if (!r.diff?.recentred) throw new Error("the converter did not re-centre the layout");
      return { bytes: await blobBytes(r), expectTools: 3 };
    },
  },
  // ---- Bambu targets, proven in Bambu Studio (2026-12-01) ----
// A Bambu export names its plate; without one Bambu Studio heats the Cool Plate default (35 °C).
  {
    name: "bambu-a1-from-p1s-objects-2",
    what: "Bambu P1S project, two objects on slots 1 and 2 → Bambu A1: slices in Bambu Studio on both tools",
    slicer: "bambu",
    pla: false, // bambuModel checks the temperatures
    async build() {
      const files = bambuProject(
        [
          { name: "a", at: [100, 128], extruder: 1, mesh: boxMesh([-10, -10, 0], [10, 10, 10]) },
          { name: "b", at: [156, 128], extruder: 2, mesh: boxMesh([-10, -10, 0], [10, 10, 10]) },
        ],
        { ...P1S_PLA(["#202020", "#E0E0E0"]), curr_bed_type: "High Temp Plate" },
      );
      const r = await cleanThreeMF(zipFile(files, "two.3mf"), "bambu-a1");
      return { bytes: await blobBytes(r), expectTools: 2 };
    },
    check: (gcode, fail) => bambuModel(gcode, "Bambu Lab A1", fail),
  },
  {
    name: "bambu-x1c-from-p1s-painted-4",
    what: "Bambu P1S project, a cube painted in four colours → Bambu X1C: slices in Bambu Studio on four tools",
    slicer: "bambu",
    pla: false, // bambuModel checks the temperatures
    async build() {
      const files = bambuProject(
        [{ name: "cube", at: [128, 128], mesh: boxMesh([-15, -15, 0], [15, 15, 20], { front: "4", right: "8", back: "0C", left: "1C" }) }],
        { ...P1S_PLA(["#202020", "#C21807", "#1F4FD8", "#E0E0E0"]), curr_bed_type: "High Temp Plate" },
      );
      const r = await cleanThreeMF(zipFile(files, "painted.3mf"), "bambu-x1c");
      return { bytes: await blobBytes(r), expectTools: 4 };
    },
    check: (gcode, fail) => bambuModel(gcode, "Bambu Lab X1 Carbon", fail),
  },
  {
    // 256 → 180 mm: parts at x 170..250 and the prime tower at y 220 are off the A1 mini. Before
    // fitLayoutToBed, Bambu Studio refused the parts ("partly inside") and failed the tower's G-code.
    name: "bambu-a1-mini-layout-fitted",
    what: "Bambu P1S project laid out at x 170–250 with its prime tower at y 220 → Bambu A1 mini (180 mm): fitted onto the bed",
    slicer: "bambu",
    pla: false, // bambuModel checks the temperatures
    async build() {
      const cfg = { ...P1S_PLA(["#202020", "#E0E0E0"]), curr_bed_type: "High Temp Plate", enable_prime_tower: "1", wipe_tower_x: ["15"], wipe_tower_y: ["220"], prime_tower_width: "35" };
      const files = bambuProject(
        [
          { name: "a", at: [190, 120], extruder: 1, mesh: boxMesh([-20, -10, 0], [20, 10, 10]) },
          { name: "b", at: [230, 150], extruder: 2, mesh: boxMesh([-20, -10, 0], [20, 10, 10]) },
        ],
        cfg,
      );
      const r = await cleanThreeMF(zipFile(files, "wide.3mf"), "bambu-a1-mini");
      const e = unzipSync(await blobBytes(r));
      const xs = [...strFromU8(e["3D/3dmodel.model"]).matchAll(/<item\b[^>]*transform="([^"]+)"/g)].map((m) => +m[1].split(" ")[9]);
      if (xs.some((x) => x > 160)) throw new Error(`the converter left parts off the A1 mini: x ${xs.join(", ")}`);
      return { bytes: await blobBytes(r), expectTools: 2 };
    },
    check: (gcode, fail) => bambuModel(gcode, "Bambu Lab A1 mini", fail),
  },
  // One purge table per nozzle, sized for the target (fitFlushVolumes).
  {
    name: "bambu-p1s-from-h2d-purge",
    what: "Bambu H2D project with a purge table per nozzle → Bambu P1S: one table, the larger volumes",
    slicer: "bambu",
    pla: false, // bambuModel checks the temperatures
    async build() {
      const files = bambuProject(
        [{ name: "cube", at: [128, 128], mesh: boxMesh([-15, -15, 0], [15, 15, 4], { front: "4", right: "8" }) }],
        {
          ...P1S_PLA(["#202020", "#E0E0E0"]), curr_bed_type: "High Temp Plate",
          printer_model: "Bambu Lab H2D", printer_settings_id: "Bambu Lab H2D 0.4 nozzle", nozzle_diameter: ["0.4", "0.4"],
          printable_area: ["0x0", "350x0", "350x320", "0x320"],
          flush_volumes_matrix: ["0", "150", "160", "0", "0", "510", "520", "0"], flush_multiplier: ["1", "1"],
        },
      );
      const r = await cleanThreeMF(zipFile(files, "nozzles.3mf"), "bambu-p1s");
      return { bytes: await blobBytes(r), expectTools: 2 };
    },
    check: (gcode, fail) => {
      bambuModel(gcode, "Bambu Lab P1S", fail);
      const m = gcodeConfig(gcode, "flush_volumes_matrix");
      if (m !== "0,510,520,0") fail(`flush_volumes_matrix ${m}, expected 0,510,520,0`);
    },
  },
  {
    name: "bambu-h2d-from-p1s-purge",
    what: "Bambu P1S project → Bambu H2D: its purge table is there for both nozzles",
    slicer: "bambu",
    pla: false, // bambuModel checks the temperatures
    async build() {
      const files = bambuProject(
        [{ name: "cube", at: [128, 128], mesh: boxMesh([-15, -15, 0], [15, 15, 4], { front: "4", right: "8" }) }],
        { ...P1S_PLA(["#202020", "#E0E0E0"]), curr_bed_type: "High Temp Plate", flush_multiplier: ["1"] },
      );
      const r = await cleanThreeMF(zipFile(files, "nozzles.3mf"), "bambu-h2d", { notOnOffer: true }); // its command line slices it, its window did not: not on offer
      return { bytes: await blobBytes(r), expectTools: 2 };
    },
    check: (gcode, fail) => {
      bambuModel(gcode, "Bambu Lab H2D", fail);
      const m = gcodeConfig(gcode, "flush_volumes_matrix");
      if (m !== "0,280,280,0,0,280,280,0") fail(`flush_volumes_matrix ${m}, expected the table twice`);
    },
  },
  // No multi-plate Bambu case: Bambu Studio 2.9's CLI throws std::out_of_range slicing plate 2 of any
  // hand-built two-plate project, converted or not (A1 → A1 included), so it cannot tell us anything.
  // Real two-plate files slice plate 2 on the A1 mini; convert.test pins where each plate's parts go.
  {
    // A two-plate Bambu H2D project (350 mm bed): plate 2's part at local x 220..320 and both prime
    // towers at x 300, all off the U1's 270 mm plates. Before, only one-plate files were fitted, so
    // plate 2 kept its part hanging off the plate. Now each plate moves onto its U1 plate, tower
    // included (fitLayoutToBed). Snapmaker Orca slices plate 2 on its own.
    name: "u1-h2d-two-plates-fitted",
    what: "Bambu H2D two-plate project, plate 2's part and both towers off a 270 mm plate → U1: plate 2 slices",
    slicer: "orca",
    plate: 2,
    pla: true,
    async build() {
      const cfg = {
        ...P1S_PLA(["#202020", "#E0E0E0"]),
        printer_model: "Bambu Lab H2D", printer_settings_id: "Bambu Lab H2D 0.4 nozzle",
        printable_area: ["0x0", "350x0", "350x320", "0x320"],
        enable_prime_tower: "1", wipe_tower_x: ["300", "300"], wipe_tower_y: ["250", "250"], prime_tower_width: "35",
      };
      const files = bambuProject(
        [
          { name: "a", at: [60, 60], extruder: 1, mesh: boxMesh([-10, -10, 0], [10, 10, 10]) },
          { name: "b", at: [350 * 1.2 + 270, 80], extruder: 2, mesh: boxMesh([-50, -10, 0], [50, 10, 10]) },
        ],
        cfg,
      );
      files["Metadata/model_settings.config"] = files["Metadata/model_settings.config"].replace(
        /<plate>[\s\S]*<\/plate>/,
        [1, 2].map((id) => `<plate><metadata key="plater_id" value="${id}"/><model_instance><metadata key="object_id" value="${id}"/><metadata key="instance_id" value="0"/></model_instance></plate>`).join(""),
      );
      const r = await cleanThreeMF(zipFile(files, "h2d.3mf"), "u1");
      const e = unzipSync(await blobBytes(r));
      const xs = [...strFromU8(e["3D/3dmodel.model"]).matchAll(/<item\b[^>]*transform="([^"]+)"/g)].map((m) => +m[1].split(" ")[9]);
      // Plate 2 starts at 270 × 1.2 = 324; its 100 mm part must sit within 324..594.
      if (!(xs[1] - 50 >= 324 && xs[1] + 50 <= 594)) throw new Error(`plate 2's part was not fitted: x ${xs[1]}`);
      const cfgOut = JSON.parse(strFromU8(e["Metadata/project_settings.config"]));
      if (cfgOut.wipe_tower_x.some((x) => +x + 36 > 270)) throw new Error(`a tower is still off the U1 bed: ${cfgOut.wipe_tower_x}`);
      return { bytes: await blobBytes(r), expectTools: 1 };
    },
  },
  {
    // #161: the U1's nozzle ceiling is 300 °C (Snapmaker's own PA-CF preset goes to 300 and defaults to
    // 290), not the ABS reference's 280. A PA-CF project at 290 °C must print at 290.
    name: "u1-pa-cf-keeps-290",
    what: "Bambu P1S project, PA-CF at 290 °C → U1, preserve mode: the G-code heats to 290, not 280",
    slicer: "orca",
    pla: false,
    async build() {
      const cfg = { ...P1S_PLA(["#202020"]), filament_type: ["PA-CF"], nozzle_temperature: ["290"], nozzle_temperature_initial_layer: ["290"] };
      const files = bambuProject([{ name: "bracket", at: [128, 128], mesh: boxMesh([-10, -10, 0], [10, 10, 5]) }], cfg);
      const r = await cleanThreeMF(zipFile(files, "pacf.3mf"), "u1");
      return { bytes: await blobBytes(r), expectTools: 1 };
    },
    check(gcode, fail) {
      const temps = [...new Set([...gcode.matchAll(/^M10[49] S(\d+)\b/gm)].map((m) => +m[1]).filter((t) => t > 200))];
      if (!temps.includes(290)) fail(`nozzle temperatures ${temps.join("/") || "(none)"}: expected 290`);
      if (temps.some((t) => t > 300)) fail(`a nozzle temperature above the U1's 300: ${temps.join("/")}`);
    },
  },
  {
    name: "prusa-editable-text",
    target: "prusa-mk4s-mmu3",
    what: "Bambu P1S project with a Bambu text part → PrusaSlicer MK4S MMU3 project: the text stays editable in PrusaSlicer",
    slicer: "prusa",
    pla: false, // a PrusaSlicer target carries its own temperatures
    editableText: 1,
    async build() {
      const r = await cleanThreeMF(zipFile(bambuTextProject(P1S_PLA(["#FFFFFF", "#000000"])), "card.3mf"), "prusa-mk4s-mmu3");
      return { bytes: await blobBytes(r), expectTools: 2, expectExtruders: 5 };
    },
  },
  {
    name: "u1-fullspectrum-22-states",
    what: "Bambu project, 22 cubes in 22 colours → U1 Full Spectrum: paint states past 17 survive Snapmaker Orca's own decode/encode",
    slicer: "orca",
    pla: true,
    paintRoundTrip: 18,
    async build() {
      const r = await cleanThreeMF(zipFile(bambuManyColourProject(22), "swatches.3mf"), "u1", { mode: "preserve", fullSpectrum: true });
      return { bytes: await blobBytes(r), expectTools: 4, paintStates: 4 + (r.diff?.fullSpectrumMixes ?? 0) };
    },
  },
  {
    name: "u1-0.6-preserve-painted-4",
    what: "Bambu P1S project, one cube painted in four colors → U1 with a 0.6 nozzle, preserve mode",
    slicer: "orca",
    pla: true,
    async build() {
      const cols = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00"];
      const files = bambuProject(
        [{ name: "cube", at: [128, 128], mesh: boxMesh([-15, -15, 0], [15, 15, 20], { front: "4", right: "8", back: "0C", left: "1C" }) }],
        P1S_PLA(cols),
      );
      const r = await cleanThreeMF(zipFile(files, "painted.3mf"), "u1", { machine: u1NozzleVariant(0.6) });
      return { bytes: await blobBytes(r), expectTools: 4 };
    },
  },
  {
    name: "hueforge-relief",
    what: "HueForge relief (imageToHueForgeU1 → buildU1_3mf), four PLA filaments",
    slicer: "orca",
    pla: true,
    async build() {
      const filaments = [{ hex: "#111111" }, { hex: "#C21807", td: 3 }, { hex: "#1F4FD8", td: 3 }, { hex: "#F5F5F5", td: 6 }];
      const res = imageToHueForgeU1(gradientImage(), { filaments, widthMm: 40, name: "golden" });
      if (!res) throw new Error("imageToHueForgeU1 returned null");
      // The heads the layer ranges actually switch to: that is what the slicer should print with.
      const xml = strFromU8(unzipSync(res.bytes)["Metadata/layer_config_ranges.xml"]);
      const heads = new Set([...xml.matchAll(/<option opt_key="extruder">(\d+)<\/option>/g)].map((m) => m[1]));
      return { bytes: res.bytes, expectTools: heads.size };
    },
  },
  {
    name: "hueforge-flat",
    what: "HueForge flat mode (buildFlatU1_3mf): base slab + three color caps on four heads",
    slicer: "orca",
    pla: true,
    async build() {
      const parts = [
        { hex: "#111111", head: 0, name: "base", triangles: boxTriangles([0, 0, 0], [42, 30, 0.8]) },
        { hex: "#C21807", head: 1, name: "red", triangles: boxTriangles([1, 1, 0.8], [13, 29, 1.6]) },
        { hex: "#1F4FD8", head: 2, name: "blue", triangles: boxTriangles([15, 1, 0.8], [27, 29, 1.6]) },
        { hex: "#F5F5F5", head: 3, name: "white", triangles: boxTriangles([29, 1, 0.8], [41, 29, 1.6]) },
      ];
      const bytes = buildFlatU1_3mf({ parts, layerH: 0.2, name: "golden-flat", sizeMm: { x: 42, y: 30, z: 1.6 } });
      if (!bytes) throw new Error("buildFlatU1_3mf returned null");
      return { bytes, expectTools: 4 };
    },
  },
  {
    name: "lithophane-colour",
    what: "Colour lithophane (planLithophane → lithophaneTo3MF): CMY colour slab + white heightfield on four heads",
    slicer: "orca",
    pla: true,
    async build() {
      const plan = planLithophane(gradientImage(), { widthMm: 40, heightMm: 30 });
      const bytes = lithophaneTo3MF(plan, { name: "golden-litho" });
      if (!bytes) throw new Error("lithophaneTo3MF returned null");
      return { bytes, expectTools: 4 };
    },
  },
  {
    name: "lithophane-colour-testprint",
    what: "Colour lithophane with the test-print options: 0.8 mm colour grid + 0.2 mm white front layer",
    slicer: "orca",
    pla: true,
    async build() {
      const plan = planLithophane(gradientImage(), { widthMm: 40, heightMm: 30, colourCellMm: 0.8, whiteFrontMm: 0.2 });
      const bytes = lithophaneTo3MF(plan, { name: "golden-litho-testprint" });
      if (!bytes) throw new Error("lithophaneTo3MF returned null");
      return { bytes, expectTools: 4 };
    },
  },
  {
    name: "lithophane-classic",
    what: "Classic white lithophane: one heightfield on one head",
    slicer: "orca",
    pla: true,
    async build() {
      const plan = planLithophane(gradientImage(), { widthMm: 40, heightMm: 30, mode: "classic" });
      const bytes = lithophaneTo3MF(plan, { name: "golden-litho-classic" });
      if (!bytes) throw new Error("lithophaneTo3MF returned null");
      return { bytes, expectTools: 1 };
    },
  },
  {
    name: "lithophane-colour-stand",
    what: "Colour lithophane with a 6 mm border and a stand foot (frame parts on the white head)",
    slicer: "orca",
    pla: true,
    async build() {
      const plan = planLithophane(gradientImage(), { widthMm: 40, heightMm: 30 });
      const bytes = lithophaneTo3MF(plan, { name: "golden-litho-stand", frame: { kind: "stand" } });
      if (!bytes) throw new Error("lithophaneTo3MF returned null");
      return { bytes, expectTools: 4 };
    },
  },
  {
    name: "lithophane-classic-hanger",
    what: "Classic white lithophane with a 6 mm border and a hanger tab with a 4 mm hole",
    slicer: "orca",
    pla: true,
    async build() {
      const plan = planLithophane(gradientImage(), { widthMm: 40, heightMm: 30, mode: "classic" });
      const bytes = lithophaneTo3MF(plan, { name: "golden-litho-hanger", frame: { kind: "hanger" } });
      if (!bytes) throw new Error("lithophaneTo3MF returned null");
      return { bytes, expectTools: 1 };
    },
  },
  {
    name: "fullcolour",
    what: "Full-colour front-lit print (planFullColour → fullColourTo3MF): white base + CMY slab on four heads",
    slicer: "orca",
    pla: true,
    async build() {
      const plan = planFullColour(gradientImage(), { widthMm: 40, heightMm: 30 });
      const bytes = fullColourTo3MF(plan, { name: "golden-fullcolour" });
      if (!bytes) throw new Error("fullColourTo3MF returned null");
      return { bytes, expectTools: 4 };
    },
  },
  {
    name: "prusa-mmu3-retarget",
    target: "prusa-mk4s-mmu3",
    what: "PrusaSlicer MK4 MMU3 project (5 filaments, boxes on 1/3/5) → MK4S MMU3 retarget",
    slicer: "prusa",
    pla: false, // the fixture's own temperatures pass through; the check here is the extruder count
    async build() {
      const r = await cleanThreeMF(zipFile(prusaMmu3Project(), "mmu3.3mf"), "prusa-mk4s-mmu3");
      return { bytes: await blobBytes(r), expectTools: 3, expectExtruders: 5 };
    },
    check(gcode, fail) {
      const nd = gcodeConfig(gcode, "nozzle_diameter");
      const n = nd ? nd.split(",").length : 0;
      if (n !== 5) fail(`extruder count: G-code config says nozzle_diameter = ${nd ?? "(missing)"} (${n}), expected 5`);
      const pm = gcodeConfig(gcode, "printer_model");
      if (pm && !/MMU3/.test(pm)) fail(`printer_model is ${pm}, expected an MMU3 model`);
    },
  },
  // ---- Orca-family multi-colour targets (2026-12-03): the painted P1S cube → each printer, sliced in
  // upstream OrcaSlicer 2.5.3 (the slicer these printers' owners use; its own vendor presets). ----
  ...[
    ["anycubic-kobra-s1", "Anycubic Kobra S1"],
    ["anycubic-kobra-3", "Anycubic Kobra 3"],
    ["creality-hi", "Creality Hi"],
    ["elegoo-centauri-carbon-canvas", "Elegoo Centauri Carbon"],
  ].map(([target, model]) => ({
    name: `${target}-from-p1s-painted-4`,
    what: `Bambu P1S project, a cube painted in four colours → ${model}: slices in OrcaSlicer on four tools`,
    slicer: "upstream",
    // One hotend fed four filaments (ACE Pro, CFS, CANVAS): only the active tool gets temperatures,
    // so not checkPla's per-tool rule; the check below asks for the fixture's 220 °C and 55 °C.
    pla: false,
    async build() {
      const files = bambuProject(
        [{ name: "cube", at: [128, 128], mesh: boxMesh([-15, -15, 0], [15, 15, 20], { front: "4", right: "8", back: "0C", left: "1C" }) }],
        { ...P1S_PLA(["#202020", "#C21807", "#1F4FD8", "#E0E0E0"]), curr_bed_type: "High Temp Plate" },
      );
      const r = await cleanThreeMF(zipFile(files, "painted.3mf"), target);
      return { bytes: await blobBytes(r), expectTools: 4 };
    },
    check(gcode, fail) {
      const m = gcodeConfig(gcode, "printer_model");
      if (m !== model) fail(`printer_model ${m ?? "(none)"}, expected ${model}`);
      if (!/\bS220\b/.test(gcode.split("\n").filter((l) => /^M10[49]\b/.test(l)).join("\n"))) fail("the nozzle never heats to the fixture's 220 °C");
      if (!bedTemps(gcode).includes(55)) fail(`bed ${[...new Set(bedTemps(gcode))].join("/")}: expected the High Temp Plate's 55 °C`);
    },
  })),
  {
    // The dual-nozzle H2D: Bambu Studio maps the four filaments to its two nozzles itself.
    name: "bambu-h2d-from-p1s-painted-4",
    what: "Bambu P1S project, a cube painted in four colours → Bambu H2D (two nozzles): slices in Bambu Studio on four filaments",
    slicer: "bambu",
    pla: false,
    async build() {
      const files = bambuProject(
        [{ name: "cube", at: [128, 128], mesh: boxMesh([-15, -15, 0], [15, 15, 20], { front: "4", right: "8", back: "0C", left: "1C" }) }],
        { ...P1S_PLA(["#202020", "#C21807", "#1F4FD8", "#E0E0E0"]), curr_bed_type: "High Temp Plate" },
      );
      const r = await cleanThreeMF(zipFile(files, "painted.3mf"), "bambu-h2d", { notOnOffer: true }); // its command line slices it, its window did not: not on offer
      return { bytes: await blobBytes(r), expectTools: 4 };
    },
    check: (gcode, fail) => bambuModel(gcode, "Bambu Lab H2D", fail),
  },
  {
    name: "bambu-p2s-from-p1s-painted-4",
    what: "Bambu P1S project, a cube painted in four colours → Bambu P2S: slices in Bambu Studio on four tools",
    slicer: "bambu",
    pla: false, // bambuModel checks the temperatures
    async build() {
      const files = bambuProject(
        [{ name: "cube", at: [128, 128], mesh: boxMesh([-15, -15, 0], [15, 15, 20], { front: "4", right: "8", back: "0C", left: "1C" }) }],
        { ...P1S_PLA(["#202020", "#C21807", "#1F4FD8", "#E0E0E0"]), curr_bed_type: "High Temp Plate" },
      );
      const r = await cleanThreeMF(zipFile(files, "painted.3mf"), "bambu-p2s");
      return { bytes: await blobBytes(r), expectTools: 4 };
    },
    check: (gcode, fail) => bambuModel(gcode, "Bambu Lab P2S", fail),
  },
  // ---- Single-nozzle printers (2026-12-03): a file that changes filament by height (tool changes at
  // 5 and 10 mm) keeps its colours as colour-change pauses on the one nozzle. The G-code must carry
  // the slicer's own colour change at those heights; whether the printer then pauses is its firmware's
  // business ("pauses in the file, check on your printer"). ----
  ...[
    ["bambu-a1-no-ams", "bambu", "Bambu Lab A1"],
    ["creality-ender-3-v3", "upstream", "Creality Ender-3 V3"],
    ["bambu-a1", "bambu", "Bambu Lab A1", "control"],
    ["prusa-mk4s", "prusa", "MK4S"],
    ["prusa-mk4-mmu3", "prusa", "MK4ISMMU3", "multi"],
  ].map(([target, slicer, model, control]) => ({
    // PrusaSlicer: a colour change becomes the printer's own M600 (one tool); on an MMU the by-height
    // changes stay tool changes (Prusa_Slicer_custom_gcode_per_print_z.xml, prusaPerHeight).
    name: `${target}-by-height-3`,
    target,
    what: control
      ? `Bambu P1S project changing filament by height (3 colours) → ${model}: three tools, by height`
      : `Bambu P1S project changing filament by height (3 colours) → ${model}, one nozzle: two colour changes`,
    slicer,
    pla: false,
    async build() {
      const files = bambuProject(
        [{ name: "tower", at: [128, 128], extruder: 1, mesh: boxMesh([-10, -10, 0], [10, 10, 15]) }],
        { ...P1S_PLA(["#E0E0E0", "#C21807", "#1F4FD8"]), curr_bed_type: "High Temp Plate" },
      );
      files["Metadata/custom_gcode_per_layer.xml"] =
        `<?xml version="1.0" encoding="utf-8"?><custom_gcodes_per_layer><plate><plate_info id="1"/>` +
        `<layer top_z="5" type="2" extruder="2" color="#C21807" extra="" gcode="tool_change"/>` +
        `<layer top_z="10" type="2" extruder="3" color="#1F4FD8" extra="" gcode="tool_change"/>` +
        `<mode value="MultiAsSingle"/></plate></custom_gcodes_per_layer>`;
      const r = await cleanThreeMF(zipFile(files, "tower.3mf"), target);
      if (!control && (r.swaps ?? []).length !== 2) throw new Error(`expected 2 swaps, got ${(r.swaps ?? []).length}`);
      // One nozzle: Bambu's start script still selects T0; a Creality single-nozzle profile selects none,
      // and neither does PrusaSlicer on an MK4S. The control and the MMU print three tools.
      return { bytes: await blobBytes(r), expectTools: control ? 3 : slicer === "upstream" || slicer === "prusa" ? 0 : 1 };
    },
    check(gcode, fail) {
      const m = gcodeConfig(gcode, "printer_model");
      if (m !== model) fail(`printer_model ${m ?? "(none)"}, expected ${model}`);
      if (control) return; // the 4-slot A1 and the MMU: tool changes, counted by expectTools
      if (slicer === "prusa") {
        const m600 = (gcode.match(/^M600\b/gm) ?? []).length;
        if (m600 !== 2) fail(`${m600} M600 colour changes in the G-code, expected 2`);
        return;
      }
      // The printer preset's own pause command, once at each height (Bambu "M400 U1", Creality "PAUSE").
      const pause = gcodeConfig(gcode, "machine_pause_gcode");
      const body = gcode.split("\n").filter((l) => !l.startsWith(";"));
      const n = pause ? body.filter((l) => l.trim() === pause.trim()).length : 0;
      if (n !== 2) fail(`${n} pauses ("${pause ?? "?"}") in the G-code, expected 2`);
    },
  })),
  {
    // Item 3 (2026-12-03): a multicolour set published as one STL per colour, designed in the same
    // coordinates (a base and a cap on it), built into one 3MF with a part per STL on its own slot.
    name: "stl-set-keep-2",
    what: "Two STLs designed to fit (base + cap, far from the origin) → one U1 3MF, a part per slot: T0 and T1",
    slicer: "orca",
    pla: true,
    async build() {
      const box = (x0, y0, z0, x1, y1, z1) => {
        const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
        const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
        return strToU8(`solid b\n${f.map((t) => `facet normal 0 0 0\n outer loop\n${t.map((i) => `  vertex ${v[i].join(" ")}`).join("\n")}\n endloop\nendfacet`).join("\n")}\nendsolid b\n`);
      };
      const bytes = stlSetTo3MF(
        [{ name: "base", bytes: box(100, 100, 50, 140, 140, 53) }, { name: "cap", bytes: box(110, 110, 53, 130, 130, 56) }],
        [0, 1], ["#202020", "#C21807", "#1F4FD8", "#F5F5F5"], "keep", "golden-set",
      );
      if (!bytes) throw new Error("stlSetTo3MF returned null");
      return { bytes, expectTools: 2 };
    },
  },
  {
    // Dev Hub (2026-12-03): HueForge beyond four filaments. Six filaments, one band each; the 5th and
    // 6th share heads with earlier ones, and the file pauses (custom_gcode_per_layer type 1) for the swap.
    name: "hueforge-relief-6",
    what: "HueForge relief with six filaments → U1: four heads, a swap pause written as the printer's own pause command",
    slicer: "orca",
    pla: true,
    async build() {
      const filaments = ["#111111", "#5A2D82", "#C21807", "#1F4FD8", "#F2C200", "#F5F5F5"].map((hex) => ({ hex }));
      const res = imageToHueForgeU1(gradientImage(), { filaments, maxColors: 6, widthMm: 40, name: "golden6" });
      if (!res) throw new Error("imageToHueForgeU1 returned null");
      if (res.swaps.length < 1) throw new Error("expected swaps beyond four filaments");
      const xml = strFromU8(unzipSync(res.bytes)["Metadata/layer_config_ranges.xml"]);
      const heads = new Set([...xml.matchAll(/<option opt_key="extruder">(\d+)<\/option>/g)].map((m) => m[1]));
      return { bytes: res.bytes, expectTools: heads.size, pauses: new Set(res.swaps.map((x) => x.z)).size };
    },
    check: (gcode, fail, built) => hueforgePauses(gcode, fail, built),
  },
  // ---- The image tools for other printers (2026-12-03) ----
  // Each builds the tool's real U1 file with its own case's builder, then retargets it exactly as
  // the image page's printer picker does (cleanThreeMF), and slices it in that printer's own slicer.
  ...[
    ["hueforge-relief", "prusa-xl-5t", "prusa", "HueForge relief → Prusa XL 5T: colour by height (PrusaSlicer's own ranges file)"],
    ["hueforge-flat", "prusa-mk4-mmu3", "prusa", "HueForge flat → Prusa MK4 + MMU3: one object of four parts, not four stacked objects"],
    ["hueforge-relief", "bambu-x1c", "bambu", "HueForge relief → Bambu X1C: settings read, colour by height"],
    ["lithophane-colour", "bambu-x1c", "bambu", "Colour lithophane → Bambu X1C: 100% infill pattern Bambu accepts, four filaments"],
    ["image-flat-panel", "bambu-a1-mini", "bambu", "Flat image plate (painted panel → U1 stamp) → Bambu A1 mini: producer stamped, ooze prevention off"],
    ["hueforge-relief-6", "bambu-x1c", "bambu", "Six-filament HueForge relief → Bambu X1C: four filaments, the swap pause kept"],
    ["hueforge-relief-6", "prusa-mk4-mmu3", "prusa", "Six-filament HueForge relief → Prusa MK4 + MMU3: four tools, the swap pause kept (PrusaSlicer's own file)"],
    ["hueforge-relief-5-heads8", "prusa-core-one-indx-8t", "prusa", "Five-filament HueForge relief for 8 heads → Prusa CORE One INDX 8T: five tools, no pause"],
    ["hueforge-relief-8-heads8", "prusa-core-one-indx-8t", "prusa", "Eight-filament HueForge relief for 8 heads → Prusa CORE One INDX 8T: eight tools, no pause"],
  ].map(([from, target, slicer, what]) => ({
    name: `image-${from}-to-${target}`,
    what,
    slicer,
    pla: false, // the image tools' own PLA settings; bambuModel / the tool count check the result
    async build() {
      const src = await CASES_BY_NAME[from].build();
      const r = await cleanThreeMF(new File([src.bytes], `${from}.3mf`, { type: "model/3mf" }), target);
      return { bytes: await blobBytes(r), expectTools: src.expectTools, pauses: src.pauses };
    },
    check: (gcode, fail, built) => {
      if (slicer === "bambu") { const m = gcodeConfig(gcode, "printer_model"); if (!/^Bambu Lab /.test(m ?? "")) fail(`printer_model ${m}`); }
      if (built && built.pauses != null) hueforgePauses(gcode, fail, built);
    },
  })),
];
// A many-filament relief's swap pauses: the printer preset's own pause command (Orca/Bambu
// machine_pause_gcode, PrusaSlicer pause_print_gcode), once per pause height in the file.
function hueforgePauses(gcode, fail, built) {
  const pause = (gcodeConfig(gcode, "machine_pause_gcode") ?? gcodeConfig(gcode, "pause_print_gcode") ?? "").split("\\n")[0].trim();
  if (!pause) return fail("no pause command in the printer settings");
  const n = gcode.split("\n").filter((l) => !l.startsWith(";") && l.trim() === pause).length;
  if (n !== built.pauses) fail(`${n} pauses ("${pause}") in the G-code, expected ${built.pauses}`);
}
const CASES_BY_NAME = Object.fromEntries(CASES.map((c) => [c.name, c]));
// Dev Hub (2026-12-06): HueForge reliefs built for an 8-head toolchanger (5 and 8 filaments, 5 and 8 slots,
// no pauses). Not golden cases of their own — a U1 has 4 heads — only the files the INDX 8T cases retarget.
for (const k of [5, 8]) {
  CASES_BY_NAME[`hueforge-relief-${k}-heads8`] = {
    async build() {
      const filaments = ["#111111", "#5A2D82", "#C21807", "#1F4FD8", "#F2C200", "#F5F5F5", "#2E7D32", "#FF7F50"].slice(0, k).map((hex) => ({ hex }));
      const res = imageToHueForgeU1(gradientImage(), { filaments, maxColors: k, heads: 8, widthMm: 40, name: `golden${k}h8` });
      if (!res) throw new Error("imageToHueForgeU1 returned null");
      if (res.swaps.length) throw new Error(`expected no swaps on 8 heads, got ${res.swaps.length}`);
      const xml = strFromU8(unzipSync(res.bytes)["Metadata/layer_config_ranges.xml"]);
      const heads = new Set([...xml.matchAll(/<option opt_key="extruder">(\d+)<\/option>/g)].map((m) => m[1]));
      return { bytes: res.bytes, expectTools: heads.size, pauses: 0 };
    },
  };
}
// The /image flat plate, built exactly as the page builds it: 4 colours, 60 mm, 2.4 mm thick, then the
// U1 stamp (makeAndDownload). Not a golden case of its own: its U1 file is the panel the converter tests.
CASES_BY_NAME["image-flat-panel"] = {
  async build() {
    const img = gradientImage();
    const q = quantize(img.data, img.width, img.height, 4);
    const panel = buildImage3MF(buildPanelMesh(q, { widthMM: 60, thicknessMM: 2.4 }), "golden-panel");
    const r = await cleanThreeMF(new File([panel], "golden-panel.3mf", { type: "model/3mf" }), "u1", { mode: "stamp" });
    return { bytes: await blobBytes(r), expectTools: 4 };
  },
};

// ---------- run ----------

// The U1 start and tool-change G-code also sets non-printing temperatures: 140/130/170 °C while it
// probes and wipes, 70 °C for a parked head. Anything under this is one of those, not a print
// temperature; no filament prints below it.
const STANDBY_BELOW = 180;

function checkPla(gcode, used, fail) {
  const temps = nozzleTemps(gcode);
  const seen = new Set();
  const once = (m) => { if (!seen.has(m)) { seen.add(m); fail(m); } };
  for (const t of used) {
    const printing = (temps.get(t) ?? []).filter((s) => s >= STANDBY_BELOW);
    if (!printing.length) once(`T${t} prints but no M104/M109 sets it to a print temperature`);
    for (const s of printing) {
      if (s >= 260) once(`T${t} nozzle M104 S${s}: 260+ is an ABS/ASA temperature, not PLA`);
      else if (s < PLA.nozzle[0] || s > PLA.nozzle[1]) once(`T${t} nozzle M104 S${s} is outside PLA ${PLA.nozzle[0]}–${PLA.nozzle[1]}`);
    }
  }
  for (const [t, list] of temps) for (const s of list) if (s >= 260 && !used.includes(t)) once(`T${t} (no extrusion) is heated to S${s}`);
  const beds = bedTemps(gcode).filter((s) => s > 0);
  if (!beds.length) once("no M140/M190 sets a bed temperature (bed 0 °C)");
  for (const s of beds) if (s < PLA.bed[0] || s > PLA.bed[1]) once(`bed M140/M190 S${s} is outside PLA ${PLA.bed[0]}–${PLA.bed[1]}`);
}

/**
 * The G-code was sliced for this Bambu printer (its own header, not the source's), with the printer's
 * own start script (Bambu's "machine:" banner) and the fixture's PLA: 220 °C nozzle, 55 °C High Temp
 * Plate. (Not checkPla: Bambu's start script heats to 140–250 °C to clean the nozzle, by design.)
 */
function bambuModel(gcode, want, fail) {
  const got = gcodeConfig(gcode, "printer_model");
  if (got !== want) fail(`printer_model ${got ?? "(none)"}, expected ${want}`);
  // Bambu's start scripts open with a banner: ";===== machine: A1 …" or ";======== P2S start gcode".
  if (!/^;=+ ?(machine: |[\w ]*start gcode)/im.test(gcode)) fail("no Bambu start script (the printer preset's G-code did not load)");
  if (!/^M10[49] .*S220\b/m.test(gcode)) fail("the nozzle never heats to the fixture's 220 °C");
  if (!/^M1[49]0 S55\b/m.test(gcode)) fail("the bed never heats to the High Temp Plate's 55 °C");
}

async function runCase(c) {
  const dir = join(OUT, c.name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const failures = [];
  const fail = (m) => failures.push(m);
  const bin = c.slicer === "orca" ? ORCA : c.slicer === "bambu" ? BAMBU : c.slicer === "upstream" ? UPSTREAM_ORCA : PRUSA;
  if (!bin) {
    const msg = `${c.slicer === "orca" ? "Snapmaker Orca (ORCA_BIN)" : c.slicer === "bambu" ? "Bambu Studio (BAMBU_BIN)" : c.slicer === "upstream" ? "OrcaSlicer (UPSTREAM_ORCA_BIN)" : "PrusaSlicer (PRUSA_BIN)"} not found`;
    return SKIP_MISSING || c.slicer === "bambu" || c.slicer === "upstream" ? { c, skipped: msg, failures } : { c, failures: [msg] };
  }

  let built;
  try {
    built = await c.build();
  } catch (e) {
    return { c, failures: [`build threw: ${e?.stack || e}`] };
  }
  const input = join(dir, `${c.name}.3mf`);
  writeFileSync(input, built.bytes);

  const sliced = c.slicer === "orca" ? sliceOrca(input, dir, c.plate) : c.slicer === "bambu" ? sliceBambu(input, dir, c.plate) : c.slicer === "upstream" ? sliceUpstreamOrca(input, dir) : slicePrusa(input, dir, c.target);
  writeFileSync(join(dir, "slicer.log"), sliced.log);
  if (sliced.status !== 0) fail(`slicer exited ${sliced.status}`);
  const errLine = sliced.log.split("\n").find((l) => SLICER_ERRORS.test(l));
  if (errLine) fail(`slicer reported: ${errLine.trim().slice(0, 300)}`);

  let used = [];
  if (!sliced.gcode) {
    fail(`no G-code at ${sliced.gcodePath}`);
  } else {
    used = toolsUsed(sliced.gcode);
    // Bambu's own start script selects T1000 (and T255) for its calibration moves: not print tools.
    if (c.slicer === "bambu") used = used.filter((t) => t < 255);
    if (used.length !== built.expectTools) fail(`tools used: ${used.map((t) => `T${t}`).join(" ") || "none"} (${used.length}), expected ${built.expectTools}`);
    if (c.pla) checkPla(sliced.gcode, used, fail);
    // The file must not override the profile the person chose: it did until 0.6.22, with the bed at 0 °C.
    if (c.slicer === "prusa" && !bedTemps(sliced.gcode).includes(CHOSEN_BED)) fail(`bed ${[...new Set(bedTemps(sliced.gcode))].join("/") || "never set"}: the file overrode the chosen profile's ${CHOSEN_BED} °C`);
    if (c.slicer === "prusa" && !sliced.gcode.includes(`\n${CHOSEN_START}`)) fail("the file overrode the chosen profile's start G-code");
    c.check?.(sliced.gcode, fail, built);
  }

  if (UPSTREAM_ORCA && c.slicer === "orca") {
    const up = sliceUpstreamOrca(input, dir);
    writeFileSync(join(dir, "upstream-orca.log"), up.log);
    const lines = up.log.split("\n");
    const why = lines.find((l) => /Flush volumes matrix|Parsing error|not compatible/i.test(l)) ?? lines.find((l) => /run found error/i.test(l));
    if (up.status !== 0 || !up.gcode) fail(`upstream OrcaSlicer did not slice it (exit ${up.status})${why ? `: ${why.trim().slice(0, 160)}` : ""}`);
  }

  // Paint: Orca decodes every triangle's paint_color and encodes it again when it saves. A code it
  // misreads (a state above 17 written as one chunk) cannot come back unchanged.
  if (c.paintRoundTrip && c.slicer === "orca") {
    const re = exportOrca(input, dir);
    const codes = (entries) => Object.entries(entries ?? {}).filter(([p]) => p.endsWith(".model"))
      .flatMap(([, d]) => [...strFromU8(d).matchAll(/paint_color="([0-9A-Fa-f]+)"/g)].map((m) => m[1].toUpperCase()))
      .sort();
    const ours = codes(unzipSync(built.bytes)), theirs = codes(re.entries);
    const states = (list) => [...new Set(list.flatMap(paintStates))].sort((x, y) => x - y);
    if (!re.entries) fail(`Snapmaker Orca did not re-save the file (exit ${re.status})`);
    else {
      if (ours.join() !== theirs.join()) fail(`Snapmaker Orca re-encoded ${ours.filter((x, i) => x !== theirs[i]).length} of ${ours.length} paint codes differently`);
      // What Orca READ must be what the converter MEANT: its states are the 4 heads plus one per mix.
      const want = Array.from({ length: built.paintStates }, (_, i) => i + 1).join();
      if (states(theirs).join() !== want) fail(`Snapmaker Orca read paint states ${states(theirs).join(",")}, the conversion wrote 1–${built.paintStates}`);
    }
    if (built.paintStates < c.paintRoundTrip) fail(`the conversion only reached state ${built.paintStates}, the case needs ${c.paintRoundTrip}+`);
  }

  // Editable text: Snapmaker Orca must load each text part AS text. It discards Bambu's text_info,
  // so the only proof is that Orca's own re-save writes them back as <slic3rpe:text>.
  if (c.editableText && c.slicer === "orca") {
    const re = exportOrca(input, dir);
    writeFileSync(join(dir, "reexport.log"), re.log);
    const ms = re.entries && Object.entries(re.entries).find(([p]) => p.endsWith("model_settings.config"));
    const n = ms ? (strFromU8(ms[1]).match(/<slic3rpe:text /g) ?? []).length : 0;
    if (n !== c.editableText) fail(`Snapmaker Orca kept ${n} editable text part(s), expected ${c.editableText}`);
  }

  // PrusaSlicer editable text: its own re-save must write every text volume back as <slic3rpe:text>
  // (it drops the pair for a volume it could not load as text).
  if (c.editableText && c.slicer === "prusa") {
    const re = exportPrusa(input, dir);
    writeFileSync(join(dir, "reexport.log"), re.log);
    const cfg = re.entries && Object.entries(re.entries).find(([p]) => p.endsWith("Slic3r_PE_model.config"));
    const n = cfg ? (strFromU8(cfg[1]).match(/<slic3rpe:text /g) ?? []).length : 0;
    if (n !== c.editableText) fail(`PrusaSlicer kept ${n} editable text volume(s), expected ${c.editableText}`);
  }

  if (failures.length) {
    const keep = join(OUT, "failed", c.name);
    mkdirSync(keep, { recursive: true });
    cpSync(dir, keep, { recursive: true });
  }
  const temps = sliced.gcode ? nozzleTemps(sliced.gcode) : new Map();
  const summary = sliced.gcode
    ? `tools ${used.map((t) => `T${t}`).join(",")} | nozzle ${used.map((t) => `T${t}:${[...new Set(temps.get(t) ?? [])].join("/")}`).join(" ")} | bed ${[...new Set(bedTemps(sliced.gcode))].join("/")}`
    : "";
  return { c, failures, summary };
}

const versions = [];
if (ORCA) versions.push(`Snapmaker Orca: ${ORCA}`);
if (PRUSA) versions.push(`PrusaSlicer:    ${PRUSA}`);
if (UPSTREAM_ORCA) versions.push(`OrcaSlicer:     ${UPSTREAM_ORCA} (every Orca case must slice here too)`);
if (BAMBU) versions.push(`Bambu Studio:   ${BAMBU}`);
console.log(versions.join("\n") || "no slicers found");
console.log(`output: ${OUT}\n`);
rmSync(join(OUT, "failed"), { recursive: true, force: true });

let failed = 0;
for (const c of CASES.filter((c) => !ONLY.length || ONLY.includes(c.name))) {
  const t0 = Date.now();
  const r = await runCase(c);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.skipped) {
    console.log(`SKIP ${c.name} — ${r.skipped}`);
  } else if (r.failures.length) {
    failed++;
    console.log(`FAIL ${c.name} (${secs}s) — ${c.what}`);
    if (r.summary) console.log(`     ${r.summary}`);
    for (const f of r.failures) console.log(`     - ${f}`);
  } else {
    console.log(`PASS ${c.name} (${secs}s) — ${r.summary}`);
  }
}
console.log(failed ? `\n${failed} case(s) failed; inputs, G-code and logs are in ${join(OUT, "failed")}` : "\nall cases passed");
process.exit(failed ? 1 : 0);
