import { useTranslations } from "next-intl";
import Link from "@/components/SiteLink";
import { ALSO_HERE } from "@/lib/tools";

/**
 * "Also on BedReady" (Dec 27 2026, Figma 122:18): what else the site has, on the front page itself and one
 * press away. These were only in the Tools menu, as names without a word on what they do, and the
 * browser extension was not even there. A ruled list beside the plate from `lg`, tiles below it.
 */
export default function AlsoHere({ className = "" }: { className?: string }) {
  const t = useTranslations("nav");
  return (
    <nav aria-labelledby="also-here" className={className}>
      <h2 id="also-here" className="eyebrow">{t("alsoTitle")}</h2>
      <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:block">
        {ALSO_HERE.map(({ key, href }) => (
          <li key={key} className="lg:border-t lg:border-line">
            <Link
              href={href}
              className="group block h-full max-lg:rounded-lg max-lg:border max-lg:border-line max-lg:bg-surface max-lg:px-3 max-lg:py-2 max-lg:hover:bg-surface-3 lg:py-1.5"
            >
              <span className="block text-sm font-semibold leading-snug text-fg lg:group-hover:underline">{t(key)}</span>
              {key === "extension" ? (
                <>
                  {/* It can't be installed on a phone or a tablet: say so before the press. */}
                  <span className="block text-xs text-fg-muted lg:hidden">{t("extensionDescPhone")}</span>
                  <span className="hidden text-xs text-fg-muted lg:block">{t("extensionDesc")}</span>
                </>
              ) : (
                <span className="block text-xs text-fg-muted">{t(`${key}Desc`)}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
