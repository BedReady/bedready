"use client";
// The done screen's "Open it in …" card (Figma 48:416, Dev Hub 2026-12-03): one line for the slicer
// the chosen printer uses, how to open the file there. No deep links — opening a slicer from a page
// needs the file uploaded somewhere, and BedReady never uploads.
import { useTranslations } from "next-intl";
import { slicerFor } from "@/lib/slicer-for";
import { MACHINES } from "@/lib/targets";
import type { PrusaNote } from "@/lib/convert";

export default function OpenInSlicer({ targetId, notes = [], className = "" }: { targetId: string; notes?: PrusaNote[]; className?: string }) {
  const t = useTranslations("convert");
  const slicer = slicerFor(targetId);
  if (!slicer) return null;
  return (
    <section aria-labelledby="open-in-slicer" className={`rounded-lg border border-line bg-surface-2 px-5 py-4 text-sm ${className}`}>
      <h2 id="open-in-slicer" className="font-semibold text-fg">
        {t("openInTitle", { slicer })}
      </h2>
      {/* A file saved for a Prusa names no printer (lib/prusa-project.ts): choosing it comes first. Its
          note replaces both steps. Dragged in or double-clicked, PrusaSlicer 2.9.7 takes only the shapes and
          puts its tower inside them (step 1), and no colors or settings come with the file (step 2). */}
      {notes.map((n) => <p key={n} className="mt-1 font-medium text-fg">{t(n, { printer: MACHINES[targetId]?.name ?? "" })}</p>)}
      {!notes.includes("warnPrusaPickFirst") && (
        <>
          <p className="mt-1 text-fg-muted">{t("openInStep1")}</p>
          <p className="mt-1 text-fg-muted">{t("openInStep2")}</p>
          {/* Our files name Bambu's own printer preset and carry no machine code. The window fills it in; the
              command line (2.9.2) does not, and slices with a bare default without saying so. */}
          {MACHINES[targetId]?.flavour === "bambu" && <p className="mt-1 text-fg-muted">{t("openInWindow")}</p>}
        </>
      )}
    </section>
  );
}
