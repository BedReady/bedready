"use client";

import { useTranslations, useFormatter, useLocale } from "next-intl";
import { ldJson } from "@/lib/json-ld";
import { Link } from "@/i18n/navigation";
import { nextPaint } from "@/lib/next-paint";
import { peekPlates, type PlateInfo } from "@/lib/plates";
import { platesFitSlots } from "@/lib/plate-colors";
import { fitVerdict } from "@/lib/fit";
import { boxesOnly, extentOfAll } from "@/lib/mesh-prepare";
import { track } from "@vercel/analytics";
import { acquisitionProps } from "@/lib/acquisition";
import { stageConvertedFile } from "@/lib/convert-handoff";
import { convertApi } from "@/lib/convert-api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ThreeMFError,
  reduceColors,
  normalizeHex,
  download,
  convertWarnings,
  bestMixMulti,
  bestPhysicalSet,
  zipFiles,
  U1_BUILD_MM,
  U1_BUILD_Z_MM,
  type CleanTarget,
  type FilamentBrand,
  type Analysis,
  type DiffReport,
} from "@/lib/convert";
import type { PrusaNote, RetargetNote } from "@/lib/convert";
import { shownNumber } from "@/lib/shown-number";
import { swapLine } from "@/lib/swap-text";
import { claudeBuildsGuideUrl } from "@/lib/khayt-guide";
import { bandSpoolsStay, bandStopsPreview, type OwnStops } from "@/lib/swap-pauses";
import { cleanThreeMFAsync, analyzeThreeMFAsync, subsetThreeMFAsync, extractPlateAsync } from "@/lib/convert-client";
import { receiveFromExtension } from "@/lib/extension-handoff";
import { canTarget, MACHINES, OTHER_PRINTER_MODELS, RETARGET_MACHINES, configFamily, printedLayers, prusaPickFirst, u1NozzleVariant, U1_NOZZLES, U1_TESTED_NOZZLE } from "@/lib/targets";
import { stlTo3MF } from "@/lib/stl";
import ConvertPresets, { type ConvertSettings } from "@/components/ConvertPresets";
import { SOURCE_REPO_URL } from "@/lib/links";
import NoticeIcon from "@/components/NoticeIcon";
import WorkerLate from "@/components/WorkerLate";
import { useEarlyFiles } from "@/lib/use-early-files";
import BeforeAfter from "@/components/BeforeAfter";
import PlateHeads, { PlateCorners } from "@/components/PlateHeads";
import EgressPanel from "@/components/EgressPanel";

// Fire-and-forget global "converter used" counter. Goes through our own rate-limited route rather
// than calling the RPC directly, so `bump_counter` can be locked down to the service role — the
// homepage social-proof number was otherwise inflatable by anyone with a loop.
const bumpConvertCount = () => {
  try {
    void fetch(convertApi("/api/convert-count"), { method: "POST", keepalive: true }).catch(() => {});
  } catch {
    /* never block a conversion on the counter */
  }
};
import { mixRgb } from "@/lib/filament-mixer";
import { mixerHref } from "@/lib/mixer-link";

const hexToRgbArr = (h: string): [number, number, number] => {
  const s = h.replace("#", "").padEnd(6, "0");
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
};
const rgbArrHex = (rgb: [number, number, number]): string =>
  "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0").toUpperCase()).join("");
/** Hex of mixing two physical colours (1-based a/b into `physColours`) at mixBPercent% of b. */
const recipeHex = (physColours: string[], a: number, b: number, pct: number): string =>
  rgbArrHex(mixRgb(hexToRgbArr(physColours[a - 1]), hexToRgbArr(physColours[b - 1]), pct / 100));

type MixRecipe = { a: number; b: number; mixBPercent: number };
import { overhangReport } from "@/lib/paint";
import { extractMeshAsync } from "@/lib/mesh-client";
import type { PreparedMesh } from "@/lib/mesh-prepare";
import { detectColorBandsForMesh } from "@/lib/color-bands";
import dynamic from "next/dynamic";
import ConvertCount from "@/components/ConvertCount";

// three.js lives only inside PaintPreview — load it on demand (after a mesh renders) so it stays out of
// the /convert initial bundle. ssr:false is fine: this page is client-only anyway.
const PaintPreview = dynamic(() => import("@/components/PaintPreview").catch(() => ({ default: PreviewFailed })), {
  ssr: false,
  loading: () => <div className="mt-4 aspect-square w-full animate-pulse rounded-lg border border-line bg-surface-2" />,
});
import ShareBedReady from "@/components/ShareBedReady";
import ShareOnMakerRun from "@/components/ShareOnMakerRun";
import VerifiedProfileFinder from "@/components/VerifiedProfileFinder";
import { failReason, siteVersion } from "@/lib/error-code";
import { sayPageIsOld } from "@/lib/old-page";
import PageIsOld from "@/components/PageIsOld";
import { isChunkLoadError } from "@/lib/chunk-reload";
import PreviewFailed from "@/components/PreviewFailed";
import { memoryMayHelp, SERVER_FALLBACK, SERVER_UPLOAD_MAX_BYTES, serverMayTake } from "@/lib/server-fallback";
import { refusalKey, serverNotes, UNTRANSLATED } from "@/lib/server-notes";
import VerifiedForYourPrinter from "@/components/VerifiedForYourPrinter";
import ConvertCapture from "@/components/ConvertCapture";
import ExtensionDoneCard from "@/components/ExtensionDoneCard";
import OpenInSlicer from "@/components/OpenInSlicer";
import { takeSource } from "@/lib/source-page";
import AlsoHere from "@/components/AlsoHere";
import ToolTabs from "@/components/ToolTabs";
import LoadSheetButton from "@/components/LoadSheetButton";
import SendToKhaytButton from "@/components/SendToKhaytButton";
import MyFilaments from "@/components/MyFilaments";
import { matchToSpools } from "@/lib/spool-match";
import { planColorMix } from "@/lib/prusa-project";
import { absoluteUrl } from "@/lib/origin";
import { stlsFromZip, stlSetTo3MF, STL_SET_LIMITS, type StlPart, type Arrange } from "@/lib/stl-set";

type Status = "idle" | "ready" | "working" | "done" | "error";

// Pad/trim a colour array to exactly n slots (n = the selected target's toolhead count). For the U1
// and every other 4-slot target n === 4, so padN(arr, 4) is byte-identical to the old pad4.
function padN(arr: string[], n: number): string[] {
  const out = arr.slice(0, n).map(normalizeHex);
  while (out.length < n) out.push("#FFFFFF");
  return out;
}

// Above this a plate is worth flagging: extraction inflates it, re-zips it, then the normal path
// analyses the result — so the transient peak is a multiple of this number, and a 240 MB plate can
// take a tab (or the desktop app hosting it) down. Shown in amber so the cheap plates are obvious.
const HEAVY_PLATE = 120 * 1024 * 1024;

// The STL set's starting slot colours: four that tell parts apart at a glance. The person sets the real
// filament colours in the normal flow once the set is one 3MF (the page's own slots start all white).
const STL_SET_SLOTS = ["#202020", "#C21807", "#1F4FD8", "#F5F5F5"];

export default function ConvertPage() {
  const t = useTranslations("convert");
  const stale = useTranslations("error")("stale"); // a script of this page is gone: said instead of blaming the file
  const old = useTranslations("error")("old"); // the page is older than the live site: the same
  const format = useFormatter();
  const locale = useLocale();
  const shown = shownNumber(locale); // numbers people read; never for a value in a file
  // Which toolheads the file was sliced High Flow for. The U1 refuses a file whose flow type doesn't match
  // the hot end on that toolhead, so the report names them (slot i is toolhead i + 1).
  const highFlowLine = (slots: { slot: number; preset: string | null }[]): string => {
    const heads = slots.filter((s) => s.preset).map((s) => format.number(s.slot + 1));
    if (!heads.length) return t("diffHighFlowNone");
    return t("diffHighFlow", { count: heads.length, heads: format.list(heads, { type: "conjunction" }) });
  };
  const [file, setFile] = useState<File | null>(null);
  // A picked plain .stl (geometry only). Kept in a distinct branch from the .3mf state machine — an STL
  // has no colours/profile, so it doesn't run analyze/convert; it just offers a one-click wrap-to-3MF.
  const [stlFile, setStlFile] = useState<File | null>(null);
  // Several STLs, or a ZIP of them (a Printables download): one part per STL, each on the slot the person
  // picks, combined into one 3MF that then goes through the normal flow (lib/stl-set.ts; Figma 47:247).
  const [stlSet, setStlSet] = useState<{ name: string; parts: StlPart[]; heads: number[]; arrange: Arrange; leftOut: string[] } | null>(null);
  // Which file the page is about. Reading one takes seconds, and a second file can be dropped meanwhile:
  // the first one's preview, colours and slots then landed on the second, which converted with them.
  // Each pick takes a number; work that finishes under an older number is dropped.
  const pickRun = useRef(0);
  const dropRun = useRef(0);
  const whyFailed = useRef("unknown"); // the reason behind the error on the page, for "Send us this file"
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [mesh, setMesh] = useState<PreparedMesh | null>(null);
  const [meshLoading, setMeshLoading] = useState(false);
  const [previewNote, setPreviewNote] = useState("");
  // Progress for long operations. null = indeterminate (one opaque burst); 0..1 = measured (splits).
  const [progress, setProgress] = useState<number | null>(null);
  // What the preview shows: "all", "plate:N" (a plate's parts together), or "part:i" (one part).
  const [sel, setSel] = useState<string>("all");
  // Split export: isolate parts into separate single-part files so each gets its own clean color setup.
  const [splitScope, setSplitScope] = useState<"part" | "plate">("plate");
  // True for models so large the browser may struggle (preview was skipped) — we proactively
  // offer the optional server converter as a more reliable path for these.
  const [bigFile, setBigFile] = useState(false);
  // What the last conversion was for. The server only makes U1 projects, so it is no way out of a
  // failed one for another printer: until 2026-12-22 that offer handed people a U1 file.
  const [wanted, setWanted] = useState<CleanTarget | "stl">("u1");
  const [lostParts, setLostParts] = useState(false);
  const [memoryHelps, setMemoryHelps] = useState(false); // the last conversion failed in a way a browser with more memory might not
  const [slots, setSlots] = useState<string[]>(["#FFFFFF", "#FFFFFF", "#FFFFFF", "#FFFFFF"]);
  const [assign, setAssign] = useState<number[]>([]);
  // The last "match to my spools" result, for its one-line report: how many colours were matched and
  // how many have no spool that resembles them. Null until the button is used; cleared with the file.
  const [spoolMatch, setSpoolMatch] = useState<{ count: number; far: number } | null>(null);
  // Split the preview: the model's own colours on the left, what will print on the right.
  const [compareView, setCompareView] = useState(false);
  // Prusa CORE One INDX: recreate colours no loaded spool matches as FullSpectrum blends (opt-in —
  // every blended region costs a tool change per layer).
  const [colorMix, setColorMix] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  // ── THE RESULT WAS RENDERED WHERE NOBODY WAS LOOKING ──────────────────────────────────────────
  // The done screen sits below the settings and the output buttons, and the page stayed where the
  // click was. Measured 2026-11-02 in a production build: on a 390×844 phone the success line began at
  // 762 px, its first line all that showed, and the file card with "Download again" was off screen;
  // on a 1280×800 desktop it began at 605 px. Focus stayed on <body>. So when a conversion finishes,
  // the result scrolls to the top of the view and the file card takes focus, so a keyboard user lands
  // on the file. The success line is already a live region, so it is not the focus target (it would
  // be read twice). `preventScroll` because the scroll is already under way; where scrollIntoView
  // returns no promise (Firefox, Safari) focus simply moves at once, which preventScroll makes harmless.
  const doneRef = useRef<HTMLDivElement>(null);
  const fileCardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (status !== "done") return;
    const el = doneRef.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let current = true;
    void (async () => {
      await (el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" }) as unknown as Promise<void> | undefined);
      if (current) fileCardRef.current?.focus({ preventScroll: true });
    })();
    return () => { current = false; };
  }, [status]);

  // ── The denominator for the done screen ───────────────────────────────────────────────────────
  //
  // `convert_success` fires from five places and is the count of CONVERSIONS. This counts the number
  // of times the done screen was actually SHOWN. Today the two are the same number; they stop being
  // the same the moment anything about this screen changes, and the whole point of measuring a
  // change is to compare against a denominator that did not move underneath it.
  //
  // On the transition into "done" only — a re-render must not inflate it, which is the ordinary way
  // a client-side view event ends up counting renders instead of views.
  const doneSeen = useRef(false);
  useEffect(() => {
    if (status !== "done") {
      doneSeen.current = false;
      return;
    }
    if (doneSeen.current) return;
    doneSeen.current = true;
    track("convert_done_view", { ...acquisitionProps() });
  }, [status]);
  // Chosen target printer. Default "u1" so nothing changes for existing users — the U1 stays the default.
  const [targetId, setTargetId] = useState<CleanTarget>("u1");
  // Which U1 nozzle the file is being prepared for. Defaults to the one we ship a real tested export
  // for, so the untouched path is byte-identical to before this existed.
  const [nozzle, setNozzle] = useState<number>(U1_TESTED_NOZZLE);
  const [message, setMessage] = useState("");
  const [reportSent, setReportSent] = useState<"idle" | "sending" | "done" | "failed">("idle");
  const [warn, setWarn] = useState("");
  // The one-plate file whose prime tower may stand on the model: true before AND after converting it.
  const [towerFile, setTowerFile] = useState("");
  const [prusaNotes, setPrusaNotes] = useState<PrusaNote[]>([]); // what to know before opening it in PrusaSlicer
  // A multi-plate project can be far too big to open whole while every individual plate is small.
  // When the whole-file read fails on size, we look at the plate layout (which costs ~80 KB and a few
  // ms, since nothing decompresses) and offer them one at a time instead of a dead end.
  const [plateOptions, setPlateOptions] = useState<PlateInfo[] | null>(null);
  // Why the chosen 3MF could not be opened: "unreadable" (not a 3MF, or broken) gets the send-us-the-file
  // offer; "size" (refused as too large or zip-bomb-like) does not, and keeps the plate picker.
  const [readError, setReadError] = useState<"unreadable" | "size" | null>(null);
  const [plateBusy, setPlateBusy] = useState<number | null>(null);
  // NOTE: the archive bytes are deliberately NOT kept in state. Holding a 228 MB Uint8Array in a
  // React state slot pins it for as long as the picker is on screen, and it stacks with the plate
  // inflation and the re-analysis that follow — enough to take the whole tab down. `file` is just a
  // handle to disk, so re-reading at click time costs one read and frees immediately after.
  // How "Clean for U1" builds settings: preserve the creator's (identity-swap) or stamp our tested profile.
  const [profileMode, setProfileMode] = useState<"preserve" | "stamp">("preserve");
  // By-layer >4-colour files: keep all colours via M600 spool-swap pauses (experimental) vs merge to 4.
  const [swapPauses, setSwapPauses] = useState(false);
  // >4 colours: write every filament through untouched and let Orca ask which head each loads on.
  const [keepAllColours, setKeepAllColours] = useState(false);
  // Arrived with ?ext= — the file came from the extension, so the done screen doesn't offer it.
  const [fromExtension, setFromExtension] = useState(false);
  // The model page a file came from (`#src=`, set by the extension), for the done screen's
  // verified-profile lookup. Validated where it is used (model-source.ts), never trusted here.
  const [modelSource, setModelSource] = useState<string | null>(null);
  useEffect(() => {
    const { src, rest } = takeSource(window.location.href);
    if (!src) return;
    setModelSource(src);
    // Out of the address bar at once, like ?ext= below: left there, the model page would go into any link
    // copied from it. Analytics and error reports drop the query and the hash anyway (analytics-url.ts).
    window.history.replaceState(window.history.state, "", rest);
  }, []);
  // Which library preset each slot is NAMED after. Naming only — no print setting changes.
  const [filamentBrand, setFilamentBrand] = useState<FilamentBrand>("source");
  const [highFlow, setHighFlow] = useState(false);
  const [swapPlan, setSwapPlan] = useState<string[]>([]);
  const [respool, setRespool] = useState(false); // several plates: the first spools go back on before each
  // Painted, vertically colour-banded files: keep all colours EXACTLY via a few manual filament swaps
  // (auto-inserted M600 pauses) instead of Full Spectrum mixing. Mutually exclusive with Full Spectrum.
  const [bandSwap, setBandSwap] = useState(false);
  const [diff, setDiff] = useState<DiffReport | null>(null);
  const [pinned, setPinned] = useState<number[]>([]); // palette indices protected from >4 reduction
  // Slots the user set by hand (a picker, My Filaments). With the slots a colour maps to, these are the
  // ones that hold a real spool; the rest are white placeholders padded up to the printer's slot count.
  const [touched, setTouched] = useState<number[]>([]);
  const [fullSpectrum, setFullSpectrum] = useState(false); // approximate >4 colors by mixing the 4 filaments
  const [customFS, setCustomFS] = useState(false); // reproduce colors from a custom filament palette (CMYK)
  const [customBases, setCustomBases] = useState(["#29ABE2", "#ED1E79", "#FCEE21", "#111111"]); // default CMYK
  const [subdivide, setSubdivide] = useState(true); // Full Spectrum "Subdivide Mix Layer" — on by default
  const [keepVlhTower, setKeepVlhTower] = useState(false); // variable layers: keep the prime tower, drop the variable heights
  const [physical, setPhysical] = useState<number[]>([]); // palette indices loaded on the 4 physical heads
  const [physicalHex, setPhysicalHex] = useState<Record<number, string>>({}); // per-main hex override (real filament ≠ model colour)
  const [mixOverrides, setMixOverrides] = useState<Record<number, MixRecipe>>({}); // manual mix edits
  const [mixedLayerHeight, setMixedLayerHeight] = useState(0); // Full Spectrum mix dither height (mm); 0 = Auto
  const [removedCount, setRemovedCount] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [copied, setCopied] = useState(false);
  // ── THE DELIVERED FILE ────────────────────────────────────────────────────────────────────────
  //
  // `download()` fires before the done screen renders — `ContributeToLibrary`'s header says so, and
  // uses it to argue that every ask on that screen is made of someone already leaving. The other
  // consequence was never handled: the screen said "Done" and then never mentioned the file again.
  // No name, no size, no way to get it a second time. A blocked download, a mis-clicked Save dialog
  // or a second monitor was an unrecoverable state on a page whose whole job is to hand you a file.
  const [result, setResult] = useState<{ blob: Blob; name: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Batch mode: convert many .3mf → U1 at once, download a ZIP. Fully isolated from the single-file flow
  // (its own state) so it never touches the review/done screen or the palette editor.
  const batchRef = useRef<HTMLInputElement>(null);
  const [batchState, setBatchState] = useState<"idle" | "working" | "done" | "error">("idle");
  const [batchMsg, setBatchMsg] = useState("");
  const [batchProgress, setBatchProgress] = useState(0);

  // Physical colour slots on the SELECTED target printer (U1/Bambu/Creality = 4, Prusa MK4+MMU3 = 5).
  // "current"/"generic" aren't in MACHINES → default 4. Used ONLY by the plain slot color-editor and its
  // backing slots/assign arrays; Full Spectrum stays 4 (U1-hardware feature) and the convert engine is
  // untouched. Because every 4-slot target keeps slotCount === 4, their layout + output are unchanged.
  const slotCount = MACHINES[targetId]?.toolheads ?? 4;

  // Keep the editable slot array sized to the selected target. For a 4-slot target this is a no-op (same
  // reference → no re-render), so the U1 path never changes; switching to a 5-slot target grows it to 5.
  useEffect(() => {
    setSlots((prev) => (prev.length === slotCount ? prev : padN(prev, slotCount)));
  }, [slotCount]);
  // The file-load path is async and reads the slot count after awaits; a ref, not the stale closure.
  const slotCountRef = useRef(slotCount);
  slotCountRef.current = slotCount;
  // Full Spectrum is the U1's own mixing. Prusa's INDX has ColorMix; offering both there was two
  // switches for one idea, and neither U1 option applies to any other printer.
  const fsAllowed = targetId === "u1";

  // Deep-link: /convert?to=bambu-x1c preselects a target printer (used by the reverse "U1 → X" landing
  // pages). Read once on mount from the URL and ignore unknown values so the default stays "u1".
  useEffect(() => {
    const to = new URLSearchParams(window.location.search).get("to");
    if (to && (to in MACHINES || to === "current" || to === "generic")) setTargetId(to as CleanTarget);
  }, []);

  // The browser extension's "Edit colours on bedready.io" opens this page with ?ext=<its id>; ask it
  // for the original file and load it as if dropped here (src/lib/extension-handoff.ts). The id is
  // taken out of the address first, so a reload or a shared link does not ask again.
  useEffect(() => {
    const search = window.location.search;
    if (!new URLSearchParams(search).has("ext")) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("ext");
    window.history.replaceState(window.history.state, "", url);
    setFromExtension(true);
    void receiveFromExtension(search).then((f) => {
      if (f) void pick(f);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival from the extension
  }, []);

  // Saved presets capture only reusable settings (target + profile/color toggles), never file-specific
  // palette/slot state, so applying one is always safe. The targetId is validated on apply in case a
  // hand-edited localStorage carries an unknown value.
  const presetSettings: ConvertSettings = {
    targetId, profileMode, fullSpectrum, customFS, customBases, subdivide, swapPauses, bandSwap, keepVlhTower, mixedLayerHeight, keepAllColours, filamentBrand, highFlow,
  };
  const applyPreset = (s: ConvertSettings) => {
    // Coerce every field — a hand-edited/corrupt localStorage preset must not inject a bad value
    // (e.g. profileMode leaks into the persisted bedready:profileMode key).
    if (s.targetId in MACHINES || s.targetId === "current" || s.targetId === "generic") setTargetId(s.targetId as CleanTarget);
    setProfileMode(s.profileMode === "stamp" ? "stamp" : "preserve");
    setFullSpectrum(!!s.fullSpectrum);
    setCustomFS(!!s.customFS);
    setCustomBases(Array.isArray(s.customBases) ? s.customBases : customBases);
    setSubdivide(!!s.subdivide);
    setSwapPauses(!!s.swapPauses);
    setKeepAllColours(!!s.keepAllColours);
    setHighFlow(!!s.highFlow);
    setFilamentBrand(s.filamentBrand === "generic" || s.filamentBrand === "snapmaker" ? s.filamentBrand : "source");
    setBandSwap(!!s.bandSwap);
    setKeepVlhTower(!!s.keepVlhTower);
    setMixedLayerHeight(typeof s.mixedLayerHeight === "number" ? s.mixedLayerHeight : 0);
  };

  // Remember the profile-mode preference across sessions (preserve vs stamp our tested profile).
  useEffect(() => {
    try {
      const v = localStorage.getItem("bedready:profileMode");
      if (v === "preserve" || v === "stamp") setProfileMode(v);
    } catch {
      /* localStorage unavailable — ignore */
    }
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem("bedready:profileMode", profileMode);
    } catch {
      /* ignore */
    }
  }, [profileMode]);

  // Clear everything back to the initial drop-a-file state (keeps the profile-mode preference).
  function resetAll() {
    pickRun.current++;
    setTowerFile("");
    dropRun.current++;
    setReportSent("idle");
    setStlSet(null);
    setFile(null);
    // `stlFile` is the OTHER thing a person can have picked, and leaving it set here strands them:
    // the file picker is gated on `!file && !stlFile`, so "Convert another" would return to a screen
    // with no way to choose another. Harmless until `wrapStl` started reaching "done" — which is the
    // shape of an omission that is invisible until an unrelated change makes it reachable, so
    // reset-clears-inputs.test.mts now asserts every picked-file state is cleared here.
    setStlFile(null);
    setAnalysis(null);
    setMesh(null);
    setMeshLoading(false);
    setPreviewNote("");
    setProgress(null);
    setSel("all");
    setBigFile(false);
    setSlots(["#FFFFFF", "#FFFFFF", "#FFFFFF", "#FFFFFF"]);
    setAssign([]);
    setSpoolMatch(null);
    setCompareView(false);
    setColorMix(false);
    setStatus("idle");
    setTargetId("u1");
    setMessage("");
    setWarn("");
    setPrusaNotes([]);
    setSwapPlan([]);
    setDiff(null);
    setPinned([]);
    setTouched([]);
    setFullSpectrum(false);
    setCustomFS(false);
    setBandSwap(false);
    setSubdivide(true);
    setPhysical([]);
    setPhysicalHex({});
    setMixOverrides({});
    setMixedLayerHeight(0);
    setRemovedCount(0);
    setCopied(false);
    setResult(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  /**
   * Hand a finished file to the visitor, and remember that we did.
   *
   * Every path that produces a download goes through here rather than calling `download()` directly,
   * for the same reason `convert-handoff.ts` states its own rule in its header: there are six such
   * paths, and the one that mattered was the one that forgot. Recording the result is what lets the
   * done screen name the file, show its size, and offer it a second time — none of which it could do
   * while the bytes existed only inside the function that made them.
   */
  /** What a band swap did, or will do, to the pauses and colour changes the file has itself. */
  const ownStopLines = (o: OwnStops | undefined) => [
    ...(o?.kept ? [t("warnOwnStopsKept")] : []),
    ...(o?.joined.length ? [t("warnStopJoined", { heights: shown.list(o.joined) })] : []),
    ...(o?.lost.length ? [t("warnStopLost", { heights: shown.list(o.lost) })] : []),
    ...(o?.close ? [t("warnSwapsClose", { heights: shown.list(o.close) })] : []),
    ...(o?.wrong ? [t("warnSwapsWrong", { heights: shown.list(o.wrong, 6) })] : []),
    ...(o?.rough ? [t("warnSwapsRough")] : []),
    ...(o?.tied ? [t("warnSwapsTied", { count: o.tied.length, heights: shown.list(o.tied, 6) })] : []),
  ];
  /** The same for one of many files, by name; that its other stops were kept goes without saying. */
  const gaveWay = (name: string, o: OwnStops | undefined) => {
    const lines = ownStopLines(o && { ...o, kept: 0 });
    return lines.length ? [`${name}: ${lines.join(" ")}`] : [];
  };
  function deliver(blob: Blob, name: string) {
    setResult({ blob, name });
    download(blob, name);
  }

  // Plain-text version of the "what changed" report — for the copy-summary button (share / keep a record).
  function buildSummary(): string {
    const lines: string[] = [];
    if (diff) {
      lines.push(`${t("diffPrinterLabel")} ${diff.printerFrom ? `${diff.printerFrom} → ` : ""}${diff.printerTo}`);
      if (diff.towerSafety.length > 0) lines.push(t("diffTower"));
      if (diff.clamped.length > 0) lines.push(t("diffClamped", { count: diff.clamped.length }));
      if (diff.sentinelFixed.length > 0) lines.push(t("diffSentinel", { count: diff.sentinelFixed.length }));
      if (diff.droppedForeignKeys > 0) lines.push(t("diffDropped", { count: diff.droppedForeignKeys }));
      if (diff.vlhGuard) lines.push(t("diffVlh"));
      if (diff.vlhDropped) lines.push(t("diffVlhDropped"));
      if (diff.bedShift) lines.push(t("diffBedShift", { dx: shown.n(diff.bedShift.dx), dy: shown.n(diff.bedShift.dy) }));
      if (diff.centred) lines.push(t("diffCentred"));
      if (diff.prusaPaint) lines.push(t("diffPrusaPaint"));
      if (diff.foreignNative) lines.push(t("diffForeignNative"));
      if (diff.fullSpectrumMixes > 0) lines.push(t("diffFullSpectrum", { count: diff.fullSpectrumMixes }));
      if (diff.keptAllColours > 0) lines.push(t("diffKeptAll", { count: diff.keptAllColours }));
      if (diff.filamentBrand) lines.push(t("diffFilamentBrand", { brand: t(diff.filamentBrand === "snapmaker" ? "brandSnapmaker" : "brandGeneric") }));
      if (diff.nozzleFit.length > 0) lines.push(t("diffNozzleFit", { count: diff.nozzleFit.length }));
      if (diff.untestedProfile) lines.push(t("diffUntestedProfile"));
      if (diff.highFlow) lines.push(highFlowLine(diff.highFlow));
      if (diff.antiClobber) lines.push(t("diffAntiClobber"));
    }
    if (removedCount > 0) lines.push(t("diffStripped", { count: removedCount }));
    if (swapPlan.length > 0) lines.push(t("swapPlanTitle", { count: swapPlan.length }));
    return `BedReady — ${t("whatChanged")}\n${lines.map((l) => `• ${l}`).join("\n")}\n\nbedready.io/convert`;
  }

  async function copySummary() {
    try {
      await navigator.clipboard.writeText(buildSummary());
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked — ignore */
    }
  }

  // Anonymous failure telemetry — stage, a reason from a closed list and the site version (lib/error-code.ts), never the message: a
  // JSON error quoted the file's own text (privacy review, Dec 2026).
  function trackFail(stage: string, e?: unknown) {
    whyFailed.current = failReason(e);
    track("convert_fail", { stage, reason: failReason(e), version: siteVersion() });
  }

  // STRICTLY OPT-IN: only when the user clicks, send the actual .3mf so we can fix the edge case.
  // (The whole converter is otherwise zero-upload; this is the one place a file leaves the browser.)
  // With an error on the page the note says three things: where, the reason from the closed list, the site version. The
  // line beside the button names them. A result that only looks wrong has no error, and its line names none.
  async function sendFailingFile(where: "read-error" | "convert-error" | "bad-result") {
    if (!file) return;
    // Over the host's body limit the request is refused before the route sees it.
    if (file.size > SERVER_UPLOAD_MAX_BYTES) {
      setReportSent("failed");
      return;
    }
    const run = pickRun.current;
    setReportSent("sending");
    let sent = false;
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("error", message || "conversion problem");
      fd.append("note", where === "bad-result" ? where : `${where} ${whyFailed.current} ${siteVersion()}`);
      const res = await fetch(convertApi("/api/report-conversion"), { method: "POST", body: fd });
      sent = res.ok;
      if (sent) track("convert_failure_sent", { note: where });
    } catch {
      /* offline or blocked: said below */
    }
    // "Thanks — file sent" used to show whatever happened, a refusal included.
    if (run === pickRun.current) setReportSent(sent ? "done" : "failed");
  }

  // Pull a single plate out of an over-sized archive and run it through the ordinary path. Only that
  // plate's geometry is inflated, so peak memory is the plate rather than the whole project.
  async function convertPlate(pl: PlateInfo) {
    if (!file) return;
    const run = pickRun.current;
    setPlateBusy(pl.index);
    await nextPaint();
    try {
      // Re-read rather than retain, in the worker: the archive is transferred there and freed with
      // it, so the page's peak is one plate rather than archive + plate + output all alive at once.
      const { bytes: sub, towerUnclear } = await extractPlateAsync(file, pl.index);
      const name = file.name.replace(/\.3mf$/i, "") + `-plate${pl.index}.3mf`;
      if (run !== pickRun.current) return;
      const picking = pick(new File([sub as BlobPart], name, { type: "model/3mf" }));
      if (towerUnclear) setTowerFile(name); // after pick()'s own reset, which runs before its first await
      await picking;
    } catch (err) {
      if (run !== pickRun.current) return;
      console.error("[plate]", err);
      whyFailed.current = failReason(err);
      setStatus("error");
      setMessage(isChunkLoadError(err as Error) ? stale : t("plateFailed", { index: pl.index }));
    } finally {
      setPlateBusy(null);
    }
  }

  async function pickMany(fs: File[]) {
    if (!fs.length) return;
    whyFailed.current = "unknown";
    const drop = ++dropRun.current;
    const zip = fs.find((f) => /\.zip$/i.test(f.name));
    const stls = fs.filter((f) => /\.stl$/i.test(f.name));
    if (zip || stls.length > 1) {
      let all: StlPart[];
      try {
        all = zip
          ? stlsFromZip(new Uint8Array(await zip.arrayBuffer()))
          : await Promise.all(stls.map(async (f) => ({ name: f.name.replace(/\.stl$/i, ""), bytes: new Uint8Array(await f.arrayBuffer()) })));
      } catch {
        if (drop !== dropRun.current) return;
        // A ZIP too big to open, or not a ZIP at all.
        setStatus("error");
        setMessage(t("stlSetEmpty"));
        return;
      }
      if (drop !== dropRun.current) return;
      const parts = all.slice(0, STL_SET_LIMITS.files);
      if (!parts.length) {
        setStatus("error");
        setMessage(t("stlSetEmpty"));
        return;
      }
      if (parts.length === 1) {
        await pick(new File([parts[0].bytes as BlobPart], `${parts[0].name}.stl`));
        return;
      }
      pickRun.current++;
      setTowerFile("");
      setMeshLoading(false);
      setFile(null);
      setStlFile(null);
      setAnalysis(null);
      setMesh(null);
      setStatus("idle");
      setMessage("");
      setWarn("");
      setPrusaNotes([]);
      setStlSet({ name: (zip ? zip.name.replace(/\.zip$/i, "") : parts[0].name) || "multicolor", parts, heads: parts.map((_, i) => i % 4), arrange: "keep", leftOut: all.slice(STL_SET_LIMITS.files).map((p) => p.name) });
      return;
    }
    await pick(fs[0]);
  }

  // The STL set → one 3MF → the normal flow, as if that 3MF had been dropped.
  async function combineStlSet() {
    if (!stlSet) return;
    const unreadable: string[] = [];
    const bytes = stlSetTo3MF(stlSet.parts, stlSet.heads, STL_SET_SLOTS, stlSet.arrange, stlSet.name, unreadable);
    if (!bytes) {
      setStatus("error");
      setMessage(t("stlSetEmpty"));
      return;
    }
    const name = stlSet.name;
    setStlSet(null);
    track("stl_set_to_3mf");
    const loaded = pick(new File([bytes as BlobPart], `${name}.3mf`, { type: "model/3mf" }));
    // After pick()'s own setWarn(""), which runs before its first await.
    if (unreadable.length) setWarn(t("stlSetUnreadable", { count: unreadable.length, names: unreadable.join(", ") }));
    await loaded;
  }

  useEarlyFiles(inputRef, (fs) => void pickMany(fs));

  async function pick(f: File | undefined) {
    if (!f) return;
    setStlSet(null);
    const lower = f.name.toLowerCase();
    if (lower.endsWith(".stl")) {
      // STL branch: geometry only. Reset the 3mf state machine and show the wrap-to-3MF panel instead.
      pickRun.current++;
      setTowerFile("");
      setMeshLoading(false);
      setStlFile(f);
      setFile(null);
      setAnalysis(null);
      setMesh(null);
      setStatus("idle");
      setMessage("");
      setWarn("");
      setPrusaNotes([]);
      return;
    }
    if (!lower.endsWith(".3mf")) {
      setStatus("error");
      setMessage(t("msgChoose"));
      return;
    }
    const run = ++pickRun.current;
    setTowerFile("");
    const replaced = () => run !== pickRun.current; // a newer file is on the page
    setStlFile(null);
    setPlateOptions(null);
    setReadError(null);
    setReportSent("idle");
    setFile(f);
    setStatus("ready");
    setMessage(f.name);
    setWarn("");
    setPrusaNotes([]);
    setMesh(null);
    setPreviewNote("");
    setBigFile(false);
    setDiff(null);
    setSwapPlan([]);
    setPinned([]);
    setTouched([]);
    setFullSpectrum(false);
    setCustomFS(false);
    setBandSwap(false);
    setSubdivide(true);
    setPhysical([]);
    setPhysicalHex({});
    setMixOverrides({});
    // Show the working indicator right away and let it paint BEFORE the (main-thread) analyse, so picking a
    // big file never looks frozen. This runs locally in the browser — nothing is uploaded.
    setMeshLoading(true);
    await nextPaint(); // rAF alone never resolves in a hidden tab — see nextPaint()
    if (replaced()) return;
    let a: Analysis;
    try {
      // In the worker: on the main thread a 162 MB file was one 6 s long task (Nov 7 review).
      a = await analyzeThreeMFAsync(f);
      if (replaced()) return;
      setAnalysis(a);
    } catch (e) {
      if (replaced()) return;
      console.error(e);
      trackFail("analyze", e);
      const isOld = await sayPageIsOld(e, () => !replaced());
      if (replaced()) return;
      setMeshLoading(false); // <- was missing: the spinner ran forever after a failed read
      setAnalysis(null);
      setStatus("error");
      setReadError(isChunkLoadError(e as Error) ? null : e instanceof ThreeMFError && e.code !== "not_3mf" ? "size" : "unreadable");
      // Say what actually happened. A rejected-for-size file is not a corrupt file, and telling
      // someone with a legitimate 228 MB multi-plate model that we "couldn't read" it sends them
      // looking for a problem with their file that isn't there.
      setMessage(
        isOld
          ? old
          : isChunkLoadError(e as Error)
          ? stale
          : e instanceof ThreeMFError && e.code === "looks_like_zip_bomb"
          ? t("msgZipBomb")
          : e instanceof ThreeMFError && e.code !== "not_3mf" // not a 3MF at all: the plain "couldn't read"
            ? t(e.code === "too_large" ? "msgTooLarge" : "msgExpandsTooLarge", { size: e.sizeMB, cap: e.capMB })
            : t("msgReadFail"),
      );
      // Too big as one archive doesn't mean too big per plate. Reading the layout inflates only the
      // metadata entries, so this is safe even on a file we just refused to open.
      // Not after a zip bomb: nothing more is read from a file that expands like one.
      if (e instanceof ThreeMFError && e.code !== "not_3mf" && e.code !== "looks_like_zip_bomb") {
        try {
          // peekPlates only inflates metadata (~80 KB), and `raw` is released on return.
          const found = peekPlates(new Uint8Array(await f.arrayBuffer())).filter((pl) => pl.bytes > 0);
          if (found.length > 1 && !replaced()) setPlateOptions(found);
        } catch {
          /* not a plate-structured file — the plain size message stands */
        }
      }
      return;
    }

    // initial slot guess (refined once the mesh loads — but must stand on its own if the preview fails)
    const n = slotCountRef.current;
    if (a.colors.length > n) {
      const r = reduceColors(a.colors, a.usage, undefined, n);
      setAssign(r.map);
      setSlots(padN(r.colors, n));
      if (a.fullSpectrumFile) {
        // A ColorMix file already declares its 4 physical bases (palette 0-3) + mixes — use those as the
        // heads (never re-pick, or a virtual mix colour becomes a "filament") and turn Full Spectrum on.
        setPhysical([0, 1, 2, 3]);
        setFullSpectrum(true);
      } else if (a.painted) {
        // Seed the Full Spectrum physical set from the analysis so FS works even without a preview mesh
        // (a big/failed preview otherwise leaves `physical` empty → FS can't pick its 4 heads). Base = slot 1.
        setPhysical(bestPhysicalSet(a.colors, a.usage, [0]));
      }
    } else {
      setAssign(a.colors.map((_, i) => Math.min(i, n - 1)));
      setSlots(padN(a.colors, n));
    }

    // Load a colored 3D preview for ANY file. Failure must NOT block conversion.
    setMeshLoading(true);
    try {
      const m = await extractMeshAsync(f); // off the main thread — big models don't freeze the UI
      if (replaced()) return;
      if (m.skipped) {
        setPreviewNote(
          t("previewNoteVeryLarge", { count: shown.n(m.triangleCount / 1e6, 1) }),
        );
        setBigFile(true);
      } else if (m.triangleCount === 0 || m.faceState.length === 0) {
        setPreviewNote(t("previewGeomFail"));
      } else {
        // Count colours ACTUALLY used by the geometry (painted states + base) — not the full
        // filament list, which often carries extra spools the model never paints.
        const usedCount = new Set([m.baseState, ...m.statesPresent].filter((s) => s >= 1 && s <= m.palette.length)).size;
        const sc = slotCountRef.current;
        if (m.palette.length > sc) {
          // Collapse to the printer's slots — this also drops any phantom/unused filaments, so a
          // 4-colour model with a 5-entry filament list maps cleanly to 4 slots.
          const r = reduceColors(m.palette, m.usage, undefined, sc);
          setAssign(r.map);
          setSlots(padN(r.colors, sc));
          if (usedCount > 4) {
            // Genuinely >4 used → offer Full Spectrum. Default physical = the 4 colours a mix can least
            // reproduce (keeps un-mixable colours like white eyes physical, virtualises mixable ones
            // like a grey that's ≈ white+black), pinning the unpainted base so it's never virtualised.
            // Choose ONLY from colours the model actually paints (not the full filament list, which may
            // carry phantom/duplicate spools). Otherwise a default main could be a listed-but-unpainted
            // colour with no row in the pick list below — leaving the user unable to see/change the 4th.
            const usedIdx = [...new Set([m.baseState, ...m.statesPresent])]
              .filter((s) => s >= 1 && s <= m.palette.length)
              .map((s) => s - 1);
            const basePos = usedIdx.indexOf(m.baseState - 1);
            const pick = bestPhysicalSet(usedIdx.map((i) => m.palette[i]), usedIdx.map((i) => m.usage[i] ?? 0), basePos >= 0 ? [basePos] : []);
            setPhysical(pick.map((si) => usedIdx[si])); // map sub-indices back to palette indices
          }
        } else {
          setAssign(m.palette.map((_, i) => i));
          setSlots(padN(m.palette.length ? m.palette : ["#cccccc"], sc));
        }
        setMesh(m);
        // Start grouped by plate when the file has several; else on the first part; else whole model.
        setSel(m.plates.length > 1 ? "plate:0" : m.parts.length > 1 ? "part:0" : "all");
        if (m.sampled) {
          setPreviewNote(
            t("previewNoteSampled", { count: shown.n(m.triangleCount / 1e6, 1) }),
          );
        } else if (a.encoding === "by-layer") {
          setPreviewNote(t("previewByLayer"));
        }
      }
    } catch (e) {
      if (replaced()) return;
      console.error("[preview]", e);
      setPreviewNote(t("previewRenderFail"));
    }
    setMeshLoading(false);
  }

  // Wrap the picked STL as a clean core-spec 3MF (geometry only) and download it. Self-contained: no
  // analyze/convert flow, no colours — just parse + zip in the browser.
  async function wrapStl() {
    if (!stlFile) return;
    const run = pickRun.current;
    try {
      const base = stlFile.name.replace(/\.stl$/i, "");
      const bytes = new Uint8Array(await stlFile.arrayBuffer());
      if (run !== pickRun.current) return;
      const out = stlTo3MF(bytes, base);
      const wrapped = new Blob([out as BlobPart], { type: "application/octet-stream" });
      deliver(wrapped, `${base}.3mf`);
      // A clean core-spec 3MF — the library's preferred format, and the third path found (by
      // convert-handoff-guard.test.mts) to produce one file without staging it.
      stageConvertedFile(new File([wrapped], `${base}.3mf`, { type: "model/3mf" }));
      bumpConvertCount();
      track("stl_to_3mf");
      // This path used to stop here, and the omission cost exactly what it looks like: every sibling
      // conversion lands on the done screen, and the done screen is the ONLY place the library is
      // ever mentioned. So the one path producing the library's preferred format was the one path
      // that never invited anyone to it — 5 visitors in the funnel window, none asked.
      //
      // Held back when staging was added, because it is a flow change rather than a line, and the
      // flow had a trap in it: `resetAll` did not clear `stlFile`. That was unreachable while this
      // path never reached "done" — and reachable the moment it did, stranding "Convert another" on
      // a screen whose file picker is gated on `!file && !stlFile`. Fixed there, guarded by
      // reset-clears-inputs.test.mts.
      //
      // `stl_to_3mf` is deliberately still the only event fired here — NOT `convert_success`.
      // Renaming what an existing counter counts mid-flight is how a funnel stops being comparable
      // to itself. `convert_done_view` will step up, and that is the metric working: this path now
      // genuinely shows the done screen.
      setStatus("done");
      setMessage(t("stlWrapDone"));
    } catch (e) {
      if (run !== pickRun.current) return;
      console.error(e);
      setStatus("error");
      setMessage(t("msgReadFail"));
    }
  }

  // Palette + per-colour usage that drive the colour editor and Full Spectrum. Prefer the preview mesh
  // (knows exactly what's painted); fall back to the analysis so a big/failed preview (e.g. a 27MB painted
  // file whose worker OOMs) still shows the colours and offers Full Spectrum. Conversion reads the full
  // file server-side regardless, so FS still works without a preview.
  // Memoized: a fresh array identity on every render invalidated every downstream useMemo that
  // depends on it, so the colour-editor work re-ran on unrelated state changes.
  const palette = useMemo(
    () => (mesh && mesh.palette.length ? mesh.palette : analysis?.colors ?? []),
    [mesh, analysis],
  );

  // The 4 colours loaded on the physical heads (Full Spectrum basis).
  const physicalColors = useMemo(
    () => physical.filter((i) => i >= 0 && i < palette.length).map((i) => physicalHex[i] || palette[i]),
    [palette, physical, physicalHex],
  );
  // Which plate(s) each editable slot maps to, for multi-plate "one colour per plate" files. The slots
  // are ordered by filament index, which often ISN'T plate order (plate 1 may use filament 2), so
  // editing a slot blind sends the colour to the wrong plate. Maps slot ← source state (a part's
  // extruder) ← plate, through `assign` so reorders stay correct.
  const slotPlates = useMemo<number[][]>(() => {
    if (!mesh || mesh.plates.length <= 1 || fullSpectrum) return [];
    const partState = mesh.parts.map((p) => {
      const counts = new Map<number, number>();
      for (const s of p.faceState) if (s >= 1) counts.set(s, (counts.get(s) ?? 0) + 1);
      let best = mesh.baseState, bc = -1;
      for (const [s, c] of counts) if (c > bc) { bc = c; best = s; }
      return best;
    });
    const res: number[][] = slots.map(() => []);
    mesh.plates.forEach((pl, pi) => {
      for (const st of new Set(pl.partIndices.map((j) => partState[j]))) {
        const slot = assign[st - 1] ?? st - 1;
        if (slot >= 0 && slot < res.length && !res[slot].includes(pi + 1)) res[slot].push(pi + 1);
      }
    });
    return res;
  }, [mesh, slots, assign, fullSpectrum]);
  // Full Spectrum: per source colour, null if it's a physical (main) colour, else its closest mix of the
  // 4 physical heads — 2- OR 3-filament (bestMixMulti), matching the converter. Shape mirrors customRecipes.
  const mixMatches = useMemo(
    () =>
      fullSpectrum && palette.length && physicalColors.length === 4
        ? palette.map((h, i) => {
            if (physical.includes(i)) return null;
            const ov = mixOverrides[i];
            if (ov) return { ids: [ov.a, ov.b], weights: [100 - ov.mixBPercent, ov.mixBPercent], hex: recipeHex(physicalColors, ov.a, ov.b, ov.mixBPercent), deltaE: 0, override: true };
            const m = bestMixMulti(h, physicalColors);
            return { ids: m.ids, weights: m.weights, hex: m.hex, deltaE: m.deltaE, override: false };
          })
        : null,
    [fullSpectrum, palette, physical, physicalColors, mixOverrides],
  );

  // Custom-palette (CMYK): per source colour, its recipe as a mix of the user's 4 filaments — the
  // converter's best 2-filament match, or the user's manual override. Drives both the editor + preview.
  const customRecipes = useMemo(
    () =>
      customFS && palette.length
        ? palette.map((h, i) => {
            const ov = mixOverrides[i];
            if (ov) return { ids: [ov.a, ov.b], weights: [100 - ov.mixBPercent, ov.mixBPercent], hex: recipeHex(customBases, ov.a, ov.b, ov.mixBPercent), deltaE: 0, override: true };
            const m = bestMixMulti(h, customBases);
            return { ids: m.ids, weights: m.weights, hex: m.hex, deltaE: m.deltaE, override: false };
          })
        : null,
    [customFS, palette, customBases, mixOverrides],
  );
  const customMix = useMemo(() => customRecipes?.map((r) => r.hex) ?? null, [customRecipes]);

  // Final display color for a given filament state (for the live preview).
  const colorForState = useCallback(
    (s: number) => {
      if (!mesh) return "#888888";
      const idx = s === 0 ? mesh.baseState - 1 : s - 1;
      if (idx >= 0 && idx < mesh.palette.length) {
        if (customMix) return customMix[idx] ?? mesh.palette[idx] ?? "#888888"; // CMYK-mixed approximation
        if (mixMatches) return mixMatches[idx]?.hex ?? mesh.palette[idx] ?? "#888888"; // mix, or the physical colour
        // A >4-colour model can't fit the 4 slots, so slots/assign holds a LOSSY 4-colour merge. Preview
        // the model's TRUE colours instead (the merge only applies if you don't enable Full Spectrum);
        // ≤4-colour files still reflect the editable slot mapping so remapping a slot updates the preview.
        if (mesh.palette.length > 4) return mesh.palette[idx] ?? "#888888";
        return slots[assign[idx] ?? 0] ?? "#888888";
      }
      return slots[0];
    },
    [mesh, slots, assign, mixMatches, customMix],
  );

  // ── THE TWO HALVES OF THE COMPARISON ─────────────────────────────────────────────────────────
  // Left: the creator's colours, untouched. Right: what the file will actually print. That is
  // `colorForState` in every mode except one — a >4-colour file in plain mode, where the main preview
  // deliberately shows the TRUE colours (the lossy merge only bites if Full Spectrum stays off). In a
  // side-by-side whose whole job is "what changes", the right half must show the merge, or the one
  // case where the most changes would look identical on both sides.
  const originalColorForState = useCallback(
    (s: number) => {
      if (!mesh) return "#888888";
      const idx = s === 0 ? mesh.baseState - 1 : s - 1;
      return mesh.palette[idx] ?? "#888888";
    },
    [mesh],
  );
  // The same planner convert.ts runs on export, over the same palette and slots, so what the preview
  // shows as blended is what the file will blend.
  const loadedSlots = useMemo(() => slots.map((_, i) => assign.includes(i) || touched.includes(i)), [slots, assign, touched]);
  const mixPlan = useMemo(
    () => (colorMix && MACHINES[targetId]?.prusaColorMix && palette.length ? planColorMix(palette, slots, slotCount, loadedSlots) : null),
    [colorMix, targetId, palette, slots, slotCount, loadedSlots],
  );
  const printedColorForState = useCallback(
    (s: number) => {
      if (!mesh) return "#888888";
      const idx = s === 0 ? mesh.baseState - 1 : s - 1;
      if (idx < 0 || idx >= mesh.palette.length) return slots[0];
      if (customMix || mixMatches) return colorForState(s);
      if (mixPlan && mixPlan.map[idx] >= slotCount) return mixPlan.predicted[idx];
      return slots[assign[idx] ?? 0] ?? "#888888";
    },
    [mesh, slots, assign, customMix, mixMatches, colorForState, mixPlan, slotCount],
  );

  // Toggle a colour as a physical (main) Full Spectrum filament — exactly 4 allowed. Changing the
  // physical set invalidates manual mixes (they reference physical positions), so clear them.
  function togglePhysical(i: number) {
    setPhysical((prev) =>
      prev.includes(i) ? prev.filter((x) => x !== i) : prev.length >= 4 ? prev : [...prev, i],
    );
    setMixOverrides({});
  }

  // A different printer is a different number of slots, and the plan for the old ones is stale: the
  // reducer collapsed to the old count, a spool match and a ColorMix plan were against the old slots,
  // and Full Spectrum is U1-only. Re-reduce from the model and drop what was planned against them.
  function changeTarget(next: CleanTarget) {
    setTargetId(next);
    setSpoolMatch(null);
    setColorMix(false);
    if (next !== "u1") {
      setFullSpectrum(false);
      setCustomFS(false);
    }
    const n = MACHINES[next]?.toolheads ?? 4;
    if (n === slotCount) return;
    const src = mesh ? { colors: mesh.palette, usage: mesh.usage } : analysis ? { colors: analysis.colors, usage: analysis.usage } : null;
    if (!src || !src.colors.length) return;
    const keepPins = pinned.slice(0, n);
    setPinned(keepPins);
    setTouched([]);
    if (src.colors.length > n) {
      const r = reduceColors(src.colors, src.usage, keepPins, n);
      setAssign(r.map);
      setSlots(padN(r.colors, n));
    } else {
      setAssign(src.colors.map((_, i) => Math.min(i, n - 1)));
      setSlots(padN(src.colors, n));
    }
  }

  // Whether the primary convert button is still below the viewport (drives the phone action bar).
  const primaryRef = useRef<HTMLButtonElement>(null);
  const [primaryBelow, setPrimaryBelow] = useState(false);
  const hasFile = !!file;
  useEffect(() => {
    const el = primaryRef.current;
    if (!el) {
      setPrimaryBelow(false);
      return;
    }
    // A position check, not an IntersectionObserver: an observer only reports CHANGES in
    // intersection, so a jump from above the viewport straight to below it (scrollTo(0), a tap on
    // the status bar) never fires and the bar stayed hidden. One rect read per frame is cheap.
    let frame = 0;
    const check = () => {
      frame = 0;
      setPrimaryBelow(el.getBoundingClientRect().top > window.innerHeight);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    check();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    // The button also moves without a scroll — the preview and slot editor load above it.
    const ro = new ResizeObserver(schedule);
    ro.observe(document.body);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [hasFile]);

  // Pin/unpin a palette color so the >4→4 reducer won't merge it away; recompute the reduction.
  function togglePin(i: number) {
    if (!mesh) return;
    const has = pinned.includes(i);
    if (!has && pinned.length >= slotCount) return; // can't protect more colours than there are slots
    const next = has ? pinned.filter((x) => x !== i) : [...pinned, i];
    setPinned(next);
    const r = reduceColors(mesh.palette, mesh.usage, next, slotCount);
    setAssign(r.map);
    setSlots(padN(r.colors, slotCount));
    setTouched([]);
    setSpoolMatch(null);
  }

  /**
   * The choices that don't depend on one file's palette — the printer variant, profile mode,
   * filament brand and so on. Split-per-plate and batch convert many files at once, so they can't
   * take this file's slot mapping, but they must still honour these: until Nov 7 they passed only
   * mode/swapPauses/fullSpectrum, and a 0.6 mm-nozzle user who split a project got files declaring
   * a 0.4 nozzle, with no warning.
   */
  function fileIndependentOpts() {
    return {
      mode: profileMode,
      swapPauses,
      fullSpectrum,
      mixedLayerHeight,
      subdivide,
      vlhGuard: keepVlhTower ? ("keep-prime-tower" as const) : ("keep-layers" as const),
      ...(nozzle !== U1_TESTED_NOZZLE ? { machine: u1NozzleVariant(nozzle) } : {}),
      keepAllColours,
      filamentBrand,
      highFlow: highFlow && nozzle === U1_TESTED_NOZZLE,
    };
  }

  async function clean(target: CleanTarget) {
    if (!file) return;
    // A specific non-U1 target printer (retarget). U1/current/generic keep their exact existing behaviour.
    const targetMachine = target !== "u1" && target !== "current" && target !== "generic" ? MACHINES[target] : undefined;
    const isRetarget = !!targetMachine;
    // Same slicer family → the file's printer profile is rewritten; else it's saved as a Generic 3MF.
    const sameFamily =
      isRetarget && analysis?.flavour ? configFamily(analysis.flavour) === configFamily(targetMachine!.flavour) : false;
    const run = pickRun.current;
    setWanted(target);
    setStatus("working");
    setProgress(null);
    setMessage(isRetarget ? t("retargeting", { name: targetMachine!.name }) : target === "u1" ? t("applyingProfile") : t("strippingProfile"));
    setWarn("");
    setPrusaNotes([]);
    try {
      // Painted files only use the manual mapping when the preview loaded; otherwise
      // cleanThreeMF auto-reduces by painted area.
      const useManual = analysis && (analysis.encoding !== "painted" || mesh);
      const opts = { ...(useManual ? { slots, assign } : {}), mode: profileMode, swapPauses, bandSwap, fullSpectrum: fullSpectrum || customFS, physical, physicalHex: physicalColors, mixes: mixOverrides, mixedLayerHeight, subdivide, vlhGuard: keepVlhTower ? ("keep-prime-tower" as const) : ("keep-layers" as const), ...(customFS ? { customPhysical: customBases } : {}), ...(target === "u1" && nozzle !== U1_TESTED_NOZZLE ? { machine: u1NozzleVariant(nozzle) } : {}), keepAllColours, filamentBrand, highFlow: highFlow && target === "u1" && nozzle === U1_TESTED_NOZZLE, colorMix: colorMix && !!targetMachine?.prusaColorMix, loadedSlots };
      const res = await cleanThreeMFAsync(file, target, opts);
      if (run !== pickRun.current) return; // another file was picked while this one converted
      setRespool(!!res.retargetNotes?.includes("warnRespool"));
      setSwapPlan((res.swaps ?? []).map((s) => swapLine(s, target === "u1", t, shown)));
      setDiff(res.diff);
      setRemovedCount(res.removed.length);
      const suffix = target === "u1" ? ".u1.3mf" : target === "generic" ? ".generic.3mf" : isRetarget ? `.${target}.3mf` : ".import.3mf";
      const outName = file.name.replace(/\.3mf$/i, "") + suffix;
      deliver(res.blob, outName);
      // Hand the same bytes to /upload, so "Share it" on the done screen arrives with the file
      // already attached instead of an empty form and a trip to the downloads folder. In memory
      // only, cleared when read — see convert-handoff.ts.
      stageConvertedFile(new File([res.blob], outName, { type: "model/3mf" }));
      // Custom Vercel Analytics event — counts real conversions, not just /convert visits.
      track("convert_success", { ...acquisitionProps(),
        mode: target,
        profile: target === "u1" ? (res.preserved ? "preserve" : "stamp") : isRetarget ? (res.prusaPickFirst ? "prusa-project" : sameFamily ? "reprofile" : "generic") : "",
        reduced: res.reduced,
        colors: res.colorsTotal,
        // Feature-adoption tags — which advanced modes fired, so we can see what actually drives usage.
        fullSpectrum,
        customFS,
        bandSwap,
        swapPauses,
        keepAllColours,
        highFlow: highFlow && target === "u1" && nozzle === U1_TESTED_NOZZLE,
      });
      bumpConvertCount();
      setStatus("done");
      // A PrusaSlicer project cannot carry everything a Bambu/Orca file holds: say what was left out.
      setWarn([
        ...(res.untranslated ?? []).map((u) => t(UNTRANSLATED[u])),
        ...(res.retargetNotes ?? []).map((n) => t(n, { printer: (targetMachine ?? MACHINES.u1).name })),
        ...ownStopLines(res.ownStops),
        ...(res.heightCode ? [t(target === "current" ? "warnHeightCodeCurrent" : "warnHeightCode", { heights: shown.list(res.heightCode, 6), printer: (targetMachine ?? MACHINES.u1).name })] : []),
      ].join(" "));
      setPrusaNotes(res.prusaNotes ?? []);
      setMessage(
        res.prusaPickFirst
          ? t("donePrusaProject", { name: targetMachine!.name })
          : isRetarget
          ? sameFamily
            ? t("doneRetarget", { name: targetMachine!.name })
            : t("doneRetargetGeneric", { name: targetMachine!.name })
          : target === "u1"
            ? res.preserved
              ? t("donePreserve")
              : t("doneStamp")
            : target === "generic"
              ? t("doneGeneric")
              : t("doneCurrent"),
      );
    } catch (e) {
      if (run !== pickRun.current) return;
      console.error("[clean]", e);
      trackFail("clean", e);
      const isOld = await sayPageIsOld(e, () => run === pickRun.current);
      if (run !== pickRun.current) return;
      setStatus("error");
      const lost = e instanceof ThreeMFError && e.code === "lost_parts";
      const noTarget = e instanceof ThreeMFError && e.code === "no_target";
      setMemoryHelps(memoryMayHelp(e));
      setLostParts(lost || noTarget || (e instanceof ThreeMFError && e.code === "unclear_heights")); // the server has no such check and converts for the U1, so it is not offered then
      setMessage(isOld ? old : isChunkLoadError(e as Error) ? stale : noTarget ? t("msgNoTarget") : lost ? t("msgLostParts") : e instanceof ThreeMFError && e.code === "unclear_filaments" ? t("msgUnclearFilaments") : e instanceof ThreeMFError && e.code === "unclear_heights" ? t("msgUnclearHeights") : e instanceof ThreeMFError && e.code === "already_sliced" ? t("msgAlreadySliced") : t("msgUnusual"));
    }
  }

  // Rearrange which physical slot holds a colour — swap the two slot colours AND remap `assign`
  // by the same swap, so every painted region keeps its colour (the model looks identical) but the
  // colours load into different slots. Reuses the normal convert path; no engine change.
  function moveSlot(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= slots.length) return;
    setSlots((prev) => { const n = [...prev]; [n[i], n[j]] = [n[j], n[i]]; return n; });
    setAssign((prev) => prev.map((a) => (a === i ? j : a === j ? i : a)));
    setTouched((prev) => prev.map((a) => (a === i ? j : a === j ? i : a)));
  }

  // Full Spectrum equivalent: reorder which physical head holds each main colour by swapping entries
  // in `physical` (the engine writes filament_colour in this order). Mixes reference physical positions
  // (a/b are 1-based into `physical`), so a reorder invalidates them — clear like togglePhysical does.
  function movePhysical(i: number, dir: -1 | 1) {
    const j = i + dir;
    setPhysical((prev) => {
      if (j < 0 || j >= prev.length) return prev;
      const n = [...prev];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });
    setMixOverrides({});
  }

  // Split a multi-part file into separate single-part .3mf files. Each group is subset from the
  // ORIGINAL (removing the other parts' geometry), re-centered on the bed (multi-plate parts sit
  // off-bed on a global grid and the slicer rejects them), then converted on its own — so every
  // file gets its own reduced ≤4 palette (independent colors).
  async function splitExport(scope: "part" | "plate" = splitScope) {
    if (!file || !mesh) return;
    const run = pickRun.current;
    setWanted(targetId);
    setStatus("working");
    setProgress(0);
    setWarn("");
    setPrusaNotes([]);
    try {
      const base = file.name.replace(/\.3mf$/i, "");
      const clean = (s: string) => (s || "").replace(/[^a-z0-9._-]+/gi, "_").replace(/^_+|_+$/g, "").slice(0, 40);

      // Build groups of object ids (deduped — instances of one object stay together).
      let groups: { name: string; ids: number[] }[];
      if (scope === "plate" && mesh.plates.length > 1) {
        groups = mesh.plates.map((pl, i) => ({
          name: `plate-${i + 1}`,
          ids: [...new Set(pl.partIndices.map((j) => mesh.parts[j].objectId))],
        }));
      } else {
        const ids = [...new Set(mesh.parts.map((p) => p.objectId))];
        groups = ids.map((id, i) => {
          const nm = mesh.parts.find((p) => p.objectId === id)?.name;
          return { name: `${String(i + 1).padStart(2, "0")}${nm ? "_" + clean(nm) : ""}`, ids: [id] };
        });
      }

      // Subset the ORIGINAL per group, each part back in its own place on its plate (in the middle of the bed
      // when the file does not say where that is), then convert each independently.
      const bed = U1_BUILD_MM / 2;
      const centerXY = (ids: number[]): [number, number] => {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of mesh.parts) {
          if (!ids.includes(p.objectId)) continue;
          for (let i = 0; i < p.positions.length; i += 3) {
            const x = p.positions[i], y = p.positions[i + 1];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
        }
        return [(minX + maxX) / 2, (minY + maxY) / 2];
      };
      const orig = new Uint8Array(await file.arrayBuffer());
      const out: { name: string; bytes: Uint8Array }[] = [];
      const notes = new Set<RetargetNote>();
      const heightCode = new Set<number>();
      const stopLines: string[] = []; // a file's own stops that gave way to a filament swap
      const towers: string[] = []; // files whose prime tower may stand on the model
      let settingsLost = false; // settings on a part, modifier or object that did not carry over
      for (let i = 0; i < groups.length; i++) {
        if (run !== pickRun.current) return; // another file was picked: stop here
        setProgress(i / groups.length);
        setMessage(t("splitProgress", { i: i + 1, n: groups.length }));
        const [cx, cy] = centerXY(groups[i].ids);
        // centerXY reads mesh.parts, which are MILLIMETRES; the offset is written into the original
        // document, whose coordinates are in its own unit. Equal for the usual millimetre file, and
        // off by 25.4 for an inch one — so convert back rather than assume they are the same space.
        // Off the main thread; `orig` is reused for every plate, so the worker gets a copy.
        const { bytes: subBytes, towerUnclear } = await subsetThreeMFAsync(orig.slice(), new Set(groups[i].ids),
          [(bed - cx) / mesh.mmPerUnit, (bed - cy) / mesh.mmPerUnit]);
        const r = await cleanThreeMFAsync(new File([subBytes as BlobPart], `${groups[i].name}.3mf`), "u1", fileIndependentOpts());
        settingsLost ||= !!r.untranslated?.includes("prusa_part_settings");
        for (const n of r.retargetNotes ?? []) if (n !== "warnTowerCheck") notes.add(n);
        if (r.swaps.length && i < groups.length - 1) notes.add("warnRespool"); // one plate a file, printed one after another
        // Said once, with the file's name, whether splitting or converting raised it.
        if (towerUnclear || r.retargetNotes?.includes("warnTowerCheck")) towers.push(`${base}_${groups[i].name}.u1.3mf`);
        for (const z of r.heightCode ?? []) heightCode.add(z);
        stopLines.push(...gaveWay(`${base}_${groups[i].name}.u1.3mf`, r.ownStops));
        out.push({ name: `${base}_${groups[i].name}.u1.3mf`, bytes: new Uint8Array(await r.blob.arrayBuffer()) });
      }
      if (run !== pickRun.current) return;
      deliver(new Blob([zipFiles(out) as BlobPart]), `${base}.u1.parts.zip`);
      setWarn([
        towers.length ? t("warnTowerPlace", { files: towers.join(", ") }) : "",
        settingsLost ? t("warnPartSettings") : "",
        ...[...notes].map((n) => t(n, { printer: MACHINES.u1.name })),
        heightCode.size ? t("warnHeightCode", { heights: shown.list([...heightCode].sort((a, b) => a - b), 6), printer: MACHINES.u1.name }) : "",
        ...stopLines,
      ].filter(Boolean).join(" "));
      setMessage(t("splitDone", { count: out.length }));
      track("convert_success", { ...acquisitionProps(), mode: "u1", profile: `split-${scope}`, colors: mesh.palette.length, reduced: true });
      bumpConvertCount();
      setStatus("done");
    } catch (e) {
      if (run !== pickRun.current) return;
      console.error("[splitExport]", e);
      trackFail("split", e);
      setMemoryHelps(memoryMayHelp(e));
      setStatus("error");
      setMessage(isChunkLoadError(e as Error) ? stale : t("splitFail"));
    }
  }

  // Batch convert: run each dropped .3mf through the standard U1 conversion (creator's print settings
  // preserved) and hand back a single ZIP. Files that fail are skipped and named, not fatal to the rest.
  async function batchConvert(files: File[]) {
    // Named for the printer it converts for: "u1", or the target's id ("bambu-x1c").
    const batchSlug = targetId === "u1" ? "u1" : targetId;
    const list = files.filter((f) => /\.3mf$/i.test(f.name));
    if (list.length === 0) {
      setBatchState("error");
      setBatchMsg(t("batchNoFiles"));
      return;
    }
    if (MACHINES[targetId] && !canTarget(MACHINES[targetId])) {
      setBatchState("error");
      setBatchMsg(t("msgNoTarget"));
      return;
    }
    setBatchState("working");
    setBatchProgress(0);
    setBatchMsg("");
    track("batch_convert_start", { files: list.length });
    const out: { name: string; bytes: Uint8Array }[] = [];
    const prusaSeen = new Set<PrusaNote>(); // each note once, however many files it applies to
    const retargetSeen = new Map<RetargetNote, string[]>(); // each note with the files it applies to
    const partsLost: string[] = []; // files whose holes, modifiers or support blockers were left out
    const settingsLost: string[] = []; // files with settings on a part, modifier or object left out
    const heightCode: string[] = []; // each file's own sentence: the heights differ
    const failed: string[] = [];
    const unclear: string[] = []; // of the failed: files whose fix the person can make themselves
    const unclearHeights: string[] = [];
    const lost: string[] = []; // of the failed: files whose converted copy would have missed an object
    const sliced: string[] = [];
    let cut = false; // a script of this page is gone: the rest wasn't tried
    for (let i = 0; i < list.length; i++) {
      setBatchProgress(i / list.length);
      setBatchMsg(t("batchProgress", { i: i + 1, n: list.length, name: list[i].name }));
      try {
        // For the printer chosen on the page (the U1 by default): U1-only options only for the U1.
        const r = await cleanThreeMFAsync(list[i], targetId, targetId === "u1" ? fileIndependentOpts() : {});
        out.push({ name: list[i].name.replace(/\.3mf$/i, "") + `.${batchSlug}.3mf`, bytes: new Uint8Array(await r.blob.arrayBuffer()) });
        for (const n of r.prusaNotes ?? []) prusaSeen.add(n);
        for (const n of r.retargetNotes ?? []) retargetSeen.set(n, [...(retargetSeen.get(n) ?? []), list[i].name]);
        if (r.heightCode) heightCode.push(`${list[i].name}: ${t(targetId === "current" ? "warnHeightCodeCurrent" : "warnHeightCode", { heights: shown.list(r.heightCode, 6), printer: MACHINES[targetId]?.name ?? "" })}`);
        heightCode.push(...gaveWay(list[i].name, r.ownStops));
        if (r.untranslated?.includes("part_kinds")) partsLost.push(list[i].name);
        if (r.untranslated?.includes("prusa_part_settings")) settingsLost.push(list[i].name);
        bumpConvertCount();
      } catch (e) {
        console.error("[batch]", list[i].name, e);
        // Every file after this one would fail the same way: hand over what is done and say to reload.
        if (isChunkLoadError(e as Error)) {
          cut = true;
          failed.push(...list.slice(i).map((f) => f.name));
          break;
        }
        failed.push(list[i].name);
        if (e instanceof ThreeMFError && e.code === "unclear_filaments") unclear.push(list[i].name);
        if (e instanceof ThreeMFError && e.code === "unclear_heights") unclearHeights.push(list[i].name);
        if (e instanceof ThreeMFError && e.code === "lost_parts") lost.push(list[i].name);
        if (e instanceof ThreeMFError && e.code === "already_sliced") sliced.push(list[i].name);
      }
    }
    const why = [[unclear, "msgUnclearFilaments"] as const, [unclearHeights, "msgUnclearHeights"] as const, [lost, "msgLostParts"] as const, [sliced, "msgAlreadySliced"] as const]
      .flatMap(([names, key]) => (names.length ? [`${names.join(", ")}: ${t(key)}`] : [])).concat(cut ? stale : []).join(" ");
    if (out.length === 0) {
      setBatchState("error");
      setBatchMsg(cut || unclear.length + unclearHeights.length + lost.length + sliced.length === failed.length ? why : [t("batchNoneConverted"), why].filter(Boolean).join(" "));
      return;
    }
    setBatchProgress(1);
    deliver(new Blob([zipFiles(out) as BlobPart]), `bedready-batch.${batchSlug}.zip`);
    track("convert_success", { ...acquisitionProps(), mode: targetId === "u1" ? "u1" : "retarget", profile: "batch", colors: 0, reduced: false });
    setBatchState("done");
    setBatchMsg(
      [
        failed.length ? t("batchDonePartial", { done: out.length, failed: failed.length, names: failed.join(", ") }) : t("batchDone", { count: out.length }),
        why,
        partsLost.length ? `${partsLost.join(", ")}: ${t("warnPartKinds")}` : "",
        settingsLost.length ? `${settingsLost.join(", ")}: ${t("warnPartSettings")}` : "",
        // Said without the names when it is true of every file.
        ...[...retargetSeen].map(([n, names]) => `${names.length === out.length ? "" : `${names.join(", ")}: `}${t(n, { printer: MACHINES[targetId]?.name ?? "" })}`),
        ...heightCode,
        ...[...prusaSeen].map((n) => t(n, { printer: MACHINES[targetId]?.name ?? "" })),
      ].filter(Boolean).join(" "),
    );
  }

  // OPTIONAL fallback: convert on our server. The in-browser path above is the default
  // (private, free, no upload). This only exists for files the browser can't handle — it
  // uploads the file, converts in memory on the server (nothing stored), and downloads the result.
  // Vercel refuses a request body over 4.5 MB before the route runs, so a bigger upload can only
  // fail — after the user agreed to send a model that may be paid or no-redistribution. Offer the
  // server only when it can actually take the file.
  // Never with filament-swap pauses: lib/server-fallback.ts says why.
  const serverCanTake = !!file && serverMayTake(file.size, swapPauses || bandSwap);
  const serverTooLarge = SERVER_FALLBACK && !!file && file.size > SERVER_UPLOAD_MAX_BYTES;
  // After a failure: only when it was the browser that gave up. The server runs the same converter and refuses the same files.
  const serverMayHelp = serverCanTake && memoryHelps && wanted === "u1" && !lostParts;
  const moreMemory = t((swapPauses || bandSwap) && wanted !== "stl" ? "moreMemorySwaps" : "moreMemory");

  async function serverConvert() {
    if (!file || !serverCanTake) return;
    const run = pickRun.current;
    setStatus("working");
    setProgress(null);
    setMessage(t("serverUploading"));
    setWarn("");
    setPrusaNotes([]);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const qs = new URLSearchParams({
        mode: profileMode,
        fullSpectrum: fullSpectrum ? "1" : "0",
        // Sent only when ticked, so a server that predates the option sees the request it always did.
        ...(keepVlhTower ? { vlhGuard: "keep-prime-tower" } : {}),
        // Same rule, for the choices added since: sent only when they differ from the default, so
        // the request is unchanged for everyone who didn't touch them.
        ...(nozzle !== U1_TESTED_NOZZLE ? { nozzle: String(nozzle) } : {}),
        ...(keepAllColours ? { keepAllColours: "1" } : {}),
        ...(filamentBrand !== "source" ? { filamentBrand: String(filamentBrand) } : {}),
        ...(highFlow && nozzle === U1_TESTED_NOZZLE ? { highFlow: "1" } : {}),
      });
      const send = async () => {
        const r = await fetch(`${convertApi("/api/convert")}?${qs}`, { method: "POST", body: fd });
        return { res: r, j: r.ok ? {} : ((await r.json().catch(() => null)) ?? {}) };
      };
      let { res, j } = await send();
      // The server converts one file at a time, and this one didn't get its turn. Once more by itself, then the person decides.
      if (j.code === "busy") {
        await new Promise((r) => setTimeout(r, 5000));
        if (run !== pickRun.current) return;
        ({ res, j } = await send());
      }
      if (!res.ok) {
        const refused = refusalKey(j.code);
        throw new Error(refused ? t(refused) : j.error || `Server returned ${res.status}.`);
      }
      const blob = await res.blob();
      if (run !== pickRun.current) return;
      const serverName = file.name.replace(/\.3mf$/i, "") + ".u1.3mf";
      deliver(blob, serverName);
      // Stage it, exactly as the in-browser path does. convert-handoff's own contract is "called the
      // moment a conversion produces A SINGLE DOWNLOADABLE FILE", and this produces the same artifact
      // the main path does — it just made it on the server because the file was too big for the tab.
      // Missing here meant the LARGEST files, the ones most worth having in a library, sent people to
      // an empty upload form to go and find it in their downloads folder.
      stageConvertedFile(new File([blob], serverName, { type: "model/3mf" }));
      track("convert_success", { ...acquisitionProps(), mode: "u1", profile: "server", colors: 0, reduced: false });
      bumpConvertCount();
      const notes = serverNotes(res.headers.get("X-BedReady-Notes"));
      setRespool(notes.some((n) => n.key === "warnRespool"));
      setSwapPlan([]);
      setDiff(null);
      setRemovedCount(0);
      setWarn(notes.map((n) => t(n.key, { printer: MACHINES.u1.name, ...(n.heights ? { count: n.heights.length, heights: shown.list(n.heights, 6) } : {}) })).join(" "));
      setStatus("done");
      setMessage(t("serverDone"));
    } catch (e) {
      if (run !== pickRun.current) return;
      console.error("[serverConvert]", e);
      trackFail("server", e);
      setStatus("error");
      setMessage(e instanceof Error ? e.message : t("serverFail"));
    }
  }

  async function toStl() {
    if (!file) return;
    const run = pickRun.current;
    setWanted("stl");
    setStatus("working");
    setProgress(null);
    setMessage(t("stlExtracting"));
    try {
      // Lazy-load the three-dependent STL exporter only when this rarely-used button is clicked, so
      // three.js stays out of the /convert initial bundle.
      const { threeMFToSTL } = await import("@/lib/convert-mesh");
      const stlBlob = await threeMFToSTL(file);
      if (run !== pickRun.current) return;
      const stlName = file.name.replace(/\.3mf$/i, "") + ".stl";
      deliver(stlBlob, stlName);
      // `design_files.file_type` accepts stl and /upload takes it, so this is a stageable single file
      // like the two above. The ZIP-producing paths (split, batch) are deliberately NOT staged: they
      // are archives of many parts, not one model, and /upload has nothing to do with them.
      stageConvertedFile(new File([stlBlob], stlName, { type: "model/stl" }));
      track("convert_success", { ...acquisitionProps(), mode: "stl" });
      bumpConvertCount();
      setStatus("done");
      setMessage(t("stlDone"));
    } catch (e) {
      if (run !== pickRun.current) return;
      trackFail("stl", e);
      setMemoryHelps(memoryMayHelp(e));
      setStatus("error");
      setMessage(isChunkLoadError(e as Error) ? stale : t("stlReadFail"));
    }
  }

  // Which palette slots the model actually uses. Prefer the preview mesh (knows exactly which are painted),
  // but FALL BACK to the analysis when there's no usable mesh — a big/failed preview (e.g. a 27MB painted
  // file whose preview is skipped) must NOT hide the colour count or the Full Spectrum option, since
  // analyzeThreeMF already knows it's an N-colour painted file.
  const usedStates =
    mesh && mesh.statesPresent.length
      ? Array.from(new Set([mesh.baseState, ...mesh.statesPresent])).filter((s) => s >= 1 && s <= mesh.palette.length)
      : analysis?.painted
        ? analysis.colors.map((_, i) => i + 1) // no mesh → treat every declared colour as used
        : [];
  // Each colour's share of the painted surface (mesh.usage is area per colour, not a face count).
  const totalUse = mesh ? mesh.usage.reduce((a, b) => a + (b ?? 0), 0) : 0;
  // A colour merged away prints as its slot's colour. Shown on its row and summed up under the list,
  // so a merge is never silent (a Lightbox user's black body merged into the picture's dark brown
  // and nothing on the page said so, 2026-11-30). Not in Full Spectrum, where extras are mixed.
  const printsAs = (i: number): string | null => {
    if (fullSpectrum || !mesh) return null;
    const into = slots[assign[i] ?? 0];
    return into && normalizeHex(into) !== normalizeHex(mesh.palette[i] ?? "") ? into : null;
  };
  const usedCount = usedStates.length; // colours actually used (not the full filament list)
  const colorKey = JSON.stringify([slots, assign, fullSpectrum, physical, customFS, customBases, mixOverrides, bandSwap]);
  // These name the U1, its 4 slots, its bed or Full Spectrum; for another printer they were wrong.
  const U1_ONLY_WARNINGS = new Set(["warnMixedFilaments", "warnOverFourByLayer", "warnOverFourMerge", "warnTooBig", "warnLayoutTooBig"]);
  // More colours than slots overall, but few enough on every plate: one file per plate keeps them all,
  // so that is offered first and the "colours will merge" warnings, true only of a whole-file
  // conversion, are dropped. U1 only, because the split export converts for the U1.
  const platesFit = useMemo(
    () => (targetId === "u1" && mesh && !mesh.skipped ? platesFitSlots(mesh, slotCount) : null),
    [mesh, targetId, slotCount],
  );
  const warnings = analysis
    ? convertWarnings(analysis, mesh ? usedCount : undefined)
        .filter((w) => targetId === "u1" || !U1_ONLY_WARNINGS.has(w.key))
        .filter((w) => !platesFit || (w.key !== "warnOverFourMerge" && w.key !== "warnOverFourByLayer"))
    : [];
  // Overhang advisory: recommend supports only when the geometry actually has steep unsupported faces.
  // The converter keeps the source file's own support setting (preserve mode) — this just tells the user
  // whether this particular model is likely to need them. Skipped when the preview mesh is unavailable.
  // A file is in play: the page stops being an argument for the converter and becomes the converter.
  const busy = !!(file || stlFile || stlSet);
  /** /convert?to=… opens with another printer chosen: the texts about the U1's slots and slicer would be wrong for it. */
  const otherPrinter = targetId !== "u1";
  /** The finished file's name, for the box at the top: it used to go on saying "choose an output below". */
  const converted = busy && status === "done" && result ? result.name : "";

  const overhang = useMemo(
    () => (mesh && !mesh.skipped && mesh.positions.length >= 9 ? mesh.overhang ?? overhangReport(mesh.positions) : null),
    [mesh],
  );

  // Vertical colour-banding: if the painted colours change only by height (every layer one colour), all of
  // them can print EXACTLY via a few filament-swap pauses instead of Full Spectrum's approximate mixing.
  // Only worth surfacing for >4 colours (≤4 already fit the 4 heads automatically) with ≤5 manual swaps.
  const bandPlan = useMemo(
    () =>
      mesh && !mesh.skipped && analysis?.painted && mesh.positions.length >= 9
        ? mesh.bands ?? detectColorBandsForMesh(mesh, mesh.baseState)
        : null,
    [mesh, analysis],
  );
  // Converting downloads the file at once, so what the swaps do to its own pauses is said by the option.
  const bandStops = useMemo(
    () => (mesh && bandPlan && analysis?.ownStops ? bandStopsPreview(bandPlan.bands, mesh.palette, mesh.baseState, analysis.ownStops, keepVlhTower,
      printedLayers(analysis.ownStops, u1NozzleVariant(nozzle), profileMode === "stamp", keepVlhTower), bandPlan.strays) : undefined),
    [mesh, bandPlan, analysis, keepVlhTower, nozzle, profileMode],
  );
  const bandable = !!bandPlan?.banded && bandPlan.colorCount > 4 && bandPlan.manualSwaps >= 1 && bandPlan.manualSwaps <= 5;
  const showBands = bandable && !!mesh && !analysis?.swapBlock && bandSpoolsStay(bandPlan!, mesh.baseState, analysis?.features ?? []);
  if (overhang) {
    warnings.push(
      overhang.needsSupport
        ? { level: "warn", key: "warnOverhangYes", params: { percent: Math.round(overhang.ratio * 100) } }
        : { level: "info", key: "warnOverhangNo" },
    );
  }

  // Bed-fit / oversize advisory, measured PER PLATE (see lib/fit.ts for why that matters — measuring
  // the whole file measures the layout, and told people with ordinary multi-plate projects that their
  // model was 454×516 mm). Two outcomes with two different fixes: a part bigger than the bed has to be
  // rescaled, a plate packed wider than the bed just has to be rearranged.
  // Measured against the printer the file is being converted FOR: a retarget to the 180 mm A1 mini used
  // to be checked against the U1's 270 mm bed, so a plate too big for it got no warning at all. (The
  // generic and keep-the-printer exports have no bed of their own; they keep the U1's, as before.)
  const bedMachine = targetId !== "u1" && targetId !== "current" && targetId !== "generic" ? MACHINES[targetId] : undefined;
  const bedX = bedMachine?.bed.x ?? U1_BUILD_MM, bedY = bedMachine?.bed.y ?? U1_BUILD_MM, bedZ = bedMachine?.bed.z ?? U1_BUILD_Z_MM;
  const fit = useMemo(
    // fitVerdict takes one XY limit; a rectangular bed is checked against its shorter side (as fit-check.ts).
    () => (mesh && !mesh.skipped && mesh.positions.length >= 9 ? fitVerdict(boxesOnly(mesh), Math.min(bedX, bedY), bedZ) : null),
    [mesh, bedX, bedY, bedZ],
  );
  if (fit) {
    const r = (v: number) => Math.round(v);
    const printer = bedMachine?.name ?? "Snapmaker U1";
    warnings.push(
      fit.kind === "part"
        ? {
            level: "warn",
            key: "warnTooBig",
            params: { x: r(fit.x), y: r(fit.y), z: r(fit.z), printer, bedX, bedY, maxZ: bedZ },
          }
        : { level: "warn", key: "warnLayoutTooBig", params: { x: r(fit.x), y: r(fit.y), printer, bedX, bedY } },
    );
  }

  // Preview can show all parts, a whole plate, or one part. viewMesh must be referentially stable
  // per (mesh, sel) so PaintPreview only rebuilds the scene when the selection actually changes.
  const hasGroups = !!mesh && (mesh.parts.length > 1 || mesh.plates.length > 1);
  const [selKind, selIdx] = (() => {
    const [k, n] = sel.split(":");
    return [k, n ? parseInt(n, 10) : -1] as [string, number];
  })();
  const viewMesh = useMemo((): PreparedMesh | null => {
    if (!mesh) return null;
    const only = (p: PreparedMesh["parts"][number]) => ({ ...mesh, positions: p.positions, faceState: p.faceState, normals: p.normals, extent: p.extent });
    const k = sel.split(":")[0];
    const i = parseInt(sel.split(":")[1] ?? "-1", 10);
    if (k === "part" && mesh.parts[i]) {
      return only(mesh.parts[i]);
    }
    if (k === "plate" && mesh.plates[i]) {
      const idxs = mesh.plates[i].partIndices;
      if (idxs.length === 1) {
        return only(mesh.parts[idxs[0]]);
      }
      let nv = 0, nf = 0;
      for (const j of idxs) { nv += mesh.parts[j].positions.length; nf += mesh.parts[j].faceState.length; }
      const positions = new Float32Array(nv), faceState = new Uint8Array(nf);
      const normals = idxs.every((j) => mesh.parts[j].normals) ? new Float32Array(nv) : undefined;
      let vo = 0, fo = 0;
      for (const j of idxs) {
        normals?.set(mesh.parts[j].normals!, vo);
        positions.set(mesh.parts[j].positions, vo); vo += mesh.parts[j].positions.length;
        faceState.set(mesh.parts[j].faceState, fo); fo += mesh.parts[j].faceState.length;
      }
      return { ...mesh, positions, faceState, normals, extent: normals && extentOfAll(idxs.map((j) => mesh.parts[j].extent ?? null)) };
    }
    return mesh; // "all"
  }, [mesh, sel]);
  const partLabel = (i: number) => {
    const n = mesh?.parts[i]?.name;
    return n ? `${t("partN", { n: i + 1 })} — ${n}` : t("partN", { n: i + 1 });
  };
  // ← / → step within the active grouping (plates or parts); disabled on "all".
  const cycle = (delta: number) => {
    if (!mesh) return;
    if (selKind === "plate") setSel(`plate:${(selIdx + delta + mesh.plates.length) % mesh.plates.length}`);
    else if (selKind === "part") setSel(`part:${(selIdx + delta + mesh.parts.length) % mesh.parts.length}`);
  };

  // A file was chosen but could not be opened (Dec 2026 review): the plate said "Ready — choose an output
  // below" over a "couldn't read" notice, with every option and Clean for U1 still live. Nothing that
  // acts on the file renders while this holds; the notice says why and what to do instead.
  const unopened = !!file && status === "error" && !analysis;
  const pageOld = status === "error" && message === old;
  const unreadable = unopened && message !== stale && !pageOld; // the file's own fault, as far as we know
  const usable = !!file && !unopened;

  return (
    <main className={`page-read py-10${mesh ? " tool-split" : ""}`}>
      <ToolTabs active="converter" />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: ldJson({
            "@context": "https://schema.org",
            "@type": "WebApplication",
            name: "BedReady 3MF → Snapmaker U1 Converter",
            url: absoluteUrl("/convert"),
            applicationCategory: "UtilitiesApplication",
            operatingSystem: "Web browser",
            offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
            description:
              `Free in-browser converter that gets multicolor .3mf files from MakerWorld, Bambu Studio, PrusaSlicer and Creality Print ready for the Snapmaker U1, with painted colors mapped to its 4 slots, or for ${OTHER_PRINTER_MODELS} other printers.`,
          }),
        }}
      />
      {/* ── THE PITCH, AND WHEN IT STOPS BEING THE PITCH ──────────────────────────────────────────
          Measured on the live site: the drop zone's top edge sat at 748px on a 1280×720 desktop and
          1076px on a 390×844 phone — a screen and a half of scrolling, past an eyebrow, a headline,
          a seven-line lede, a privacy block, a chip row, three tips and three numbered steps, before
          the tool appeared at all. Every one of those blocks argues that the converter is
          trustworthy and capable. None of them is as persuasive as the converter being visible.

          So the argument now sits BELOW the thing it is arguing for, and disappears entirely once a
          file is picked: after that the page is a tool, and the marketing above it is 750px the
          visitor has already read and already acted on, in front of every subsequent adjustment. */}
      {/* The tool-suite title block (Dec 2026, Figma 97:727): the same 32 px title and one-line promise
          on every tool page, before and after a file is picked. The long lede and the conversion
          count moved under the plate, into the reassurance below it, so the whole plate fits on a
          390×844 phone's first screen. */}
      <h1 className="text-[1.75rem] font-bold leading-tight text-fg sm:text-[2rem]">{t("title")}</h1>
      <p className="mt-1 text-[0.9375rem] text-fg-muted">{t("promise", { count: OTHER_PRINTER_MODELS })}</p>
      {/* The claim, shown (see BeforeAfter) — now BELOW the plate at every width. It used to sit
          above it from `sm` up; once the drop zone became the build plate, the plate is the picture
          the hero needed, and the figure in front of it only pushed it under the fold (its top edge
          was at 690px on a 1440×900 desktop). */}
      {/* The plate, and until a file is picked also the sources and the "Also on BedReady" list: beside the
          plate from `lg`, right under it below that (on a phone the browser's own bars leave ~660 px). One wrapper in both states, so the plate and
          its file input are never remounted. */}
      <div className={busy ? undefined : "measure-full lg:grid lg:grid-cols-[minmax(0,45rem)_minmax(13rem,1fr)] lg:grid-rows-[auto_1fr] lg:items-start lg:gap-x-10"}>
      <div
        role="button"
        tabIndex={0}
        // No aria-label: it overrode the visible text, so after a pick a screen reader still heard
        // "Choose or drop a file" while the box showed the file's name. The name now comes from the
        // content, which also follows the touch/desktop wording below.
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void pickMany(Array.from(e.dataTransfer.files ?? []));
        }}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        // The build plate (globals.css `.plate`). Dark in both themes, because the object is.
        data-over={dragOver || undefined}
        className={`plate mt-5 flex cursor-pointer flex-col items-center text-center ${busy ? "gap-3 px-6 pb-6 pt-5" : "gap-4 px-6 pb-8 pt-6 sm:gap-6 sm:pb-10"}`}
      >
        {!busy && <PlateCorners />}
        <PlateHeads />
        <div className={busy ? "min-w-0 max-w-full" : "mt-1 sm:mt-2"}>
          <p className={`font-semibold text-[#eeece6] ${busy ? "text-base" : "text-xl sm:text-2xl"}`} style={{ fontStretch: "112%" }}>
            {file ? file.name : stlFile ? stlFile.name : stlSet ? t("stlSetPlate", { name: stlSet.name, count: stlSet.parts.length }) : (
              <>
                {/* Nobody drags a file on a phone: say "tap" there. */}
                <span className="sm:hidden">{t("dropTitleTouch")}</span>
                <span className="hidden sm:inline">{t("dropTitle")}</span>
              </>
            )}
          </p>
          {/* dropSub ("or click to choose one") repeats the touch heading, so it is desktop-only. */}
          <p className={`mt-1.5 text-sm text-[#d2cec5] ${file || stlFile || stlSet ? "" : "hidden sm:block"}`}>{unreadable ? t("dropUnreadable") : unopened ? "" : converted ? (
            <span className="flex min-w-0 items-baseline justify-center gap-2">
              <span className="shrink-0 font-medium text-[#eeece6]">{t("dropConverted")}</span>
              <span className="min-w-0 truncate" dir="ltr">{converted}</span>
            </span>
          ) : file ? t("dropReady") : stlFile ? t("stlReady") : stlSet ? t("stlSetSub") : t("dropSub")}</p>
          {!file && !stlFile && !stlSet && (
            <p className="mt-4 text-balance text-xs text-[#a9a59b]">{t("dropHint")}</p>
          )}
        </div>
        <input ref={inputRef} type="file" accept=".3mf,.stl,.zip" multiple className="hidden" onChange={(e) => { void pickMany(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      </div>
      {/* The box is one big button, and a screen reader doesn't announce changes inside a button. */}
      <p role="status" className="sr-only">{converted ? `${t("dropConverted")}: ${converted}` : ""}</p>
      {!busy && (
        <>
          <AlsoHere className="mt-5 lg:col-start-2 lg:row-start-1 lg:row-span-2" />
          {/* Supported sources — trust strip. Brand names, not translated. */}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <span className="eyebrow">{t("worksWithLabel")}</span>
            {["MakerWorld", "Bambu Studio", "PrusaSlicer", "OrcaSlicer", "Creality Print"].map((n) => (
              <span key={n} className="rounded-full border border-line px-2.5 py-0.5 text-xs text-fg-muted">
                {n}
              </span>
            ))}
          </div>
        </>
      )}
      </div>

      {/* ── THE REASSURANCE, BELOW THE ACTION ───────────────────────────────────────────────────
          Same words as before, laid out on the full grid (Figma: "Converter — Desktop"): the sources
          it reads, the three-step sequence under a filament stripe, the privacy claim beside the
          before/after figure, then the other ways in as ruled rows. All of it disappears once a file
          is picked — after that the page is a tool. */}
      {!busy && (
        <>
          {/* The lede and the count, moved here from beside the title (tool-suite template, Dec 2026). */}
          <div className="measure-full mt-8 lg:flex lg:items-start lg:justify-between lg:gap-12">
            <p className="max-w-2xl text-base leading-relaxed text-fg-muted">{t(otherPrinter ? "introOther" : "intro")}</p>
            <ConvertCount className="mt-3 shrink-0 text-sm font-medium tabular-nums text-fg-subtle lg:mt-1" />
          </div>

          {/* A real sequence (drop → convert → open), so numbered — under a stripe of the four slot
              colours, which is the whole conversion in one line: four filaments, in order. */}
          <section className="measure-full mt-20 sm:mt-28">
            <div className="brand-rule" aria-hidden />
            <ol className="mt-7 grid gap-8 sm:grid-cols-3 sm:gap-12">
              {[t("howStep1"), t("howStep2"), t(otherPrinter ? "howStep3Other" : "howStep3")].map((step, i) => (
                <li key={i} className="flex gap-4 sm:block">
                  <span className="block text-2xl font-bold tabular-nums text-fg sm:text-3xl" style={{ fontStretch: "125%" }}>
                    {i + 1}
                  </span>
                  <p className="text-base leading-relaxed text-fg-muted sm:mt-3 sm:text-lg">{step}</p>
                </li>
              ))}
            </ol>
          </section>

          <section className="measure-full mt-20 grid items-center gap-10 sm:mt-28 lg:grid-cols-[minmax(0,1fr)_28rem] lg:gap-16">
            <div>
              <h2 className="text-3xl font-bold leading-[1.06] text-fg sm:text-5xl">{t("privacyBadge")}</h2>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-fg-muted sm:text-lg">{t("privacyDetail")}</p>
              {/* The evidence for the sentence above it. `COMPETITIVE-2026-08.md` §3.1 ranks "say
                  'nothing is uploaded' louder" as the highest-ratio item in that document;
                  `SPLIT-DECISION-2026-08.md` calls open source "the loudest available version of that,
                  because it is the only one a sceptic can verify". It states the claim in the form the
                  README states it: there IS a server fallback, it is a button, and saying so here is
                  the difference between a claim and a checkable one. */}
              <p className="mt-4 max-w-xl text-base leading-relaxed text-fg-subtle">
                {t.rich("privacySource", {
                  link: (c) => (
                    <a
                      href={SOURCE_REPO_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-violet-300 hover:underline"
                    >
                      {c}
                    </a>
                  ),
                })}
              </p>
              {/* The claim above, checkable live: every request this page has sent, with its size. */}
              <EgressPanel className="mt-6 max-w-xl" />
            </div>
            <BeforeAfter />
          </section>

          <div className="mt-12 space-y-2 text-base leading-relaxed text-fg-subtle">
            <p>{t("livePreview")}</p>
            <p>{t("targetsNote")}</p>
            <p>
              {t.rich("tip", {
                link: (c) => (
                  <Link href="/extension" className="text-violet-300 hover:underline">{c}</Link>
                ),
              })}
            </p>
            <p>
              {t.rich("claudeBuildsGuide", {
                link: (c) => (
                  <a href={claudeBuildsGuideUrl(locale)} target="_blank" rel="noopener" className="text-violet-300 hover:underline">{c}</a>
                ),
              })}
            </p>
          </div>

        </>
      )}

      {/* The other ways in, as ruled rows rather than two tinted cards. Idle only; the single-file
          flow is untouched. */}
      {status === "idle" && !file && !stlFile && !stlSet && (
        <div className="measure-full mt-16 border-b border-line sm:mt-20">
          <section className="grid items-center gap-3 border-t border-line py-6 sm:grid-cols-[18rem_minmax(0,1fr)_auto] sm:gap-10">
            <h2 className="text-lg font-semibold text-fg">{t("batchTitle")}</h2>
            <div>
              <p className="max-w-xl text-sm leading-relaxed text-fg-muted">{t("batchDesc")}</p>
              <p className="mt-1.5 text-xs text-fg-subtle">{t("batchNote")}</p>
              {prusaPickFirst(MACHINES[targetId]) && (
                <p className="mt-1.5 max-w-xl text-xs text-fg-muted">{t("warnPrusaPickFirst", { printer: MACHINES[targetId].name })}</p>
              )}
              {MACHINES[targetId] && !canTarget(MACHINES[targetId]) && (
                <p className="notice notice-warn mt-2 max-w-xl">{MACHINES[targetId].name}: {t("msgNoTarget")}</p>
              )}
              {batchState === "working" && (
                <div className="mt-3">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                    <div className="h-full bg-violet-600 transition-all" style={{ width: `${Math.round(batchProgress * 100)}%` }} />
                  </div>
                  <p className="mt-2 text-xs text-fg-muted">{batchMsg}</p>
                </div>
              )}
              <WorkerLate busy={batchState === "working"} />
              {batchState === "done" && <p className="mt-3 text-xs font-medium text-green-300">{batchMsg}</p>}
              {batchState === "error" && <p role="alert" className="mt-3 text-xs font-medium text-red-300">{batchMsg}</p>}
            </div>
            <button
              onClick={() => batchRef.current?.click()}
              disabled={batchState === "working"}
              className="btn-secondary btn-md shrink-0 justify-self-start sm:justify-self-end"
            >
              {batchState === "working" ? t("batchConverting") : t("batchChoose")}
            </button>
            <input
              ref={batchRef}
              type="file"
              accept=".3mf"
              multiple
              className="hidden"
              onChange={(e) => {
                const fs = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = ""; // allow re-picking the same set
                if (fs.length) batchConvert(fs);
              }}
            />
          </section>
          <section className="grid items-center gap-3 border-t border-line py-6 sm:grid-cols-[18rem_minmax(0,1fr)_auto] sm:gap-10">
            <h2 className="text-lg font-semibold text-fg">{t("photoCtaTitle")}</h2>
            <p className="max-w-xl text-sm leading-relaxed text-fg-muted">{t("photoCtaBody")}</p>
            <Link href="/image" className="btn-secondary btn-md shrink-0 justify-self-start sm:justify-self-end">
              {t("photoCtaOpen")}
            </Link>
          </section>
        </div>
      )}

      {stlSet && (
        <section className="mt-6 rounded-lg border border-line bg-surface-2 p-5" aria-labelledby="stl-set-title">
          <h2 id="stl-set-title" className="text-sm font-semibold text-fg">{t("stlSetTitle")}</h2>
          {stlSet.leftOut.length > 0 && (
            <p className="notice notice-warn mt-3"><NoticeIcon level="warn" /><span>{t("stlSetLeftOut", { max: STL_SET_LIMITS.files, count: stlSet.leftOut.length, names: stlSet.leftOut.join(", ") })}</span></p>
          )}
          <ul className="mt-3 space-y-2">
            {stlSet.parts.map((p, i) => (
              <li key={i} className="flex flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-sm text-fg">{p.name}.stl</span>
                <span role="radiogroup" aria-label={t("stlSetSlotFor", { name: p.name })} className="flex gap-1.5">
                  {[0, 1, 2, 3].map((h) => (
                    <button
                      key={h}
                      type="button"
                      role="radio"
                      aria-checked={stlSet.heads[i] === h}
                      onClick={() => setStlSet({ ...stlSet, heads: stlSet.heads.map((x, j) => (j === i ? h : x)) })}
                      className={`flex items-center gap-1.5 rounded-lg border bg-surface px-2 py-1 text-xs text-fg ${stlSet.heads[i] === h ? "border-fg border-2" : "border-line"}`}
                    >
                      <span aria-hidden="true" className="h-3 w-3 rounded-full border border-line" style={{ background: STL_SET_SLOTS[h] }} />
                      T{h + 1}
                    </button>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-4">
            <p className="text-sm font-medium text-fg-muted">{t("stlSetArrange")}</p>
            <div role="group" aria-label={t("stlSetArrange")} className="mt-2 inline-flex flex-wrap rounded-lg border border-line bg-surface-2 p-1 text-sm">
              {(["keep", "row"] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  aria-pressed={stlSet.arrange === a}
                  onClick={() => setStlSet({ ...stlSet, arrange: a })}
                  className={`rounded-lg px-3 py-1.5 ${stlSet.arrange === a ? "bg-violet-600 text-on-accent" : "text-fg-muted hover:text-fg"}`}
                >
                  {a === "keep" ? t("stlSetKeep") : t("stlSetRow")}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-fg-subtle">{t("stlSetHint")}</p>
          </div>
          <button onClick={combineStlSet} className="btn-primary btn-md mt-4">{t("stlSetCombine")}</button>
        </section>
      )}

      {stlFile && (
        <section className="mt-6 rounded-lg border border-line bg-surface-2 p-5">
          <h2 className="text-sm font-semibold text-fg">{t("stlTitle")}</h2>
          <p className="mt-1 text-sm text-fg-muted">{t("stlNote")}</p>
          <button
            onClick={wrapStl}
            className="btn-primary btn-md mt-4"
          >
            {t("stlConvert")}
          </button>
          <p className="mt-3 text-xs text-fg-subtle">{t("stlNext")}</p>
        </section>
      )}

      {meshLoading && (
        <div className="mt-4 flex items-center gap-2 text-sm text-fg-muted">
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-violet-400 border-t-transparent" />
          {t("readingColors")} <span className="text-fg-subtle">{t("readingLocal")}</span>
        </div>
      )}
      <WorkerLate busy={meshLoading} />
      {/* A file that couldn't be READ fails here, right where the spinner was — not 900 lines further
          down. `!analysis` distinguishes it from a later conversion error, which still reports below
          next to the output buttons it belongs to, so the message is never shown twice. */}
      {pageOld && <PageIsOld />}
      {status === "error" && !analysis && !pageOld && (
        <div role="alert" className={`notice mt-4 ${unreadable ? "notice-error" : "notice-warn"}`}>
          <NoticeIcon level={unreadable ? "error" : "warn"} />
          <div className="min-w-0">
            <p className={unreadable ? "font-semibold text-fg" : ""}>{message}</p>
            {unreadable && readError === "unreadable" && <p className="mt-1">{t("readFailNext")}</p>}
            {unreadable && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={() => inputRef.current?.click()} className="btn-secondary btn-sm">
                  {t("chooseAnother")}
                </button>
                {readError === "unreadable" && reportSent !== "done" && (
                  <button
                    onClick={() => sendFailingFile("read-error")}
                    disabled={reportSent === "sending"}
                    className="btn-secondary btn-sm"
                  >
                    {reportSent === "sending" ? t("reportSendingCap") : t("sendUsFileFix")}
                  </button>
                )}
              </div>
            )}
            {unreadable && readError === "unreadable" && (
              <p role="status" className="mt-2 text-xs text-fg-subtle">{reportSent === "done" ? t("reportSentFix") : reportSent === "failed" ? t("reportFailed") : t("sendFileDebugNote")}</p>
            )}
          </div>
        </div>
      )}
      {plateOptions && plateOptions.length > 1 && (
        <section className="mt-4 rounded-lg border border-violet-400/30 bg-violet-400/[0.06] p-5">
          <h2 className="font-semibold text-fg">{t("platePickTitle", { count: plateOptions.length })}</h2>
          <p className="mt-1 text-sm text-fg-muted">{t("platePickBody")}</p>
          {plateOptions.some((pl) => pl.bytes > HEAVY_PLATE) && (
            <p className="mt-2 text-xs text-amber-300">{t("plateHeavyNote")}</p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {plateOptions.map((pl) => (
              <button
                key={pl.index}
                onClick={() => convertPlate(pl)}
                disabled={plateBusy !== null}
                className="rounded-lg border border-line bg-surface px-4 py-2 text-sm text-fg transition hover:bg-surface-3 disabled:opacity-50"
                // The two spans are only separated visually (ml-2), so the accessible name runs them
                // together: plate 1 at 2 MB announced as "Plate 12 MB", which reads as plate 12. An
                // explicit label keeps the number and the size distinct for anyone not seeing the gap.
                aria-label={`${t("plateN", { index: pl.index })} — ${(pl.bytes / 1048576).toFixed(0)} MB`}
              >
                <span className="font-semibold">{t("plateN", { index: pl.index })}</span>
                <span className={`ml-2 text-xs ${pl.bytes > HEAVY_PLATE ? "text-amber-300" : "text-fg-subtle"}`}>
                  {plateBusy === pl.index ? t("plateExtracting") : `${(pl.bytes / 1048576).toFixed(0)} MB`}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      {previewNote && (
        <p className="notice notice-info mt-4">
          {previewNote}
        </p>
      )}

      {/* The printer comes first: it decides how many slots the colours below are reduced to, and
          which mixing option exists at all. It sat under the slot editor, so a choice made last
          silently re-did everything above it.
          Target-printer picker. Default = Snapmaker U1 so every existing flow is unchanged. Same-ecosystem
          printers keep their settings (the file's profile is retargeted); other ecosystems are saved as a
          clean Generic 3MF you assign to that printer in its own slicer. */}
      {usable && (() => {
        const srcFam = analysis?.flavour ? configFamily(analysis.flavour) : null;
        const keeps = RETARGET_MACHINES.filter((m) => srcFam !== null && configFamily(m.flavour) === srcFam);
        // Bambu/Orca → Prusa is no longer a Generic 3MF: it is a PrusaSlicer project with the painting on
        // the right tools (lib/prusa-project.ts). Its own group, so the "saved as Generic" label is not
        // stuck to the printers it is no longer true of.
        const prusaProject = RETARGET_MACHINES.filter((m) => srcFam === "bbl" && configFamily(m.flavour) === "prusa" && !!m.printerSettingsId);
        const others = RETARGET_MACHINES.filter((m) => !keeps.includes(m) && !prusaProject.includes(m));
        const chosen = targetId !== "u1" ? MACHINES[targetId] : undefined;
        // Filaments moved to other tools: the same printer's settings go too (convert.ts, `reduced`).
        const moved = !!chosen && ((analysis?.colors.length ?? 0) > chosen.toolheads || ((analysis?.encoding !== "painted" || !!mesh) && assign.some((a, i) => a !== i)));
        const pickPrusaFirst = prusaPickFirst(chosen, analysis, moved);
        const chosenSame = chosen && srcFam !== null && configFamily(chosen.flavour) === srcFam;
        const chosenProject = chosen ? prusaProject.includes(chosen) : false;
        return (
          <div className="mt-6 rounded-lg border border-line bg-surface-2 p-5">
            <label htmlFor="target-printer" className="text-sm font-semibold text-fg">{t("targetPrinterLabel")}</label>
            <select
              id="target-printer"
              value={targetId}
              onChange={(e) => changeTarget(e.target.value as CleanTarget)}
              className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg"
            >
              <option value="u1">{t("targetU1Default")}</option>
              {/* Chosen by a link or a saved preset, and not on offer: shown, so the select says what is chosen. */}
              {chosen && !canTarget(chosen) && <option value={chosen.id} disabled>{chosen.name}</option>}
              {keeps.length > 0 && (
                <optgroup label={t("targetKeepGroup")}>
                  {keeps.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </optgroup>
              )}
              {prusaProject.length > 0 && (
                <optgroup label={t("targetPrusaProjectGroup")}>
                  {prusaProject.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </optgroup>
              )}
              {others.length > 0 && (
                <optgroup label={t("targetGenericGroup")}>
                  {others.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </optgroup>
              )}
            </select>
            {chosen && !canTarget(chosen) && <p className="notice notice-warn mt-2">{t("msgNoTarget")}</p>}
            {chosen && canTarget(chosen) && (
              <p className="mt-2 text-xs text-fg-subtle">
                {chosenSame && pickPrusaFirst
                  ? t("targetPrusaProjectNote", { name: chosen.name })
                  : chosenSame
                  ? t("targetKeepNote", { name: chosen.name })
                  : chosenProject
                    ? t("targetPrusaProjectNote", { name: chosen.name })
                    : t("targetGenericNote", { name: chosen.name })}
              </p>
            )}
            {chosen && (chosenSame || chosenProject) && pickPrusaFirst && (
              <p className="notice notice-info mt-2">{t("warnPrusaPickFirst", { printer: chosen.name })}</p>
            )}
            {chosen && analysis?.prusaStale && configFamily(chosen.flavour) === "prusa" && (
              <p className="notice notice-warn mt-2">{t("warnPrusaStale")}</p>
            )}
            {chosen && chosenProject && chosen.prusaColorMix && (
              <div className="mt-3 rounded-lg border border-line bg-surface p-3">
                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    checked={colorMix}
                    onChange={(e) => {
                      setColorMix(e.target.checked);
                      if (e.target.checked) setCompareView(true);
                    }}
                    className="mt-0.5 h-4 w-4 accent-violet-500"
                  />
                  <span className="text-sm font-medium text-fg">{t("colorMixLabel")}</span>
                </label>
                <p className="mt-1 ps-6 text-xs text-fg-subtle">{t("colorMixHint")}</p>
                {mixPlan && (
                  <p className="mt-1 ps-6 text-xs text-violet-300" aria-live="polite">
                    {t("colorMixCount", { count: mixPlan.map.filter((m) => m >= slotCount).length })}
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Fallback when the live preview couldn't load (a very large painted file OOMs the preview worker):
          still surface the color count + Full Spectrum, driven by the lightweight analysis. Conversion
          reads the full file, and `physical` is seeded from the analysis, so Full Spectrum still works. */}
      {!mesh && analysis?.painted && usedCount > 4 && (
        <section className="mt-6 rounded-lg border border-line bg-surface-2 p-5">
          <h2 className="text-sm font-semibold text-fg">{t("previewHeader", { count: usedCount })}</h2>
          <p className="mt-1 text-xs text-fg-muted">
            {t("previewTooLargeDesc")}
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {(analysis.colors ?? []).map((c, i) => (
              <span key={i} className="h-6 w-6 rounded border border-line" style={{ background: c }} title={c} />
            ))}
          </div>
          {fsAllowed && (
          <label className="mt-4 flex cursor-pointer items-start gap-2 text-sm text-fg-muted">
            <input
              type="checkbox"
              checked={fullSpectrum}
              onChange={(e) => { setFullSpectrum(e.target.checked); if (e.target.checked) { setCustomFS(false); setBandSwap(false); } }}
              className="mt-0.5 h-4 w-4 accent-violet-500"
            />
            <span>
              <span className="font-medium text-fg">{t("fsLabel")}</span> {t("fsDesc1")}
              <span className="ml-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-xs text-amber-200">{t("experimental")}</span>
              <span className="mt-1 block text-xs text-fg-subtle">{t("fsDesc2")}</span>
            </span>
          </label>
          )}
          {fullSpectrum && mixMatches && (() => {
            const bad = mixMatches.filter((m, i) => m && !physical.includes(i) && m.deltaE > 12).length;
            if (!bad) return null;
            return (
              <p className="mt-3 rounded-lg border border-red-400/25 bg-red-400/[0.07] px-3 py-2 text-xs leading-relaxed text-red-200">
                <strong className="text-red-100">Full Spectrum can&apos;t reproduce {bad} of these colors.</strong> Mixing can&apos;t
                make a color that isn&apos;t one of the 4 loaded heads, so a saturated set like this (distinct reds/greens/blues) shifts
                a lot. Full Spectrum suits blended palettes (skin tones, gradients) — not distinct primaries.
              </p>
            );
          })()}
        </section>
      )}

      {/* Live colored preview + (when >4 colors) per-color slot mapping */}
      {mesh && (
        // `tool-aside`: from 80rem up the preview leaves the settings column and stays in view beside
        // it (globals.css, "The tool split").
        <section className="tool-aside mt-6 rounded-lg border border-line bg-surface-2 p-5">
          <h2 className="text-sm font-semibold text-fg">
            {usedCount > slotCount
              ? targetId !== "u1" && MACHINES[targetId]
                ? t("previewHeaderTarget", { count: usedCount, slots: slotCount, name: MACHINES[targetId].name })
                : t("previewHeader", { count: usedCount })
              : t("previewHeaderShort")}
          </h2>
          <p className="mt-1 text-xs text-fg-muted">
            {usedCount > slotCount ? t("previewNoteReduce") : t("previewNoteNormal")}
          </p>

          {hasGroups && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                onClick={() => cycle(-1)}
                disabled={selKind === "all"}
                className="rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-sm text-fg transition hover:bg-surface-3 disabled:opacity-40"
                aria-label={t("viewPrev")}
              >
                ←
              </button>
              <select
                value={sel}
                onChange={(e) => setSel(e.target.value)}
                aria-label={t("viewSelect")}
                className="min-w-0 flex-1 rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm text-fg"
              >
                <option value="all" className="bg-surface">
                  {t("viewAll", { count: mesh.parts.length })}{mesh.plates.length > 1 ? ` · ${t("platesCount", { count: mesh.plates.length })}` : ""}
                </option>
                {mesh.plates.length > 1 && (
                  <optgroup label={t("byPlate")}>
                    {mesh.plates.map((pl, i) => (
                      <option key={i} value={`plate:${i}`} className="bg-surface">
                        {t("plateN", { index: i + 1 })}{pl.name ? ` — ${pl.name}` : ""} ({t("partsCount", { count: pl.partIndices.length })})
                      </option>
                    ))}
                  </optgroup>
                )}
                {mesh.parts.length > 1 && (
                  <optgroup label={t("individualParts")}>
                    {mesh.parts.map((_, i) => (
                      <option key={i} value={`part:${i}`} className="bg-surface">{partLabel(i)}</option>
                    ))}
                  </optgroup>
                )}
              </select>
              <button
                onClick={() => cycle(1)}
                disabled={selKind === "all"}
                className="rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-sm text-fg transition hover:bg-surface-3 disabled:opacity-40"
                aria-label={t("viewNext")}
              >
                →
              </button>
              <span className="text-xs text-fg-subtle">
                {selKind === "plate"
                  ? t("viewPlate", { n: selIdx + 1, total: mesh.plates.length })
                  : selKind === "part"
                    ? t("viewPart", { n: selIdx + 1, total: mesh.parts.length })
                    : t("partsCount", { count: mesh.parts.length })}
              </span>
            </div>
          )}

          <div className="mt-4">
            <label className="mb-2 inline-flex min-h-6 cursor-pointer items-center gap-2 text-xs text-fg-muted">
              <input
                type="checkbox"
                checked={compareView}
                onChange={(e) => setCompareView(e.target.checked)}
                className="h-3.5 w-3.5 accent-violet-500"
              />
              {t("compareToggle")}
            </label>
            {viewMesh &&
              (compareView ? (
                <PaintPreview
                  mesh={viewMesh}
                  colorForState={printedColorForState}
                  compareColorForState={originalColorForState}
                  labels={[t("compareOriginal"), t("comparePrinted")]}
                  colorKey={colorKey}
                  label={t("preview3dLabel")}
                />
              ) : (
                <PaintPreview mesh={viewMesh} colorForState={colorForState} colorKey={colorKey} label={t("preview3dLabel")} />
              ))}
          </div>

          {/* 4 slot editors. In Full Spectrum the slots ARE the physical heads (from `physical`); their
              colors come from the model and only their order is editable. Otherwise they're the 4
              reduced slot colors, editable and reorderable. */}
          {(() => {
            // Mode-aware view of the 4 slots: {color, editable} per slot, plus a length for bounds.
            const fsColors = physical.map((pi) => mesh.palette[pi] ?? "#888888");
            const view = fullSpectrum ? fsColors : slots;
            const last = view.length - 1;
            // Column count: Full Spectrum is always the U1's 4 physical heads; the plain editor follows the
            // selected target's slot count. Class names must be literal for Tailwind — toolheads are 4, 5 or 8,
            // so 4-slot targets keep the exact "grid-cols-4" they render today. The 5-slot case drops to 3
            // columns on mobile so the pickers/buttons stay tappable instead of cramming 5 across a phone.
            const cols = fullSpectrum ? 4 : slotCount;
            // 8 (CORE One INDX 8T): one row of eight from sm up, two rows of four on a phone.
            const gridColsClass = cols >= 8 ? "grid-cols-4 sm:grid-cols-8" : cols >= 5 ? "grid-cols-3 sm:grid-cols-5" : "grid-cols-2 min-[24rem]:grid-cols-4"; // under 384 px four columns are narrower than their two arrows
            const move = (i: number, dir: -1 | 1) => (fullSpectrum ? movePhysical(i, dir) : moveSlot(i, dir));
            return (
              <>
                <div className={`mt-5 grid ${gridColsClass} gap-3`}>
                  {view.map((c, i) => (
                    <label key={i} className="flex flex-col items-center gap-1 text-xs text-fg-muted">
                      {t("slot", { n: i + 1 })}
                      {slotPlates[i]?.length > 0 && (
                        <span className="text-xs font-normal leading-tight text-violet-300">
                          {t("slotPlates", { count: slotPlates[i].length, list: slotPlates[i].join(", ") })}
                        </span>
                      )}
                      {/* A slot no colour maps to is padded to #FFFFFF, which on screen is a white
                          swatch — indistinguishable from "load white filament here". Say so instead.
                          `assign` is the colour→slot mapping and moveSlot remaps it, so this stays
                          correct after a reorder; Full Spectrum uses all four heads by definition. */}
                      {!fullSpectrum && assign.length > 0 && !assign.includes(i) && (
                        <span className="text-xs font-normal leading-tight text-fg-subtle">
                          {t("slotUnused")}
                        </span>
                      )}
                      <input
                        type="color"
                        value={c}
                        disabled={fullSpectrum}
                        onChange={(e) => {
                          if (fullSpectrum) return;
                          setSlots(slots.map((s, j) => (j === i ? e.target.value.toUpperCase() : s)));
                          setTouched((prev) => (prev.includes(i) ? prev : [...prev, i]));
                          setSpoolMatch(null);
                        }}
                        title={fullSpectrum ? t("mainColorTitle") : undefined}
                        aria-label={t("slotColorLabel", { n: i + 1 })}
                        className="h-9 w-full cursor-pointer rounded-lg border border-line bg-transparent disabled:cursor-default"
                      />
                      {/* The glyphs mirror in RTL. `move(i, -1)` moves a swatch toward index 0,
                          which renders on the RIGHT in Arabic — so an un-mirrored ◀ points away from
                          where the swatch is about to go. */}
                      <span className="flex justify-center gap-1 [&_button]:rtl:-scale-x-100">
                        <button
                          onClick={() => move(i, -1)}
                          disabled={i === 0}
                          title={t("movePrev")}
                          aria-label={t("movePrev")}
                          className="icon-btn"
                        >
                          ◀
                        </button>
                        <button
                          onClick={() => move(i, 1)}
                          disabled={i === last}
                          title={t("moveNext")}
                          aria-label={t("moveNext")}
                          className="icon-btn"
                        >
                          ▶
                        </button>
                      </span>
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-xs text-fg-subtle">
                  {fullSpectrum
                    ? t("reorderHintFs")
                    : t("reorderHintNormal")}
                </p>
                {/* ── PRINT WITH WHAT IS LOADED ─────────────────────────────────────────────────
                    The slots above are proposed FROM the model. This runs the other way: the printer
                    is already loaded, so make the file fit it. Set each slot to the spool that is in
                    it (by hand, or from My Filaments below) and every model colour goes to the
                    nearest one. See lib/spool-match.ts. */}
                {!fullSpectrum && !bandSwap && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => {
                        const r = matchToSpools(palette, slots, loadedSlots);
                        setAssign(r.map);
                        setSpoolMatch({ count: palette.length, far: r.far.length });
                        setCompareView(true);
                      }}
                    >
                      {t("matchSpools")}
                    </button>
                    <span className="text-xs text-fg-subtle">{t("matchSpoolsHint")}</span>
                  </div>
                )}
                {!fullSpectrum && spoolMatch && (
                  <p
                    className={`mt-2 text-xs ${spoolMatch.far ? "text-amber-200" : "text-emerald-300"}`}
                    aria-live="polite"
                  >
                    {spoolMatch.far
                      ? t(fsAllowed ? "spoolsFar" : MACHINES[targetId]?.prusaColorMix ? "spoolsFarColorMix" : "spoolsFarPlain", { far: spoolMatch.far, count: spoolMatch.count })
                      : t("spoolsMatched", { count: spoolMatch.count })}
                  </p>
                )}
                {/* The same inventory the Full Spectrum picker uses. Here "load" puts the closest
                    distinct spools in the slots, then matches every colour to them. */}
                {!fullSpectrum && !bandSwap && (
                  <MyFilaments
                    targets={slots.map((hex, index) => ({ index, hex }))}
                    onApply={(picks) => {
                      const next = slots.map((hex, i) => picks[i] ?? hex);
                      setSlots(next);
                      const nowTouched = [...new Set([...touched, ...Object.keys(picks).map(Number)])];
                      setTouched(nowTouched);
                      const r = matchToSpools(palette, next, next.map((_, i) => assign.includes(i) || nowTouched.includes(i)));
                      setAssign(r.map);
                      setSpoolMatch({ count: palette.length, far: r.far.length });
                      setCompareView(true);
                    }}
                  />
                )}
              </>
            );
          })()}

          {/* Vertical colour-banding advisory: exact colours via a few filament swaps beat Full Spectrum
              mixing when the model's colors change only by height. Detected from the painted mesh. */}
          {showBands && mesh && bandPlan && (
            <div className="mt-5 rounded-lg border border-emerald-400/25 bg-emerald-400/[0.06] p-4">
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={bandSwap}
                  onChange={(e) => { setBandSwap(e.target.checked); if (e.target.checked) { setFullSpectrum(false); setCustomFS(false); } }}
                  className="mt-0.5 h-4 w-4 accent-emerald-500"
                />
                <span className="text-sm font-medium text-emerald-100">
                  {t("bandTitle", { colors: bandPlan.colorCount, swaps: bandPlan.manualSwaps })}{" "}
                  <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-xs text-amber-200">{t("experimental")}</span>
                </span>
              </label>
              <p className="mt-1 ps-6 text-xs text-emerald-200">
                {t.rich("bandBody", { bands: bandPlan.bands.length, swaps: bandPlan.manualSwaps, b: (c) => <strong>{c}</strong> })}
              </p>
              {bandSwap && ownStopLines(bandStops).length > 0 && (
                <p role="status" className="notice notice-warn mt-3"><NoticeIcon level="warn" /><span>{ownStopLines(bandStops).join(" ")}</span></p>
              )}
              {bandSwap && bandPlan.manualSwaps > 0 && mesh.plates.length > 1 && <p className="mt-3 text-xs font-medium text-emerald-100">{t("warnRespool")}</p>}
              <ol className="mt-3 space-y-1 text-xs text-fg-muted">
                {bandPlan.bands.map((b, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="h-4 w-4 shrink-0 rounded border border-line" style={{ background: mesh.palette[b.state - 1] ?? "#888888" }} />
                    <span className="w-24 shrink-0 tabular-nums text-fg-muted">{t("bandRange", { from: shown.n(b.z0, 1), to: shown.n(b.z1, 1) })}</span>
                    <span dir="ltr" className="text-fg-subtle">{mesh.palette[b.state - 1] ?? "?"}</span>
                    {i < 4 ? (
                      <span className="ms-auto text-fg-subtle">{t("bandPreload")}</span>
                    ) : (
                      <span className="ms-auto rounded bg-amber-400/15 px-1 text-amber-200">{t("bandPause", { height: shown.n(b.z0, 1) })}</span>
                    )}
                  </li>
                ))}
              </ol>
              <p className="mt-2 text-xs text-fg-subtle">
                {t("bandNote")}
              </p>
            </div>
          )}

          {/* Custom-palette Full Spectrum (e.g. CMYK) — reproduce the model's colors as mixes of your OWN
              loaded filaments, at ANY color count. Mutually exclusive with the >4 palette-mixing below. */}
          {analysis?.painted && fsAllowed && (
            <div className="mt-5 rounded-lg border border-line bg-surface-2 p-4">
              <label className="flex cursor-pointer items-start gap-2 text-sm text-fg-muted">
                <input
                  type="checkbox"
                  checked={customFS}
                  onChange={(e) => { setCustomFS(e.target.checked); if (e.target.checked) { setFullSpectrum(false); setBandSwap(false); } }}
                  className="mt-0.5 h-4 w-4 accent-violet-500"
                />
                <span>
                  <span className="font-medium text-fg">{t("customFsLabel")}</span>
                  <span className="ml-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-xs text-amber-200">{t("experimental")}</span>
                  <span className="mt-1 block text-xs text-fg-subtle">{t("customFsDesc")}</span>
                </span>
              </label>
              {customFS && (
                <>
                  <p className="mt-3 text-xs text-fg-muted">{t("customFsSetLabel")}</p>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {customBases.map((hex, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <input
                          type="color"
                          value={/^#[0-9a-fA-F]{6}$/.test(hex) ? hex : "#000000"}
                          onChange={(e) => setCustomBases((b) => b.map((x, j) => (j === i ? e.target.value.toUpperCase() : x)))}
                          aria-label={t("slotColorLabel", { n: i + 1 })}
                          className="h-8 w-8 shrink-0 cursor-pointer rounded border border-line bg-transparent"
                        />
                        <span className="text-xs text-fg-subtle">{t("slot", { n: i + 1 })}</span>
                        <input
                          type="text"
                          value={hex}
                          onChange={(e) => {
                            let v = e.target.value.trim().toUpperCase();
                            if (v && !v.startsWith("#")) v = "#" + v;
                            setCustomBases((b) => b.map((x, j) => (j === i ? v : x)));
                          }}
                          spellCheck={false}
                          maxLength={7}
                          aria-label={t("slotHexLabel", { n: i + 1 })}
                          className="w-24 rounded border border-line bg-surface-2 px-2 py-1 font-mono text-xs text-fg"
                          placeholder="#RRGGBB"
                        />
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center gap-3">
                    <button onClick={() => setCustomBases(["#29ABE2", "#ED1E79", "#FCEE21", "#111111"])} className="rounded-lg border border-line px-2.5 py-1 text-xs text-fg-muted hover:bg-surface-3">{t("resetToCmyk")}</button>
                    {/* Opens the mixer with these four loaded (mixer-link.ts); a half-typed colour opens the default set. */}
                    <Link href={mixerHref(customBases)} className="text-xs text-violet-300 hover:underline">{t("previewGamut")}</Link>
                  </div>

                  {/* Per-colour recipe: the converter's best 2-filament match, editable. */}
                  {customRecipes && (
                    <>
                      <p className="mt-4 text-xs font-medium text-fg-muted">{t("eachColorMix")} <span className="font-normal text-fg-subtle">{t("eachColorMixHint")}</span></p>
                      <ul className="mt-2 space-y-2">
                        {usedStates.map((s) => {
                          const i = s - 1;
                          const r = customRecipes[i];
                          if (!r) return null;
                          const set = (next: MixRecipe) => setMixOverrides((o) => ({ ...o, [i]: next }));
                          const clearOv = () => setMixOverrides((o) => { const n = { ...o }; delete n[i]; return n; });
                          const sel = "rounded border border-line bg-surface-2 px-1 py-0.5 text-xs text-fg";
                          const three = r.ids.length === 3 && !r.override;
                          const a = r.ids[0], b = r.ids[1] ?? r.ids[0], pctB = r.weights[1] ?? 0;
                          return (
                            <li key={s} className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                              <span className="h-5 w-5 rounded border border-line" style={{ background: mesh.palette[i] }} title={t("mixTarget", { hex: mesh.palette[i] })} />
                              <span className="text-fg-subtle">→</span>
                              {three ? (
                                <>
                                  <span className="text-fg-muted">{r.ids.map((id, k) => `S${id} ${r.weights[k]}%`).join(" + ")}</span>
                                  <span className="rounded bg-sky-400/15 px-1 text-sky-200" title={t("mix3Hint")}>{t("mix3")}</span>
                                  <button onClick={() => set({ a, b, mixBPercent: Math.round((100 * pctB) / ((r.weights[0] ?? 0) + pctB || 1)) })} className="text-fg-subtle hover:text-fg" title={t("mixEdit2Hint")}>{t("mixEdit2")}</button>
                                </>
                              ) : (
                                <>
                                  <select aria-label={t("mixFirst")} className={sel} value={a} onChange={(e) => set({ a: Number(e.target.value), b, mixBPercent: pctB })}>
                                    {customBases.map((h, k) => <option key={k} value={k + 1} className="bg-surface">{k + 1}: {h}</option>)}
                                  </select>
                                  +
                                  <select aria-label={t("mixSecond")} className={sel} value={b} onChange={(e) => set({ a, b: Number(e.target.value), mixBPercent: pctB })}>
                                    {customBases.map((h, k) => <option key={k} value={k + 1} className="bg-surface">{k + 1}: {h}</option>)}
                                  </select>
                                  <input type="range" aria-label={t("mixShare")} min={0} max={100} value={pctB} onChange={(e) => set({ a, b, mixBPercent: Number(e.target.value) })} className="w-16 accent-violet-500" />
                                  <span className="w-8 tabular-nums">{pctB}%</span>
                                </>
                              )}
                              <span className="h-5 w-5 rounded border border-line" style={{ background: r.hex }} title={t("mixResult", { hex: r.hex })} />
                              {!r.override && r.ids.length >= 2 && Math.round(r.deltaE) > 12 && <span className="rounded bg-amber-400/15 px-1 text-amber-200" title={t("mixOffHint")}>{t("mixOff")}</span>}
                              {r.override && <button onClick={clearOv} className="text-fg-subtle hover:text-fg" title={t("mixAutoHint")}>{t("mixAuto")}</button>}
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
                    <label htmlFor="mlh-cfs" className="text-xs font-medium text-fg-muted">{t("mixedLayerHeightLabel")}</label>
                    <select
                      id="mlh-cfs"
                      value={mixedLayerHeight}
                      onChange={(e) => setMixedLayerHeight(Number(e.target.value))}
                      className="max-w-full rounded-lg border border-line bg-surface-2 px-2 py-1 text-sm text-fg"
                    >
                      <option value={0} className="bg-surface">{t("mlhSame")}</option>
                      <option value={0.08} className="bg-surface">{t("mlhFinest")}</option>
                      <option value={0.1} className="bg-surface">{t("mlhFiner")}</option>
                      <option value={0.12} className="bg-surface">{t("mlhBalanced")}</option>
                      <option value={0.16} className="bg-surface">{t("mlhCoarser")}</option>
                    </select>
                    <span className="text-xs text-fg-subtle">
                      {mixedLayerHeight === 0 ? t("mlhNoteSame") : t("mlhNoteSet")}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-fg-subtle">
                    Uses the tested U1 profile with these 4 filaments; mixed colors print as dithered blends (2–3 filaments).
                  </p>
                </>
              )}
            </div>
          )}

          {/* Subdivide Mix Layer — applies to any Full Spectrum output. On by default. */}
          {(customFS || fullSpectrum) && (
            <label className="mt-4 flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-surface-2 p-3 text-sm text-fg-muted">
              <input type="checkbox" checked={subdivide} onChange={(e) => setSubdivide(e.target.checked)} className="mt-0.5 h-4 w-4 accent-violet-500" />
              <span>
                <span className="font-medium text-fg">{t("subdivideLabel")}</span> <span className="text-fg-subtle">{t("subdivideRecommended")}</span>
                <span className="mt-1 block text-xs text-fg-subtle">
                  {t.rich("subdivideDesc", {
                    b: (c) => <strong className="text-fg-muted">{c}</strong>,
                  })}
                </span>
              </span>
            </label>
          )}

          {/* Full Spectrum reality check: blends are an optical illusion of thin alternating layers, so
              filament opacity and layer height decide whether they read as a color or as visible stripes. */}
          {(customFS || fullSpectrum) && (
            <p className="mt-3 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-xs leading-relaxed text-amber-200">
              {t.rich("blendTip", {
                lead: (c) => <strong className="text-amber-100">{c}</strong>,
                b: (c) => <strong>{c}</strong>,
              })}
            </p>
          )}

          {/* used colors, ranked by area, each assigned to a slot (only when reducing) */}
          {usedCount > 4 && (
          <div className="mt-5">
            {fsAllowed && (
            <label className="flex cursor-pointer items-start gap-2 border-b border-line pb-3 text-sm text-fg-muted">
              <input
                type="checkbox"
                checked={fullSpectrum}
                onChange={(e) => { setFullSpectrum(e.target.checked); if (e.target.checked) { setCustomFS(false); setBandSwap(false); } }}
                className="mt-0.5 h-4 w-4 accent-violet-500"
              />
              <span>
                <span className="font-medium text-fg">{t("fsLabel")}</span> {t("fsDesc1")}
                <span className="ml-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-xs text-amber-200">{t("experimental")}</span>
                <span className="mt-1 block text-xs text-fg-subtle">{t("fsDesc2")}</span>
              </span>
            </label>
            )}
            {fullSpectrum && mixMatches && mesh && (() => {
              // Colours Full Spectrum can't fake from the 4 heads (a mix can't manufacture a primary that
              // isn't loaded). ΔE > 12 is a clearly-visible shift. Warn instead of silently showing them wrong.
              const bad = mixMatches
                .map((m, i) => (m && !physical.includes(i) && m.deltaE > 12 ? { hex: mesh.palette[i], got: m.hex, dE: m.deltaE } : null))
                .filter((x): x is { hex: string; got: string; dE: number } => !!x)
                .sort((a, b) => b.dE - a.dE);
              if (!bad.length) return null;
              return (
                <p className="mt-3 rounded-lg border border-red-400/25 bg-red-400/[0.07] px-3 py-2 text-xs leading-relaxed text-red-200">
                  {/* The swatch pairs are the <ex> tag's children rather than a separate message, so a
                      translator can move the whole "(e.g. ▢ → ▢)" parenthetical to wherever it belongs
                      in their sentence instead of being pinned to the English word order. */}
                  {t.rich("fsUnreachable", {
                    count: bad.length,
                    b: (c) => <strong className="text-red-100">{c}</strong>,
                    ex: (c) => (
                      <>
                        {c}{" "}
                        {bad.slice(0, 2).map((x) => (
                          <span key={x.hex} className="whitespace-nowrap">
                            <span className="inline-block h-2.5 w-2.5 rounded-lg align-middle" style={{ background: x.hex }} />{" "}
                            {/* The arrow means "becomes", so it has to follow the reading direction. */}
                            <span className="inline-block rtl:-scale-x-100">→</span>{" "}
                            <span className="inline-block h-2.5 w-2.5 rounded-lg align-middle" style={{ background: x.got }} />{" "}
                          </span>
                        ))}
                      </>
                    ),
                  })}
                </p>
              );
            })()}
            <p className="mt-3 text-xs font-medium text-fg-muted">
              {fullSpectrum
                ? t("fsPickHeader", { chosen: physical.length })
                : t("usedColorsHeader")}
            </p>
            {fullSpectrum && (
              <p className="mt-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-xs leading-relaxed text-amber-200">
                {t("fsTip")}
              </p>
            )}
            {fullSpectrum && (
              <MyFilaments
                targets={physical.filter((i) => i >= 0 && i < palette.length).map((i) => ({ index: i, hex: physicalHex[i] ?? palette[i] }))}
                onApply={(picks) => setPhysicalHex((h) => ({ ...h, ...picks }))}
              />
            )}
            <ul className="mt-2 space-y-2">
              {usedStates
                .map((s) => ({ s, use: s === mesh.baseState ? Infinity : mesh.usage[s - 1] ?? 0 }))
                .sort((a, b) => b.use - a.use)
                .map(({ s }) => {
                  const i = s - 1;
                  const use = mesh.usage[i] ?? 0;
                  const pct = totalUse ? shown.n((100 * use) / totalUse, use / totalUse < 0.01 ? 2 : 0) : "0";
                  return (
                    <li key={s} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="h-5 w-5 rounded border border-line" style={{ background: mesh.palette[i] }} />
                      {/* dir=ltr: in Arabic the bidi algorithm moves a leading # to the end (C5502E#). */}
                      <span dir="ltr" className="text-xs text-fg-muted">{mesh.palette[i]}</span>
                      <span className="text-xs text-fg-subtle">
                        {pct}%{s === mesh.baseState ? ` · ${t("base")}` : ""}
                      </span>
                      {printsAs(i) && (
                        <span className="flex items-center gap-1.5 text-xs text-fg-muted">
                          {/* The arrow means "becomes", so it follows the reading direction. */}
                          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">→</span>
                          {t("mergePrintsAs")}
                          <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-lg border border-line" style={{ background: printsAs(i)! }} />
                          <span dir="ltr" className="sr-only">{printsAs(i)}</span>
                        </span>
                      )}
                      {fullSpectrum ? (
                        <span className="ms-auto flex flex-wrap items-center justify-end gap-2 text-xs">
                          {physical.includes(i) ? (
                            <span className="flex items-center gap-1.5">
                              <span className="rounded bg-violet-400/20 px-2 py-1 text-violet-200">{t("mainColorBadge")}</span>
                              <input
                                type="text"
                                value={physicalHex[i] ?? mesh.palette[i]}
                                onChange={(e) => {
                                  let v = e.target.value.trim().toUpperCase();
                                  if (v && !v.startsWith("#")) v = "#" + v;
                                  setPhysicalHex((h) => ({ ...h, [i]: v }));
                                }}
                                spellCheck={false}
                                maxLength={7}
                                aria-label={t("headHex")}
                                title={t("slotOverrideHint")}
                                className="w-[4.5rem] max-md:w-[5.25rem] rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg"
                              />
                            </span>
                          ) : mixMatches && mixMatches[i] ? (
                            (() => {
                              const mm = mixMatches[i]!;
                              const setMix = (next: MixRecipe) => setMixOverrides((o) => ({ ...o, [i]: next }));
                              const sel = "rounded border border-line bg-surface-2 px-1 py-0.5 text-xs text-fg";
                              const three = mm.ids.length === 3 && !mm.override;
                              const a = mm.ids[0], b = mm.ids[1] ?? mm.ids[0], pctB = mm.weights[1] ?? 0;
                              return (
                                <span className="flex flex-wrap items-center gap-1 text-xs text-fg-muted">
                                  ≈
                                  {three ? (
                                    <>
                                      <span className="text-fg-muted">{mm.ids.map((id, k) => `S${id} ${mm.weights[k]}%`).join(" + ")}</span>
                                      <span className="rounded bg-sky-400/15 px-1 text-sky-200" title={t("mix3Hint")}>{t("mix3")}</span>
                                      <button type="button" onClick={() => setMix({ a, b, mixBPercent: Math.round((100 * pctB) / ((mm.weights[0] ?? 0) + pctB || 1)) })} className="text-fg-subtle hover:text-fg" title={t("mixEdit2Hint")}>{t("mixEdit2")}</button>
                                    </>
                                  ) : (
                                    <>
                                      <select aria-label={t("mixFirst")} className={sel} value={a} onChange={(e) => setMix({ a: Number(e.target.value), b, mixBPercent: pctB })}>
                                        {physical.map((p, k) => (
                                          <option key={k} value={k + 1} className="bg-surface">{k + 1}: {physicalColors[k] ?? mesh.palette[p]}</option>
                                        ))}
                                      </select>
                                      +
                                      <select aria-label={t("mixSecond")} className={sel} value={b} onChange={(e) => setMix({ a, b: Number(e.target.value), mixBPercent: pctB })}>
                                        {physical.map((p, k) => (
                                          <option key={k} value={k + 1} className="bg-surface">{k + 1}: {physicalColors[k] ?? mesh.palette[p]}</option>
                                        ))}
                                      </select>
                                      <input type="range" aria-label={t("mixShare")} min={0} max={100} value={pctB} onChange={(e) => setMix({ a, b, mixBPercent: Number(e.target.value) })} className="w-14 accent-violet-500" />
                                      <span className="w-7 tabular-nums">{pctB}%</span>
                                    </>
                                  )}
                                  <span className="h-5 w-5 rounded border border-line" style={{ background: mm.hex }} title={t("approxResult")} />
                                </span>
                              );
                            })()
                          ) : null}
                          <button
                            type="button"
                            onClick={() => togglePhysical(i)}
                            disabled={!physical.includes(i) && physical.length >= 4}
                            className={`rounded-lg border px-2 py-1 ${
                              physical.includes(i)
                                ? "border-violet-400 bg-violet-400/10 text-violet-200"
                                : "border-line bg-surface-2 text-fg-muted hover:text-fg disabled:opacity-40"
                            }`}
                          >
                            {physical.includes(i) ? t("isMain") : t("makeMain")}
                          </button>
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => togglePin(i)}
                            title={pinned.includes(i) ? t("pinnedTitle") : t("pinTitle")}
                            aria-label={pinned.includes(i) ? t("pinnedTitle") : t("pinTitle")}
                            aria-pressed={pinned.includes(i)}
                            className={`ms-auto rounded-lg border px-2 py-1 text-sm ${
                              pinned.includes(i)
                                ? "border-violet-400 bg-violet-400/20 text-violet-200"
                                : "border-line bg-surface-2 text-fg-muted hover:text-fg"
                            }`}
                          >
                            
                          </button>
                          <select
                            value={assign[i] ?? 0}
                            aria-label={t("slotForColor", { color: mesh.palette[i] })}
                            onChange={(e) => setAssign(assign.map((a, j) => (j === i ? Number(e.target.value) : a)))}
                            className="rounded-lg border border-line bg-surface-2 px-2 py-1 text-sm text-fg"
                          >
                            {Array.from({ length: slotCount }, (_, sl) => sl).map((sl) => (
                              <option key={sl} value={sl} className="bg-surface">
                                {t("slot", { n: sl + 1 })}
                              </option>
                            ))}
                          </select>
                        </>
                      )}
                    </li>
                  );
                })}
            </ul>
            {(() => {
              const merged = usedStates.map((st) => st - 1).filter((i) => printsAs(i));
              if (!merged.length) return null;
              return (
                // role=status: it changes as slots are reassigned, and is worth hearing, but never urgent.
                <div role="status" className="notice notice-info mt-3 text-xs leading-relaxed">
                  {/* .notice is a flex row (icon + text): one block holds the title, the list and the hint. */}
                  <div className="min-w-0">
                  <p className="font-medium text-fg">
                    {t("mergeNoticeTitle", { count: merged.length, slots: slotCount })}
                  </p>
                  <ul className="mt-1 space-y-0.5">
                    {merged.map((i) => (
                      <li key={i} className="flex flex-wrap items-center gap-1.5 text-fg-muted">
                        <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-lg border border-line" style={{ background: mesh.palette[i] }} />
                        <span dir="ltr" className="font-mono">{mesh.palette[i]}</span>
                        <span aria-hidden="true" className="inline-block rtl:-scale-x-100">→</span>
                        {t("mergePrintsAs")}
                        <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-lg border border-line" style={{ background: printsAs(i)! }} />
                        <span dir="ltr" className="font-mono">{printsAs(i)}</span>
                        <span>({t("slot", { n: (assign[i] ?? 0) + 1 })})</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-fg-subtle">{fsAllowed ? t("mergeNoticeHint") : t("mergeNoticeHintNoFs")}</p>
                  </div>
                </div>
              );
            })()}
            {fullSpectrum && mixMatches?.some((m) => m && m.ids.length === 2 && ((m.weights[1] ?? 0) <= 25 || (m.weights[1] ?? 0) >= 75)) && (
              <p className="notice notice-info mt-3 text-xs">
                {t("lopsidedTip")}
              </p>
            )}
            {fullSpectrum && (
              <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
                <label htmlFor="mlh" className="text-xs font-medium text-fg-muted">
                  {t("mixedLayerHeightLabel")}
                </label>
                <select
                  id="mlh"
                  value={mixedLayerHeight}
                  onChange={(e) => setMixedLayerHeight(Number(e.target.value))}
                  className="max-w-full rounded-lg border border-line bg-surface-2 px-2 py-1 text-sm text-fg"
                >
                  <option value={0} className="bg-surface">{t("mlhSame")}</option>
                  <option value={0.08} className="bg-surface">{t("mlhFinest")}</option>
                  <option value={0.1} className="bg-surface">{t("mlhFiner")}</option>
                  <option value={0.12} className="bg-surface">{t("mlhBalanced")}</option>
                  <option value={0.16} className="bg-surface">{t("mlhCoarser")}</option>
                </select>
                <span className="text-xs text-fg-subtle">
                  {mixedLayerHeight === 0 ? t("mlhNoteSame") : t("mlhNoteSet")}
                </span>
              </div>
            )}
          </div>
          )}
        </section>
      )}

      {/* ── WHY THESE STOPPED BEING ONE COLOUR ────────────────────────────────────────────────────
          `sky-500/10` carried both halves of this list. Stacked back to back on a real conversion it
          read: "don't use Split to objects — those drop painted colors" and "no significant
          overhangs, this likely prints without supports" — a caution and a piece of good news, in
          identical boxes with no icon between them. Whether a notice is telling you to act is the
          one thing a notice's appearance has to answer.

          `warnOverhangNo` is the only positive result the converter produces, so it takes the third
          style rather than being filed under "information". */}
      {platesFit && (
        <div className="notice notice-info mt-6">
          <NoticeIcon level="info" />
          <div>
            <p>{t("platesFitNote", { plates: platesFit, slots: slotCount, count: usedCount })}</p>
            <button
              type="button"
              onClick={() => { setSplitScope("plate"); splitExport("plate"); }}
              disabled={status === "working" || meshLoading}
              className="btn-primary btn-sm mt-2"
            >
              {t("platesFitButton")}
            </button>
          </div>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="mt-6 space-y-2">
          {warnings.map((w, i) => {
            const level = w.level === "warn" ? "warn" : w.key === "warnOverhangNo" ? "ok" : "info";
            return (
              <p key={i} className={`notice notice-${level}`}>
                <NoticeIcon level={level} />
                <span>{t(w.key, w.params)}</span>
              </p>
            );
          })}
        </div>
      )}

      {usable && (
        <div className="mt-6 rounded-lg border border-line bg-surface-2 p-4">
          <p id="settings-title" className="text-sm font-medium text-fg-muted">{targetId === "u1" ? t("settingsTitle") : t("printSettingsTitle")}</p>
          {targetId === "u1" && (<>
          <div role="group" aria-labelledby="settings-title" className="mt-2 inline-flex flex-wrap rounded-lg border border-line bg-surface-2 p-1 text-sm">
            <button
              type="button"
              onClick={() => setProfileMode("preserve")}
              aria-pressed={profileMode === "preserve"}
              className={`rounded-lg px-3 py-1.5 ${profileMode === "preserve" ? "bg-violet-600 text-on-accent" : "text-fg-muted hover:text-fg"}`}
            >
              {t("keepSettings")}
            </button>
            <button
              type="button"
              onClick={() => setProfileMode("stamp")}
              aria-pressed={profileMode === "stamp"}
              className={`rounded-lg px-3 py-1.5 ${profileMode === "stamp" ? "bg-violet-600 text-on-accent" : "text-fg-muted hover:text-fg"}`}
            >
              {t("useTested")}
            </button>
          </div>
          <p className="mt-2 text-xs text-fg-subtle">
            {profileMode === "preserve" ? t("preserveDesc") : t("stampDesc", { nozzle: nozzle })}
          </p>
          </>)}

          {/* U1 nozzle. The U1 ships in four sizes and Snapmaker Orca has a preset for each, but we
              bundle a real export for only one of them — so this control has to say which is which
              rather than presenting four equal options. See targets.ts `u1NozzleVariant`. */}
          {targetId === "u1" && (
            <div className="mt-4 border-t border-line pt-4">
              <p id="nozzle-title" className="text-sm font-medium text-fg-muted">{t("nozzleTitle")}</p>
              <div role="group" aria-labelledby="nozzle-title" className="mt-2 inline-flex flex-wrap rounded-lg border border-line bg-surface-2 p-1 text-sm">
                {U1_NOZZLES.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setNozzle(n)}
                    aria-pressed={nozzle === n}
                    className={`rounded-lg px-3 py-1.5 ${nozzle === n ? "bg-violet-600 text-on-accent" : "text-fg-muted hover:text-fg"}`}
                  >
                    {format.number(n)} {t("nozzleUnit")}
                    {n === U1_TESTED_NOZZLE && (
                      <span className={`ms-1.5 text-xs ${nozzle === n ? "text-on-accent/80" : "text-fg-subtle"}`}>
                        {t("nozzleTested")}
                      </span>
                    )}
                  </button>
                ))}
              </div>
              {nozzle !== U1_TESTED_NOZZLE && (
                <p className="mt-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-xs leading-relaxed text-amber-200">
                  {t("nozzleDerivedNote", { nozzle: nozzle, tested: U1_TESTED_NOZZLE })}
                </p>
              )}
              {/* High Flow exists only at 0.4 mm. The values are Snapmaker's own presets (u1-high-flow.ts);
                  the printer refuses a file whose flow type doesn't match the hot end, hence the result line. */}
              {nozzle === U1_TESTED_NOZZLE && (
                <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm text-fg-muted">
                  <input
                    type="checkbox"
                    checked={highFlow}
                    onChange={(e) => setHighFlow(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-violet-500"
                  />
                  <span>
                    <span className="font-medium text-fg">{t("highFlowLabel")}</span>
                    <span className="mt-1 block text-xs text-fg-subtle">{t("highFlowDesc")}</span>
                  </span>
                </label>
              )}

              {/* Filament preset NAMES. Nothing here changes how the file prints — it changes which
                  library preset Orca resolves each slot to, which is what a model repository checks. */}
              <p id="brand-title" className="mt-4 text-sm font-medium text-fg-muted">{t("brandTitle")}</p>
              <div role="group" aria-labelledby="brand-title" className="mt-2 inline-flex flex-wrap rounded-lg border border-line bg-surface-2 p-1 text-sm">
                {(["source", "generic", "snapmaker"] as const).map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setFilamentBrand(b)}
                    aria-pressed={filamentBrand === b}
                    className={`rounded-lg px-3 py-1.5 ${filamentBrand === b ? "bg-violet-600 text-on-accent" : "text-fg-muted hover:text-fg"}`}
                  >
                    {t(b === "source" ? "brandSource" : b === "generic" ? "brandGeneric" : "brandSnapmaker")}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-fg-subtle">
                {t(filamentBrand === "source" ? "brandSourceDesc" : filamentBrand === "generic" ? "brandGenericDesc" : "brandSnapmakerDesc")}
              </p>
            </div>
          )}

          {(analysis?.swapsWithheld || (bandable && !showBands)) && targetId === "u1" && (
            <p className="mt-4 border-t border-line pt-4 text-sm text-fg-muted">{t(analysis?.swapBlock === "sequence" ? "swapsNoSequence" : analysis?.swapBlock === "raft" ? "swapsNoRaft" : "swapsWithheld")}</p>
          )}

          {analysis?.swapPauses && (
            <label className="mt-4 flex cursor-pointer items-start gap-2 border-t border-line pt-4 text-sm text-fg-muted">
              <input
                type="checkbox"
                checked={swapPauses}
                onChange={(e) => setSwapPauses(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-violet-500"
              />
              <span>
                {t.rich("swapPausesDesc", {
                  count: analysis.colors.length,
                  b: (c) => <span className="font-medium text-fg">{c}</span>,
                })}
                <span className="ms-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-xs text-amber-200">
                  {t("experimental")}
                </span>
                <span className="mt-1 block text-xs text-fg-subtle">{t("swapPausesNote")}</span>
              </span>
            </label>
          )}

          {/* Pass-through. Offered for every >4 encoding, because it is the one answer that works the
              same way for painted, object-assigned and by-layer files: change nothing, and let Orca
              ask. Turning it on clears the modes that would otherwise renumber the palette. */}
          {targetId === "u1" && (analysis?.colors.length ?? 0) > 4 && (
            <label className="mt-4 flex cursor-pointer items-start gap-2 border-t border-line pt-4 text-sm text-fg-muted">
              <input
                type="checkbox"
                checked={keepAllColours}
                onChange={(e) => {
                  setKeepAllColours(e.target.checked);
                  if (e.target.checked) { setFullSpectrum(false); setCustomFS(false); setBandSwap(false); setSwapPauses(false); }
                }}
                className="mt-0.5 h-4 w-4 accent-violet-500"
              />
              <span>
                {t.rich("keepAllLabel", {
                  count: analysis?.colors.length ?? 0,
                  b: (c) => <span className="font-medium text-fg">{c}</span>,
                })}
                <span className="ms-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-xs text-amber-200">
                  {t("experimental")}
                </span>
                <span className="mt-1 block text-xs text-fg-subtle">{t("keepAllDesc")}</span>
              </span>
            </label>
          )}

          {analysis?.variableLayers && (
            <label className="mt-4 flex cursor-pointer items-start gap-2 border-t border-line pt-4 text-sm text-fg-muted">
              <input
                type="checkbox"
                checked={keepVlhTower}
                onChange={(e) => setKeepVlhTower(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-violet-500"
              />
              <span>
                {t.rich("vlhDesc", {
                  b: (c) => <span className="font-medium text-fg">{c}</span>,
                })}
                <span className="ms-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-xs text-amber-200">{t("advanced")}</span>
                <span className="mt-1 block text-xs text-fg-subtle">{t("vlhNote")}</span>
              </span>
            </label>
          )}
        </div>
      )}

      {/* Save/reuse the target + color settings across files (localStorage; file-specific state excluded). */}
      {usable && <ConvertPresets current={presetSettings} onApply={applyPreset} />}

      {/* ── THE MOMENT THE WHOLE PAGE CONVERGES ON ────────────────────────────────────────────────
          These were four identical 144×218px tiles at the bottom of a 2,991px page. The primary one
          carried a faint lavender tint and nothing else: no fill, no download glyph, no size
          difference from the three escape hatches beside it. `globals.css` already owned a good
          primary button — /calibrate has it, all six SEO landing pages have it, `bg-violet-600`
          appears 15 times in this repository — and the one place the product actually converges on
          was the one place that did not use it.

          `button-primitive-guard.test.mts` could not see this, correctly: it fires on a solid fill
          paired with a brand hover, and these were `bg-violet-400/10` — the *quiet secondary*
          treatment, which is exactly the mistake. The primary action was drawn as a secondary one.

          One primary, three demoted to a labelled row. They are alternatives, not peers. */}
      {/* ── THE ACTION, WITHIN REACH ON A PHONE ─────────────────────────────────────────────────
          Measured Nov 7 at 390×844: after a file is picked the drop zone says "choose an output
          below", and the button sits at y≈2308 of a 3658px page — under the printer, preview, slot
          editor, filaments, profile, nozzle and presets. A one-row bar carries the same action while
          the real button is still BELOW the viewport, and goes away once it is reached or passed
          (so it never covers the footer). Phones only: on a desktop the button is a short scroll. */}
      {usable && status === "ready" && primaryBelow && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur sm:hidden">
          <button
            onClick={() => clean(targetId)}
            disabled={meshLoading}
            className="btn-primary btn-md w-full"
          >
            {targetId !== "u1" && MACHINES[targetId] ? t("convertForPrinter", { name: MACHINES[targetId].name }) : t("cleanU1")}
          </button>
        </div>
      )}
      {usable && (
        <div className="mt-6">
          {/* Typed G-code goes on the way to another printer model: said before converting, not only after. */}
          {analysis?.heightCode && MACHINES[targetId] && (() => {
            const goes = analysis.heightCode.model !== MACHINES[targetId].printerModel; // as cleanThreeMF decides it
            return (
              <p className={goes ? "notice notice-warn mb-4" : "mb-4 text-sm text-fg-muted"}>
                {t(goes ? "heightCodeGoes" : "heightCodeStays", { heights: shown.list(analysis.heightCode.heights, 6), printer: MACHINES[targetId].name })}
              </p>
            );
          })()}
          <button
            ref={primaryRef}
            onClick={() => clean(targetId)}
            disabled={status === "working" || meshLoading}
            className="btn-primary btn-lg w-full"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true">
              <path d="M12 4v12" />
              <path d="m8 12 4 4 4-4" />
              <path d="M4 20h16" />
            </svg>
            {targetId !== "u1" && MACHINES[targetId] ? t("convertForPrinter", { name: MACHINES[targetId].name }) : t("cleanU1")}
          </button>
          {targetId === "u1" && (
            <p className="mt-2 text-center text-sm text-fg-subtle">
              {profileMode === "preserve" ? t("cleanU1PreserveDesc") : t("cleanU1StampDesc")}
            </p>
          )}

          <p className="eyebrow mt-7">{t("otherOutputs")}</p>
          <div className={`mt-2 grid gap-2 ${targetId !== "u1" ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
            {/* Another printer is the primary now; the U1 stays one click away, as an alternative. */}
            {targetId !== "u1" && (
              <button onClick={() => clean("u1")} disabled={status === "working" || meshLoading} className="btn-secondary btn-sm flex-col items-start gap-0.5 px-4 py-3 text-start">
                <span className="font-medium text-fg">{t("cleanU1")}</span>
                <span className="text-xs font-normal leading-snug text-fg-subtle">{profileMode === "preserve" ? t("cleanU1PreserveDesc") : t("cleanU1StampDesc")}</span>
              </button>
            )}
            <button onClick={() => clean("generic")} disabled={status === "working"} className="btn-secondary btn-sm flex-col items-start gap-0.5 px-4 py-3 text-start">
              <span className="font-medium text-fg">{t("genericStrip")}</span>
              <span className="text-xs font-normal leading-snug text-fg-subtle">{t("genericStripDesc")}</span>
            </button>
            <button onClick={() => clean("current")} disabled={status === "working"} className="btn-secondary btn-sm flex-col items-start gap-0.5 px-4 py-3 text-start">
              <span className="font-medium text-fg">{t("importCurrent")}</span>
              <span className="text-xs font-normal leading-snug text-fg-subtle">{t("importCurrentDesc")}</span>
            </button>
            <button onClick={toStl} disabled={status === "working"} className="btn-secondary btn-sm flex-col items-start gap-0.5 px-4 py-3 text-start">
              <span className="font-medium text-fg">{t("geometryStl")}</span>
              <span className="text-xs font-normal leading-snug text-fg-subtle">{t("geometryStlDesc")}</span>
            </button>
          </div>
          {analysis?.stops && (
            <p className="mt-2 text-sm text-fg-muted">{t("importCurrent")}: {t("warnStopsMayGo")}</p>
          )}
        </div>
      )}

      {mesh && mesh.parts.length > 1 && (
        <details className="mt-4 rounded-lg border border-line bg-surface-2 p-5">
          <summary className="cursor-pointer text-sm font-semibold text-fg">
            {t("splitTitle")}{" "}
            <span className="font-normal text-fg-muted">{t("splitSub")}</span>
          </summary>
          <p className="mt-2 text-xs text-fg-muted">{t("splitDesc")}</p>

          {/* scope */}
          <div className="mt-4">
            <p id="split-scope" className="eyebrow">{t("splitScopeLabel")}</p>
            <div role="group" aria-labelledby="split-scope" className="mt-1.5 flex flex-wrap gap-2">
              {mesh.plates.length > 1 && (
                <button
                  onClick={() => setSplitScope("plate")}
                  aria-pressed={splitScope === "plate"}
                  className={`rounded-lg border px-3 py-1.5 text-sm transition ${splitScope === "plate" ? "border-violet-400/50 bg-violet-400/15 text-fg" : "border-line bg-surface-2 text-fg-muted hover:bg-surface-3"}`}
                >
                  {t("plate")} ({mesh.plates.length})
                </button>
              )}
              <button
                onClick={() => setSplitScope("part")}
                aria-pressed={splitScope === "part" || mesh.plates.length <= 1}
                className={`rounded-lg border px-3 py-1.5 text-sm transition ${splitScope === "part" || mesh.plates.length <= 1 ? "border-violet-400/50 bg-violet-400/15 text-fg" : "border-line bg-surface-2 text-fg-muted hover:bg-surface-3"}`}
              >
                {t("part")} ({new Set(mesh.parts.map((p) => p.objectId)).size})
              </button>
            </div>
            <p className="mt-1.5 text-xs text-fg-subtle">
              {splitScope === "plate" && mesh.plates.length > 1
                ? t("splitScopePlate")
                : t("splitScopePart")}
            </p>
          </div>

          <button
            onClick={() => splitExport()}
            disabled={status === "working" || meshLoading}
            className="btn-secondary btn-md mt-4"
          >
            {t("convertSplit")}
          </button>
        </details>
      )}

      {usable && bigFile && targetId === "u1" && status !== "working" && (
        <div className="mt-3 rounded-lg border border-line bg-surface-2 px-5 py-3 text-sm">
          <p className="text-fg-muted">
            {serverCanTake ? t("bigFileNote") : `${t("bigFileMemory")} ${moreMemory}`}
          </p>
          {serverCanTake ? (
            <>
              <button
                onClick={serverConvert}
                className="btn-secondary btn-sm mt-2"
              >
                {t("convertOnServer")}
              </button>
              <span className="ms-2 text-xs text-fg-subtle">{t("serverOptionalNote")} {t("serverOwnColors")}</span>
            </>
          ) : serverTooLarge && (
            <p className="mt-2 text-xs text-fg-subtle">{t("serverTooLarge")}</p>
          )}
        </div>
      )}

      {status === "working" && (
        <div className="mt-4" role="status" aria-live="polite">
          <div className="flex items-center justify-between text-sm text-fg-muted">
            <span>{message}…</span>
            {progress !== null && <span className="tabular-nums text-fg-subtle">{Math.round(progress * 100)}%</span>}
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
            {progress === null ? (
              <div className="br-indeterminate h-full w-1/3 rounded-full bg-violet-400" />
            ) : (
              <div
                className="h-full rounded-full bg-violet-400 transition-[width] duration-300"
                style={{ width: `${Math.max(4, Math.round(progress * 100))}%` }}
              />
            )}
          </div>
        </div>
      )}
      <WorkerLate busy={status === "working" && !meshLoading} />
      {/* ── THE ORDER OF THE DONE SCREEN, WHICH IS THE POINT OF IT ───────────────────────────────
          It used to run: green bar → library card → email capture → "result look wrong?" → convert
          another → and, last, collapsed and smallest, "what changed for your U1". Three asks in
          front of the one thing that proves the conversion did what it claimed.

          `ContributeToLibrary`'s own header already argued half of this — "three asks at one moment
          is zero asks", and "the moment was already spent: download() fires before this screen
          renders". The half it did not draw is that the screen never mentioned the FILE. No name, no
          size, no second chance at it. A blocked download had no recovery on a page whose entire job
          is to hand somebody a file.

          So: the file, then the proof, then the asks. */}
      {/* ── THE ORDER, RESTATED WHERE IT IS ACTUALLY BUILT ──────────────────────────────────────
          The file, then the proof it is right, then the asks, then the way out. The report used to
          be dead last — below the email capture and below "Convert another file" — which is where a
          screen puts the thing it does not expect anybody to read. It is the artefact that makes the
          conversion checkable, so it sits with the file it describes. */}
      {status === "done" && (
        <div ref={doneRef} role="status" aria-live="polite" className="notice notice-ok mt-6">
          <NoticeIcon level="ok" />
          <span>{message}</span>
        </div>
      )}
      {status === "done" && result && (
        <div ref={fileCardRef} tabIndex={-1} className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-5 py-4">
          <div className="min-w-0">
            <p className="eyebrow">{t("yourFile")}</p>
            <p className="mt-1 truncate font-medium text-fg" dir="ltr">{result.name}</p>
            <p className="mt-0.5 text-xs tabular-nums text-fg-subtle">
              {format.number(Math.max(1, Math.round(result.blob.size / 1024)))} KB
            </p>
          </div>
          <button onClick={() => download(result.blob, result.name)} className="btn-secondary btn-md shrink-0">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true">
              <path d="M12 4v12" />
              <path d="m8 12 4 4 4-4" />
              <path d="M4 20h16" />
            </svg>
            {t("downloadAgain")}
          </button>
          {/* One page for beside the printer: which filament in which head, and when to swap. */}
          <LoadSheetButton
            blob={result.blob}
            fileName={result.name}
            printerName={MACHINES[targetId]?.name ?? "Snapmaker U1"}
            swaps={swapPlan}
            swapNote={respool ? t("warnRespool") : undefined}
          />
          {/* Khayt for Mac: a new job from this file (khayt://job/new, Mac beta.30+). Mac only. */}
          <SendToKhaytButton blob={result.blob} fileName={result.name} />
        </div>
      )}
      {/* Right under the file it is about, and quiet: one bordered line, × hides it for good. It
          leaves the asks below in their order (Dev Hub for Turki, 2026-12-21; Figma "Share on
          MakerRun — proposal (Dec 21)"). */}
      {/* Not for a .zip (parts, batch): those are never staged, so the upload tab would get an
          older file or nothing. */}
      {status === "done" && result && !/\.zip$/i.test(result.name) && <ShareOnMakerRun from="convert" className="mt-3" />}
      {status === "done" && result && <OpenInSlicer targetId={targetId} notes={prusaNotes} className="mt-3" />}
      {status === "done" && file && (
        reportSent === "done" ? (
          <p className="mt-3 text-xs text-green-300">{t("reportSentImprove")}</p>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="text-sm text-fg-muted">
              <span className="block font-medium text-fg">{t("resultLookWrong")}</span>
              {t("resultSendNote")}
            </p>
            <button
              type="button"
              onClick={() => sendFailingFile("bad-result")}
              disabled={reportSent === "sending"}
              className="btn-secondary btn-sm max-md:min-h-11"
            >
              {reportSent === "sending" ? t("reportSendingCap") : t("resultSend")}
            </button>
            {reportSent === "failed" && <p role="status" className="basis-full text-xs text-fg-muted">{t("reportFailed")}</p>}
          </div>
        )
      )}
      {status === "done" && <EgressPanel className="mt-3" />}
      {status === "done" && diff && (
        <section className="mt-3 rounded-lg border border-line bg-surface-2 px-5 py-4 text-sm text-fg-muted">
          <h2 className="font-semibold text-fg">{t("whatChanged")}</h2>
          <ul className="mt-3 space-y-1.5 text-fg-muted">
            <li>
              {t("diffPrinterLabel")}{" "}
              {diff.printerFrom ? (
                <>{t("diffSwapped")} <span className="text-fg-muted">{diff.printerFrom}</span> →{" "}<span className="font-medium text-fg">{diff.printerTo}</span></>
              ) : (
                // One message, so the printer can come before the verb ("U1 olarak ayarlandı", "U1 に設定").
                t.rich("diffSetToPrinter", { printer: diff.printerTo, to: (chunks) => <span className="font-medium text-fg">{chunks}</span> })
              )}{" "}
              <span className="text-fg-subtle">
                ({diff.mode === "preserve" ? t("diffModePreserve") : t("diffModeStamp")})
              </span>
            </li>
            {diff.towerSafety.length > 0 && <li>{t("diffTower")}</li>}
            {diff.clamped.length > 0 && (
              <li>
                {t("diffClamped", { count: diff.clamped.length })}{" "}
                <span className="text-fg-muted">
                  {diff.clamped.slice(0, 3).map((c) => `${c.key.replace(/_/g, " ")} ${c.from}→${c.to}`).join(", ")}
                  {diff.clamped.length > 3 ? " " + t("diffMore", { count: diff.clamped.length - 3 }) : ""}
                </span>
              </li>
            )}
            {diff.sentinelFixed.length > 0 && <li>{t("diffSentinel", { count: diff.sentinelFixed.length })}</li>}
            {diff.droppedForeignKeys > 0 && <li>{t("diffDropped", { count: diff.droppedForeignKeys })}</li>}
            {diff.vlhGuard && <li>{t("diffVlh")}</li>}
            {diff.vlhDropped && <li>{t("diffVlhDropped")}</li>}
            {diff.bedShift && <li>{t("diffBedShift", { dx: shown.n(diff.bedShift.dx), dy: shown.n(diff.bedShift.dy) })}</li>}
            {diff.centred && <li>{t("diffCentred")}</li>}
            {diff.prusaPaint && <li>{t("diffPrusaPaint")}</li>}
            {diff.foreignNative && <li>{t("diffForeignNative")}</li>}
            {diff.fullSpectrumMixes > 0 && <li>{t("diffFullSpectrum", { count: diff.fullSpectrumMixes })}</li>}
            {/* Refitting extrusion widths is a change to what the printer physically lays down, so it
                belongs in the report rather than happening quietly. */}
            {diff.keptAllColours > 0 && <li>{t("diffKeptAll", { count: diff.keptAllColours })}</li>}
            {diff.filamentBrand && <li>{t("diffFilamentBrand", { brand: t(diff.filamentBrand === "snapmaker" ? "brandSnapmaker" : "brandGeneric") })}</li>}
            {diff.nozzleFit.length > 0 && <li>{t("diffNozzleFit", { count: diff.nozzleFit.length })}</li>}
            {diff.untestedProfile && <li>{t("diffUntestedProfile")}</li>}
            {diff.highFlow && <li>{highFlowLine(diff.highFlow)}</li>}
            {diff.antiClobber && <li>{t("diffAntiClobber")}</li>}
            {removedCount > 0 && <li>{t("diffStripped", { count: removedCount })}</li>}
          </ul>
          <div className="mt-3 flex items-center justify-between gap-3">
            <p className="text-xs text-fg-subtle">{t("diffFooter")}</p>
            <button
              onClick={copySummary}
              className="btn-secondary btn-xs shrink-0"
            >
              {copied ? t("copied") : t("copySummary")}
            </button>
          </div>
        </section>
      )}
      {status === "done" && swapPlan.length > 0 && (
        <div className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/[0.06] px-5 py-4 text-sm text-amber-100">
          <p className="font-semibold">{t("swapPlanTitle", { count: swapPlan.length })}</p>
          {/* Another printer: the pauses are in the file, but no one here has seen that printer stop at
              them, so the page says to check (Dev Hub, 2026-12-03). */}
          <p className="mt-1 text-xs text-amber-200">
            {targetId === "u1" ? t("swapPlanNote") : t("swapPlanNoteOther", { printer: MACHINES[targetId]?.name ?? "" })}
          </p>
          <ol className="mt-2 list-decimal space-y-1 ps-5">
            {swapPlan.map((s, i) => (
              <li key={i} className="text-amber-50">{s}</li>
            ))}
          </ol>
          {respool && <p className="mt-2 font-medium">{t("warnRespool")}</p>}
        </div>
      )}
      {/* The extension first among the asks: it is the one that brings a person back on their next
          download (ExtensionDoneCard says when it stays quiet). */}
      {status === "done" && <ExtensionDoneCard fromExtension={fromExtension} />}
      {status === "done" && (
        <VerifiedProfileFinder
          initialSource={modelSource}
          printerName={MACHINES[targetId]?.name ?? "Snapmaker U1"}
          printerBrand={MACHINES[targetId]?.vendor ?? "Snapmaker"}
        />
      )}
      {status === "done" && (
        <VerifiedForYourPrinter printerModel={MACHINES[targetId]?.printerModel} printerName={MACHINES[targetId]?.name} />
      )}
      {status === "done" && <ShareBedReady />}
      {status === "done" && <ConvertCapture />}
      {status === "done" && (
        <button
          onClick={resetAll}
          className="btn-secondary btn-md mt-3"
        >
          {t("convertAnother")}
        </button>
      )}
      {towerFile && (
        <p role="status" className="notice notice-warn mt-3"><NoticeIcon level="warn" /><span>{t("warnTowerPlace", { files: towerFile })}</span></p>
      )}
      {warn && (
        <p className="notice notice-warn mt-3"><NoticeIcon level="warn" />{warn}</p>
      )}
      {status === "error" && analysis && !pageOld && (
        <div className="mt-4">
          <p role="alert" className="text-sm text-red-300">{message}</p>
          {serverMayHelp && (
            <>
              <button
                onClick={serverConvert}
                className="btn-secondary btn-sm mt-3"
              >
                {t("tryServerInstead")}
              </button>
              <p className="mt-2 text-xs text-fg-subtle">{t("serverFallbackNote")} {t("serverOwnColors")}</p>
            </>
          )}
          {memoryHelps && !serverMayHelp && <p className="mt-3 text-sm text-fg-muted">{t("bigFileMemory")} {moreMemory}</p>}
          {memoryHelps && wanted === "u1" && serverTooLarge && <p className="mt-3 text-xs text-fg-subtle">{t("serverTooLarge")}</p>}
          {file && message !== stale && (
            <div className="mt-3">
              {reportSent === "done" ? (
                <p className="text-xs text-green-300">{t("reportSentFix")}</p>
              ) : (
                <>
                  <button
                    onClick={() => sendFailingFile("convert-error")}
                    disabled={reportSent === "sending"}
                    className="btn-secondary btn-sm"
                  >
                    {reportSent === "sending" ? t("reportSendingCap") : t("sendUsFileFix")}
                  </button>
                  <p role="status" className="mt-1 text-xs text-fg-subtle">
                    {reportSent === "failed" ? t("reportFailed") : t("sendFileDebugNote")}
                  </p>
                </>
              )}
            </div>
          )}
          <EgressPanel className="mt-4" />
        </div>
      )}
    </main>
  );
}
