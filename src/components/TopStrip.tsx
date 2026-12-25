"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { SPONSOR_LINK_REL, sponsorLine, sponsorName, type Sponsor } from "@/lib/sponsor";
import { REFERRAL_REL, REFERRAL_STRIP_ON, REFERRALS, type ReferralId } from "@/lib/referrals";
import { useCurrentSponsor } from "@/components/ConverterSponsorSlots";

const NAMES = { snowpod: "Snowpod", revopoint: "Revopoint MIRACO 2" } as const;

/**
 * The referral copy, read by the layout on the server and handed in, so the `referral` namespace is
 * not shipped to every page's client bundle for four short strings.
 */
export type ReferralStripCopy = { label: string; kickstarterTag: string; desc: Record<ReferralId, string> };

function Tag({ children }: { children: React.ReactNode }) {
  return (
    <span className="shrink-0 rounded-full bg-surface-3 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wider text-fg-muted">
      {children}
    </span>
  );
}

/**
 * The one thin strip under the header (Turki, Dec 16; Figma 97:727): the sponsor and ONE referral,
 * each with its label. It replaced the top sponsor bar and the rotating referral carousel, which
 * together took ~370 px of a phone's first screen and 8 tab stops before the dropzone.
 *
 * On a phone it is two lines of 24px, always: one line cut both names off at 320px, and a line that is
 * there only for a long name would move the page (Dec 24; Figma 117:193).
 *
 * No images, no rotation: a different referral per page load instead. It is picked after mount, so
 * the server HTML and the first client render agree (the first referral), and the swap changes one
 * name on a fixed-height line, so nothing moves.
 */
export default function TopStrip({ sponsor: initial, copy }: { sponsor: Sponsor | null; copy: ReferralStripCopy }) {
  const sponsor = useCurrentSponsor(initial);
  const s = useTranslations("sponsor");
  const locale = useLocale();
  const arrow = locale === "ar" ? "←" : "→";
  const line = sponsor && sponsorLine(sponsor, locale);
  const [pick, setPick] = useState(0);
  useEffect(() => { setPick(Math.floor(Math.random() * REFERRALS.length)); }, []);
  const r = REFERRALS[pick]!;
  if (!sponsor && !REFERRAL_STRIP_ON) return null;
  return (
    <aside aria-label={`${s("label")} · ${copy.label}`} className="border-b border-line bg-surface-2">
      <div className="page-read flex h-9 items-center gap-x-3 overflow-hidden whitespace-nowrap text-xs max-sm:h-auto max-sm:flex-col max-sm:items-stretch sm:gap-x-4">
        {sponsor && (
          <a href={sponsor.url} target="_blank" rel={SPONSOR_LINK_REL} className="flex min-w-0 max-sm:h-6 items-center gap-2 text-fg-muted hover:text-fg">
            <Tag>{s("label")}</Tag>
            <span className="font-medium text-fg max-sm:truncate">{sponsorName(sponsor, locale)}</span>
            {line ? <span className="hidden truncate lg:inline">— {line}</span> : null}
          </a>
        )}
        {sponsor && REFERRAL_STRIP_ON && <span aria-hidden className="text-fg-subtle max-sm:hidden">·</span>}
        {REFERRAL_STRIP_ON && (
          <a href={r.url} target="_blank" rel={REFERRAL_REL} className="flex min-w-0 max-sm:h-6 items-center gap-2 text-fg-muted hover:text-fg">
            <span className="hidden sm:inline"><Tag>{copy.kickstarterTag}</Tag></span>
            <Tag>{copy.label}</Tag>
            <span className="font-medium text-fg max-sm:truncate" dir="ltr">{NAMES[r.id]}</span>
            <span className="hidden truncate md:inline">— {copy.desc[r.id]}</span>
            <span aria-hidden>{arrow}</span>
          </a>
        )}
      </div>
    </aside>
  );
}
