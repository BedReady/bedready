"use client";

import { useEffect, useSyncExternalStore } from "react";
import { isChunkLoadError, reloadOnceForChunkError } from "@/lib/chunk-reload";
import { errorPagePath } from "@/lib/analytics-url";
import { ERROR_PAGE_TEXTS, localeOfPath } from "@/lib/error-page-texts";
import { dirOf } from "@/i18n/routing";

const never = () => () => {};

// Root error boundary — catches failures above the locale layout (where the localized error.tsx can't
// run). Must render its own <html>/<body>. Reports to the lightweight client-error sink.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // Not only for rare failures: a script missing on the way to another page ends up here, in any language.
  const locale = useSyncExternalStore(never, () => localeOfPath(location.pathname), () => "en" as const);
  const t = ERROR_PAGE_TEXTS[locale];
  const stale = isChunkLoadError(error); // "Try again" asks for the same missing file
  useEffect(() => {
    console.error(error);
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
    // This boundary renders ABOVE the locale layout, so it can't use globals.css tokens, the theme
    // script or next-intl. Everything is inlined — but it must still look like BedReady: Spectrum
    // gradient (violet → cyan → lime) on the light default theme, matching the rest of the site.
    <html lang={locale} dir={dirOf(locale)}>
      <body style={{ background: "#ffffff", color: "#0f172a", fontFamily: "system-ui, sans-serif", margin: 0 }}>
        <main style={{ maxWidth: 480, margin: "0 auto", padding: "96px 24px", textAlign: "center" }}>
          
          <h1 style={{ fontSize: 24, fontWeight: 700, marginTop: 16 }}>{t.title}</h1>
          <p style={{ color: "#334155", marginTop: 8 }}>{stale ? t.staleBody : t.body}</p>
          <div style={{ marginTop: 28, display: "flex", gap: 12, justifyContent: "center" }}>
            <button
              onClick={stale ? () => location.reload() : reset}
              style={{
                backgroundImage: "linear-gradient(100deg, #7c3aed, #06b6d4 55%, #84cc16)",
                color: "#fff", fontWeight: 600, padding: "10px 20px", borderRadius: 12, border: 0, cursor: "pointer",
              }}
            >
              {stale ? t.reload : t.retry}
            </button>
            <a
              href={locale === "en" ? "/" : `/${locale}`}
              style={{ border: "1px solid #e2e8f0", color: "#0f172a", fontWeight: 600, padding: "10px 20px", borderRadius: 12, textDecoration: "none" }}
            >
              {t.home}
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
