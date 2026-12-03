"use client";
// The done screen's "Open it in …" card (Figma 48:416, Dev Hub 2026-12-03): one line for the slicer
// the chosen printer uses, how to open the file there. No deep links — opening a slicer from a page
// needs the file uploaded somewhere, and BedReady never uploads.
import { useTranslations } from "next-intl";
import { slicerFor } from "@/lib/slicer-for";

export default function OpenInSlicer({ targetId, className = "" }: { targetId: string; className?: string }) {
  const t = useTranslations("convert");
  const slicer = slicerFor(targetId);
  if (!slicer) return null;
  return (
    <section aria-labelledby="open-in-slicer" className={`rounded-lg border border-line bg-surface-2 px-5 py-4 text-sm ${className}`}>
      <h2 id="open-in-slicer" className="font-semibold text-fg">
        {t("openInTitle", { slicer })}
      </h2>
      <p className="mt-1 text-fg-muted">{t("openInStep1")}</p>
      <p className="mt-1 text-fg-muted">{t("openInStep2")}</p>
    </section>
  );
}
