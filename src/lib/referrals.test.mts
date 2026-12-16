// Turki's referral links (Dec 10 2026): the brief's rules, held by a test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REFERRALS, REFERRAL_REL } from "./referrals.ts";
import { LOCALES as SITE_LOCALES } from "../i18n/locales.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const PLACES = ["../components/SiteFooter.tsx", "../components/TopStrip.tsx", "../app/[locale]/(converter)/changes/referrals/page.tsx"];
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
    assert.match(src, /r\("footerLabel"\)|t\("labelPlural"\)|t\("label"\)|\{copy\.label\}/, `${p}: no visible referral label`);
    assert.match(src, /t\("disclosure(Buy|Any)?"\)|r\("footerLabel"\)|t\("label"\)|\{copy\.label\}/, `${p}: no disclosure`);
    assert.doesNotMatch(src, /kckb\.me/, `${p}: the link must come from lib/referrals.ts`);
    assert.doesNotMatch(src, /<script/i, `${p}: no third-party scripts`);
    for (const m of src.matchAll(/src[=:] ?["{]([^"}]+)/g)) assert.doesNotMatch(m[1], /^https?:|^\/\//, `${p}: images are self-hosted, never hot-linked`);
  }
});

test("the label and disclosure exist in every language; Arabic uses «رابط إحالة»", () => {
  for (const l of LOCALES) {
    const m = JSON.parse(read(`../../messages/${l}.json`)).referral;
    for (const k of ["label", "labelPlural", "footerLabel", "disclosure", "disclosureBuy", "disclosureAny", "footerAxiloop", "ctaAxiloop", "axiloopBody", "descSnowpod", "descRevopoint", "descAxiloop", "kickstarterTag"]) assert.ok(m?.[k], `${l}.referral.${k}`);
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

test("the top strip: one switch, the label beside the referral, no images, no rotation, one pick per load", () => {
  const src = read("../components/TopStrip.tsx");
  const shell = read("../app/[locale]/(converter)/layout.tsx");
  assert.equal(shell.match(/<TopStrip /g)?.length, 1);
  assert.doesNotMatch(read("../app/[locale]/(converter)/convert/page.tsx"), /ReferralBanner|REFERRAL_BANNER_ON/);
  assert.match(src, /REFERRAL_STRIP_ON && \(/);
  assert.match(src, /<Tag>\{copy\.label\}<\/Tag>\s*<span[^>]*>\{NAMES\[r\.id\]\}/, "the label sits right before the name");
  assert.doesNotMatch(src, /<img|setInterval|setTimeout/, "no images, no rotation");
  assert.match(src, /useEffect\(\(\) => \{ setPick\(Math\.floor\(Math\.random\(\) \* REFERRALS\.length\)\)/, "picked after mount, so hydration matches");
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML/, "no Trusted Types sink");
  for (const k of ["descSnowpod", "descRevopoint", "descAxiloop"]) assert.match(shell, new RegExp(`r\\("${k}"\\)`), k);
});

test("the referral descriptions stay exact, with no prices, discounts or dates", () => {
  const en = JSON.parse(read("../../messages/en.json")).referral;
  assert.equal(en.descSnowpod, "Metal 3D printing on your desktop — prints real stainless-steel parts.");
  assert.equal(en.descAxiloop, "Multi-color 3D printer with 8 independent tool heads.");
  assert.equal(en.descRevopoint, "Standalone 3D scanner — scan without a computer.");
  for (const l of LOCALES) {
    const m = JSON.parse(read(`../../messages/${l}.json`)).referral;
    for (const k of ["descSnowpod", "descRevopoint", "descAxiloop"]) assert.doesNotMatch(m[k], /[$€£¥%]|20\d\d|off|rabatt|descuento|réduction/i, `${l}.${k}: no prices, discounts or dates`);
  }
});
