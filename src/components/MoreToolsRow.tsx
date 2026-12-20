import { useTranslations } from "next-intl";
import Link from "@/components/SiteLink";
import { MORE_TOOLS } from "@/lib/tools";

type MoreKey = (typeof MORE_TOOLS)[number]["key"];

/**
 * The smaller tools side by side, the current one filled (Figma 107:18, approved Dec 20) — the tool
 * tabs one size down. Shares `.tool-tabs` so a tool-split page runs it across both columns. Links,
 * not ARIA tabs: each one is its own page. Scrolls sideways on a phone rather than wrapping.
 */
export default function MoreToolsRow({ active }: { active: MoreKey }) {
  const t = useTranslations("nav");
  return (
    <nav aria-label={t("more")} className="tool-tabs measure-full mb-6">
      <ul className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible">
        <li aria-hidden className="eyebrow hidden shrink-0 pe-1 sm:block">{t("more")}</li>
        {MORE_TOOLS.map((tool) => {
          const on = tool.key === active;
          return (
            <li key={tool.key} className="shrink-0">
              <Link
                href={tool.href}
                aria-current={on ? "page" : undefined}
                className={`block rounded-full border px-3 py-1.5 text-[0.8rem] ${
                  on ? "border-transparent bg-fg font-semibold text-app" : "border-line bg-surface text-fg-muted hover:bg-surface-3 hover:text-fg"
                }`}
              >
                {t(tool.key)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
