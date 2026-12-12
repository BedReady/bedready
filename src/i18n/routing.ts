import { defineRouting } from "next-intl/routing";
import { LOCALES } from "./locales";

// Supported locales. English is the default and is served WITHOUT a prefix ("as-needed");
// the rest are prefixed (/de, /es, /fr, /zh, /ja, /ar, /pt-BR, /tr). zh = Chinese (Simplified),
// ar = Arabic (RTL), pt-BR = Portuguese (Brazil). The list itself lives in ./locales.ts.
export const routing = defineRouting({
  locales: LOCALES,
  defaultLocale: "en",
  localePrefix: "as-needed",
});

export type Locale = (typeof routing.locales)[number];

// Human-readable names for the language switcher (in their own language).
export const localeNames: Record<string, string> = {
  en: "English",
  de: "Deutsch",
  es: "Español",
  fr: "Français",
  zh: "中文",
  ja: "日本語",
  ar: "العربية",
  // Not "Português (Brasil)": a native <select> is as wide as its longest option, and that one widened
  // the header switcher from 82 to 133 px and wrapped the header at 768 px. It is the only Portuguese
  // here, and the option carries lang="pt-BR".
  "pt-BR": "Português",
  tr: "Türkçe",
};

// Right-to-left locales → drive the <html dir> attribute.
export const rtlLocales = new Set(["ar"]);
export const dirOf = (locale: string) => (rtlLocales.has(locale) ? "rtl" : "ltr");
