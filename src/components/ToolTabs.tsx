"use client";

import type { MouseEvent } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/SiteLink";
import { TOOLS, type ToolId } from "@/lib/tools";

/**
 * The four tools, side by side at the top of each tool page, the current one filled (Figma 97:727).
 * Links, not ARIA tabs: each one goes to another page. Image and HueForge are one page with two
 * modes, so that page passes `onPick` and switches mode in place (no reload, file kept) instead of
 * navigating; return true to say it was handled.
 */
export default function ToolTabs({ active, onPick }: { active: ToolId; onPick?: (id: ToolId) => boolean }) {
  const t = useTranslations("nav");
  return (
    <nav aria-label={t("tools")} className="tool-tabs measure-full mb-8">
      <ul className="flex gap-1.5 overflow-x-auto sm:grid sm:grid-cols-4 sm:gap-2 sm:overflow-visible">
        {TOOLS.map((tool) => {
          const on = tool.id === active;
          const click = (e: MouseEvent) => { if (onPick?.(tool.id)) e.preventDefault(); };
          return (
            <li key={tool.id} className="shrink-0">
              <Link
                href={tool.href}
                onClick={click}
                aria-current={on ? "page" : undefined}
                className={`block rounded-full border px-3 py-1.5 text-[0.8rem] font-semibold sm:rounded-lg sm:px-4 sm:py-2.5 sm:text-sm ${
                  on ? "border-transparent bg-fg text-app" : "border-line bg-surface text-fg hover:bg-surface-3"
                }`}
              >
                {t(tool.id)}
                <span className={`hidden text-xs font-normal sm:block ${on ? "opacity-75" : "text-fg-subtle"}`}>{t(`${tool.id}Desc`)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
