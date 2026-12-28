import type { Metadata } from "next";
import { use } from "react";
import { useTranslations } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "@/components/SiteLink";
import { alternates } from "@/lib/seo";
import { safariArg } from "@/lib/extension-stores";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "features" });
  return {
    title: t("metaTitle"),
    description: t("metaDescription"),
    alternates: alternates("/features", locale),
  };
}

/**
 * The feature list's structure, in code — the messages carry only the words.
 *
 * ── WHY THIS IS NOT AN ARRAY IN THE MESSAGE FILES ANY MORE ──────────────────────────────────────
 *
 * It was `groups: [{ title, items: string[] }]`, and the items were addressed by position. On
 * 2026-08-22 the new i18n parity guard reported eighteen keys missing from `features.groups` in the
 * six non-English locales. The count was right; the conclusion drawn from it was not. The locales
 * carried the SAME bullets in a DIFFERENT ORDER, each missing a different one — so translating
 * English's last three and appending them made every count match, satisfied the guard, and shipped
 * six languages a page that stated three claims twice while still omitting the three it never had.
 *
 * Positional keys are why that was possible: `groups.1.items.3` is a *slot*, and nothing can check
 * that the slot holds the same claim in German as in English. `groups.colors.items.prusaPaint` is a
 * *name*, and parity over names is the semantic check the guard could not previously make.
 *
 * Order lives here rather than in seven JSON files, so a translator cannot reorder one locale's page
 * by accident, and adding a bullet is one edit here plus seven translations that the guard then
 * demands.
 */
const GROUPS = [
  { key: "slicers", items: ["sources", "creality", "retag", "colormix"] },
  { key: "colors", items: ["slots", "preserved", "match", "prusaPaint"] },
  { key: "beyond4", items: ["fullSpectrum", "ownFilaments", "heightBands", "mixLayerHeight", "swapPauses"] },
  { key: "u1", items: ["profileMode", "primeTower", "limits", "report"] },
  { key: "control", items: ["preview", "reorder", "physical"] },
  { key: "exports", items: ["split", "stl", "strip"] },
  { key: "free", items: ["inBrowser", "freeLangs", "extension", "library"] },
] as const;

export default function FeaturesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = use(params);
  setRequestLocale(locale);
  const t = useTranslations("features");
  const f = useTranslations("footer"); // the link's name, as in the footer

  // The /extension grammar (Figma: Extension page — Desktop · Light): a hero, the four-filament rule,
  // then ruled rows with the subject on the start edge. The seven groups were a two-column card-less
  // grid whose last group had to span to avoid an orphan; as rows, seven is just seven. The comparison
  // table stands on the plate, the site's stage for the thing that does the work — here, the argument.
  return (
    <main className="page-read py-12">
      <div className="measure-full">
        <h1 className="max-w-[40rem] text-3xl font-semibold tracking-tight text-fg sm:text-5xl">{t("title")}</h1>
        <p className="mt-5 max-w-[40rem] text-lg text-fg-muted">{t("intro")}</p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/convert" className="btn-primary btn-lg">
            {t("ctaConvert")}
          </Link>
          <Link href="/verified" className="btn-secondary btn-lg">
            {t("ctaBrowse")}
            <span aria-hidden className="text-[0.85em] text-fg-subtle">↗</span>
          </Link>
        </div>
      </div>

      <div className="measure-full mt-16">
        <div className="brand-rule" aria-hidden="true" />
        {GROUPS.map((g) => (
          <section key={g.key} className="grid gap-x-12 gap-y-3 border-b border-line py-7 sm:grid-cols-[13rem_minmax(0,1fr)]">
            <h2 className="text-lg font-semibold text-fg" style={{ fontStretch: "112%" }}>{t(`groups.${g.key}.title`)}</h2>
            <ul className="space-y-2 text-base leading-relaxed text-fg-muted lg:columns-2 lg:gap-x-10 [&>li]:break-inside-avoid">
              {g.items.map((k) => (
                <li key={k}>{t(`groups.${g.key}.items.${k}`)}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      {/* It was a table of BedReady against a "typical converter". For five of its thirteen rows nobody could say what
          the others do, and on a phone only the first column showed. The comparison page names each tool (Dec 2026). */}
      <section className="mt-16">
        <h2 className="text-2xl font-semibold tracking-tight text-fg" style={{ fontStretch: "112%" }}>{t("compare.title")}</h2>
        <p className="mt-2 max-w-2xl text-base text-fg-muted">{t("compare.intro")}</p>
        <Link href="/compare-u1-converters" className="btn-secondary btn-md mt-5">
          {f("compareConverters")}
          {locale !== "en" && <span className="text-xs text-fg-subtle">({f("inEnglish")})</span>}
        </Link>
      </section>
      <p className="mt-10 text-sm text-fg-muted">{t("note", safariArg)}</p>
    </main>
  );
}
