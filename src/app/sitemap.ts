import type { MetadataRoute } from "next";
import { orcaBrands, orcaMaterials, indexedOrcaCombos } from "@/lib/orca-filaments";
import { CONVERTER_ORIGIN, CONVERTER_ROUTES } from "@/lib/origin";
import { GUIDES } from "@/lib/guides";
import { ENGLISH_ONLY_ROUTES } from "@/lib/english-only";
import { WHATS_NEW, type WhatsNewArea } from "@/lib/whats-new";
import { PREFIXED_LOCALES } from "@/i18n/locales";

/**
 * The converter's sitemap.
 *
 * ── HOW THIS DIFFERS FROM THE ONE IT WAS CARVED FROM ────────────────────────────────────────────
 *
 * The combined site's sitemap queried Supabase for every published design, so it was `async` and
 * revalidated hourly. This one lists a fixed set of routes and needs no database at all — which is
 * the same reason this repository can be public. The library's designs are MakerRun's to publish.
 *
 * ── THE ROUTE LIST IS DERIVED, NOT RESTATED ─────────────────────────────────────────────────────
 *
 * The original enumerated seventeen URLs by hand, and a route added without a matching line here is
 * simply absent from the sitemap — silently, and forever. `CONVERTER_ROUTES` is the same list the
 * `(converter)` directory is pinned to by `origin-allocation.test.mts`, so adding a route adds it
 * here too.
 *
 * Priorities are the exception and stay explicit: they encode which pages matter, which is a
 * judgement no directory listing contains.
 */
const BASE = CONVERTER_ORIGIN;
const LOCALES = PREFIXED_LOCALES; // en is the default (unprefixed)

/** Pages worth ranking above the rest. Anything unlisted gets the default. */
const PRIORITY: Record<string, number> = {
  convert: 1,
  image: 0.8,
  guides: 0.8,
  "orca-filaments": 0.8,
  features: 0.7,
  "compare-multicolor-printers": 0.7,
  stickers: 0.6,
  extension: 0.6,
  changes: 0.5,
};

// hreflang alternates: en at the bare path, each other locale at /<loc><path>.
function alts(path: string): MetadataRoute.Sitemap[number]["alternates"] {
  const languages: Record<string, string> = { en: `${BASE}${path}`, "x-default": `${BASE}${path}` };
  for (const l of LOCALES) languages[l] = `${BASE}/${l}${path}`;
  return { languages };
}

/**
 * When a page last changed, from the What's new log: every user-visible PR must add an entry
 * (scripts/check-whats-new.mjs), so an area's newest entry is when its pages last changed. A route
 * with no area here (the guides, the filament pages) gets no <lastmod> rather than a guessed one:
 * a lastmod that is merely the build time teaches crawlers to ignore it.
 */
const ROUTE_AREA: Record<string, WhatsNewArea | "any"> = {
  convert: "converter", "compare-u1-converters": "converter", "compare-multicolor-printers": "converter",
  "bambu-to-snapmaker-u1": "converter", "creality-to-snapmaker-u1": "converter", "makerworld-to-snapmaker-u1": "converter",
  "printables-to-snapmaker-u1": "converter", "prusaslicer-to-snapmaker-u1": "converter",
  "u1-to-bambu": "converter", "u1-to-creality": "converter", "u1-to-prusa": "converter", stickers: "converter",
  image: "image", "image/lithophane": "image", mixer: "image", calibrate: "image",
  extension: "extension",
  changes: "any", features: "any",
};
function lastChanged(route: string): Date | undefined {
  const area = ROUTE_AREA[route];
  if (!area) return undefined;
  const dates = WHATS_NEW.filter((e) => area === "any" || e.area === area).map((e) => e.date).sort();
  return dates.length ? new Date(`${dates[dates.length - 1]}T00:00:00Z`) : undefined;
}

/**
 * One sitemap entry per URL. A translated page is listed once per language (English at the bare
 * path, every other locale at /<loc>/…), each with the full set of hreflang alternates: listing only
 * the English URL with alternates left the /ar, /de … versions without an entry of their own (Dec
 * 2026 audit). `translated: false` for a page that is English at every prefix: one entry, no
 * alternates, matching its canonicalOnly() metadata (the guides and filament pages were listed with
 * seven alternates while the pages canonicalised to English, Nov 2026 review).
 */
function entries(path: string, priority: number, changeFrequency: "weekly" | "monthly", translated = true, route = path.slice(1)): MetadataRoute.Sitemap {
  const lastModified = lastChanged(route);
  const base = { changeFrequency, priority, ...(lastModified ? { lastModified } : {}) };
  if (!translated) return [{ url: `${BASE}${path}`, ...base }];
  const alternates = alts(path);
  return [`${BASE}${path}`, ...LOCALES.map((l) => `${BASE}/${l}${path}`)].map((url) => ({ url, ...base, alternates }));
}

/** Translated tool pages below a top-level converter route (see `nested` below). */
const NESTED_TOOL_ROUTES = ["image/lithophane", "changes/referrals"] as const;

const englishOnly = new Set<string>(ENGLISH_ONLY_ROUTES);

export default function sitemap(): MetadataRoute.Sitemap {
  const routes = CONVERTER_ROUTES.flatMap((r) =>
    entries(`/${r}`, PRIORITY[r] ?? 0.8, r === "orca-filaments" || r === "guides" ? "weekly" : "monthly", !englishOnly.has(r)),
  );

  // Tools nested under a converter route. CONVERTER_ROUTES lists the route group's top-level
  // directories only, so a page one level down is listed here or not at all.
  const nested = NESTED_TOOL_ROUTES.flatMap((r) => entries(`/${r}`, 0.7, "monthly"));

  const guidePages = GUIDES.flatMap((g) => entries(`/guides/${g.slug}`, 0.7, "monthly", false));

  // The filament pages are the long tail: brand, material, and every brand×material combination
  // with enough profiles to index. Thin combos are noindex and so not listed (isThinCombo()).
  const filaments = [
    ...orcaBrands().flatMap((b) => entries(`/orca-filaments/${b.slug}`, 0.6, "monthly", false)),
    ...orcaMaterials().flatMap((m) => entries(`/orca-filaments/${m.slug}`, 0.6, "monthly", false)),
    ...indexedOrcaCombos().flatMap((c) => entries(`/orca-filaments/${c.slug}`, 0.5, "monthly", false)),
  ];

  return [...routes, ...nested, ...guidePages, ...filaments];
}
