// The image tools (flat plate, HueForge, full colour, lithophane) build a Snapmaker U1 file. For any
// other printer, that U1 file goes through the converter's own retarget (cleanThreeMF), exactly as a
// U1 file dropped on /convert would: one engine, so a fix there reaches these tools too. Every target
// here was sliced from these tools' real output in its own slicer (golden cases image-*-to-*).

import { MACHINES, RETARGET_MACHINES, U1, canTarget, type Machine } from "./targets";

/**
 * The printers the image tools offer: the U1 first, then the converter's targets in their order. Only
 * printers with four filaments or more: HueForge, full colour and the colour lithophane print in four,
 * and the retarget would merge colours on fewer (the Prusa XL 2T). No two-nozzle Bambu printer yet: nobody has opened
 * one of these tools' files for it in Bambu Studio.
 */
export const IMAGE_TARGETS: readonly Machine[] = [U1, ...RETARGET_MACHINES.filter((m) => m.toolheads >= 4 && !m.eachNozzle)];

export type ImageTargetId = string;

/** A target on offer, or the U1. */
export function imageTarget(id: string | null | undefined): Machine {
  const m = id ? MACHINES[id] : undefined;
  return m && canTarget(m) && !m.eachNozzle ? m : U1;
}

/**
 * Prints colour changes without purging: one nozzle per filament (the U1, Prusa XL, CORE One INDX).
 * On an AMS, MMU or CFS printer every change purges, and full colour / a colour lithophane change
 * filament many times a layer, so the page says so.
 */
export function isToolchanger(m: Machine): boolean {
  return m.id === U1.id || !!m.prusaColorMix;
}

/** The download name's printer part: "u1" for the U1, otherwise the target id. */
export function targetSlug(m: Machine): string {
  return m.id === U1.id ? "u1" : m.id;
}

/** The shorter side of the printer's bed, mm. */
export function bedShortSide(m: Machine): number {
  return Math.min(m.bed.x, m.bed.y);
}

/** Groups for the picker: one per maker, the U1 alone first. */
export function targetGroups(): { vendor: string; machines: Machine[] }[] {
  const out: { vendor: string; machines: Machine[] }[] = [];
  for (const m of IMAGE_TARGETS) {
    const v = m.vendor ?? "";
    const g = out.find((x) => x.vendor === v);
    if (g) g.machines.push(m);
    else out.push({ vendor: v, machines: [m] });
  }
  return out;
}

/** What the page calls the printer ("Snapmaker U1", not the U1 preset's "(0.4 nozzle)" name). */
export function printerLabel(m: Machine): string {
  return m.id === U1.id ? "Snapmaker U1" : m.name;
}

/**
 * Heads a HueForge relief may use with no spool swap: the U1's 4, or a bigger toolchanger's own (the
 * Prusa CORE One INDX 8T holds 8, the XL 5T 5), up to the relief's limit of 10. A printer that feeds
 * from an AMS, MMU or CFS lists its slots as toolheads, so it gets its slot count (4).
 */
export function reliefHeads(m: Machine): number {
  return m.id === U1.id ? 4 : Math.max(1, Math.min(10, m.toolheads));
}
