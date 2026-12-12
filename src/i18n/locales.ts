// The one list of the site's languages. Everything else imports it: routing, hreflang, the sitemap,
// the middleware's locale-segment checks and the tests. They were seven separate copies, so adding a
// language meant finding all seven, and a missed one fails quietly (a locale with no hreflang, or a
// /pt-BR URL attributed to the wrong origin).
//
// Turki, Dec 11 2026: bedready.io speaks every language the Khayt app does: en ar de es fr ja pt-BR
// tr zh. i18n-parity.test.mts fails if this list, that set and messages/*.json ever disagree.
//
// No next-intl import here, so plain modules and node tests can use it.
export const LOCALES = ["en", "de", "es", "fr", "zh", "ja", "ar", "pt-BR", "tr"] as const;
export type SiteLocale = (typeof LOCALES)[number];

/** Every locale except the unprefixed default (`en`). */
export const PREFIXED_LOCALES: readonly string[] = LOCALES.filter((l) => l !== "en");

/** A leading locale segment: `/de/…`, `/pt-BR/…`. Matched exactly against LOCALES by the caller. */
export const LOCALE_SEGMENT = /^\/([a-z]{2}(?:-[A-Z]{2})?)(?=\/|$)/;

export const isLocale = (s: string | undefined): s is SiteLocale => !!s && (LOCALES as readonly string[]).includes(s);
