"use client";

// Generate a TD calibration card for one spool.
//
// Relief mode predicts colour from one constant per filament — TD, how far light gets into the
// plastic before it is blocked. Ours are generic estimates, which is why a photographic relief lands
// around ΔE 17. TD cannot be looked up: it depends on pigment load, so it differs between brands and
// between colours within a brand. It has to be measured, and this page hands you the thing that
// measures it. See src/lib/swatch-card.ts for the physics and the solver.
//
// ONE SPOOL PER CARD. The U1 changes filament by height, not by area, so every pad above the base is
// the same colour. Four spools means four prints — that is the machine, not a shortcut.
import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { shownNumber } from "@/lib/shown-number";
import { buildSwatchCard, contrastOf, MIN_CONTRAST, planSwatchCard } from "@/lib/swatch-card";
import MoreToolsRow from "@/components/MoreToolsRow";
import { download } from "@/lib/convert";

const HEX = /^#[0-9a-f]{6}$/i;

export default function CalibratePage() {
  const t = useTranslations("calibrate");
  const shown = shownNumber(useLocale()); // numbers people read; never for a value in a file
  const [backing, setBacking] = useState("#101010");
  const [test, setTest] = useState("#C21807");
  const [steps, setSteps] = useState(14);
  const [layerH, setLayerH] = useState(0.08);
  const [error, setError] = useState("");

  const valid = HEX.test(backing) && HEX.test(test);
  // Same backing and test colour measures nothing: with no contrast there is no signal to fit.
  const noContrast = valid && backing.toUpperCase() === test.toUpperCase();
  // Identical colours were already refused; NEAR colours were not, and near is nearly as useless —
  // a red backing under red filament produced a TD with a ±42% spread on the first real print.
  const lowContrast = valid && !noContrast && contrastOf(backing, test) < MIN_CONTRAST;

  function make() {
    setError("");
    const built = buildSwatchCard({
      steps,
      layerH,
      backingHex: backing.toUpperCase(),
      testHex: test.toUpperCase(),
      name: `td-${test.replace("#", "").toLowerCase()}`,
    });
    if (!built) {
      setError(t("errBuild"));
      return;
    }
    download(new Blob([built.bytes as BlobPart], { type: "model/3mf" }), `td-card-${test.replace("#", "").toLowerCase()}.u1.3mf`);
  }

  const swatch = (hex: string) => (HEX.test(hex) ? hex : "transparent");

  // The sketch on the right is drawn from the same plan the download is built from (planSwatchCard
  // feeds buildSwatchCard), so its pad thicknesses, size and load order are the file's own — there is
  // no second copy of those numbers to fall out of step. Dev Hub, Dec 20.
  const plan = useMemo(
    () => (valid ? planSwatchCard({ steps, layerH, backingHex: backing.toUpperCase(), testHex: test.toUpperCase() }) : null),
    [valid, steps, layerH, backing, test],
  );
  const thick = plan ? plan.steps[plan.steps.length - 1].layers * plan.layerH : 0;

  // No `id="main-content"` on the <main> below: the group layout already renders one for the skip
  // link, and two elements sharing an id is invalid HTML — the skip link then lands on whichever the
  // browser picks first, which is not a thing to leave to chance on the one control a keyboard user
  // reaches before anything else.
  return (
    <main className="page-read tool-split py-10">
      <MoreToolsRow active="calibrate" />
      <h1 className="text-[1.75rem] font-bold leading-tight text-fg sm:text-[2rem]">{t("title")}</h1>
      <p className="mt-1 text-[0.9375rem] text-fg-muted">{t("promise")}</p>

      <section aria-labelledby="cal-settings" className="mt-5 rounded-lg border border-line bg-surface-2 p-4 sm:p-5">
        <h2 id="cal-settings" className="text-sm font-semibold text-fg">{t("settingsTitle")}</h2>
        <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-4 sm:gap-x-4">
          <label className="col-span-2 text-xs text-fg-muted sm:col-span-1">
            {t("labelBacking")}
            <span className="mt-1 flex items-center gap-2">
              <span className="h-8 w-8 shrink-0 rounded border border-line" style={{ background: swatch(backing) }} aria-hidden />
              <input
                value={backing}
                onChange={(e) => setBacking(e.target.value)}
                spellCheck={false}
                dir="ltr"
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm text-fg"
              />
            </span>
            <span className="mt-1 block text-xs text-fg-subtle">{t("backingHelp")}</span>
          </label>

          <label className="col-span-2 text-xs text-fg-muted sm:col-span-1">
            {t("labelTest")}
            <span className="mt-1 flex items-center gap-2">
              <span className="h-8 w-8 shrink-0 rounded border border-line" style={{ background: swatch(test) }} aria-hidden />
              <input
                value={test}
                onChange={(e) => setTest(e.target.value)}
                spellCheck={false}
                dir="ltr"
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm text-fg"
              />
            </span>
            <span className="mt-1 block text-xs text-fg-subtle">{t("testHelp")}</span>
          </label>

          <label className="text-xs text-fg-muted">
            {t("labelSteps", { count: steps })}
            <input
              type="range" min={6} max={24} step={1} value={steps}
              onChange={(e) => setSteps(Number(e.target.value))}
              className="mt-1 w-full accent-violet-500"
            />
          </label>

          <label className="text-xs text-fg-muted">
            {t("labelLayerH")}
            <select
              value={layerH}
              onChange={(e) => setLayerH(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg"
            >
              {[0.06, 0.08, 0.1, 0.12, 0.16, 0.2].map((h) => (
                <option key={h} value={h} className="bg-surface">{`\u2066${shown.n(h)} mm\u2069`}</option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-fg-subtle">{t("layerHelp")}</span>
          </label>
        </div>
        <p className="mt-3 text-xs text-fg-subtle">{t("oneSpool")}</p>
      </section>

      {/* A card whose two colours match cannot measure anything, so say so before the print, not after. */}
      {noContrast && <p className="mt-3 text-sm text-amber-300">{t("warnNoContrast")}</p>}
      {lowContrast && <p className="mt-3 text-sm text-amber-300">{t("warnLowContrast")}</p>}
      {!valid && <p className="mt-3 text-sm text-amber-300">{t("warnHex")}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}

      {/* On a phone the download comes before the sketch, so the one action stays in the first screen. */}
      <button
        onClick={make}
        disabled={!valid || noContrast || lowContrast}
        className="btn-primary btn-lg mt-5 w-full"
      >
        {t("download")}
      </button>

      <aside aria-labelledby="cal-card" className="tool-aside mt-5 rounded-lg border border-line bg-surface-2 p-4 sm:p-5" data-testid="card-sketch">
        <h2 id="cal-card" className="text-sm font-semibold text-fg">{t("yourCard")}</h2>
        {plan ? (
          <>
            <p className="mt-1 text-xs text-fg-muted">
              {t("built", {
                x: shown.n(plan.sizeMm.x), y: shown.n(plan.sizeMm.y),
                pads: plan.steps.length,
                thin: shown.n(plan.layerH, 2),
                thick: shown.n(thick, 2),
              })}
            </p>
            {/* A sketch: the test filament's share rises with each pad. Not the engine's colour model. */}
            <div className="mt-3 flex gap-1 rounded-lg p-1.5" style={{ background: plan.backingHex }} aria-hidden>
              {plan.steps.map((s) => (
                <span
                  key={s.layers}
                  className="h-9 min-w-0 flex-1 rounded-[3px]"
                  style={{ background: `color-mix(in srgb, ${plan.testHex} ${Math.round((s.layers / plan.steps.length) * 100)}%, ${plan.backingHex})` }}
                />
              ))}
            </div>
            <p className="mt-1 flex justify-between text-[0.6875rem] text-fg-subtle" dir="ltr" aria-hidden>
              <span>{shown.n(plan.layerH, 2)} mm</span>
              <span>{shown.n(thick, 2)} mm</span>
            </p>
            <p className="mt-1 text-xs text-fg-subtle">{t("sketchNote")}</p>
            <h3 className="mt-4 border-t border-line pt-3 text-sm font-semibold text-fg">{t("loadOrderTitle")}</h3>
            <ul className="mt-2 space-y-2">
              {plan.bands.map((b) => (
                <li key={b.head} className="flex items-start gap-2 text-sm">
                  <span className="mt-0.5 h-4 w-4 shrink-0 rounded border border-line" style={{ background: b.hex }} aria-hidden />
                  <span className="shrink-0 whitespace-nowrap font-medium text-fg">{t("head", { n: b.head + 1 })}</span>
                  <span className="min-w-0 text-fg-muted">{b.head === 0 ? t("labelBacking") : t("labelTest")} · <span dir="ltr">{b.hex}</span></span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-fg-subtle">{t("swapNote")}</p>
          </>
        ) : (
          <p className="mt-1 text-xs text-fg-muted">{t("sketchNone")}</p>
        )}
      </aside>

      <p className="mt-8 text-sm text-fg-muted">{t("intro")}</p>
      <h2 className="mt-8 text-xl font-semibold text-fg">{t("howTitle")}</h2>
      <ol className="mt-3 list-decimal space-y-2 ps-5 text-sm text-fg-muted">
        <li>{t("how1")}</li>
        <li>{t("how2")}</li>
        <li>{t("how3")}</li>
        <li>{t("how4")}</li>
      </ol>
      <p className="mt-4 text-xs text-fg-subtle">{t("beta")}</p>
    </main>
  );
}
