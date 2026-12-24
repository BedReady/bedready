"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { isChunkLoadError, reloadOnceForChunkError } from "@/lib/chunk-reload";
import { errorPagePath } from "@/lib/analytics-url";

// Localized error boundary for the locale segment. Catches render/runtime errors and offers a retry.
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("error");
  const stale = isChunkLoadError(error); // "Try again" asks for the same missing file

  useEffect(() => {
    console.error(error);
    // Report to our lightweight sink (Vercel logs + optional admin alert). Best-effort, never throws.
    try {
      navigator.sendBeacon?.(
        "/api/client-error",
        JSON.stringify({ message: error.message, stack: error.stack, digest: error.digest, url: errorPagePath(location) }),
      );
    } catch {
      /* ignore */
    }
    // A tab left open across a deploy asks for a chunk that no longer exists, and "Try again" cannot
    // fetch it. One reload picks up the new build; see chunk-reload.ts for why it is only one.
    reloadOnceForChunkError(error);
  }, [error]);

  return (
    <main className="mx-auto flex max-w-md flex-col items-center px-6 py-24 text-center">
      
      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-fg">{t("title")}</h1>
      <p className="mt-2 text-fg-muted">{t(stale ? "staleBody" : "body")}</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <button
          onClick={stale ? () => location.reload() : reset}
          className="btn-primary btn-md"
        >
          {t(stale ? "reload" : "retry")}
        </button>
        <a
          href="/"
          className="rounded-lg border border-line bg-surface-2 px-5 py-2.5 font-semibold text-fg transition hover:bg-surface-3"
        >
          {t("home")}
        </a>
      </div>
    </main>
  );
}
