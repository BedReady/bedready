// Turki's referral links (Dec 10 2026): the brief's rules, held by a test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REFERRALS, REFERRAL_REL } from "./referrals.ts";
import { LOCALES as SITE_LOCALES } from "../i18n/locales.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const PLACES = ["../components/SiteFooter.tsx", "../components/ReferralBanner.tsx", "../app/[locale]/(converter)/changes/referrals/page.tsx"];
const LOCALES = [...SITE_LOCALES];

test("the exact links, and rel=sponsored noopener", () => {
  assert.deepEqual(REFERRALS.map((r) => r.url), [
    "https://snowpod-real-metal-3d-printing-on-your.kckb.me/turki97223",
    "https://revopoint.kckb.me/turki24706",
    "https://axiloop.kckb.me/turki70506",
  ]);
  assert.equal(REFERRAL_REL, "sponsored noopener");
});

test("every placement opens in a new tab with REFERRAL_REL and shows a referral label", () => {
  for (const p of PLACES) {
    const src = read(p);
    assert.match(src, /referralUrl\(|r\.url/, p);
    assert.match(src, /href=\{[^}]+\} target="_blank" rel=\{REFERRAL_REL\}/, p);
    assert.match(src, /r\("footerLabel"\)|t\("labelPlural"\)|t\("label"\)/, `${p}: no visible referral label`);
    assert.match(src, /t\("disclosure(Buy|Any)?"\)|r\("footerLabel"\)|t\("label"\)/, `${p}: no disclosure`);
    assert.doesNotMatch(src, /kckb\.me/, `${p}: the link must come from lib/referrals.ts`);
    assert.doesNotMatch(src, /<script/i, `${p}: no third-party scripts`);
    for (const m of src.matchAll(/src[=:] ?["{]([^"}]+)/g)) assert.doesNotMatch(m[1], /^https?:|^\/\//, `${p}: images are self-hosted, never hot-linked`);
  }
});

test("the label and disclosure exist in every language; Arabic uses «رابط إحالة»", () => {
  for (const l of LOCALES) {
    const m = JSON.parse(read(`../../messages/${l}.json`)).referral;
    for (const k of ["label", "labelPlural", "footerLabel", "disclosure", "disclosureBuy", "disclosureAny", "footerAxiloop", "ctaAxiloop", "axiloopBody", "carousel", "slide", "slideOf", "pause", "play", "goTo", "descSnowpod", "descRevopoint", "descAxiloop", "bannerCta"]) assert.ok(m?.[k], `${l}.referral.${k}`);
  }
  assert.equal(JSON.parse(read("../../messages/ar.json")).referral.label, "رابط إحالة");
});

test("no claims beyond the names: no prices, dates, specs or endorsement words in any language's referral text", () => {
  for (const l of LOCALES) {
    const text = JSON.stringify(JSON.parse(read(`../../messages/${l}.json`)).referral);
    assert.doesNotMatch(text, /[$€£¥]|\d+\s?(%|mm|usd|eur)|20\d\d|launch|best|recommend|guarantee/i, l);
  }
});

test("Axiloop is shown by name only: no product type, spec, price, date or endorsement", () => {
  for (const l of LOCALES) {
    const m = JSON.parse(read(`../../messages/${l}.json`)).referral;
    for (const k of ["footerAxiloop"]) assert.equal(m[k], "Axiloop", `${l}.referral.${k}`);
    assert.doesNotMatch(m.axiloopBody, /Axiloop/, `${l}: the body must not describe Axiloop`);
  }
});

test("the TEMPORARY banner: one switch, a label on every slide, pause and dots, no auto-rotation under reduced motion", () => {
  const src = read("../components/ReferralBanner.tsx");
  const page = read("../app/[locale]/(converter)/convert/page.tsx");
  assert.match(page, /TEMPORARY referral banner/);
  assert.equal(page.match(/<ReferralBanner \/>/g)?.length, 1);
  assert.match(page, /REFERRAL_BANNER_ON && !busy && /);
  assert.match(src, /REFERRALS\.map\(\(r, i\) =>[\s\S]*?t\("label"\)/, "the label sits inside each slide");
  assert.match(src, /t\("pause"\)[\s\S]*t\("play"\)/);
  assert.match(src, /aria-current=/);
  assert.match(src, /prefers-reduced-motion: reduce/);
  assert.match(src, /onMouseEnter[\s\S]*onFocus/);
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML/, "no Trusted Types sink");
});

test("banner images: self-hosted webp files that exist, with width, height and the product name as alt", () => {
  const src = read("../components/ReferralBanner.tsx");
  const imgs = [...src.matchAll(/src: "(\/referrals\/[a-z]+\.webp)", width: (\d+), height: (\d+)/g)];
  assert.equal(imgs.length, 3);
  for (const [, path] of imgs) assert.ok(readFileSync(new URL(`../../public${path}`, import.meta.url)).length > 500, path);
  assert.match(src, /<img src=\{IMAGES\[r\.id\]\.src\} width=\{IMAGES\[r\.id\]\.width\} height=\{IMAGES\[r\.id\]\.height\} alt=\{NAMES\[r\.id\]\}/);
});

test("every banner slide carries the maker's one-line description and the Kickstarter call to action, exactly", () => {
  const src = read("../components/ReferralBanner.tsx");
  assert.match(src, /t\(DESC_KEY\[r\.id\]\)/);
  assert.match(src, /t\("bannerCta"\)/);
  const en = JSON.parse(read("../../messages/en.json")).referral;
  assert.equal(en.descSnowpod, "Metal 3D printing on your desktop — prints real stainless-steel parts.");
  assert.equal(en.descAxiloop, "Multi-color 3D printer with 8 independent tool heads.");
  assert.equal(en.descRevopoint, "Standalone 3D scanner — scan without a computer.");
  assert.equal(en.bannerCta, "See it on Kickstarter");
  for (const l of LOCALES) {
    const m = JSON.parse(read(`../../messages/${l}.json`)).referral;
    assert.match(m.bannerCta, /Kickstarter/, l);
    for (const k of ["descSnowpod", "descRevopoint", "descAxiloop"]) assert.doesNotMatch(m[k], /[$€£¥%]|20\d\d|off|rabatt|descuento|réduction/i, `${l}.${k}: no prices, discounts or dates`);
  }
});
