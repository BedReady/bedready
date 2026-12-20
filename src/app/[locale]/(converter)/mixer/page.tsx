"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { mixRgb } from "@/lib/filament-mixer";
import { mixerQuery, parseMixerQuery } from "@/lib/mixer-link";
import MoreToolsRow from "@/components/MoreToolsRow";

// "What can my 4 filaments mix?" — a Full Spectrum gamut preview. Enter your 4 loaded filaments
// (defaults to CMYK) and see every 2-filament blend, with the recipe on hover. Uses the same pigment
// mixer the converter uses, so the swatches match what the U1 actually prints.

type Base = { label: string; hex: string };
const CMYK = [
  { key: "cyan", hex: "#29ABE2" },
  { key: "magenta", hex: "#ED1E79" },
  { key: "yellow", hex: "#FCEE21" },
  { key: "black", hex: "#111111" },
] as const;

const RATIOS = [15, 30, 45, 60, 75, 90]; // % of the second filament
const toRgb = (h: string): [number, number, number] => {
  const s = h.replace("#", "");
  return [parseInt(s.slice(0, 2), 16) || 0, parseInt(s.slice(2, 4), 16) || 0, parseInt(s.slice(4, 6), 16) || 0];
};
const toHex = (r: [number, number, number]) => "#" + r.map((v) => Math.round(v).toString(16).padStart(2, "0").toUpperCase()).join("");

function Swatch({ hex, recipe }: { hex: string; recipe: string }) {
  const t = useTranslations("mixer");
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try { await navigator.clipboard.writeText(hex); setCopied(true); setTimeout(() => setCopied(false), 900); } catch {}
      }}
      title={t("swatchTitle", { recipe, hex })}
      aria-label={t("swatchTitle", { recipe, hex })}
      className="group relative h-9 w-full rounded-lg ring-1 ring-inset ring-line"
      style={{ background: hex }}
    >
      <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate rounded-b-md bg-black/50 px-1 text-xs leading-5 text-white opacity-0 transition group-hover:opacity-100">
        {copied ? t("copied") : hex}
      </span>
    </button>
  );
}

export default function MixerPage() {
  const t = useTranslations("mixer");
  const defaults = (): Base[] => CMYK.map((c) => ({ label: t(c.key), hex: c.hex }));
  const [bases, setBases] = useState<Base[]>(defaults);

  // The URL carries the four filaments (mixer-link.ts), so a set can be shared or opened from the
  // converter. Read once on arrival; written back with replaceState as they change, but only once the
  // visitor has changed something or came by a link, so a plain visit keeps a plain /mixer.
  const linked = useRef(false);
  const [linkCopied, setLinkCopied] = useState(false);
  useEffect(() => {
    const fromUrl = parseMixerQuery(window.location.search);
    if (!fromUrl) return;
    linked.current = true;
    // An unnamed slot is named by its colour: the default "Magenta" on a white slot would be wrong.
    setBases(fromUrl.map((f) => ({ hex: f.hex, label: f.label ?? f.hex })));
  }, []);
  useEffect(() => {
    if (!linked.current) return;
    window.history.replaceState(window.history.state, "", window.location.pathname + mixerQuery(bases));
  }, [bases]);
  const shareUrl = () => window.location.origin + window.location.pathname + mixerQuery(bases);

  const setBase = (i: number, patch: Partial<Base>) => {
    linked.current = true;
    setBases((b) => b.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  };

  // Every unordered pair of the 4 filaments, blended across the ratio steps.
  const rows = useMemo(() => {
    const out: { a: Base; b: Base; steps: { hex: string; recipe: string }[] }[] = [];
    for (let i = 0; i < bases.length; i++)
      for (let j = i + 1; j < bases.length; j++) {
        const a = bases[i], b = bases[j];
        const steps = RATIOS.map((pct) => {
          const hex = toHex(mixRgb(toRgb(a.hex), toRgb(b.hex), pct / 100));
          return { hex, recipe: t("blend", { pa: 100 - pct, a: a.label, pb: pct, b: b.label }) };
        });
        out.push({ a, b, steps });
      }
    return out;
  }, [bases, t]);

  return (
    <main className="page-read tool-split py-10">
      <MoreToolsRow active="mixer" />
      <h1 className="text-[1.75rem] font-bold leading-tight text-fg sm:text-[2rem]">{t("title")}</h1>
      <p className="mt-1 text-[0.9375rem] text-fg-muted">{t("promise")}</p>

      {/* Base filaments */}
      <section aria-labelledby="mix-bases" className="mt-5 rounded-lg border border-line bg-surface-2 p-4 sm:p-5">
        <h2 id="mix-bases" className="text-sm font-semibold text-fg">{t("yourFilaments")}</h2>
        <p className="mt-1 text-xs text-fg-subtle">{t("filamentsHelp")}</p>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:gap-3">
          {bases.map((b, i) => (
            <div key={i} className="flex items-center gap-2 rounded-lg border border-line bg-surface p-2 sm:gap-3 sm:p-2.5">
              <input
                type="color"
                aria-label={t("colorLabel", { n: i + 1 })}
                value={b.hex}
                onChange={(e) => setBase(i, { hex: e.target.value.toUpperCase() })}
                className="h-8 w-8 shrink-0 cursor-pointer rounded border border-line bg-transparent"
              />
              <span className="min-w-0 flex-1">
                <input
                  aria-label={t("nameLabel", { n: i + 1 })}
                  value={b.label}
                  onChange={(e) => setBase(i, { label: e.target.value })}
                  className="w-full rounded border border-transparent bg-transparent px-1 text-sm text-fg hover:border-line focus:border-line"
                />
                <span className="block px-1 text-xs text-fg-subtle" dir="ltr">{b.hex}</span>
              </span>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              linked.current = false;
              setBases(defaults());
              window.history.replaceState(window.history.state, "", window.location.pathname);
            }}
            className="rounded-lg border border-line px-3 py-1 text-xs text-fg-muted hover:bg-surface-3"
          >
            {t("reset")}
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(shareUrl());
                setLinkCopied(true);
                setTimeout(() => setLinkCopied(false), 1500);
              } catch { /* clipboard refused: the address bar already holds the link once anything changed */ }
            }}
            className="rounded-lg border border-line px-3 py-1 text-xs text-fg-muted hover:bg-surface-3"
          >
            <span aria-live="polite">{linkCopied ? t("linkCopied") : t("copyLink")}</span>
          </button>
        </div>
      </section>

      {/* Blends: the result, so from 1024 px it sits beside the filaments and stays in view. */}
      <aside aria-labelledby="mix-blends" className="tool-aside mt-5 rounded-lg border border-line bg-surface-2 p-4 sm:p-5" data-testid="blends">
        <h2 id="mix-blends" className="text-sm font-semibold text-fg">{t("blends")}</h2>
        <p className="mt-1 text-xs text-fg-muted">{t("blendsHelp")}</p>
        <div className="mt-3 space-y-3">
          {rows.map((r, i) => (
            <div key={i}>
              <p className="mb-1 text-xs font-medium text-fg-muted">
                {r.a.label} <span className="text-fg-subtle">↔</span> {r.b.label}
              </p>
              <div className="grid grid-cols-8 gap-1">
                <Swatch hex={r.a.hex} recipe={t("pure", { name: r.a.label })} />
                {r.steps.map((s, k) => <Swatch key={k} hex={s.hex} recipe={s.recipe} />)}
                <Swatch hex={r.b.hex} recipe={t("pure", { name: r.b.label })} />
              </div>
            </div>
          ))}
        </div>
      </aside>

      <p className="mt-8 text-sm text-fg-muted">{t("intro")}</p>
      <p className="mt-3 text-xs text-fg-subtle">{t("note")}</p>
    </main>
  );
}
