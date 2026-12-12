// The converter header holds one row in every language, and no page scrolls sideways on a phone.
//
// Dec 2026: with 9 languages the header's labels differ by 140 px (Chinese ~615, Turkish ~758 of
// content). It switched to the full nav at 640 px, so it overflowed at 640 in every language, and
// Turkish wrapped "Masaüstü uygulaması" onto two lines up to 795 px. The full nav now starts at
// 54rem (864 px); these widths sit either side of that edge and of the old one. Figma 81:369.
import { test, expect } from "@playwright/test";
import { LOCALES } from "../src/i18n/locales";

const WIDTHS = [360, 640, 768, 800, 863, 864, 1024, 1280];
const prefix = (l: string) => (l === "en" ? "" : `/${l}`);

for (const locale of LOCALES) {
  test(`header is one row with no overflow at every width · ${locale}`, async ({ page }) => {
    await page.goto(`${prefix(locale)}/convert`);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 700 });
      const m = await page.evaluate(() => {
        const header = document.querySelector("header")!;
        const vw = document.documentElement.clientWidth;
        const shown = [...header.querySelectorAll<HTMLElement>("a, button, select")].filter((e) => e.offsetParent);
        return {
          // Every visible control sits on one line: their vertical centres agree within a few px.
          spread: (() => { const c = shown.map((e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; }); return Math.max(...c) - Math.min(...c); })(),
          over: shown.filter((e) => e.getBoundingClientRect().right > vw + 1).map((e) => e.textContent?.trim()),
          tallest: Math.max(...shown.map((e) => e.getBoundingClientRect().height)),
        };
      });
      expect(m.over, `${locale} @ ${width}: past the right edge`).toEqual([]);
      expect(m.spread, `${locale} @ ${width}: header controls on more than one row`).toBeLessThan(8);
      // A wrapped label is a two-line link: taller than any button in the row.
      expect(m.tallest, `${locale} @ ${width}: a label wrapped`).toBeLessThan(44);
    }
  });

  test(`/orca-filaments does not scroll sideways at 360 px · ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${prefix(locale)}/orca-filaments`);
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(extra, `${locale}: page is ${extra}px wider than the screen`).toBe(0);
  });
}
