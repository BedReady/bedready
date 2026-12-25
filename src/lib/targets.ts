// Pluggable conversion targets. The engine is fundamentally a profile/slot remap, so adding a printer
// = adding a Machine (its bed + toolhead count + slicer flavour + printer identity). The Snapmaker U1 is
// the fully-validated STAMP target (it ships a tested reference profile in u1-profile.json and owns the
// Full Spectrum / M600 / band-swap hardware features). The other entries are RETARGET-only: within the
// same slicer family the converter rewrites the source file's vendor config (printer model / settings id
// / printable area / nozzle) to that printer; across families it falls back to a clean Generic 3MF.
//
// Registry values (bed / flavour / printerModel) are ported verbatim from the Bed Ready desktop app's
// lib/printer-profiles.js so the two stay in lock-step — see each entry's source note.
import u1Profile from "./u1-profile.json";
import type { Excluded } from "./bed-centring";

export type Flavour = "bambu" | "orca" | "prusa" | "generic";

export type Machine = {
  id: string;
  name: string; // printer_settings_id — shown to users and written to the output profile
  vendor?: string;
  flavour: Flavour; // the slicer 3MF dialect this printer uses
  toolheads: number; // physical colour slots (maxColors: AMS / CFS / MMU / toolhead)
  buildMM: number; // square build-plate size (mm) — kept for legacy U1 callers (= bed.x)
  buildZMM: number; // max build height / Z (mm) (= bed.z)
  bed: { x: number; y: number; z: number }; // build volume (mm)
  nozzle: number; // default nozzle diameter (mm)
  nozzles?: number; // hotends on a Bambu/Orca target when not 1 (an H2D has two); an AMS adds none
  eachNozzle?: Record<string, string[]> & { extruder_type: string[] }; // with more than one: what each nozzle is and reaches, left first
  printerModel?: string; // vendor printer_model written into project settings on a retarget
  printerSettingsId?: string; // exact library preset name (printer_settings_id); falls back to printerModel
  printerVariant?: string; // PrusaSlicer printer_variant (the nozzle variant the preset name carries)
  prusaColorMix?: boolean; // PrusaSlicer FullSpectrum virtual extruders (ColorMix) — prusa-project.ts
  excluded?: Excluded[]; // where the bed can't be printed on (bed_exclude_area of the slicers' own preset)
  printableArea?: string[]; // exact build-plate polygon (keeps plate layout correct); else derived from bed
  printableHeight?: string; // exact printable_height string; else derived from bed.z
  supportsMixedFilament?: boolean; // Full Spectrum dithering is a hardware feature — gate on this, NOT flavour
  profile?: Record<string, unknown>; // tested reference project_settings (STAMP target only — the U1)
  // TRUE only for a profile a human has actually printed from. The bundled U1 profile is a real export
  // from a real machine; the derived nozzle variants below are arithmetic on it and nobody has printed
  // one. Surfaces in the UI and the diff report — this site's whole claim is that it says which is which.
  testedProfile?: boolean;
  derivedFromNozzle?: number; // set on a derived variant: the tested nozzle its values were scaled from
};

// The Snapmaker U1 — the default + fully-validated target. Values kept byte-identical to before.
export const U1: Machine = {
  id: "u1",
  name: String((u1Profile as Record<string, unknown>).printer_settings_id ?? "Snapmaker U1 (0.4 nozzle)"),
  vendor: "Snapmaker",
  flavour: "orca",
  toolheads: 4,
  buildMM: 270, // 270×270 mm bed (source: app lib/printer-profiles.js snapmaker-u1 bed)
  buildZMM: 270, // 270 mm max Z (same source)
  bed: { x: 270, y: 270, z: 270 },
  nozzle: 0.4,
  printerModel: "Snapmaker U1",
  printerSettingsId: "Snapmaker U1 (0.4 nozzle)",
  supportsMixedFilament: true, // U1 hardware "Full Spectrum" mixing — gate the whole feature on this flag
  profile: u1Profile as Record<string, unknown>,
  testedProfile: true, // the bundled profile is a real export from the owner's own U1
};

// ---------- U1 nozzle variants ----------
// The U1 ships in four nozzle sizes and Snapmaker Orca has a library preset for each. We bundle a real
// export for ONE of them (0.4). The other three are derived here rather than invented: every value below
// is either a hardware fact (diameter, variant, preset name) or the 0.4 reference scaled by the nozzle
// ratio — which reproduces the reference EXACTLY at 0.4, so the derivation is checkable against a file
// somebody actually printed. See `u1NozzleVariant`.
//
// WHY DERIVE AT ALL, given this project's rule about hand-made stamps? Because the alternative shipped
// today is worse: a 0.2-nozzle owner currently gets a file declaring a 0.4 nozzle, which is wrong in a
// way nothing warns about. A derived variant is wrong-in-the-small and says so; the status quo is
// wrong-in-the-large and silent. Replace any of these the moment a real export for that nozzle exists.
export const U1_NOZZLES = [0.2, 0.4, 0.6, 0.8] as const;
export type U1Nozzle = (typeof U1_NOZZLES)[number];

/** The nozzle the bundled reference profile was exported at. Everything else is scaled from it. */
export const U1_TESTED_NOZZLE = 0.4;

// Keys whose reference VALUE is a linear function of nozzle diameter. Anything expressed as a
// percentage (`skin_infill_line_width: "100%"`) is already nozzle-relative and must NOT be scaled;
// `ramming_line_width_ratio` is a ratio for the same reason. Extrusion widths and layer heights are
// the two families that scale, and the reference's own ratios are preserved exactly (e.g. line_width
// 0.42 = 105% of 0.4, max_layer_height 0.32 = 80%, min_layer_height 0.08 = 20%).
const NOZZLE_SCALED_KEYS = [
  "line_width", "initial_layer_line_width", "inner_wall_line_width", "outer_wall_line_width",
  "internal_solid_infill_line_width", "sparse_infill_line_width", "support_line_width",
  "top_surface_line_width",
  "layer_height", "initial_layer_print_height", "max_layer_height", "min_layer_height",
  "nozzle_diameter",
] as const;

/** Scale a numeric-string value (or array of them) by `ratio`, to 2dp. Percentages pass through. */
function scaleValue(v: unknown, ratio: number): unknown {
  if (Array.isArray(v)) return v.map((x) => scaleValue(x, ratio));
  const s = String(v);
  if (s.includes("%")) return v; // already nozzle-relative
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return v;
  const scaled = Math.round(n * ratio * 100) / 100;
  return typeof v === "string" ? String(scaled) : scaled;
}

// Hardware values Snapmaker's own preset for each nozzle sets, that no ratio of the 0.4 reproduces:
// read from the Snapmaker Orca 2.4.2 bundle, profiles/Snapmaker/machine/"Snapmaker U1 (<n> nozzle).json"
// resolved through fdm_U1 (2026-11-30; 2.4.1 had these on 2026-11-26). The 0.6 has a shorter wipe and
// retraction; the 0.2 retracts 0.4 mm, not 1.5. 2.4.2 swapped the nozzle types: the 0.4 reference is
// stainless now (u1-profile.json) and the 0.6 hardened, where 2.4.1 had the reverse.
const U1_NOZZLE_STOCK: Record<number, { retraction_length: string; wipe_distance: string; nozzle_type: string; retraction_minimum_travel: string }> = {
  0.2: { retraction_length: "0.4", wipe_distance: "2", nozzle_type: "hardened_steel", retraction_minimum_travel: "1" },
  0.6: { retraction_length: "1.4", wipe_distance: "1", nozzle_type: "hardened_steel", retraction_minimum_travel: "3" },
  0.8: { retraction_length: "1.5", wipe_distance: "2", nozzle_type: "hardened_steel", retraction_minimum_travel: "1" },
};

const variantCache = new Map<number, Machine>();

/**
 * The U1 as a given nozzle size. Returns the tested `U1` itself for 0.4; for the other three it
 * returns a derived Machine whose profile carries that nozzle's identity (diameter, `printer_variant`,
 * and the exact Snapmaker Orca preset name) with every nozzle-dependent value scaled by the ratio.
 *
 * `testedProfile` is false on the derived ones, and every surface that shows a profile is expected to
 * say so. An unknown nozzle falls back to the tested 0.4 rather than guessing.
 */
export function u1NozzleVariant(nozzle: number): Machine {
  if (!(U1_NOZZLES as readonly number[]).includes(nozzle) || nozzle === U1_TESTED_NOZZLE) return U1;
  const cached = variantCache.get(nozzle);
  if (cached) return cached;

  const ratio = nozzle / U1_TESTED_NOZZLE;
  const profile = JSON.parse(JSON.stringify(u1Profile)) as Record<string, unknown>;
  for (const k of NOZZLE_SCALED_KEYS) if (k in profile) profile[k] = scaleValue(profile[k], ratio);
  // Identity, not arithmetic: these are what Snapmaker Orca matches its own preset on.
  const settingsId = `Snapmaker U1 (${nozzle} nozzle)`;
  profile.printer_settings_id = settingsId;
  profile.printer_variant = String(nozzle);
  // The process must name THIS printer as compatible, or Snapmaker Orca refuses to slice it.
  profile.print_compatible_printers = [settingsId];
  // Per-head keys keep the reference's shape (one entry per head); nozzle_type is one value.
  const stock = U1_NOZZLE_STOCK[nozzle];
  if (stock) {
    for (const [k, v] of Object.entries(stock)) {
      const cur = profile[k];
      profile[k] = Array.isArray(cur) ? cur.map(() => v) : v;
    }
  }

  const m: Machine = {
    ...U1,
    id: `u1-${nozzle}`,
    name: settingsId,
    nozzle,
    printerSettingsId: settingsId,
    profile,
    testedProfile: false,
    derivedFromNozzle: U1_TESTED_NOZZLE,
  };
  variantCache.set(nozzle, m);
  return m;
}

/** A layer height (mm) made for one nozzle on another: scaled, within 20%-80% of the new one's diameter. */
export function fitLayerHeight(height: number, from: number, to: number): number {
  return Math.min(+(to * 0.8).toFixed(2), Math.max(+(to * 0.2).toFixed(2), Math.round(height * (to / from) * 100) / 100));
}

/** The two heights (mm) that say where a print's layer tops are. */
export type Layers = { layerHeight?: number; firstLayer?: number };
/** The two in a project's settings; undefined where it names none. */
export function layersOf(cfg: Record<string, unknown> | undefined): Layers {
  const mm = (key: string) => parseFloat(String(cfg?.[key])) || undefined;
  return { layerHeight: mm("layer_height"), firstLayer: mm("initial_layer_print_height") };
}

/**
 * The first layer (mm) for a project with a layer-height profile: the profile's own, when the project printed it that
 * way and the nozzle can. OrcaSlicer 2.5.4 throws the whole profile away when the settings name another one.
 */
export function firstLayerFor(own: { firstLayer?: number; profileFirst?: number }, printed: number | undefined, machine: Machine): number | undefined {
  const h = own.profileFirst, limit = (key: string) => Number([(machine.profile as Record<string, unknown> | undefined)?.[key]].flat()[0]);
  if (!h || (own.firstLayer !== undefined && Math.abs(own.firstLayer - h) > 1e-6)) return printed;
  return h < limit("min_layer_height") - 1e-6 || h > limit("max_layer_height") + 1e-6 ? printed : h;
}

/** What a project prints with on `machine`: the U1's own (`stamp`, or no settings to keep), or its own fitted to the nozzle. `flat`: its layer-height profile is left out. */
export function printedLayers(own: Layers & { nozzle?: number; noSettings?: boolean; profileFirst?: number }, machine: Machine, stamp: boolean, flat = false): Layers {
  const to = fittedLayers(own, machine, stamp);
  return flat ? to : { ...to, firstLayer: firstLayerFor(own, to.firstLayer, machine) };
}
function fittedLayers(own: Layers & { nozzle?: number; noSettings?: boolean }, machine: Machine, stamp: boolean): Layers {
  const u1 = layersOf(machine.profile as Record<string, unknown> | undefined);
  if (stamp || own.noSettings) return u1;
  const { nozzle } = own, to = machine.nozzle;
  const fit = (h?: number) => (h && nozzle && to && Math.abs(to - nozzle) >= 0.001 ? fitLayerHeight(h, nozzle, to) : h);
  return { layerHeight: fit(own.layerHeight ?? u1.layerHeight), firstLayer: fit(own.firstLayer ?? u1.firstLayer) }; // one it doesn't name is filled in
}

// Retarget targets — a few popular printers ported from the app registry. No reference profile: the
// converter rewrites the SOURCE file's vendor config in place (same family) or emits a Generic 3MF
// (cross family). buildMM/buildZMM mirror bed.x/bed.z for the shared fit-warning helpers.
//
// printerSettingsId / printerVariant on the Bambu and Creality entries are the system printer preset a
// same-family retarget names (see retargetThreeMF), each read from the slicer's own profile, never
// composed: Bambu Studio's BBL bundle 02.08.00.06 (system/BBL/machine/<name>.json, "name" and
// "printer_variant"), and OrcaSlicer's resources/profiles/Creality/machine/ on main (2026-11-07).
// Height is the preset's printable_height, not the advertised build volume: Bambu's X1C and P1S presets
// inherit 250 mm from their base file, and Bambu Studio refuses anything taller.
const RETARGET: Machine[] = [
  {
    id: "bambu-x1c", name: "Bambu Lab X1 Carbon", vendor: "Bambu Lab", flavour: "bambu",
    toolheads: 4, buildMM: 256, buildZMM: 250, bed: { x: 256, y: 256, z: 250 }, nozzle: 0.4,
    printerModel: "Bambu Lab X1 Carbon", // source: app printer-profiles.js bambu-x1c
    printerSettingsId: "Bambu Lab X1 Carbon 0.4 nozzle", printerVariant: "0.4",
    excluded: [[0, 0, 18, 28]],
  },
  {
    id: "bambu-p1s", name: "Bambu Lab P1S", vendor: "Bambu Lab", flavour: "bambu",
    toolheads: 4, buildMM: 256, buildZMM: 250, bed: { x: 256, y: 256, z: 250 }, nozzle: 0.4,
    printerModel: "Bambu Lab P1S", // source: app printer-profiles.js bambu-p1s
    printerSettingsId: "Bambu Lab P1S 0.4 nozzle", printerVariant: "0.4",
    excluded: [[0, 0, 18, 28]],
  },
  {
    id: "bambu-a1", name: "Bambu Lab A1", vendor: "Bambu Lab", flavour: "bambu",
    toolheads: 4, buildMM: 256, buildZMM: 256, bed: { x: 256, y: 256, z: 256 }, nozzle: 0.4,
    printerModel: "Bambu Lab A1", // source: app printer-profiles.js bambu-a1
    printerSettingsId: "Bambu Lab A1 0.4 nozzle", printerVariant: "0.4",
  },
  // Bambu's small-bed bed-slinger with the AMS lite. Identity from Bambu's own profiles (OrcaSlicer
  // 2.5.3 resources/profiles/BBL/machine/"Bambu Lab A1 mini 0.4 nozzle.json"): printer_model "Bambu Lab
  // A1 mini", variant 0.4, printable_area 180×180, printable_height 180. Its bed is smaller than every
  // other Bambu's, so layouts are fitted onto it (convert.ts fitLayoutToBed).
  {
    id: "bambu-a1-mini", name: "Bambu Lab A1 mini", vendor: "Bambu Lab", flavour: "bambu",
    toolheads: 4, buildMM: 180, buildZMM: 180, bed: { x: 180, y: 180, z: 180 }, nozzle: 0.4,
    printerModel: "Bambu Lab A1 mini",
    printerSettingsId: "Bambu Lab A1 mini 0.4 nozzle", printerVariant: "0.4",
  },
  // The MK4 with an MMU3. Its printer_model was "MK4IS" (ported from the app's printer-profiles.js),
  // which is Prusa's id for the SINGLE-extruder MK4: a retarget relabelled a 5-colour project as a
  // printer with one filament. Identity now from Prusa's PrusaResearch 2.5.10 bundle,
  // [printer_model:MK4ISMMU3|MK4SMMU3] and [printer:Original Prusa MK4(S) MMU3 0.4 nozzle].
  {
    id: "prusa-mk4-mmu3", name: "Prusa MK4 + MMU3", vendor: "Prusa Research", flavour: "prusa",
    toolheads: 5, buildMM: 250, buildZMM: 220, bed: { x: 250, y: 210, z: 220 }, nozzle: 0.4,
    printerModel: "MK4ISMMU3", printerSettingsId: "Original Prusa MK4 MMU3 0.4 nozzle", printerVariant: "0.4",
  },
  {
    id: "prusa-mk4s-mmu3", name: "Prusa MK4S + MMU3", vendor: "Prusa Research", flavour: "prusa",
    toolheads: 5, buildMM: 250, buildZMM: 220, bed: { x: 250, y: 210, z: 220 }, nozzle: 0.4,
    printerModel: "MK4SMMU3", printerSettingsId: "Original Prusa MK4S MMU3 0.4 nozzle", printerVariant: "0.4",
  },
  // The CORE One INDX toolchanger, in both its configurations. Every value is Prusa's own: printer
  // model ids, preset names, variant, bed and height are read from the PrusaResearch 2.5.10 profile
  // bundle (prusa3d/PrusaSlicer-settings-prusa-fff, min PrusaSlicer 2.9.6), sections
  // [printer_model:COREONE_INDX8T|4T] and [printer:*C1_INDX_8T_common*]. Bambu/Orca sources become a
  // real PrusaSlicer project for these (prusa-project.ts), not a Generic 3MF.
  {
    id: "prusa-core-one-indx-8t", name: "Prusa CORE One INDX 8T", vendor: "Prusa Research", flavour: "prusa",
    toolheads: 8, buildMM: 248, buildZMM: 270, bed: { x: 248, y: 205, z: 270 }, nozzle: 0.4,
    printerModel: "COREONE_INDX8T", printerSettingsId: "Prusa CORE One INDX 8T HF0.4 nozzle", printerVariant: "HF0.4",
    prusaColorMix: true, // a toolchanger: blending costs tool changes, not purge
  },
  {
    id: "prusa-core-one-indx-4t", name: "Prusa CORE One INDX 4T", vendor: "Prusa Research", flavour: "prusa",
    toolheads: 4, buildMM: 248, buildZMM: 270, bed: { x: 248, y: 205, z: 270 }, nozzle: 0.4,
    printerModel: "COREONE_INDX4T", printerSettingsId: "Prusa CORE One INDX 4T HF0.4 nozzle", printerVariant: "HF0.4",
    prusaColorMix: true,
  },
  // The Prusa XL toolchanger, 5 and 2 heads, Input Shaper (every XL Prusa ships now). Identity from
  // PrusaSlicer 2.9.7's bundled PrusaResearch 2.4.14: [printer_model:XL5IS|XL2IS] and
  // [printer:Original Prusa XL - 5T|2T Input Shaper 0.4 nozzle] (inherits *XLMULTIIS*, *commonXL*).
  // Bed and height are the 360×360×360 every real XL project here declares (Glory, the T-rex, the
  // dragon). Not the older non-IS presets "Original Prusa XL - 5T 0.4 nozzle", whose printer_model is XL5.
  {
    id: "prusa-xl-5t", name: "Prusa XL 5T", vendor: "Prusa Research", flavour: "prusa",
    toolheads: 5, buildMM: 360, buildZMM: 360, bed: { x: 360, y: 360, z: 360 }, nozzle: 0.4,
    printerModel: "XL5IS", printerSettingsId: "Original Prusa XL - 5T Input Shaper 0.4 nozzle", printerVariant: "0.4",
    prusaColorMix: true, // a toolchanger: blending costs tool changes, not purge
  },
  {
    id: "prusa-xl-2t", name: "Prusa XL 2T", vendor: "Prusa Research", flavour: "prusa",
    toolheads: 2, buildMM: 360, buildZMM: 360, bed: { x: 360, y: 360, z: 360 }, nozzle: 0.4,
    printerModel: "XL2IS", printerSettingsId: "Original Prusa XL - 2T Input Shaper 0.4 nozzle", printerVariant: "0.4",
    prusaColorMix: true,
  },
  // Bambu's newer bed-slinger-free P2S with the AMS. Identity from Bambu's own profiles (Bambu Studio
  // 2.09.02.62 / OrcaSlicer 2.5.3 BBL machine/"Bambu Lab P2S 0.4 nozzle.json", bed from
  // fdm_bbl_3dp_001_common): 256×256×256.
  {
    id: "bambu-p2s", name: "Bambu Lab P2S", vendor: "Bambu Lab", flavour: "bambu",
    toolheads: 4, buildMM: 256, buildZMM: 256, bed: { x: 256, y: 256, z: 256 }, nozzle: 0.4,
    printerModel: "Bambu Lab P2S",
    printerSettingsId: "Bambu Lab P2S 0.4 nozzle", printerVariant: "0.4",
  },
  // Orca-family multi-colour printers (2026-12-03). Identity from OrcaSlicer 2.5.3's own vendor profiles
  // (resources/profiles/<Vendor>/machine/…), the slicer these printers' owners use; four filaments with
  // each maker's feeder (ACE Pro, CFS, CANVAS).
  {
    id: "anycubic-kobra-s1", name: "Anycubic Kobra S1", vendor: "Anycubic", flavour: "orca",
    toolheads: 4, buildMM: 250, buildZMM: 250, bed: { x: 250, y: 250, z: 250 }, nozzle: 0.4,
    printerModel: "Anycubic Kobra S1",
    printerSettingsId: "Anycubic Kobra S1 0.4 nozzle", printerVariant: "0.4",
  },
  {
    id: "anycubic-kobra-3", name: "Anycubic Kobra 3", vendor: "Anycubic", flavour: "orca",
    toolheads: 4, buildMM: 255, buildZMM: 260, bed: { x: 255, y: 255, z: 260 }, nozzle: 0.4,
    printerModel: "Anycubic Kobra 3",
    printerSettingsId: "Anycubic Kobra 3 0.4 nozzle", printerVariant: "0.4",
    excluded: [[0, 0, 255, 2], [0, 253, 255, 255], [0, 0, 2, 255], [253, 0, 255, 255]],
  },
  {
    id: "creality-hi", name: "Creality Hi", vendor: "Creality", flavour: "orca",
    toolheads: 4, buildMM: 260, buildZMM: 300, bed: { x: 260, y: 260, z: 300 }, nozzle: 0.4,
    printerModel: "Creality Hi",
    printerSettingsId: "Creality Hi 0.4 nozzle", printerVariant: "0.4",
  },
  // With the CANVAS feeder (four filaments). The plain Centauri Carbon prints one colour; the app keeps
  // that profile as "elegoo-centauri-carbon", so this one has its own id.
  {
    id: "elegoo-centauri-carbon-canvas", name: "Elegoo Centauri Carbon + CANVAS", vendor: "Elegoo", flavour: "orca",
    toolheads: 4, buildMM: 256, buildZMM: 256, bed: { x: 256, y: 256, z: 256 }, nozzle: 0.4,
    printerModel: "Elegoo Centauri Carbon",
    printerSettingsId: "Elegoo Centauri Carbon 0.4 nozzle", printerVariant: "0.4",
    excluded: [[246, 0, 256, 20]],
  },
  // Bambu's dual-nozzle H2D (two hotends; Bambu Studio maps each filament to a nozzle itself, "Auto For
  // Flush"). Identity from Bambu Studio 2.09.02.62 machine/"Bambu Lab H2D 0.4 nozzle.json": printer_model
  // "Bambu Lab H2D", variant 0.4, printable_area 350×320, height 325 (fdm_bbl_3dp_002_common), two 0.4
  // nozzles. Four filaments: one AMS, as most H2Ds ship. `bed` is what BOTH nozzles reach, because the slicer
  // decides which one prints a part: x 25 to 325, height 320, and clear of the strip at the back where the printer
  // looks for clumps (wrapping_exclude_area, x 145 to 256 from y 310). Files opened and sliced in Bambu Studio's
  // window on 2026-12-24, without TPU: two-nozzles.ts refuses that.
  {
    id: "bambu-h2d", name: "Bambu Lab H2D", vendor: "Bambu Lab", flavour: "bambu", nozzles: 2,
    toolheads: 4, buildMM: 300, buildZMM: 320, bed: { x: 300, y: 310, z: 320 }, nozzle: 0.4,
    eachNozzle: {
      extruder_type: ["Direct Drive", "Direct Drive"],
      extruder_printable_area: ["0x0,325x0,325x320,0x320", "25x0,350x0,350x320,25x320"], extruder_printable_height: ["320", "325"],
      printer_extruder_id: ["1", "2"], printer_extruder_variant: ["Direct Drive Standard", "Direct Drive Standard"],
      extruder_max_nozzle_count: ["1", "1"], // without it Bambu Studio's command line prints everything on the left
    },
    printableArea: ["0x0", "350x0", "350x320", "0x320"], printableHeight: "325",
    excluded: [[0, 0, 25, 320], [325, 0, 350, 320], [145, 310, 256, 320]],
    printerModel: "Bambu Lab H2D",
    printerSettingsId: "Bambu Lab H2D 0.4 nozzle", printerVariant: "0.4",
  },
  // Prusa's MK4S printing from one spool, no MMU: a PrusaSlicer project like the other Prusa targets.
  // Identity from PrusaSlicer 2.9.7's bundled PrusaResearch profile ("Original Prusa MK4S 0.4 nozzle":
  // printer_model MK4S, 250×210, max height 220). By-height colours become PrusaSlicer colour changes,
  // which it writes as the printer's own M600 (prusa-project.ts prusaPerHeight).
  {
    id: "prusa-mk4s", name: "Prusa MK4S", vendor: "Prusa Research", flavour: "prusa",
    toolheads: 1, buildMM: 250, buildZMM: 220, bed: { x: 250, y: 210, z: 220 }, nozzle: 0.4,
    printerModel: "MK4S", printerSettingsId: "Original Prusa MK4S 0.4 nozzle", printerVariant: "0.4",
  },
  // Single-nozzle printers (2026-12-03): one filament path, so a file that changes colour by height keeps
  // its colours as colour-change pauses (swap-pauses.ts singleNozzleColourChanges), and painted colours
  // side by side merge into one. The page says the pauses are in the file and to check them on the
  // printer: nothing here has been confirmed on a real Ender or A1.
  {
    // Bambu's own A1 preset, printing from its one spool holder: identity as bambu-a1, one filament.
    id: "bambu-a1-no-ams", name: "Bambu Lab A1 (no AMS)", vendor: "Bambu Lab", flavour: "bambu",
    toolheads: 1, buildMM: 256, buildZMM: 256, bed: { x: 256, y: 256, z: 256 }, nozzle: 0.4,
    printerModel: "Bambu Lab A1",
    printerSettingsId: "Bambu Lab A1 0.4 nozzle", printerVariant: "0.4",
  },
  {
    // OrcaSlicer 2.5.3's own preset (Creality/machine/"Creality Ender-3 V3 0.4 nozzle.json": 220×220×250).
    id: "creality-ender-3-v3", name: "Creality Ender-3 V3", vendor: "Creality", flavour: "orca",
    toolheads: 1, buildMM: 220, buildZMM: 250, bed: { x: 220, y: 220, z: 250 }, nozzle: 0.4,
    printerModel: "Creality Ender-3 V3",
    printerSettingsId: "Creality Ender-3 V3 0.4 nozzle", printerVariant: "0.4",
  },
  {
    id: "creality-k2", name: "Creality K2 Plus", vendor: "Creality", flavour: "orca",
    toolheads: 4, buildMM: 350, buildZMM: 350, bed: { x: 350, y: 350, z: 350 }, nozzle: 0.4,
    printerModel: "Creality K2 Plus", // source: app printer-profiles.js creality-k2
    printerSettingsId: "Creality K2 Plus 0.4 nozzle", printerVariant: "0.4",
  },
];

/**
 * Whether BedReady may convert FOR this printer. A Bambu/Orca printer with more than one nozzle only when we know what
 * feeds each: Bambu Studio takes such a project's settings only when they say so (`extruder_type`, one entry per
 * `nozzle_diameter`: PresetBundle.cpp, check_project_config). Without it its window opened an H2D file as bare
 * geometry with default settings, while its command line sliced it (2026-12-22).
 */
export const canTarget = (m: Machine): boolean => configFamily(m.flavour) !== "bbl" || (m.nozzles ?? 1) === 1 || m.eachNozzle?.extruder_type.length === m.nozzles;

/** The non-U1 printers on offer, in menu order. MACHINES also knows the ones that are not. */
export const RETARGET_MACHINES: Machine[] = RETARGET.filter(canTarget);

/** Registry of supported target printers, keyed by id (U1 first). */
export const MACHINES: Record<string, Machine> = {
  [U1.id]: U1,
  ...Object.fromEntries(RETARGET.map((m) => [m.id, m])),
};

/** Resolve a machine by id, defaulting to the U1. */
export function getMachine(id?: string): Machine {
  return (id && MACHINES[id]) || U1;
}

/**
 * The 3MF config family a flavour uses. Bambu Studio and OrcaSlicer share the same
 * project_settings.config JSON dialect ("bbl"), so retargeting between them is coherent; PrusaSlicer
 * uses a different text .config. A retarget only makes sense within one family — the converter can't
 * turn a Bambu project into a working Prusa one by rewriting metadata. (Ported from the app.)
 */
export function configFamily(flavour: Flavour): "bbl" | "prusa" | "generic" {
  if (flavour === "bambu" || flavour === "orca") return "bbl";
  if (flavour === "prusa") return "prusa";
  return "generic";
}

/**
 * Will the converted file leave the printer, filament and print profiles to the person? True for a file
 * saved for a Prusa, except a PrusaSlicer project already made for that printer (convert.ts,
 * CleanResult.prusaPickFirst), unless its filaments are `moved` to other tools. Without a source, answers
 * for any file.
 */
export function prusaPickFirst(target: Machine | undefined, source?: { flavour?: Flavour; prusaModel?: string } | null, moved = false): boolean {
  if (!target || configFamily(target.flavour) !== "prusa") return false;
  return moved || !(source?.flavour === "prusa" && !!target.printerModel && source.prusaModel === target.printerModel);
}
