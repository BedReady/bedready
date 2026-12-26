"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

/** One quiet line where the 3D preview will be (Figma 119:19). Only after half a second: with a graphics card the
 *  picture is there before that, and a line that flashes by says nothing. Whoever shows it takes it away. */
export default function PreviewWaiting() {
  const t = useTranslations("error");
  const [say, setSay] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSay(true), 500);
    return () => clearTimeout(timer);
  }, []);
  // The box is there first and the words come into it: that is what screen readers read out.
  return (
    <p role="status" className="flex h-full w-full items-center justify-center px-6 text-center text-sm text-fg-muted">
      {say && t("previewWaiting")}
    </p>
  );
}
