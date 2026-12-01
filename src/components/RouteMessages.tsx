import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { pickClientMessages, type ClientNamespace } from "@/lib/client-messages";

/**
 * The client messages one route needs, on top of the site's shared ones (see client-messages.ts).
 * A server component: the strings are picked on the server and only those reach the page. next-intl
 * does not merge a nested provider's messages with its parent's, so this one carries both.
 */
export default async function RouteMessages({ namespaces, children }: { namespaces: readonly ClientNamespace[]; children: React.ReactNode }) {
  const messages = pickClientMessages(await getMessages(), namespaces);
  return <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>;
}
