"use client";

import { useTranslations } from "next-intl";

/** In the 3D preview's place when its own script didn't load. The file stays chosen, and getting it needs no preview. */
export default function PreviewFailed() {
  const t = useTranslations("error");
  return (
    <p role="status" className="mt-4 rounded-lg border border-line bg-surface-2 px-5 py-8 text-center text-sm text-fg-muted">
      {t("preview")}
    </p>
  );
}
