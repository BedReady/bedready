// What the extension converts FOR, and how it behaves on a download — one record, shared by the popup,
// the background worker and the in-page button.
//
// ── WHY THIS EXISTS ──────────────────────────────────────────────────────────────────────────────
// Until 0.4.0 every path hardcoded `cleanThreeMF(file, "u1", …)`, while bedready.io/convert had grown
// a printer picker (#39) and U1 nozzle variants. So the extension, the surface people meet first on
// MakerWorld, could do less than the page it links to — and a Bambu or Prusa owner who installed it
// got U1 files they could not use. The target list is the website's own registry (targets.ts), not a
// copy, so a printer added there reaches the extension on the next build.
//
// Stored in `storage.local` (no sync: four small values, and a per-browser choice is the honest
// default for a per-machine setting). Every reader goes through `loadSettings`, which validates each
// field — the stored record outlives the code that wrote it, and a removed printer id must fall back
// to the U1 rather than reach the engine.
import { canTarget, RETARGET_MACHINES, MACHINES, U1, U1_NOZZLES, U1_TESTED_NOZZLE, u1NozzleVariant, type Machine } from "../../src/lib/targets";
import type { CleanTarget, CleanOpts } from "../../src/lib/convert";
import { t } from "./i18n";

declare const browser: any;
declare const chrome: any;
const api: any = typeof browser !== "undefined" ? browser : typeof chrome !== "undefined" ? chrome : undefined;

export type Settings = {
  target: CleanTarget; // "u1", a RETARGET machine id, or "generic"
  nozzle: number; // U1 only: which of U1_NOZZLES
  autoConvert: boolean; // convert .3mf downloads from the model sites as they happen
  keepOriginal: boolean; // keep the downloaded original next to the converted copy
};

export const DEFAULTS: Settings = { target: "u1", nozzle: U1_TESTED_NOZZLE, autoConvert: true, keepOriginal: false };

/** Every target the extension offers, in the order the picker shows them. */
export const TARGETS: { id: CleanTarget; label: string; vendor: string }[] = [
  { id: "u1", label: "Snapmaker U1", vendor: "Snapmaker" },
  ...RETARGET_MACHINES.map((m) => ({ id: m.id as CleanTarget, label: m.name, vendor: m.vendor ?? t("vendorOther") })),
  { id: "generic", label: t("generic"), vendor: t("vendorOther") },
];

// A printer that was on offer when it was saved stays chosen: falling back to the U1 would convert for the wrong
// printer without a word. The converter refuses it, and the popup says so (targets.ts, canTarget).
const isTarget = (v: unknown): v is CleanTarget => TARGETS.some((t) => t.id === v) || (typeof v === "string" && Object.hasOwn(MACHINES, v));

export function sanitize(raw: unknown): Settings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    target: isTarget(o.target) ? o.target : DEFAULTS.target,
    nozzle: (U1_NOZZLES as readonly number[]).includes(o.nozzle as number) ? (o.nozzle as number) : DEFAULTS.nozzle,
    autoConvert: typeof o.autoConvert === "boolean" ? o.autoConvert : DEFAULTS.autoConvert,
    keepOriginal: typeof o.keepOriginal === "boolean" ? o.keepOriginal : DEFAULTS.keepOriginal,
  };
}

const KEY = "settings";

export async function loadSettings(): Promise<Settings> {
  try {
    const got = await api?.storage?.local?.get(KEY);
    return sanitize(got?.[KEY]);
  } catch {
    return { ...DEFAULTS }; // no storage (the smoke-test page, an old Safari) → behave as 0.3.0 did
  }
}

export async function saveSettings(s: Settings): Promise<void> {
  try {
    await api?.storage?.local?.set({ [KEY]: sanitize(s) });
  } catch { /* best-effort: the popup still converts with what is on screen */ }
}

/** Call `fn` whenever another surface changes the settings (the popup, while a tab shows the button). */
export function onSettingsChanged(fn: (s: Settings) => void): void {
  try {
    api?.storage?.onChanged?.addListener((changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === "local" && changes[KEY]) fn(sanitize(changes[KEY].newValue));
    });
  } catch { /* not in an extension context */ }
}

/** The machine a setting resolves to — the U1 at the chosen nozzle, a retarget printer, or none (generic). */
export function machineOf(s: Settings): Machine | undefined {
  if (s.target === "u1") return s.nozzle === U1_TESTED_NOZZLE ? U1 : u1NozzleVariant(s.nozzle);
  if (s.target === "generic" || s.target === "current") return undefined;
  return MACHINES[s.target];
}

/** The saved printer is one we no longer convert for (targets.ts, canTarget): ask before fetching a file. */
export function notOnOffer(s: Settings): boolean {
  const m = machineOf(s);
  return !!m && !canTarget(m);
}

const TOLD = "toldNotOnOffer";
/** Whether to say so about a download nobody asked us to convert: once for each saved choice. */
export async function tellNotOnOffer(s: Settings): Promise<boolean> {
  try {
    if ((await api?.storage?.local?.get(TOLD))?.[TOLD] === s.target) return false;
    await api?.storage?.local?.set({ [TOLD]: s.target });
  } catch { /* no storage: say it */ }
  return true;
}

/** Engine options for a one-click conversion (interception, the in-page button). */
export function quickOpts(s: Settings): CleanOpts {
  if (s.target !== "u1") return {};
  // U1: keep the creator's settings, and keep every colour (Full Spectrum is a no-op for ≤4-colour or
  // unpainted files, so those convert exactly as before). A non-tested nozzle passes its derived machine.
  return { mode: "preserve", fullSpectrum: true, ...(s.nozzle !== U1_TESTED_NOZZLE ? { machine: u1NozzleVariant(s.nozzle) } : {}) };
}

/** The short name a button or toast uses: "U1", "X1 Carbon", "MK4S + MMU3", "generic". */
export function shortName(s: Settings): string {
  if (s.target === "u1") return "U1";
  if (s.target === "generic") return t("genericShort");
  const m = MACHINES[s.target];
  if (!m) return s.target;
  return m.vendor && m.name.startsWith(m.vendor + " ") ? m.name.slice(m.vendor.length + 1) : m.name;
}

/** Output filename suffix — the same one bedready.io/convert writes, so files from both read alike. */
export function suffixOf(target: CleanTarget): string {
  return target === "u1" ? ".u1.3mf" : target === "generic" ? ".generic.3mf" : `.${target}.3mf`;
}

/** Does this name look like something we already wrote? Guards the interceptor against its own output. */
export function isOurOutput(name: string): boolean {
  // Chrome de-duplicates a second save as "model.u1 (1).3mf"; that is still ours.
  const n = name.toLowerCase().replace(/ \(\d+\)(\.3mf)$/, "$1");
  return ["generic", ...Object.keys(MACHINES)].some((id) => n.endsWith(suffixOf(id as CleanTarget).toLowerCase()));
}

/**
 * Is a file's embedded printer profile already the chosen target? Then converting it again changes
 * nothing useful, and the interceptor leaves the download alone. `printer` is `detectProfile().printer`.
 */
export function alreadyFor(s: Settings, info: { isU1: boolean; printer: string | null }): boolean {
  if (s.target === "u1") {
    if (!info.isU1) return false;
    // "Snapmaker U1 (0.4 nozzle)": a U1 file at another nozzle still needs converting to the chosen one.
    const nz = /\(([\d.]+)\s*nozzle\)/i.exec(info.printer || "");
    // No nozzle in the name ("Snapmaker U1" — seen from a real file): it is most likely the default
    // 0.4, so only a 0.4 owner may skip it; anyone else gets it converted to their nozzle.
    return nz ? Number(nz[1]) === s.nozzle : s.nozzle === U1_TESTED_NOZZLE;
  }
  if (s.target === "generic" || !info.printer) return false;
  const m = MACHINES[s.target];
  if (!m) return false;
  const p = info.printer.trim().toLowerCase();
  // Bambu writes "Bambu Lab X1 Carbon 0.4 nozzle": the machine name, then the nozzle.
  return [m.name, m.printerSettingsId, m.printerModel].some((n) => {
    const k = (n || "").toLowerCase();
    return !!k && (p === k || p.startsWith(k + " "));
  });
}

/** Started this long ago or more, a "new" download is a replay, not a click. */
export const FRESH_DOWNLOAD_MS = 2 * 60 * 1000;

/**
 * Is this downloads.onCreated item a download the user just started? Chrome also fires onCreated for
 * the items it restores from download history when it starts, every one of them, so without this
 * check each restart re-converted every model downloaded before (a user report, Nov 20 2026). A
 * restored item is complete or interrupted, and its startTime is when it first ran; a real click is
 * in_progress and started moments ago. Our own saves (byExtensionId) are never a click to convert.
 */
export function isFreshDownload(
  item: { state?: string; startTime?: string; byExtensionId?: string },
  ownId: string | undefined,
  now = Date.now(),
): boolean {
  if (item.state && item.state !== "in_progress") return false;
  if (ownId && item.byExtensionId === ownId) return false;
  const started = item.startTime ? Date.parse(item.startTime) : NaN;
  if (Number.isFinite(started) && now - started > FRESH_DOWNLOAD_MS) return false;
  return true;
}

/**
 * The file name a server gave a download (Content-Disposition), cleaned for saving, or null. RFC 6266:
 * filename* (RFC 5987, percent-encoded UTF-8) wins over filename. Only a .3mf name is accepted, and any
 * path in it is dropped, so a header can never steer the save outside the downloads folder.
 */
export function filenameFromDisposition(header: string | null | undefined): string | null {
  if (!header) return null;
  let name: string | null = null;
  const star = /filename\*\s*=\s*([^;]+)/i.exec(header);
  if (star) {
    const v = star[1].trim().replace(/^"(.*)"$/, "$1");
    const m = /^[\w!#$%&+.^`|~-]*'[^']*'(.*)$/.exec(v);
    try { name = decodeURIComponent(m ? m[1] : v); } catch { name = null; }
  }
  if (!name) {
    const plain = /filename\s*=\s*("((?:[^"\\]|\\.)*)"|[^;]+)/i.exec(header);
    if (plain) name = (plain[2] !== undefined ? plain[2].replace(/\\(.)/g, "$1") : plain[1]).trim();
  }
  if (!name) return null;
  name = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f:*?"<>|]/g, "_").trim();
  return /^[^.].*\.3mf$/i.test(name) ? name : null;
}

/**
 * Does a name look like a CDN object key rather than a person's title? MakerWorld's CDN serves files
 * under hex or random keys ("a3f9…e1.3mf"), which made converted files arrive as "a3f9…e1.u1.3mf".
 */
export function looksMachineNamed(name: string): boolean {
  const stem = name.replace(/\.3mf$/i, "");
  return /^[0-9a-f-]{16,}$/i.test(stem) || (/^[A-Za-z0-9_-]{20,}$/.test(stem) && !/[ _-][A-Za-z]{3,}/.test(stem) && /\d/.test(stem));
}
