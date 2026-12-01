import type { Metadata } from "next";
import fs from "fs";
import path from "path";
import { notFound, permanentRedirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import Link from "@/components/SiteLink";
import { canonicalOnly } from "@/lib/seo";
import OrcaFilaments from "@/components/OrcaFilaments";
import {
  orcaBrands,
  orcaMaterials,
  orcaCombos,
  resolveOrcaSlug,
  materialsForBrand,
  brandsForMaterial,
  readOrcaManifest,
  facetProfiles,
  facetSummary,
  isThinCombo,
} from "@/lib/orca-filaments";
import { SPONSORSHIP_NOTE } from "@/lib/sponsor";

// One SEO page per brand, per material, AND per brand×material combo (e.g. "sunlu-petg"), each pre-filtered.
// ALL of them are prebuilt — see generateStaticParams for why on-demand was the expensive option.
// All disambiguated by resolveOrcaSlug and driven by the pre-baked manifest.
export const revalidate = 3600; // an hour: the catalog changes only on regeneration, but the layout's sponsor read refreshes hourly (sponsor-feed.ts)

export function generateStaticParams() {
  // Prebuild EVERY slug, combos included. On-demand generation looks like the cheaper option and is the
  // opposite: a path that wasn't prerendered is served through next-intl's default-locale rewrite, and a
  // fallback render behind that rewrite is never cached — so every request for an unprefixed combo URL
  // rendered from scratch, forever. Combos were 656 of 832 function invocations in a 12-hour sample.
  const slugs = new Set<string>();
  for (const b of orcaBrands()) slugs.add(b.slug);
  for (const t of orcaMaterials()) slugs.add(t.slug);
  for (const c of orcaCombos()) slugs.add(c.slug);
  for (const old of Object.keys(facetAliases())) slugs.add(old); // prebuilt redirects, for the same reason
  return [...slugs].map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const r = resolveOrcaSlug(slug);
  // Inert on the notFound() path — Next discards generateMetadata there, which is why the tab
  // title is set in NotFoundBody instead. Kept for the case Next ever honours it, and because
  // returning `{}` here said nothing at all about a miss.
  if (!r) return { title: "Filament brand not found — BedReady" };
  return {
    title: `Add ${r.name} Filament Profiles to Snapmaker Orca (Snapmaker U1) — BedReady`,
    // The page's own summary first (its profiles, mix and temperatures), so no two filament pages
    // share a description (Dec 2026 audit: 248 near-identical pages).
    description: `${facetSummary(r)?.text ?? ""} Install into Snapmaker Orca for the Snapmaker U1 in one click, or download and import.`.trim(),
    // Canonical only — no hreflang. Everything above this line is hardcoded English, so the seven
    // locale-prefixed variants of this page are the same page, not translations of it. Advertising
    // them multiplied a 451-page catalog into 3,157 crawlable URLs, every one of which a crawler walks.
    alternates: canonicalOnly(`/orca-filaments/${r.slug}`),
    // A combo with one or two profiles stays reachable and keeps passing its links on, but is not
    // offered for indexing, and the sitemap leaves it out. See isThinCombo().
    ...(r.kind === "combo" && isThinCombo({ count: facetProfiles(r).length })
      ? { robots: { index: false, follow: true } }
      : {}),
  };
}

export default async function OrcaFacetPage({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const r = resolveOrcaSlug(slug);
  if (!r) {
    const moved = facetAliases()[slug];
    if (moved) permanentRedirect(`/orca-filaments/${moved}`);
    notFound();
  }

  const summary = facetSummary(r);
  const initialVendor = r.kind === "brand" ? r.name : r.kind === "combo" ? r.brand : "";
  const initialType = r.kind === "material" ? r.name : r.kind === "combo" ? r.material : "";

  // The facet's own profiles, rendered into the HTML. Without this the server sent "Loading filament
  // catalog…" and nothing else; see OrcaInitialCatalog in the component.
  const manifest = readOrcaManifest();
  const initialCatalog = manifest
    ? { machine: manifest.machine, vendors: manifest.vendors, types: manifest.types, profiles: facetProfiles(r, manifest) }
    : undefined;

  // Internal links to the long tail: from a brand → its materials, from a material → its brands.
  const crossLinks =
    r.kind === "brand" ? materialsForBrand(r.name).map((c) => ({ slug: c.slug, label: `${r.name} ${c.material}` }))
    : r.kind === "material" ? brandsForMaterial(r.name).map((c) => ({ slug: c.slug, label: `${c.brand} ${r.name}` }))
    : [];

  return (
    <main className="page-read py-12">
      <p className="text-sm">
        <Link href="/orca-filaments" className="text-violet-300 hover:underline">← All filament profiles</Link>
        {r.kind === "combo" && (
          <>
            {" · "}
            <Link href={`/orca-filaments/${vendorSlugOf(r.brand)}`} className="text-violet-300 hover:underline">{r.brand}</Link>
            {" · "}
            <Link href={`/orca-filaments/${vendorSlugOf(r.material)}`} className="text-violet-300 hover:underline">{r.material}</Link>
          </>
        )}
      </p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
        Add {r.name} filament profiles to Snapmaker Orca
      </h1>
      <p className="mt-4 max-w-2xl text-lg text-fg-muted">
        {r.kind === "combo" ? (
          <>Every {r.name} filament profile from OrcaSlicer, ready for Snapmaker Orca on the Snapmaker U1 — set to
          the right temperatures and compatible out of the box.</>
        ) : r.kind === "material" ? (
          <>Every {r.name} filament profile from OrcaSlicer, ready to drop into Snapmaker Orca — Snapmaker&apos;s
          fork of OrcaSlicer — for the Snapmaker U1.</>
        ) : (
          <>Snapmaker Orca is Snapmaker&apos;s fork of OrcaSlicer, so it runs {r.name} filament profiles — they
          just need to land in the right folder, set up for the Snapmaker U1.</>
        )}{" "}
        Pick one below and install it in one click, or download and import. Free, in your browser, nothing uploaded.
      </p>

      {summary && <p className="mt-3 max-w-2xl text-sm text-fg-muted" data-testid="facet-summary">{summary.text}</p>}

      <OrcaFilaments initialVendor={initialVendor} initialType={initialType} initialCatalog={initialCatalog} />

      {crossLinks.length > 0 && (
        <div className="mt-8">
          <p className="eyebrow">
            {r.kind === "brand" ? `${r.name} by material` : `${r.name} by brand`}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {crossLinks.map((c) => (
              <Link key={c.slug} href={`/orca-filaments/${c.slug}`} className="rounded-full border border-line bg-surface-2 px-3 py-1 text-xs font-medium text-fg-muted transition hover:border-violet-400/40 hover:text-fg">
                {c.label}
              </Link>
            ))}
          </div>
        </div>
      )}

      <p className="mt-10 text-sm text-fg-muted">
        <Link href="/orca-filaments" className="text-violet-300 hover:underline">Browse all filament profiles →</Link>
      </p>
      <p className="mt-8 text-xs text-fg-subtle">
        Independent project — not affiliated with or endorsed by Snapmaker, the OrcaSlicer
        project{r.kind !== "material" ? ` or ${r.kind === "combo" ? r.brand : r.name}` : ""}. All brand and
        product names are trademarks of their respective owners. Filament profiles are provided as a starting
        point; verify settings for your printer. {SPONSORSHIP_NOTE}
      </p>
    </main>
  );
}

// Local helper: the brand/material name → its own facet slug (for the combo breadcrumb links).
function vendorSlugOf(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// Landing pages a catalogue refresh removed → the page their profiles moved to (OrcaSlicer 2.5.1 folded
// type SILK into PLA, so /orca-filaments/silk → /orca-filaments/pla). Written by
// scripts/build-orca-filaments.mjs, which refuses to bake a refresh that would leave an old page with
// nowhere to go. Read here rather than in lib/orca-filaments.ts, which makerrun keeps byte-identical.
let _facetAliases: Record<string, string> | undefined;
function facetAliases(): Record<string, string> {
  if (_facetAliases) return _facetAliases;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(process.cwd(), "public/orca-filaments/aliases.json"), "utf8"));
    _facetAliases = (raw?.facets ?? {}) as Record<string, string>;
  } catch {
    _facetAliases = {};
  }
  return _facetAliases;
}
