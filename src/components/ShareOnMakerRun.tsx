"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { track } from "@vercel/analytics";
import { acquisitionProps } from "@/lib/acquisition";
import { openLibraryWithHandoff } from "@/lib/convert-handoff";
import { LIBRARY_ORIGIN } from "@/lib/origin";

/**
 * "Share this on MakerRun": one quiet row after a file is made (Figma jVaEwz4pUB5vTXwh5vxXev,
 * page "Share on MakerRun — proposal (Dec 21)", component ShareOnMakerRun).
 *
 * Why it exists (Dev Hub for Turki, 2026-12-21, makerrun review A1): bedready.io sends about half
 * of makerrun.com's traffic, almost none of it to an upload. This is a direct way from a finished
 * file to the upload form, with the file already attached.
 *
 * - The link opens /upload in a NEW TAB through `openLibraryWithHandoff`, so the file the page just
 *   staged (`stageConvertedFile`) is sent to the upload form, which names it from the file
 *   (MakerRun lane, agreed 2026-12-21). A modified click or a blocked popup falls back to the plain
 *   link: an empty form, nothing broken.
 * - Tagged `utm_source=bedready&utm_medium=app&utm_campaign=after-convert`. MakerRun keeps the
 *   first source it saw for 30 days, so count `upload_handoff_received` there, not `src`, for
 *   per-click arrivals.
 * - × hides it in this browser for good. No counter, no second ask, no reminder.
 */

export const SHARE_MR_DISMISSED_KEY = "bedready:share-makerrun-dismissed";

/** The upload URL, locale-prefixed like SiteLink does it, plus the agreed UTM tags. */
export function shareOnMakerRunUrl(locale: string, origin: string = LIBRARY_ORIGIN): string {
  const path = locale === "en" ? "/upload" : `/${locale}/upload`;
  const q = new URLSearchParams({ utm_source: "bedready", utm_medium: "app", utm_campaign: "after-convert" });
  return `${origin}${path}?${q}`;
}

export default function ShareOnMakerRun({
  from,
  className = "",
}: {
  /** Which tool made the file, for the click event. */
  from: "convert" | "image" | "lithophane";
  className?: string;
}) {
  const t = useTranslations("shareMakerRun");
  const locale = useLocale();
  // Hidden until the client has read the dismissal, so a dismissed row never flashes in.
  const [show, setShow] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      setShow(localStorage.getItem(SHARE_MR_DISMISSED_KEY) !== "1");
    } catch {
      // Storage blocked: show it. Without storage the × still hides it for this page view.
      setShow(true);
    }
  }, []);

  if (!show) return null;

  const href = shareOnMakerRunUrl(locale);

  function onShare(e: React.MouseEvent<HTMLAnchorElement>) {
    track("share_makerrun", { ...acquisitionProps(), from });
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    const w = openLibraryWithHandoff(e.currentTarget.href, LIBRARY_ORIGIN);
    if (w) e.preventDefault();
  }

  function dismiss() {
    track("share_makerrun_dismiss", { from });
    try {
      localStorage.setItem(SHARE_MR_DISMISSED_KEY, "1");
    } catch {
      /* hidden for this page view only */
    }
    // The button that had focus is about to disappear: hand focus to the block before the row (the
    // file card, which is focusable), else the page heading, so keyboard users are not dropped at
    // the top of the document.
    const prev = rowRef.current?.previousElementSibling as HTMLElement | null;
    const target = prev && prev.tabIndex >= -1 && prev.matches("[tabindex]") ? prev : (document.querySelector("main h1") as HTMLElement | null);
    if (target) {
      if (!target.matches("[tabindex]")) target.tabIndex = -1;
      target.focus();
    }
    setShow(false);
  }

  return (
    <div
      ref={rowRef}
      data-testid="share-makerrun"
      className={`flex flex-col gap-2.5 rounded-lg border border-line px-4 py-3 sm:flex-row sm:items-center sm:gap-4 ${className}`}
    >
      <p className="text-[0.8125rem] leading-5 text-fg-muted sm:flex-1">{t("prompt")}</p>
      <div className="flex items-center justify-between gap-2 sm:justify-end">
        <a
          href={href}
          target="_blank"
          rel="noopener"
          onClick={onShare}
          className="btn-secondary btn-sm shrink-0"
        >
          {t("link")}
          <span className="sr-only"> {t("newTab")}</span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5 text-fg-subtle rtl:-scale-x-100" aria-hidden="true">
            <path d="M7 7h10v10M17 7 7 17" />
          </svg>
        </a>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("dismiss")}
          title={t("dismiss")}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fg-subtle hover:bg-surface-3 hover:text-fg"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="h-3.5 w-3.5" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
