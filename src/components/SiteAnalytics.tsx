"use client";
// Vercel Analytics with every event's URL cut down to its path (+ utm_* tags) before it leaves the
// browser — see lib/analytics-url.ts. A client component because beforeSend is a function, which a
// server layout cannot pass down.
import { Analytics } from "@vercel/analytics/next";
import { analyticsUrl } from "@/lib/analytics-url";

export default function SiteAnalytics() {
  return <Analytics beforeSend={(event) => ({ ...event, url: analyticsUrl(event.url) })} />;
}
