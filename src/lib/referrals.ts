// Turki's referral links (Dec 10 2026), placed on bedready.io in three spots: the footer, a card on
// /convert (the home page; since Dec 11 a TEMPORARY rotating banner, components/ReferralBanner.tsx) and a post at /changes/referrals. The brief's rules, enforced in
// referrals.test.mts: the exact links; rel="sponsored noopener" with target="_blank"; a visible
// "referral link" label in the page's language on every placement; no claims beyond the names (the
// campaign pages block automated fetches, so nothing about specs, prices or dates was verified); and no
// scripts or images from the campaign sites.

export const REFERRAL_REL = "sponsored noopener";

export const REFERRALS = [
  { id: "snowpod", url: "https://snowpod-real-metal-3d-printing-on-your.kckb.me/turki97223" },
  { id: "revopoint", url: "https://revopoint.kckb.me/turki24706" },
  // Added Dec 11 2026. What Axiloop is has not been verified, so every placement shows the name only.
  { id: "axiloop", url: "https://axiloop.kckb.me/turki70506" },
] as const;

export type ReferralId = (typeof REFERRALS)[number]["id"];

export const referralUrl = (id: ReferralId): string => REFERRALS.find((r) => r.id === id)!.url;

/** TEMPORARY referral banner (Turki, Dec 11 2026): the rotating banner under the header on /convert.
 *  false removes it; nothing else comes back in its place. */
export const REFERRAL_BANNER_ON = true;

/** The post about the links. Nested under /changes (What's new), so makerrun's /changes redirect covers it. */
export const REFERRALS_POST_PATH = "/changes/referrals";
