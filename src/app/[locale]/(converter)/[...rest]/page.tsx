import { notFound } from "next/navigation";

/**
 * Every URL under a locale that matches no page lands here, so it gets the localised 404
 * (`(converter)/not-found.tsx`) inside the site's header and footer, in the visitor's language.
 *
 * Without this, `[locale]/not-found.tsx` and the group copy render only when a real page calls
 * `notFound()`. A URL that matches nothing fell through to the root `app/not-found.tsx`, which sits
 * above the locale layout: English only, no header or footer, no dark mode, no `lang` (Dec 2026
 * review: `/ar/anything` showed English, left to right). A catch-all has the lowest priority of any
 * route, so it never shadows a real page.
 */
export default function UnknownPath() {
  notFound();
}
