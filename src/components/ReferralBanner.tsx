"use client";
// TEMPORARY referral banner (Turki, Dec 11 2026; Figma 66:18). One slide per referral link, rotating
// about every 6 s, directly under the site header on /convert. Removed by flipping REFERRAL_BANNER_ON
// in lib/referrals.ts.
//
// The brief's rules:
// - The makers' own product images (Turki, Dec 11), self-hosted in public/referrals/ as webp, cropped only
//   (no retouching; no prices, badges or Kickstarter text in the crop), with width and height set. Never
//   hot-linked, no third-party scripts. The product name only, with "Referral link" visible on every slide;
//   rel="sponsored noopener".
// - WCAG 2.2.2: a pause/play button and one dot per slide. Rotation also stops on hover, on focus
//   anywhere in the banner, while the tab is hidden, and never starts under prefers-reduced-motion
//   (the first slide plus the controls, and play if the visitor asks for it).
// - CSS first: a native scroll-snap track (swipe and keyboard scrolling work without script). The script
//   only drives the dots, the timer and the "Slide n of 3" status.
// - Fixed heights (.ref-banner in globals.css), so the hero below never moves.
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { REFERRAL_REL, REFERRALS, type ReferralId } from "@/lib/referrals";

const ROTATE_MS = 6000;
// The product names, as the makers' own sites give them (Dev Hub's manifest, Dec 11).
const NAMES: Record<ReferralId, string> = { snowpod: "Snowpod", revopoint: "Revopoint MIRACO 2", axiloop: "Axiloop MC8" };
// Sources: ~/Khayt-referral-assets/MANIFEST.md, "Dev Hub picks". Sizes are the files' own.
const IMAGES: Record<ReferralId, { src: string; width: number; height: number }> = {
  snowpod: { src: "/referrals/snowpod.webp", width: 234, height: 320 },
  revopoint: { src: "/referrals/revopoint.webp", width: 448, height: 384 },
  axiloop: { src: "/referrals/axiloop.webp", width: 448, height: 373 },
};
// One line per product from the maker's own page (Turki, Dec 11: "no one will click just for the name").
const DESC_KEY = { snowpod: "descSnowpod", revopoint: "descRevopoint", axiloop: "descAxiloop" } as const;

export default function ReferralBanner() {
  const t = useTranslations("referral");
  const arrow = useLocale() === "ar" ? "←" : "→";
  const track = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  // null until mounted: the server can't know the motion preference, so nothing rotates before then.
  const [paused, setPaused] = useState<boolean | null>(null);
  const [held, setHeld] = useState(false); // hover or focus inside
  const [announce, setAnnounce] = useState("");
  const total = REFERRALS.length;

  useEffect(() => {
    setPaused(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }, []);

  // The slide nearest the track's centre, measured on its inline axis (works in RTL too).
  const nearest = useCallback(() => {
    const el = track.current;
    if (!el) return 0;
    const mid = el.getBoundingClientRect().left + el.clientWidth / 2;
    let best = 0, dist = Infinity;
    Array.from(el.children).forEach((c, i) => {
      const r = c.getBoundingClientRect();
      const d = Math.abs(r.left + r.width / 2 - mid);
      if (d < dist) { dist = d; best = i; }
    });
    return best;
  }, []);

  const goTo = useCallback((i: number) => {
    const el = track.current;
    const slide = el?.children[i] as HTMLElement | undefined;
    if (!el || !slide) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Scroll the track only (never the page) by the slide's offset from the track.
    el.scrollBy({ left: slide.getBoundingClientRect().left - el.getBoundingClientRect().left, behavior: smooth ? "smooth" : "auto" });
    setCurrent(i);
  }, []);

  // Dots follow the visible slide; the status announces once scrolling settles.
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    let frame = 0, timer = 0, last = 0;
    const hasScrollEnd = "onscrollend" in el;
    const settle = () => {
      const i = nearest();
      setCurrent(i);
      if (i !== last) { last = i; setAnnounce(t("slideOf", { n: i + 1, total })); }
    };
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setCurrent(nearest()));
      if (!hasScrollEnd) { clearTimeout(timer); timer = window.setTimeout(settle, 150); }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("scrollend", settle);
    return () => {
      cancelAnimationFrame(frame); clearTimeout(timer);
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("scrollend", settle);
    };
  }, [nearest, t, total]);

  const rotating = paused === false && !held;
  useEffect(() => {
    if (!rotating) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") goTo((nearest() + 1) % total);
    }, ROTATE_MS);
    return () => window.clearInterval(id);
  }, [rotating, goTo, nearest, total]);

  return (
    <section
      className="ref-banner"
      aria-roledescription={t("carousel")}
      aria-label={t("labelPlural")}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHeld(false); }}
    >
      <div ref={track} className="ref-banner-track">
        {REFERRALS.map((r, i) => (
          <div key={r.id} role="group" aria-roledescription={t("slide")} aria-label={t("slideOf", { n: i + 1, total })} className="ref-banner-slide">
            <a
              href={r.url} target="_blank" rel={REFERRAL_REL} className="ref-banner-link"
              // Tabbing onto an off-screen slide's link brings that slide into view (focus never hides).
              onFocus={() => { if (nearest() !== i) goTo(i); }}
            >
              <span className={`ref-banner-img ref-banner-img-${r.id}`}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a fixed-size slot; no optimizer round trip */}
                <img src={IMAGES[r.id].src} width={IMAGES[r.id].width} height={IMAGES[r.id].height} alt={NAMES[r.id]} decoding="async" />
              </span>
              <span className="ref-banner-text">
                {/* Turki, Dec 11: a text tag, not Kickstarter's logo (its brand terms need written permission for
                    third-party use), in the site's own colours and font, never Kickstarter green. */}
                <span className="ref-banner-tags">
                  <span className="ref-banner-tag">{t("kickstarterTag")}</span>
                  <span className="ref-banner-label">{t("label")}</span>
                </span>
                <span className="ref-banner-name" dir="ltr">{NAMES[r.id]}</span>
                <span className="ref-banner-desc">{t(DESC_KEY[r.id])}</span>
                <span className="ref-banner-cta ref-banner-cta-inline">{t("bannerCta")}<span aria-hidden="true"> {arrow}</span></span>
              </span>
              <span className="ref-banner-cta ref-banner-cta-btn btn-secondary btn-sm">{t("bannerCta")}<span aria-hidden="true"> {arrow}</span></span>
            </a>
          </div>
        ))}
      </div>
      <div className="ref-banner-controls">
        <button
          type="button"
          className="ref-banner-pause"
          aria-label={paused === false ? t("pause") : t("play")}
          onClick={() => setPaused((p) => p === false)}
        >
          <span aria-hidden="true" className={paused === false ? "ref-icon-pause" : "ref-icon-play"} />
        </button>
        {REFERRALS.map((r, i) => (
          <button
            key={r.id}
            type="button"
            className="ref-banner-dot"
            aria-label={t("goTo", { n: i + 1, name: NAMES[r.id] })}
            aria-current={current === i ? "true" : undefined}
            onClick={() => goTo(i)}
          />
        ))}
      </div>
      {/* Quiet while rotating (a status every 6 s would talk over the page), polite once paused. */}
      <p className="sr-only" role="status" aria-live={rotating ? "off" : "polite"}>{announce}</p>
    </section>
  );
}
