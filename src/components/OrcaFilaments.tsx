"use client";

// Browse a pre-baked catalog of OrcaSlicer filament profiles and install them into Snapmaker Orca.
// The profiles are static, ready-to-install files (see /public/orca-filaments) — this component never
// parses or transforms them; it fetches the file and writes it verbatim as "<name>.json".
//
// Two install paths, feature-detected at runtime:
//  1. File System Access API (Chrome/Edge) → pick the filament folder once (handle persisted in
//     IndexedDB), then one-click write.
//  2. Fallback (Safari/Firefox) → download the file + show a manual import guide.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { zipSync, strToU8 } from "fflate";
import Link from "@/components/SiteLink";
import NoticeIcon from "@/components/NoticeIcon";

// Shared rich-text tags for the install copy. Passed to t.rich so translators mark up emphasis and
// literal paths (folder names, "File → Import") inline instead of us splitting sentences — which
// never survives translation into languages with different word order.
const b = (c: ReactNode) => <span className="font-semibold text-fg">{c}</span>;
// dir="ltr": these hold paths and menu names, which the RTL bidi algorithm otherwise turns into "Library/~".
const code = (c: ReactNode) => <code dir="ltr" className="text-violet-300">{c}</code>;

type Profile = { id: string; name: string; vendor: string; type: string; nozzleTemp: number; bedTemp: number; file: string };
type Manifest = { machine: string; vendors: string[]; types: string[]; profiles: Profile[] };

/**
 * The catalog slice a landing page already knows on the server: the full vendor and material lists
 * (for the dropdowns) and the profiles of this page's own facet.
 *
 * ── WHY THE SERVER HANDS THIS IN ────────────────────────────────────────────────────────────────
 *
 * The brand, material and combo pages are the long tail this catalog exists for, and until Nov 2026
 * their server HTML held one line, "Loading filament catalog…": every profile name, temperature and
 * download link arrived only after the browser fetched manifest.json. A crawler that does not run the
 * script saw an empty page, and so did everyone for the first second. Now the first render IS the
 * facet's list, with real download links, and the full manifest still loads after mount so search
 * and the dropdowns can range over every profile.
 */
export type OrcaInitialCatalog = Manifest;

const BASE = "/orca-filaments/";
/** Cards drawn per page: divisible by the grid's 2 and 3 columns, so a page never ends mid-row. */
const PAGE = 48;
const WARNED_KEY = "bedready.orca-filaments.warned";

const OS_PATHS: { os: string; path: string }[] = [
  { os: "Windows", path: "%APPDATA%\\Snapmaker_Orca\\user\\default\\filament" },
  { os: "macOS", path: "~/Library/Application Support/Snapmaker_Orca/user/default/filament" },
  { os: "Linux", path: "~/.config/Snapmaker_Orca/user/default/filament" },
];

function detectOs(): string {
  if (typeof navigator === "undefined") return "macOS";
  const ua = navigator.userAgent;
  // Android/ChromeOS UAs also contain "Linux"/"CrOS" — check them first so they don't get the (desktop)
  // Linux direct-write path or the ~/.config hint (Snapmaker Orca is desktop-only anyway).
  if (/Android/i.test(ua)) return "Android";
  if (/CrOS/i.test(ua)) return "ChromeOS";
  if (/Win/i.test(ua)) return "Windows";
  if (/Mac/i.test(ua)) return "macOS";
  if (/Linux|X11/i.test(ua)) return "Linux";
  return "macOS";
}

// ── IndexedDB: persist the chosen directory handle so the user picks their filament folder only once ──
const IDB = { db: "bedready-orca", store: "handles", key: "filamentDir" };
function idbGet(): Promise<any> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB.db, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB.store);
      req.onsuccess = () => {
        try {
          const g = req.result.transaction(IDB.store, "readonly").objectStore(IDB.store).get(IDB.key);
          g.onsuccess = () => resolve(g.result ?? null);
          g.onerror = () => resolve(null);
        } catch { resolve(null); }
      };
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
function idbSet(val: any): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB.db, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB.store);
      req.onsuccess = () => {
        try {
          const tx = req.result.transaction(IDB.store, "readwrite");
          tx.objectStore(IDB.store).put(val, IDB.key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch { resolve(); }
      };
      req.onerror = () => resolve();
    } catch { resolve(); }
  });
}

// A profile name must be a legal single filename (no path separators / reserved chars).
function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim() || "filament";
}

// De-duplicate filenames within a batch: many catalog profiles share a display name ("Generic PETG"
// across 10 vendors), so a plain "<name>.json" key would silently overwrite. Disambiguate collisions
// with the unique profile id so every one is written/zipped.
function fileNameFor(p: Profile, used: Set<string>): string {
  let name = safeName(p.name) + ".json";
  if (used.has(name)) name = `${safeName(p.name)}-${p.id}.json`;
  used.add(name);
  return name;
}

// ── WHEN THE BRAND IS NOT LISTED ─────────────────────────────────────────────────────────────────
// A search for an unlisted brand ("hictop abs": a defunct Amazon label) used to end at "No filaments
// match", and the owner had to email to ask which profile to pick (feedback, 2026-11-01). The answer is
// always the same: start from Snapmaker's own profile for that material, or the Generic one, then tune.
// So the empty result offers exactly those two, for the material the filter or the query names.

/** The materials offered as chips when nothing names one, in the order people own them. */
const COMMON_TYPES = ["PLA", "PETG", "ABS", "ASA", "TPU", "PC", "PA"];

/** A material named in the query as a whole word ("hictop abs" → "ABS"), or "" if none is. */
function materialInQuery(q: string, types: string[]): string {
  const words = new Set(q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return types.find((ty) => ty !== "Other" && words.has(ty.toLowerCase())) ?? "";
}

/** Snapmaker's own profile for a material (made for the U1) and a Generic one, whichever exist. */
function startersFor(material: string, profiles: Profile[]): Profile[] {
  const own = profiles.find((p) => p.vendor === "Snapmaker" && p.name === `Snapmaker ${material}`);
  // "Generic ABS" ships under several vendors' folders; Orca's own is the neutral one.
  const generics = profiles.filter((p) => p.name === `Generic ${material}`);
  const generic = generics.find((p) => p.vendor === "Orca") ?? generics[0];
  return [own, generic].filter((p): p is Profile => !!p);
}

export default function OrcaFilaments({
  initialVendor = "",
  initialType = "",
  initialCatalog,
}: {
  initialVendor?: string;
  initialType?: string;
  /** This page's facet, rendered on the server. See OrcaInitialCatalog. */
  initialCatalog?: OrcaInitialCatalog;
}) {
  const t = useTranslations("orca");
  const [manifest, setManifest] = useState<Manifest | null>(initialCatalog ?? null);
  const [err, setErr] = useState("");
  const [vendor, setVendor] = useState(initialVendor); // brand landing pages pre-filter to their vendor
  const [type, setType] = useState(initialType); // material landing pages pre-filter to their type
  const [query, setQuery] = useState("");
  const [supportsFs, setSupportsFs] = useState(false);
  // macOS until mount: the server cannot know the visitor's OS, and the first client render has to
  // match the server's HTML now that the server renders the list.
  const [os, setOs] = useState("macOS");
  const [toast, setToast] = useState<{ msg: string; kind: "ok" | "warn" | "err" } | null>(null);
  const [pending, setPending] = useState<Profile | "bulk" | null>(null); // one-time "quit Orca" modal (single or bulk)
  const [busy, setBusy] = useState<string | null>(null); // id of the profile currently installing
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null); // bulk install progress
  // Open from the first paint: download + import is the path everywhere but Linux, and opening it
  // after mount instead would push the page around under the reader.
  const [showGuide, setShowGuide] = useState(true);
  // How many cards are drawn. Keyed to the filter that produced them, so a new search or dropdown
  // choice starts again at one page without an effect to reset it.
  const [page, setPage] = useState<{ sig: string; n: number }>({ sig: "", n: PAGE });

  useEffect(() => {
    const fsApi = typeof window !== "undefined" && "showDirectoryPicker" in window;
    setSupportsFs(fsApi);
    const detected = detectOs();
    setOs(detected);
    // Chromium blocks writing into macOS ~/Library and Windows %APPDATA% (where the folder lives), so
    // direct install only works on Linux. The import guide stays open everywhere else, so the
    // reliable download + import path is visible; only direct install folds it away.
    if (fsApi && detected === "Linux") setShowGuide(false);
    fetch(BASE + "manifest.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("no manifest"))))
      .then((m: Manifest) => setManifest(m))
      // With the facet already rendered, a failed fetch only narrows search to this page's profiles,
      // which is no reason to replace a working list with an error.
      .catch(() => { if (!initialCatalog) setErr(t("catalogError")); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount; `t` is stable per locale
  }, []);

  // Can we write straight into the filament folder? Needs the API AND a non-blocked location. Chromium's
  // File System Access API blocks its "sensitive" dirs — macOS ~/Library AND Windows %APPDATA% (both
  // kBlockAllChildren) — which is exactly where Snapmaker Orca's config lives. So direct write only works
  // on Linux (~/.config); macOS and Windows fall back to download + import (a picked folder there just
  // errors with "choose a different folder").
  const directInstall = supportsFs && os === "Linux";

  function flash(msg: string, kind: "ok" | "warn" | "err" = "ok") {
    setToast({ msg, kind });
    window.setTimeout(() => setToast((t) => (t && t.msg === msg ? null : t)), 5000);
  }

  const shown = useMemo(() => {
    const list = manifest?.profiles ?? [];
    const q = query.trim().toLowerCase();
    return list.filter(
      (p) =>
        (!vendor || p.vendor === vendor) &&
        (!type || p.type === type) &&
        (!q || p.name.toLowerCase().includes(q) || p.vendor.toLowerCase().includes(q)),
    );
  }, [manifest, vendor, type, query]);

  // ── ONE PAGE OF CARDS, THEN "SHOW MORE" ──────────────────────────────────────────────────────
  // With nothing filtered this list is all 1,271 profiles, drawn as 1,271 cards: 83,000px of page on
  // a desktop and 244,000px on a phone, with the search box the only way to the one you wanted
  // (2026-09-26 UI review). Searching and filtering still see every profile, and "Download all"
  // still acts on every match: only what is DRAWN is capped.
  const sig = `${vendor}|${type}|${query.trim().toLowerCase()}`;
  const limit = page.sig === sig ? page.n : PAGE;
  const visible = shown.length > limit ? shown.slice(0, limit) : shown;

  async function download(p: Profile) {
    try {
      const res = await fetch(BASE + p.file);
      if (!res.ok) throw new Error();
      const blob = new Blob([await res.text()], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = safeName(p.name) + ".json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      flash(t("downloadFailed"), "err");
    }
  }

  async function ensurePermission(handle: any): Promise<boolean> {
    const opts = { mode: "readwrite" as const };
    try {
      if ((await handle.queryPermission?.(opts)) === "granted") return true;
      if ((await handle.requestPermission?.(opts)) === "granted") return true;
    } catch { /* older handle / denied */ }
    return false;
  }

  async function pickDir(): Promise<any> {
    const saved = await idbGet();
    if (saved && (await ensurePermission(saved))) return saved;
    try {
      const handle = await (window as any).showDirectoryPicker({ mode: "readwrite", id: "snapmaker-orca-filament" });
      if (handle) await idbSet(handle);
      return handle;
    } catch {
      return null; // user cancelled the picker
    }
  }

  async function doInstall(p: Profile) {
    setBusy(p.id);
    try {
      const dir = await pickDir();
      if (!dir) { setBusy(null); return; } // cancelled — no toast
      if (!String(dir.name || "").toLowerCase().includes("filament")) {
        flash(t("wrongFolder", { name: dir.name }), "warn");
      }
      const res = await fetch(BASE + p.file);
      if (!res.ok) throw new Error("fetch");
      const text = await res.text();
      const fh = await dir.getFileHandle(safeName(p.name) + ".json", { create: true });
      const w = await fh.createWritable();
      await w.write(text);
      await w.close();
      flash(t("installedOne", { name: p.name }), "ok");
    } catch {
      // Blocked/denied/stale folder — clear the saved handle so the next attempt re-picks, then don't
      // dead-end: download + show the guide.
      try { await idbSet(null); } catch { /* ignore */ }
      download(p);
      setShowGuide(true);
      flash(t("writeFailed", { file: safeName(p.name) + ".json" }), "warn");
    }
    setBusy(null);
  }

  // Bulk download as a single .zip — the automation path where direct write isn't possible (macOS,
  // Safari/Firefox). The user unzips it into their filament folder in one go.
  async function downloadAllZip(list: Profile[]) {
    setBulk({ done: 0, total: list.length });
    const files: Record<string, Uint8Array> = {};
    const used = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      setBulk({ done: i, total: list.length });
      try {
        const res = await fetch(BASE + list[i].file);
        if (res.ok) files[fileNameFor(list[i], used)] = strToU8(await res.text());
      } catch { /* skip this one */ }
    }
    setBulk(null);
    const count = Object.keys(files).length;
    if (!count) { flash(t("downloadFailed"), "err"); return; }
    const url = URL.createObjectURL(new Blob([zipSync(files, { level: 6 })], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "snapmaker-orca-filaments.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setShowGuide(true);
    flash(t("zipDone", { count }), "ok");
  }

  // Install every currently-shown profile with a SINGLE folder pick — the main time-saver (add a whole
  // brand/material set at once instead of clicking each). Skipped/failed items are counted, not fatal.
  async function doInstallAll(list: Profile[]) {
    const dir = await pickDir();
    if (!dir) return; // cancelled
    if (!String(dir.name || "").toLowerCase().includes("filament")) {
      flash(t("wrongFolder", { name: dir.name }), "warn");
    }
    let ok = 0;
    const failed: string[] = [];
    const used = new Set<string>();
    setBulk({ done: 0, total: list.length });
    for (let i = 0; i < list.length; i++) {
      setBulk({ done: i, total: list.length });
      try {
        const res = await fetch(BASE + list[i].file);
        if (!res.ok) throw new Error();
        const text = await res.text();
        const fh = await dir.getFileHandle(fileNameFor(list[i], used), { create: true });
        const w = await fh.createWritable();
        await w.write(text);
        await w.close();
        ok++;
      } catch {
        failed.push(list[i].name);
      }
    }
    setBulk(null);
    // If every write failed the saved folder handle is probably stale (folder moved/deleted) — clear it so
    // the next attempt re-prompts instead of silently failing forever.
    if (ok === 0 && failed.length) { try { await idbSet(null); } catch { /* ignore */ } }
    flash(
      failed.length
        ? t("installedPartial", { ok, total: list.length, failed: failed.length })
        : t("installedAll", { count: ok }),
      failed.length ? "warn" : "ok",
    );
  }

  // The download link has already saved the file natively: it is a real <a download>, so it works
  // before hydration and with no script at all. After hydration, also point at the import steps.
  function onDownloaded(p: Profile) {
    setShowGuide(true);
    flash(t("downloadedImport", { file: safeName(p.name) + ".json" }), "ok");
  }

  function onAdd(p: Profile) {
    if (!directInstall) {
      // Can't write directly (macOS ~/Library block, or Safari/Firefox) → download + import in Orca.
      download(p);
      setShowGuide(true);
      flash(t("downloadedImport", { file: safeName(p.name) + ".json" }), "ok");
      return;
    }
    let warned = false;
    try { warned = localStorage.getItem(WARNED_KEY) === "1"; } catch { /* private mode */ }
    if (!warned) { setPending(p); return; } // one-time warning before the first add
    doInstall(p);
  }

  function installAll() {
    if (shown.length === 0 || bulk) return;
    if (!directInstall) { downloadAllZip(shown); return; } // no direct write → one .zip to unzip
    let warned = false;
    try { warned = localStorage.getItem(WARNED_KEY) === "1"; } catch { /* private mode */ }
    if (!warned) { setPending("bulk"); return; }
    doInstallAll(shown);
  }

  function confirmWarning() {
    try { localStorage.setItem(WARNED_KEY, "1"); } catch { /* private mode */ }
    const p = pending;
    setPending(null);
    if (p === "bulk") doInstallAll(shown);
    else if (p) doInstall(p);
  }

  // The unlisted-brand fallback: only for a search that found nothing, never for the dropdowns alone.
  const fallbackMaterial = manifest && query.trim() && shown.length === 0 ? type || materialInQuery(query, manifest.types) : "";
  const starters = manifest && fallbackMaterial ? startersFor(fallbackMaterial, manifest.profiles) : [];
  const chipTypes = manifest ? COMMON_TYPES.filter((ty) => startersFor(ty, manifest.profiles).length > 0) : [];

  const activePath = OS_PATHS.find((o) => o.os === os) ?? OS_PATHS[1];

  const card = (p: Profile) => (
    <div key={p.id} className="flex flex-col rounded-lg border border-line bg-surface-2 p-5">
      <h3 className="font-semibold text-fg">{p.name}</h3>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-fg-muted">{p.vendor}</span>
        <span className="rounded-full border border-violet-400/40 bg-violet-400/10 px-2 py-0.5 text-xs text-violet-300">{p.type}</span>
      </div>
      <p className="mt-3 text-xs text-fg-subtle">{t("temps", { nozzle: p.nozzleTemp, bed: p.bedTemp })}</p>
      <div className="mt-4 flex flex-col gap-2">
        {directInstall ? (
          <>
            <button
              onClick={() => onAdd(p)}
              disabled={busy === p.id}
              className="btn-secondary btn-sm"
            >
              {busy === p.id ? t("installing") : t("addToOrca")}
            </button>
            <button
              onClick={() => download(p)}
              className="btn-secondary btn-sm"
            >
              {t("downloadJson")}
            </button>
          </>
        ) : (
          // No direct write (macOS ~/Library block, Safari/Firefox, or not hydrated yet): a real link
          // to the static profile, so the server HTML carries a working download.
          <a
            href={BASE + p.file}
            download={safeName(p.name) + ".json"}
            onClick={() => onDownloaded(p)}
            className="btn-secondary btn-sm"
          >
            {t("downloadForOrca")}
          </a>
        )}
      </div>
    </div>
  );

  if (err) return <p role="alert" className="notice notice-warn mt-8"><NoticeIcon level="warn" />{err}</p>;
  if (!manifest) return <p className="mt-8 text-sm text-fg-muted">{t("loading")}</p>;

  return (
    <div className="mt-5">
      {/* ── THE SEARCH PLATE (Figma 107:18, Dec 20) ─────────────────────────────────────────────────
          Search, filters, the count and the bulk button are the tool, so they sit together in one
          panel straight under the title. The how-it-installs note used to open the page as a
          three-paragraph box above the search; it is still here, folded into a <details> (its text
          stays findable with Find in page), and the quit-first warning is one line. */}
      <div className="page-breakout rounded-lg border border-line bg-surface-2 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("searchPlaceholder")}
            aria-label={t("searchLabel")}
            className="min-w-0 basis-full rounded-lg sm:flex-[1_1_16rem] sm:basis-auto border border-line bg-surface px-3 py-2 text-sm text-fg placeholder:text-fg-subtle focus:border-violet-400/50 focus:outline-none"
          />
          <select value={vendor} onChange={(e) => setVendor(e.target.value)} aria-label={t("brandLabel")} className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg sm:flex-none">
            <option value="">{t("allBrands")}</option>
            {manifest.vendors.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <select value={type} onChange={(e) => setType(e.target.value)} aria-label={t("materialLabel")} className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg sm:flex-none">
            <option value="">{t("allMaterials")}</option>
            {manifest.types.map((ty) => <option key={ty} value={ty}>{ty}</option>)}
          </select>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          {/* The grid's heading, so the card titles (h3) sit under an h2 rather than straight under the h1. */}
          <h2 className="text-xs font-normal text-fg-muted">
            {t("profileCount", { count: shown.length })} · {t("builtFor", { machine: manifest.machine })}
          </h2>
          {shown.length > 1 && (
            <button
              onClick={installAll}
              disabled={!!bulk}
              className="btn-primary btn-sm"
            >
              {bulk
                ? directInstall
                  ? t("bulkInstalling", { done: bulk.done, total: bulk.total })
                  : t("bulkZipping", { done: bulk.done, total: bulk.total })
                : directInstall
                  ? t("installAll", { count: shown.length })
                  : t("downloadAll", { count: shown.length })}
            </button>
          )}
        </div>

        {/* Quit-first warning — profiles load at startup */}
        <p className="notice notice-warn mt-3 py-2 text-xs">
          <NoticeIcon level="warn" />
          <span>{t("quitFirstWarning")}</span>
        </p>

        {/* Where the folder is + how install works on this browser */}
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-xs font-medium text-fg">{t("installHow", { os: activePath.os })}</summary>
          <p className="mt-2 text-fg-muted">
            {directInstall
              ? t.rich("modeDirect", { b })
              : os === "macOS" || os === "Windows"
                ? t.rich("modeDownloadImport", {
                    b,
                    code,
                    os,
                    dir: os === "macOS" ? "~/Library" : "%APPDATA%",
                    app: (c) => <Link href="/app" className="text-violet-300 hover:underline">{c}</Link>,
                  })
                : t.rich("modeBrowserDownload", { b })}
          </p>
          <p className="mt-2 text-xs text-fg-subtle">
            {t("folderLabel", { os: activePath.os })}{" "}
            <code dir="ltr" className="rounded bg-surface px-1.5 py-0.5 text-violet-300">{activePath.path}</code>
          </p>
          <p className="mt-1 text-xs text-fg-subtle">
            {t.rich("folderVaries", { code })}
          </p>
        </details>
      </div>

      {/* ── WHY THE CARDS ARE NOT PRIMARY ─────────────────────────────────────────────────────────
          Every one of 1,271 cards carried `.btn-primary` — a saturated violet fill repeated down the
          whole page — while the genuinely primary action, "install/download all N", was a quiet
          tinted button above them. A grid in which everything is emphasised is a grid in which
          nothing is, and the one action that saves real time was the faintest thing on screen.

          Exactly inverted now: one primary above the grid, secondary in each card. */}
      {/* Grid */}
      {shown.length === 0 && query.trim() ? (
        <div className="mt-6 rounded-lg border border-line bg-surface p-5 text-sm">
          <h3 className="font-semibold text-fg">{t("noProfileTitle", { query: query.trim() })}</h3>
          {starters.length > 0 ? (
            <>
              <p className="mt-2 text-fg-muted">{t("noProfileBody", { material: fallbackMaterial })}</p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">{starters.map(card)}</div>
            </>
          ) : (
            <>
              <p className="mt-2 text-fg-muted">{t("noProfilePick")}</p>
              <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={t("materialLabel")}>
                {chipTypes.map((ty) => (
                  <button key={ty} type="button" onClick={() => setType(ty)} className="btn-secondary btn-sm">
                    {ty}
                  </button>
                ))}
              </div>
            </>
          )}
          <p className="mt-4 text-xs text-fg-subtle">{t("noProfileTuning")}</p>
        </div>
      ) : shown.length === 0 ? (
        <p className="mt-8 text-sm text-fg-muted">{t("noMatch")}</p>
      ) : (
        <div className="page-breakout mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map(card)}
        </div>
      )}
      {shown.length > visible.length && (
        <div className="mt-6 flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => setPage({ sig, n: limit + PAGE })}
            className="btn-secondary btn-md"
          >
            {t("showMore", { count: Math.min(PAGE, shown.length - visible.length) })}
          </button>
          <p className="text-xs text-fg-subtle" aria-live="polite">
            {t("showingOf", { shown: visible.length, total: shown.length })}
          </p>
        </div>
      )}

      {/* Manual import guide (always available; auto-opened on fallback download) */}
      <div className="mt-10 rounded-lg border border-line bg-surface-2 p-5">
        <button onClick={() => setShowGuide((s) => !s)} className="flex w-full items-center justify-between text-left focus:outline-none" aria-expanded={showGuide}>
          <span className="font-semibold text-fg">{t("guideTitle")}</span>
          <span className="text-fg-subtle" aria-hidden>{showGuide ? "▲" : "▼"}</span>
        </button>
        {showGuide && (
          <div className="mt-3 text-sm text-fg-muted">
            <p className="font-medium text-fg">{t("guideImportTitle")}</p>
            <p className="mt-1">
              {t.rich("guideImportBody", { b, code })}
            </p>
            <p className="mt-3 font-medium text-fg">{t("guideFolderTitle")}</p>
            <p className="mt-1">
              {t.rich("guideFolderBody", { code })}
            </p>
            <ul className="mt-1 space-y-0.5 text-xs text-fg-subtle">
              {OS_PATHS.map((o) => (
                <li key={o.os} dir="ltr" className="text-left"><span className={o.os === os ? "font-medium text-fg-muted" : ""}>{o.os}:</span> <code dir="ltr" className="text-violet-300">{o.path}</code></li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* One-time "quit Orca first" modal before the first install */}
      {pending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6" onClick={() => setPending(null)}>
          <div className="w-full max-w-sm rounded-lg border border-line bg-surface p-5 text-sm shadow-xl" onClick={(e) => e.stopPropagation()}>
            <p className="font-semibold text-fg">{t("modalTitle")}</p>
            <p className="mt-2 text-fg-muted">
              {t("modalBody")}
            </p>
            <p className="mt-2 text-xs text-fg-subtle">
              {t("modalPickOnce")}{" "}
              {pending === "bulk" ? t("modalBulk", { count: shown.length }) : t("modalSingle", { name: pending.name })}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setPending(null)} className="rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm text-fg transition hover:bg-surface-3">{t("cancel")}</button>
              <button onClick={confirmWarning} className="btn-primary btn-sm">{t("continueClosed")}</button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 left-1/2 z-50 max-w-[92vw] -translate-x-1/2 rounded-lg border px-4 py-2.5 text-sm shadow-lg ${
            toast.kind === "ok"
              ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
              : toast.kind === "warn"
                ? "border-amber-400/40 bg-amber-400/10 text-amber-200"
                : "border-red-400/40 bg-red-400/10 text-red-200"
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
