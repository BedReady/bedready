/**
 * The message namespaces the browser needs, and nothing else.
 *
 * `NextIntlClientProvider` with no `messages` prop hands the client the ENTIRE catalogue: about
 * 105 KB of JSON serialized into the payload of every page, in every locale, most of it library and
 * account copy this site never renders, plus the server-rendered pages' own text a second time.
 * Server components read their messages on the server and need none of it shipped.
 *
 * A namespace belongs here when a client component (a "use client" file, or anything it imports)
 * calls `useTranslations("<namespace>")`. client-messages.test.mts walks that import graph and fails
 * on a namespace missing from this list, so a new client component cannot render raw keys in
 * production because its messages were never sent, and on a listed one nothing uses any more.
 */
export const CLIENT_NAMESPACES = [
  "calibrate",
  "convert",
  "egress",
  "error",
  "image",
  "lang",
  "lithophane",
  "mixer",
  "nav",
  "notFound",
  "numberField",
  "orca",
  "shareMakerRun",
  "sponsor",
] as const;

export type ClientNamespace = (typeof CLIENT_NAMESPACES)[number];

/**
 * ── PER ROUTE, NOT PER SITE ──────────────────────────────────────────────────────────────────────
 *
 * Every page used to carry all of CLIENT_NAMESPACES: 47 KB of strings in each page's payload, 29 KB
 * of it the converter's, on guides and landing pages that render none of it (Dec 2026 audit). Now the
 * site layout sends only what its own client chrome reads (SHARED_NAMESPACES: the header, the
 * language switch, the sponsor slot, the error and not-found boundaries), and a route that has client
 * components of its own adds their namespaces with <RouteMessages> in its layout. client-messages.
 * test.mts walks each page's client import graph and fails on a namespace its layouts do not send.
 */
export const SHARED_NAMESPACES = ["error", "lang", "nav", "notFound", "sponsor"] as const satisfies readonly ClientNamespace[];

/** The shared namespaces plus a route's own. */
export function pickClientMessages<T extends Record<string, unknown>>(all: T, route: readonly ClientNamespace[] = []): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const ns of [...SHARED_NAMESPACES, ...route]) if (ns in all) out[ns] = all[ns];
  return out as Partial<T>;
}
