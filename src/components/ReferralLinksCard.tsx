"use client";
// The /convert card listing the referral links (Figma 58:321). Labelled "Referral links", with the
// disclosure on the card itself. Links: rel="sponsored noopener", new tab (lib/referrals.ts).
import { useTranslations } from "next-intl";
import { REFERRAL_REL, referralUrl } from "@/lib/referrals";

export default function ReferralLinksCard({ className = "" }: { className?: string }) {
  const t = useTranslations("referral");
  const rows = [
    { id: "snowpod", title: t("snowpodTitle"), cta: t("cta") },
    { id: "revopoint", title: t("revopointTitle"), cta: t("ctaRevopoint") },
  ] as const;
  return (
    <section aria-labelledby="referral-links" className={`rounded-lg border border-line bg-surface-2 px-5 py-4 ${className}`}>
      <h2 id="referral-links" className="eyebrow">{t("labelPlural")}</h2>
      <ul className="mt-3 space-y-3">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3">
            <span className="font-medium text-fg">{r.title}</span>
            <a href={referralUrl(r.id)} target="_blank" rel={REFERRAL_REL} className="btn-secondary btn-sm shrink-0">
              {r.cta}
              <span aria-hidden="true"> ↗</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-fg-subtle">{t("disclosureBoth")}</p>
    </section>
  );
}
