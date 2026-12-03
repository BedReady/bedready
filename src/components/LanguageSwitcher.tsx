"use client";

import { useLocale, useTranslations } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing, localeNames } from "@/i18n/routing";
import { isEnglishOnlyPath } from "@/lib/english-only";

// Switches locale while staying on the current page (next-intl's usePathname is locale-agnostic and
// router.replace re-applies the chosen prefix). Also persists the choice via the NEXT_LOCALE cookie.
export default function LanguageSwitcher() {
  const locale = useLocale();
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations("lang");
  // English-only pages (lib/english-only.ts) send /ar/guides back to /guides, so choosing a language
  // there used to look like nothing happened. Say so beside the switch instead (bedready review,
  // 2026-12-03); the choice still applies to every translated page.
  const englishOnly = isEnglishOnlyPath(pathname);

  return (
    <span className="inline-flex items-center gap-2">
      {englishOnly && <span lang={locale} className="hidden text-xs text-fg-subtle sm:inline">{t("englishOnly")}</span>}
      <select
        value={locale}
        aria-label={t("label")}
        onChange={(e) => router.replace(pathname, { locale: e.target.value })}
        className="cursor-pointer rounded-lg border border-line bg-surface-2 px-2 py-1 text-xs text-fg-muted hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/50"
      >
        {routing.locales.map((l) => (
          // Each name is written in its own language ("العربية", "日本語"), so it is announced in it.
          <option key={l} value={l} lang={l} className="bg-surface">
            {localeNames[l]}
          </option>
        ))}
      </select>
    </span>
  );
}
