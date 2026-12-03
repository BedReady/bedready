import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { pickClientMessages, type ClientNamespace } from "@/lib/client-messages";

/**
 * The client messages one route needs, on top of the site's shared ones (see client-messages.ts).
 * A server component: the strings are picked on the server and only those reach the page. next-intl
 * does not merge a nested provider's messages with its parent's, so this one carries both.
 */
export default async function RouteMessages({ namespaces, locale, children }: { namespaces: readonly ClientNamespace[]; locale: string; children: React.ReactNode }) {
  // The locale from the route, set before reading messages. Without it next-intl reads the locale from
  // the request headers, and reading headers makes the whole route dynamic: /convert and
  // /orca-filaments were rendered on every request (~430 ms, `cache-control: private, no-store`) while
  // their siblings were prerendered (bedready review, 2026-12-03; introduced with this component, #169).
  setRequestLocale(locale);
  const messages = pickClientMessages(await getMessages({ locale }), namespaces);
  return <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>;
}
