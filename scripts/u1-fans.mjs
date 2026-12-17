/**
 * u1-fans.mjs — keep filament G-code from naming a fan the Snapmaker U1 doesn't have.
 *
 * Some vendor bundles write Klipper fan commands for their own printers into a filament's G-code.
 * Eryone's OrcaSlicer presets turn a `filter_fan` on and off in filament_start_gcode and
 * filament_end_gcode; a U1 without that fan stops the print with an error (user report on
 * /fr/orca-filaments, 2026-12-17). build-orca-filaments.mjs retargets every preset to the U1, so it
 * drops those lines, and scripts/u1-fans.test.mts checks the committed catalogue never has one.
 *
 * U1_FANS lists the named fans a U1 preset may address. Snapmaker's own U1 machine and filament
 * presets (Snapmaker Orca 2.4) never name a fan: they use M106/M107 with P indices only. So the set
 * is empty, and every `SET_FAN_SPEED FAN=<name>` line goes. Add a name here only after seeing it in
 * Snapmaker's own U1 presets.
 */
export const U1_FANS = new Set();

const FAN_LINE = /^\s*SET_FAN_SPEED\b[^\n]*?\bFAN=([^\s;]+)/i;

/** The fan a G-code line names, or null. */
export function namedFan(line) {
  const m = FAN_LINE.exec(line);
  return m ? m[1] : null;
}

/** Every foreign fan a G-code string names (for the check). */
export function foreignFans(gcode) {
  return String(gcode).split('\n').map(namedFan).filter((f) => f && !U1_FANS.has(f));
}

/** The G-code with every line that names a foreign fan removed. */
export function stripForeignFanLines(gcode) {
  return String(gcode).split('\n').filter((l) => { const f = namedFan(l); return !f || U1_FANS.has(f); }).join('\n');
}

/**
 * Apply stripForeignFanLines to every *_gcode value of a preset (a string or an array of strings),
 * in place. Returns true if anything changed.
 */
export function stripForeignFans(preset) {
  let changed = false;
  for (const [k, v] of Object.entries(preset)) {
    if (!k.endsWith('_gcode')) continue;
    const fix = (s) => (typeof s === 'string' ? stripForeignFanLines(s) : s);
    const next = Array.isArray(v) ? v.map(fix) : fix(v);
    if (JSON.stringify(next) !== JSON.stringify(v)) { preset[k] = next; changed = true; }
  }
  return changed;
}
