// What Vercel Analytics may see of a page address (privacy review, Dec 2026). Query strings carried a
// visitor's own data: /convert?src=<the model page they downloaded> arrived from the extension, and every
// pageview and custom event sent the full URL. Only the path goes now, plus the five utm_* tags, which
// are the campaign's own words (no visitor data) and what Vercel's UTM report reads. The hash never goes.
const KEEP = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]);

export function analyticsUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return raw.split(/[?#]/)[0];
  }
  const kept = new URLSearchParams();
  for (const [k, v] of u.searchParams) if (KEEP.has(k)) kept.append(k, v);
  const q = kept.toString();
  return `${u.origin}${u.pathname}${q ? `?${q}` : ""}`;
}

/** The page an error report names: the path only, never the query or hash. */
export function errorPagePath(loc: { pathname: string }): string {
  return loc.pathname;
}
