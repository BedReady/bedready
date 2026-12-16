import { CONVERTER_ORIGIN, LIBRARY_ORIGIN } from "@/lib/origin";

/**
 * The 404 for a URL that resolves to no route at all.
 *
 * ── WHY THE `[locale]` ONE IS NOT ENOUGH ────────────────────────────────────────────────────────
 *
 * `[locale]/not-found.tsx` cannot render until the `[locale]` segment resolves. A URL matching
 * nothing never gets that far, so Next falls back to its own built-in page — "This page could not be
 * found", no header, no footer, no branding, no dark mode. Measured on the live sites: that stock
 * page is still what a mistyped URL reaches today, on both hosts, which is why this file exists.
 *
 * ── AND WHY IT LOOKS NOTHING LIKE THE OTHER TWO ─────────────────────────────────────────────────
 *
 * It renders ABOVE the locale layout, so it has no next-intl provider, no theme script and no
 * `globals.css` tokens. The first attempt reused the shared `NotFoundBody`, and the build caught it:
 * `useTranslations` threw while prerendering `/_not-found`, because there is no request locale to
 * resolve. That failure is the whole reason this page is hand-inlined.
 *
 * `global-error.tsx` sits at the same level and made the same trade for the same reason; this
 * deliberately matches its approach — inline styles and English only — with the current tokens and
 * the OS dark mode.
 */
export default function NotFound() {
  return (
    <>
      {/* This page had NO title at all — the tab showed the bare URL. It renders above the locale
          layout, so there is no metadata to inherit and no next-intl to translate with; the rest of
          the file is hand-inlined English for the same reason. A <title> in the tree is hoisted into
          <head>, which is the only mechanism available here: metadata exports are ignored in
          not-found.tsx (probed) and a page reached this way never had a generateMetadata to run. */}
      <title>Page not found</title>
      {/* Dec 2026 review: this page still had the retired violet "404" and violet→green gradient
          button, and stayed white in dark mode. Same hand-inlined approach (no globals.css here),
          with the current tokens: aluminium #f3f4f1 and ink, and the OS dark mode via a media query
          (there is no theme script above the locale layout). Figma 85:662. Since the [...rest]
          catch-all, only URLs no locale can claim reach this page. */}
      <style>{`
        .nf{--bg:#f3f4f1;--fg:#16171a;--muted:#393b40;--subtle:#53565c;--line:#d9dad4;--on:#f7f7f4;
          min-height:100vh;margin:0;background:var(--bg);color:var(--fg);font-family:system-ui,sans-serif}
        @media (prefers-color-scheme:dark){.nf{--bg:#24231f;--fg:#eeece6;--muted:#d2cec5;--subtle:#b3afa5;--line:#45433c;--on:#1d1b17}}
        .nf main{max-width:520px;margin:0 auto;padding:96px 24px;text-align:center}
        .nf .rule{display:block;width:128px;height:4px;border-radius:2px;margin:12px auto 0;
          background:linear-gradient(90deg,#00a3d9 0 25%,#e6007e 25% 50%,#ffd200 50% 75%,var(--fg) 75%)}
        .nf a{font-weight:600;padding:10px 20px;border-radius:8px;text-decoration:none}
        .nf .primary{background:var(--fg);color:var(--on)}
        .nf .secondary{border:1px solid var(--line);color:var(--fg)}
      `}</style>
      <div className="nf">
        <main>
          <p style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>BedReady</p>
          <p style={{ fontSize: 52, fontWeight: 800, margin: "28px 0 0", letterSpacing: "-0.02em", lineHeight: 1 }}>404</p>
          <span className="rule" aria-hidden />
          <h1 style={{ fontSize: 22, fontWeight: 700, margin: "20px 0 0" }}>Page not found</h1>
          <p style={{ color: "var(--muted)", margin: "8px 0 0", lineHeight: 1.6 }}>
            That file or page doesn’t exist — it may have been moved or removed.
          </p>
          <div style={{ marginTop: 28, display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
            <a className="primary" href={`${CONVERTER_ORIGIN}/convert`}>Convert a file</a>
            <a className="secondary" href={`${LIBRARY_ORIGIN}/verified`}>Visit MakerRun ↗</a>
          </div>
          <p style={{ marginTop: 40, fontSize: 13, color: "var(--subtle)", lineHeight: 1.6 }}>
            BedReady converts the file. MakerRun is its sister site, where the verified files live.
          </p>
        </main>
      </div>
    </>
  );
}
