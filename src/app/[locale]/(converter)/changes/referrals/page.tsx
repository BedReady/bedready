import type { Metadata } from "next";
import { use } from "react";
import { useTranslations } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { alternates } from "@/lib/seo";
import { REFERRAL_REL, REFERRALS_POST_PATH, referralUrl } from "@/lib/referrals";

// The referral-links post (Turki, Dec 10 2026): Snowpod, Revopoint and Axiloop (Dec 11), each with the disclosure under
// it. Nothing is claimed beyond the names: the campaign pages block automated fetches, so no spec,
// price or date was verified (lib/referrals.ts).
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "referral" });
  return { title: t("postTitle"), description: t("metaDescription"), alternates: alternates(REFERRALS_POST_PATH, locale) };
}

export default function ReferralsPost({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = use(params);
  setRequestLocale(locale);
  const t = useTranslations("referral");
  const items = [
    { id: "snowpod", name: "Snowpod", body: t("snowpodBody"), cta: t("cta"), disclosure: t("disclosure") },
    { id: "revopoint", name: "Revopoint", body: t("revopointBody"), cta: t("ctaRevopoint"), disclosure: t("disclosureBuy") },
    { id: "axiloop", name: "Axiloop", body: t("axiloopBody"), cta: t("ctaAxiloop"), disclosure: t("disclosureAny") },
  ] as const;
  return (
    <main className="page-read py-12">
      <article className="measure-full">
        <p className="eyebrow">{t("labelPlural")}</p>
        <h1 className="mt-2 max-w-[40rem] text-3xl font-semibold tracking-tight text-fg sm:text-5xl">{t("postTitle")}</h1>
        <p className="mt-5 max-w-[40rem] text-lg text-fg-muted">{t("postIntro")}</p>
        <div className="brand-rule mt-10" aria-hidden="true" />
        {items.map((it) => (
          <section key={it.id} aria-labelledby={`ref-${it.id}`} className="border-b border-line py-7">
            <h2 id={`ref-${it.id}`} className="text-xl font-semibold text-fg" dir="ltr">{it.name}</h2>
            <p className="mt-2 max-w-[40rem] text-fg-muted">{it.body}</p>
            <p className="mt-3">
              <a href={referralUrl(it.id)} target="_blank" rel={REFERRAL_REL} className="btn-secondary btn-sm">
                {it.cta}<span aria-hidden="true"> ↗</span>
              </a>
            </p>
            <p className="mt-3 text-sm text-fg-subtle">{it.disclosure}</p>
          </section>
        ))}
      </article>
    </main>
  );
}
