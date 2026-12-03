// Which desktop slicer opens a file converted for a printer — for the done screen's "Open it in …"
// line (Dev Hub, 2026-12-03). By the target's 3MF dialect: the U1 → Snapmaker Orca (its own fork),
// other Orca-family printers → OrcaSlicer, Bambu → Bambu Studio, Prusa → PrusaSlicer. Null when the
// slicer is unknown ("keep my slicer", "generic"): the page then says nothing rather than guess.
import { MACHINES, type Flavour } from "./targets";

export type SlicerName = "Snapmaker Orca" | "OrcaSlicer" | "Bambu Studio" | "PrusaSlicer";

const BY_FLAVOUR: Partial<Record<Flavour, SlicerName>> = {
  orca: "OrcaSlicer",
  bambu: "Bambu Studio",
  prusa: "PrusaSlicer",
};

export function slicerFor(targetId: string): SlicerName | null {
  if (targetId === "u1") return "Snapmaker Orca";
  const m = (MACHINES as Record<string, { flavour: Flavour } | undefined>)[targetId];
  return m ? BY_FLAVOUR[m.flavour] ?? null : null;
}
