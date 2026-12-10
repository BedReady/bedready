// Turki's referral links (Dec 10 2026): the brief's rules, held by a test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REFERRALS, REFERRAL_REL } from "./referrals.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const PLACES = ["../components/SiteFooter.tsx", "../components/ReferralLinksCard.tsx", "../app/[locale]/(converter)/changes/referrals/page.tsx"];
const LOCALES = ["en", "de", "es", "fr", "zh", "ja", "ar"];

test("the exact links, and rel=sponsored noopener", () => {
  assert.deepEqual(REFERRALS.map((r) => r.url), [
    "https://snowpod-real-metal-3d-printing-on-your.kckb.me/turki97223",
    "https://revopoint.kckb.me/turki24706",
  ]);
  assert.equal(REFERRAL_REL, "sponsored noopener");
});

test("every placement opens in a new tab with REFERRAL_REL and shows a referral label", () => {
  for (const p of PLACES) {
    const src = read(p);
    assert.match(src, /referralUrl\(/, p);
    assert.match(src, /target="_blank" rel=\{REFERRAL_REL\}/, p);
    assert.match(src, /r\("footerLabel"\)|t\("labelPlural"\)/, `${p}: no visible referral label`);
    assert.match(src, /t\("disclosure(Both|Buy)?"\)|r\("footerLabel"\)/, `${p}: no disclosure`);
    assert.doesNotMatch(src, /kckb\.me/, `${p}: the link must come from lib/referrals.ts`);
    assert.doesNotMatch(src, /<img|<script/i, `${p}: no third-party images or scripts`);
  }
});

test("the label and disclosure exist in every language; Arabic uses «رابط إحالة»", () => {
  for (const l of LOCALES) {
    const m = JSON.parse(read(`../../messages/${l}.json`)).referral;
    for (const k of ["label", "labelPlural", "footerLabel", "disclosure", "disclosureBoth", "disclosureBuy"]) assert.ok(m?.[k], `${l}.referral.${k}`);
  }
  assert.equal(JSON.parse(read("../../messages/ar.json")).referral.label, "رابط إحالة");
});

test("no claims beyond the names: no prices, dates, specs or endorsement words in any language's referral text", () => {
  for (const l of LOCALES) {
    const text = JSON.stringify(JSON.parse(read(`../../messages/${l}.json`)).referral);
    assert.doesNotMatch(text, /[$€£¥]|\d+\s?(%|mm|usd|eur)|20\d\d|launch|best|recommend|guarantee/i, l);
  }
});
