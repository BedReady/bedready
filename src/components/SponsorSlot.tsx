import { SPONSOR_LABEL, SPONSOR_LINK_REL, sponsorLine, sponsorName, type Sponsor } from "@/lib/sponsor";

/**
 * The sponsorship slots' markup — top and bottom, one company.
 *
 * Presentation only, and deliberately so: this file holds no data access, so nothing about a
 * sponsor can drag a client or a credential into a repository whose whole claim is that it has
 * none. `ConverterSponsorSlots.tsx` fetches the row and hands it here.
 *
 * The chrome follows `SiteFooter`: a full-width bordered element wrapping a `.page-read` container,
 * so the slot lines up with the measure every page is set to rather than inventing a width.
 *
 * NOTHING HERE MAY LOOK LIKE THE VERIFIED BADGE — no ✓, no emerald, no "verified"-adjacent word.
 * These pages compare printers and say they are independent; a paid banner borrowing the vocabulary
 * of MakerRun's evidence would undo both claims at once. `sponsorship-guard.test.mts` asserts it.
 */

/**
 * The words around a sponsor, in the reader's language. The sponsor's own name and tagline are
 * theirs: the tagline is shown as booked, in the languages it was booked in (`sponsorLine`). Defaults to the English constant, so a
 * caller that passes nothing still labels the slot.
 */
export type SponsorCopy = { label: string; visit: string };
const ENGLISH: SponsorCopy = { label: SPONSOR_LABEL, visit: "Visit {name}" };

/** The label. One component, so the two slots cannot end up saying different things. */
function Label({ text }: { text: string }) {
  return (
    <span className="shrink-0 rounded-full bg-surface-3 px-2 py-0.5 text-xs font-medium uppercase tracking-wider text-fg-muted">
      {text}
    </span>
  );
}

/**
 * A plain `<img>`, not `next/image`.
 *
 * This repo configures no `images.remotePatterns` at all — it is backend-free and hosts nothing — so
 * an optimised remote image would throw at render. The CSP already allows `https:` for `img-src`,
 * and the alternative is registering a storage host in the config of a repository that deliberately
 * knows about no storage. It is a 40px logo.
 */
function Logo({ sponsor, size }: { sponsor: Sponsor; size: number }) {
  if (!sponsor.logo_url) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={sponsor.logo_url}
      alt=""
      className="h-auto w-auto shrink-0 rounded"
      style={{ maxHeight: size, maxWidth: size * 3 }}
    />
  );
}

/**
 * BOTTOM — the fuller one, above the footer, where a logo belongs. The top slot is the thin line in
 * TopStrip.tsx (Dec 16 2026), sharing one sponsor read with this one.
 */
export function SponsorStripView({ sponsor, copy = ENGLISH, locale = "en" }: { sponsor: Sponsor | null; copy?: SponsorCopy; locale?: string }) {
  if (!sponsor) return null;
  const line = sponsorLine(sponsor, locale);
  return (
    <aside aria-label={copy.label} className="border-t border-line bg-surface-2">
      <div className="page-read flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
        <Label text={copy.label} />
        <Logo sponsor={sponsor} size={40} />
        <div className="min-w-[min(12rem,100%)] flex-1">
          <p className="text-sm font-medium text-fg">{sponsorName(sponsor, locale)}</p>
          {line ? <p className="mt-0.5 text-xs text-fg-muted">{line}</p> : null}
        </div>
        <a href={sponsor.url} target="_blank" rel={SPONSOR_LINK_REL} className="btn-secondary btn-sm shrink-0 max-sm:min-h-11">
          {copy.visit.replace("{name}", () => sponsorName(sponsor, locale))}
        </a>
      </div>
    </aside>
  );
}
