"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/SiteLink";
import { MORE_TOOLS, TOOLS } from "@/lib/tools";

/**
 * "Tools ▾", the header's first item (Figma 97:727, D1): the four tools with their one-line
 * promises, then the smaller ones. A disclosure of links, not an ARIA menu: Tab moves through the
 * links as anywhere else on the page, so no arrow-key contract is promised. Closes on Escape (focus
 * back to the button), on a click outside, and when focus leaves it.
 */
export default function ToolsMenu() {
  const t = useTranslations("nav");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); button.current?.focus(); }
    };
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="relative"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 font-medium text-fg hover:text-fg"
      >
        {t("tools")}
        <svg aria-hidden viewBox="0 0 10 6" width="10" height="6" className={`transition-transform ${open ? "rotate-180" : ""}`}>
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div
        id={id}
        hidden={!open}
        className="absolute start-[-1rem] top-full z-50 mt-3 w-72 rounded-lg border border-line bg-surface py-2 shadow-xl"
      >
        <ul>
          {TOOLS.map((tool) => (
            <li key={tool.id}>
              <Link href={tool.href} onClick={() => setOpen(false)} className="block px-4 py-2 hover:bg-surface-3">
                <span className="block text-sm font-semibold text-fg">{t(tool.id)}</span>
                <span className="block text-xs text-fg-subtle">{t(`${tool.id}Desc`)}</span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-2 border-t border-line px-4 pt-3 text-[0.68rem] font-semibold uppercase tracking-wider text-fg-subtle">{t("more")}</p>
        <ul className="pb-1">
          {MORE_TOOLS.map((m) => (
            <li key={m.key}>
              <Link href={m.href} onClick={() => setOpen(false)} className="block px-4 py-1.5 text-sm text-fg-muted hover:bg-surface-3 hover:text-fg">
                {t(m.key)}
              </Link>
            </li>
          ))}
          <li>
            <Link href="/extension" onClick={() => setOpen(false)} className="block px-4 py-1.5 text-sm text-fg-muted hover:bg-surface-3 hover:text-fg">
              {t("extension")}
            </Link>
          </li>
        </ul>
      </div>
    </div>
  );
}
