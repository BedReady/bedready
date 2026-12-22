"use client";
// The done screen's "Open it in …" card (Figma 48:416, Dev Hub 2026-12-03): one line for the slicer
// the chosen printer uses, how to open the file there. No deep links — opening a slicer from a page
// needs the file uploaded somewhere, and BedReady never uploads.
import { useTranslations } from "next-intl";
import { slicerFor } from "@/lib/slicer-for";
import { MACHINES } from "@/lib/targets";

export default function OpenInSlicer({ targetId, pickFirst = false, arrange = false, className = "" }: { targetId: string; pickFirst?: boolean; arrange?: boolean; className?: string }) {
  const t = useTranslations("convert");
  const slicer = slicerFor(targetId);
  if (!slicer) return null;
  return (
    <section aria-labelledby="open-in-slicer" className={`rounded-lg border border-line bg-surface-2 px-5 py-4 text-sm ${className}`}>
      <h2 id="open-in-slicer" className="font-semibold text-fg">
        {t("openInTitle", { slicer })}
      </h2>
      {/* A file saved for a Prusa names no printer (lib/prusa-project.ts): choosing it comes first, and
          step 2's "the colors and settings come with it" is not true of it. */}
      {pickFirst && <p className="mt-1 font-medium text-fg">{t("warnPrusaPickFirst", { printer: MACHINES[targetId]?.name ?? "" })}</p>}
      <p className="mt-1 text-fg-muted">{t("openInStep1")}</p>
      {!pickFirst && <p className="mt-1 text-fg-muted">{t("openInStep2")}</p>}
      {arrange && <p className="mt-1 font-medium text-fg">{t("warnPrusaArrange")}</p>}
    </section>
  );
}
