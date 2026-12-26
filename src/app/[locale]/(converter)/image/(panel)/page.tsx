"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { shownNumber } from "@/lib/shown-number";
import { reliefGrid } from "@/lib/relief-grid";
import dynamic from "next/dynamic";
import { quantize, despeckle, buildPanelMesh, buildImage3MF, type Quantized, type PanelMesh } from "@/lib/image-model";
import { DEFAULT_CMYW } from "@/lib/lithophane";
import { nearestFilament } from "@/lib/filament-colors";
import { cleanThreeMFAsync } from "@/lib/convert-client";
import { isChunkLoadError } from "@/lib/chunk-reload";
import PreviewFailed from "@/components/PreviewFailed";
import { download } from "@/lib/convert";
import { stageConvertedFile } from "@/lib/convert-handoff";
import ShareOnMakerRun from "@/components/ShareOnMakerRun";
import type { MeshData } from "@/lib/paint";
import PlateHeads from "@/components/PlateHeads";
import NoticeIcon from "@/components/NoticeIcon";
import WorkerLate from "@/components/WorkerLate";
import { useEarlyFiles } from "@/lib/use-early-files";
import ToolTabs from "@/components/ToolTabs";
import { imageRecipeQuery, parseImageRecipe } from "@/lib/image-recipe";
import NumberField from "@/components/NumberField";
import { isHeic, looksHeic } from "@/lib/heic";
import PreviewWaiting from "@/components/PreviewWaiting";
import PrinterPicker, { storedImageTarget } from "@/components/PrinterPicker";
import { bedShortSide, isToolchanger, printerLabel, reliefHeads, targetSlug } from "@/lib/image-targets";
import { forTarget } from "@/lib/image-retarget";
import { prusaPickFirst, U1, type Machine } from "@/lib/targets";

// three.js only loads once a preview mesh exists (matches the converter's on-demand PaintPreview).
const PaintPreview = dynamic(() => import("@/components/PaintPreview").catch(() => ({ default: PreviewFailed })), {
  ssr: false,
  loading: () => (
    <div className="flex h-[380px] w-full items-center justify-center rounded-lg border border-line bg-surface-2 ">
      <PreviewWaiting />
    </div>
  ),
});

// Wrap a generated panel mesh as the MeshData shape PaintPreview consumes (it only reads positions +
// faceState + colorForState). base faces (state 0) count toward the base slot in usage.
function panelToMeshData(panel: PanelMesh, baseState = 1): MeshData {
  const usage: number[] = new Array(panel.palette.length).fill(0);
  const present = new Set<number>();
  for (const s of panel.faceState) {
    const idx = (s === 0 ? baseState : s) - 1;
    if (idx >= 0 && idx < usage.length) usage[idx]++;
    if (s > 0) present.add(s);
  }
  const triangleCount = panel.positions.length / 9;
  return {
    positions: panel.positions,
    mmPerUnit: 1, // built here, in millimetres — there is no source document to disagree with
    faceState: panel.faceState,
    palette: panel.palette,
    usage,
    statesPresent: [...present].sort((a, b) => a - b),
    baseState,
    triangleCount,
    skipped: false,
    sampled: false,
    parts: [{ name: "image", objectId: 1, positions: panel.positions, faceState: panel.faceState, triangleCount }],
    plates: [],
  };
}

// Image → U1 color print (flat-panel beta). Turn a photo/logo/artwork into a flat multicolor plate the
// Snapmaker U1 can print: quantize to ≤4 colors, paint the top surface per color, and hand it to the same
// converter engine the rest of the site uses (nothing is uploaded — it all runs in your browser).

type Status = "idle" | "ready" | "working" | "done" | "error";


// The relief solver's simulated colours (RGBA, one pixel per cell) as an image URL for the page.
function previewUrl(px: Uint8ClampedArray, w: number, h: number): string | null {
  if (!w || !h || px.length < w * h * 4) return null;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, 0);
  return c.toDataURL("image/png");
}

// The print width whose relief grid the filament picker always reads (the size field's default).
const PICK_WIDTH_MM = 100;

// Draw an image file onto a canvas downsampled so the LONGEST side is `grid` px, and read its RGBA.
async function pixelsFromFile(file: File, grid: number): Promise<{ px: Uint8ClampedArray; w: number; h: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("image-decode-failed")); // internal; the UI shows t("errRead")
      el.src = url;
    });
    const scale = grid / Math.max(img.naturalWidth, img.naturalHeight);
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    return { px: ctx.getImageData(0, 0, w, h).data, w, h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function ImagePage() {
  const t = useTranslations("image");
  const shown = shownNumber(useLocale()); // numbers people read; never for a value in a file
  const tConvert = useTranslations("convert");
  const stale = useTranslations("error")("stale");
  const [status, setStatus] = useState<Status>("idle");
  // A file was made on this page: shows "Share on MakerRun" under the download buttons.
  const [made, setMade] = useState(false);
  /** Download, and keep the file for "Share on MakerRun" (the upload tab asks for it). */
  function deliver(blob: Blob, name: string) {
    download(blob, name);
    stageConvertedFile(new File([blob], name, { type: "model/3mf" }));
    setMade(true);
  }
  const [message, setMessage] = useState("");
  const [fileName, setFileName] = useState("");
  const [q, setQ] = useState<Quantized | null>(null);
  const [preview, setPreview] = useState<MeshData | null>(null);
  const [colors, setColors] = useState(4);
  const [sizeMM, setSizeMM] = useState(100);
  // The printer the file is built for (PrinterPicker). The tools build a U1 file; any other printer's
  // comes from it by the converter's retarget (lib/image-retarget.ts).
  const [target, setTarget] = useState<Machine>(U1);
  useEffect(() => { setTarget(storedImageTarget()); }, []);
  const maxSize = Math.min(250, bedShortSide(target));
  useEffect(() => { setSizeMM((s) => Math.min(s, maxSize)); }, [maxSize]);
  const onU1 = target.id === U1.id;
  const printer = printerLabel(target);
  const [thickness, setThickness] = useState(2.4);
  // Grid px on the longest side: 250 is one cell per 0.4 mm nozzle line at the default 100 mm. It was
  // 140, so every cell was 0.71 mm and a portrait came out as coarse blocks (Nov 2026).
  const detail = 250;
  const [relief, setRelief] = useState(false); // raise the top by brightness → a 3D relief
  const [reliefDepth, setReliefDepth] = useState(2); // mm of relief above the base
  const [dragOver, setDragOver] = useState(false);
  // HueForge relief is a different technique from the flat panel above, not a variant of it: the
  // surface HEIGHT varies per pixel and the filaments swap at global Z heights, so colour comes from
  // light transmitted through the stack. That's what gets photographic gradients out of four spools.
  const [hueforge, setHueforge] = useState(false);
  // Relief in black, greys and white rather than the photo's own colours.
  const [hfGray, setHfGray] = useState(false);
  // HueForge's own filament count (2–10): above the U1's four heads the file pauses for a spool swap
  // (hueforge-pipeline). The flat plate keeps the shared 2–4 colour select.
  const [hfColors, setHfColors] = useState(4);
  // Full colour (fullcolour.ts): C/M/Y chosen per pixel over a white base, instead of filaments
  // swapped at global heights. A different print from the height-band relief, so its own style.
  const [hfFull, setHfFull] = useState(false);
  const [fullResult, setFullResult] = useState<{ preview: string | null; mm: number } | null>(null);
  // Includes the filaments, because relief mode picks its OWN — they are not the palette shown in
  // "Colors used", which comes from the flat-panel quantiser. Downloading a file containing four
  // colours the page never displayed is a good way to lose someone's trust in the output.
  const [hfQuality, setHfQuality] = useState<
    { deltaE: number; colors: number; automatic: boolean; filaments: { hex: string; name?: string | null }[]; preview: string | null; gray: boolean; swaps: { z: number; toolhead: number; fromColour: string; toColour: string }[] } | null
  >(null);
  const rawPixels = useRef<{ px: Uint8ClampedArray; w: number; h: number } | null>(null);
  const fileRef = useRef<File | null>(null); // re-read at print resolution for the relief
  const photoRun = useRef(0); // each photo picked; a slower, older one never lands on a newer one
  const [photo, setPhoto] = useState(0); // the photo on the page, counted: two photos can share a file name
  const lumaRef = useRef<Float32Array | null>(null); // per-cell brightness 0..1 for relief height
  const previewCanvas = useRef<HTMLCanvasElement | null>(null);

  // A shared settings link (/image?mode=…, see image-recipe.ts) sets the starting controls; the
  // visitor's own photo is still what gets printed. Read once, on arrival.
  const [recipeApplied, setRecipeApplied] = useState(false);
  const [recipeCopied, setRecipeCopied] = useState(false);
  useEffect(() => {
    const r = parseImageRecipe(window.location.search);
    if (!Object.keys(r).length) return;
    if (r.mode) {
      setHueforge(r.mode === "hueforge" || r.mode === "hueforge-gray" || r.mode === "hueforge-full");
      setHfGray(r.mode === "hueforge-gray");
      setHfFull(r.mode === "hueforge-full");
      setRelief(r.mode === "relief");
    }
    if (r.size !== undefined) setSizeMM(r.size);
    if (r.colors !== undefined) setColors(r.colors);
    if (r.base !== undefined) setThickness(r.base);
    if (r.depth !== undefined) setReliefDepth(r.depth);
    setRecipeApplied(true);
  }, []);
  async function copyRecipe() {
    const mode = hueforge ? (hfFull ? "hueforge-full" : hfGray ? "hueforge-gray" : "hueforge") : relief ? "relief" : "flat";
    const url = `${window.location.origin}${window.location.pathname}${imageRecipeQuery({ mode, size: sizeMM, colors, base: thickness, depth: reliefDepth })}`;
    try {
      await navigator.clipboard.writeText(url);
      setRecipeCopied(true);
      setTimeout(() => setRecipeCopied(false), 2000);
    } catch {
      /* clipboard blocked: nothing to do */
    }
  }

  // Re-quantize the currently-loaded image at the current settings.
  const requantize = useCallback((k: number) => {
    const raw = rawPixels.current;
    if (!raw) return;
    // No dithering, and one despeckle pass. Dithering was on by default and fakes in-between tones
    // with scattered single cells; at 0.4–0.7 mm a printed cell is a visible dot, so a portrait
    // printed as noise. Flat tones plus despeckle keep the face and drop the stray specks.
    setQ(despeckle(quantize(raw.px, raw.w, raw.h, k)));
  }, []);

  // Paint the 2D preview once the canvas exists. It used to be painted inside requantize, which runs
  // before the first "ready" render mounts the canvas, so the first image never showed: the box stayed
  // empty until the colour count changed.
  useEffect(() => {
    const cv = previewCanvas.current;
    if (!q || !cv) return;
    const scale = Math.max(2, Math.ceil(360 / Math.max(q.width, q.height))); // CSS caps it at 360px tall
    cv.width = q.width * scale;
    cv.height = q.height * scale;
    const ctx = cv.getContext("2d")!;
    for (let y = 0; y < q.height; y++) {
      for (let x = 0; x < q.width; x++) {
        ctx.fillStyle = q.palette[q.indices[y * q.width + x]] ?? "#000000";
        ctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }
  }, [q]);

  const onFile = useCallback(async (file: File | undefined) => {
    if (!file) return;
    const run = ++photoRun.current;
    if (!/^image\//.test(file.type) && !looksHeic(file)) { setStatus("error"); setMessage(t("errNotImage")); return; }
    setStatus("working"); setMessage(t("reading"));
    try {
      const raw = await pixelsFromFile(file, detail);
      if (run !== photoRun.current) return;
      // Only now does the page belong to this photo. Taken before the decode, a photo that failed left
      // its name and file behind the old photo's preview, and downloads came out misnamed or broken.
      fileRef.current = file;
      setFileName(file.name); setMade(false);
      // The relief result on screen (filaments to load, swap plan) was the previous photo's.
      setHfQuality(null); setFullResult(null);
      setPhoto(run);
      rawPixels.current = raw;
      // Per-cell brightness (Rec.709 luma) for the optional relief height map.
      const luma = new Float32Array(raw.w * raw.h);
      for (let i = 0; i < luma.length; i++) luma[i] = (0.2126 * raw.px[i * 4] + 0.7152 * raw.px[i * 4 + 1] + 0.0722 * raw.px[i * 4 + 2]) / 255;
      lumaRef.current = luma;
      requantize(colors);
      setStatus("ready"); setMessage("");
    } catch {
      const heic = await isHeic(file);
      if (run !== photoRun.current) return;
      // The decoder's own message ("image-decode-failed") is internal — always show the translated one.
      // An iPhone HEIC photo gets its own: this browser cannot open it, and here is what to do.
      setStatus("error"); setMessage(heic ? t("errHeic") : t("errRead"));
    }
  }, [detail, colors, requantize, t]);

  function setColorsAndPreview(k: number) { setColors(k); requantize(k); }

  // Build the 3D preview mesh when the colors or relief change (a fixed preview size keeps three.js from
  // rebuilding on every size/thickness tweak — those don't change how it looks, only the output scale).
  useEffect(() => {
    if (!q) { setPreview(null); return; }
    const panel = buildPanelMesh(q, {
      widthMM: 80,
      thicknessMM: 2.4,
      ...(relief && lumaRef.current ? { reliefMM: reliefDepth, luma: lumaRef.current } : {}),
    });
    setPreview(panelToMeshData(panel));
  }, [q, relief, reliefDepth]);

  const colorForState = useCallback((s: number) => {
    const pal = q?.palette ?? [];
    return pal[(s === 0 ? 1 : s) - 1] ?? pal[0] ?? "#cccccc";
  }, [q]);
  const colorKey = (q?.palette.join(",") ?? "") + (relief ? `-r${reliefDepth}` : "");

  /** Photo -> relief -> Orca-ready U1 3MF, from the photo re-read at print resolution (reliefGrid). */
  async function makeHueForge() {
    const preview = rawPixels.current;
    const file = fileRef.current;
    if (!preview || !file) return;
    const run = photoRun.current; // a newer photo: this result is not its own
    setStatus("working");
    setMessage(t("hfBuilding"));
    setHfQuality(null);
    try {
      const px = await pixelsFromFile(file, reliefGrid(sizeMM, preview.w, preview.h, detail));
      // The filaments are picked from the photo at the default 100 mm grid, whatever the print size.
      // Picked from `px`, a portrait's skin flipped between tan and brown as the size changed, because
      // the picker's clusters move with the pixel count (Nov 2026) — a maker resizing a print would be
      // asked to load different spools for the same photo.
      const pickGrid = reliefGrid(PICK_WIDTH_MM, preview.w, preview.h, detail);
      const pickPx = pickGrid === Math.max(px.w, px.h) ? px : await pixelsFromFile(file, pickGrid);
      const base = fileName.replace(/\.[^.]+$/, "") || "image";
      // Loaded on demand: the relief engine plus the 572-key U1 settings template are dead weight
      // for everyone who only wants the flat panel.
      const { imageToHueForgeU1 } = await import("@/lib/hueforge-pipeline");
      if (run !== photoRun.current) return;
      const r = imageToHueForgeU1({ data: px.px, width: px.w, height: px.h }, {
        maxColors: hfColors,
        // The chosen printer's heads: past them the file pauses for a spool swap (an INDX 8T holds 8).
        heads: reliefHeads(target),
        grayscale: hfGray,
        widthMm: sizeMM,
        pickFrom: { data: pickPx.px, width: pickPx.w, height: pickPx.h },
        // No extra smoothing: the optimised solve clips lone towers itself, and smoothing on top
        // blurs fine detail (the desktop app found crisp, smooth 0, clearly better).
        name: base,
      });
      if (!r) { setStatus("error"); setMessage(t("hfFailed")); return; }
      setHfQuality({
        deltaE: r.meanDeltaE,
        colors: r.plan.colorCount,
        automatic: r.plan.automatic,
        filaments: r.filaments.map((f) => ({ hex: f.hex, name: f.name })),
        preview: previewUrl(r.solve.preview, r.solve.width, r.solve.height),
        gray: hfGray,
        swaps: r.swaps.map(({ z, toolhead, fromColour, toColour }) => ({ z, toolhead, fromColour, toColour })),
      });
      const out = await forTarget(r.bytes, base, target);
      if (run !== photoRun.current) return;
      deliver(out, `${base}.hueforge.${targetSlug(target)}.3mf`);
      setStatus("done");
      setMessage(onU1 ? t("hfDone") : t("doneFor", { printer }));
    } catch (e) {
      if (run !== photoRun.current) return;
      console.error("[hueforge]", e);
      setStatus("error");
      setMessage(isChunkLoadError(e as Error) ? stale : t("hfFailed"));
    }
  }

  // Full colour's room-light preview, BEFORE any download: solved in the worker without the mesh
  // (the slow half), re-run when the style, photo or size changes. Debounced, and a newer run wins —
  // a slow solve for an old size never replaces the current one.
  const photoInput = useRef<HTMLInputElement>(null);
  useEarlyFiles(photoInput, (fs) => void onFile(fs[0]));

  const fullRun = useRef(0);
  useEffect(() => {
    if (!hueforge || !hfFull || !fileName) return;
    const run = ++fullRun.current;
    const timer = setTimeout(async () => {
      const raw = rawPixels.current;
      const file = fileRef.current;
      if (!raw || !file) return;
      try {
        const px = await pixelsFromFile(file, reliefGrid(sizeMM, raw.w, raw.h, detail));
        const { planFullColourAsync } = await import("@/lib/fullcolour-client");
        const r = await planFullColourAsync({ data: px.px, width: px.w, height: px.h }, { widthMm: sizeMM, heightMm: (sizeMM * px.h) / px.w }, "preview", false);
        if (run === fullRun.current) setFullResult({ preview: previewUrl(r.preview, r.gw, r.gh), mm: Math.round(r.sizeMm.z * 10) / 10 });
      } catch (e) {
        console.error("[fullcolor preview]", e);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [hueforge, hfFull, fileName, photo, sizeMM]);

  // Full colour runs in a worker (fullcolour-client.ts): a 100 mm photo is seconds of solving plus a
  // million-triangle mesh. Same print grid as the relief, so the cells sit on the 0.4 mm nozzle.
  async function makeFullColour() {
    const preview = rawPixels.current;
    const file = fileRef.current;
    if (!preview || !file) return;
    const run = photoRun.current;
    setStatus("working");
    setMessage(t("hfBuilding"));
    try {
      const px = await pixelsFromFile(file, reliefGrid(sizeMM, preview.w, preview.h, detail));
      const base = fileName.replace(/\.[^.]+$/, "") || "image";
      const { planFullColourAsync } = await import("@/lib/fullcolour-client");
      const heightMm = (sizeMM * px.h) / px.w;
      const r = await planFullColourAsync({ data: px.px, width: px.w, height: px.h }, { widthMm: sizeMM, heightMm }, base, true);
      if (run !== photoRun.current) return;
      if (!r.bytes) { setStatus("error"); setMessage(t("hfFailed")); return; }
      setFullResult({ preview: previewUrl(r.preview, r.gw, r.gh), mm: Math.round(r.sizeMm.z * 10) / 10 });
      const out = await forTarget(r.bytes, base, target);
      if (run !== photoRun.current) return;
      deliver(out, `${base}.fullcolor.${targetSlug(target)}.3mf`);
      setStatus("done");
      setMessage(onU1 ? t("hfFullDone") : t("doneFor", { printer }));
    } catch (e) {
      if (run !== photoRun.current) return;
      console.error("[fullcolor]", e);
      setStatus("error");
      setMessage(isChunkLoadError(e as Error) ? stale : t("hfFailed"));
    }
  }

  async function makeAndDownload(u1: boolean) {
    if (!q) return;
    const run = photoRun.current;
    setStatus("working");
    setMessage(u1 ? (onU1 ? t("buildingU1") : t("buildingFor", { printer })) : t("buildingPainted"));
    try {
      const mesh = buildPanelMesh(q, {
        widthMM: sizeMM,
        thicknessMM: thickness,
        ...(relief && lumaRef.current ? { reliefMM: reliefDepth, luma: lumaRef.current } : {}),
      });
      const bytes = buildImage3MF(mesh, fileName.replace(/\.[^.]+$/, "") || "image");
      const base = (fileName.replace(/\.[^.]+$/, "") || "image");
      if (!u1) {
        deliver(new Blob([bytes as BlobPart], { type: "model/3mf" }), `${base}.painted.3mf`);
        setStatus("done"); setMessage(t("donePainted"));
        return;
      }
      // Hand the painted panel to the same engine the converter uses → stamp the tested U1 profile.
      const inFile = new File([bytes as BlobPart], `${base}.3mf`, { type: "model/3mf" });
      const res = await cleanThreeMFAsync(inFile, "u1", { mode: "stamp" });
      const out = await forTarget(res.blob, base, target);
      if (run !== photoRun.current) return;
      deliver(out, `${base}.${targetSlug(target)}.3mf`);
      setStatus("done"); setMessage(onU1 ? t("doneU1") : t("doneFor", { printer }));
    } catch (e) {
      if (run !== photoRun.current) return;
      console.error(e);
      setStatus("error");
      setMessage(isChunkLoadError(e as Error) ? stale : t("errBuild"));
    }
  }

  return (
    <main className={`page-read py-10${q ? " tool-split" : ""}`}>
      {/* Image and HueForge are one page: their tabs switch the mode here (file kept) instead of
          reloading, and write the mode to the URL so a reload or a shared link lands on the same tab. */}
      <ToolTabs
        active={hueforge ? "hueforge" : "image"}
        onPick={(id) => {
          if (id !== "image" && id !== "hueforge") return false;
          setHueforge(id === "hueforge");
          setHfQuality(null);
          window.history.replaceState(null, "", id === "hueforge" ? "?mode=hueforge" : window.location.pathname);
          return true;
        }}
      />
      {/* The tool-suite title block (Dec 2026, Figma 97:727): 32 px title, one-line promise, then the
          plate. "Print on" follows the plate, and the preview moves beside the settings once an image
          is loaded. The lithophane link that sat here is the Lithophane tab now. */}
      <h1 className="text-[1.75rem] font-bold leading-tight text-fg sm:text-[2rem]">
        {t("heading")} <span className="ms-2 rounded bg-violet-400/15 px-1.5 py-0.5 align-middle text-xs font-semibold text-violet-300">{t("beta")}</span>
      </h1>
      <p className="mt-1 text-[0.9375rem] text-fg-muted">{hueforge ? t("promiseHf") : t("promise")}</p>

      {/* Dropzone */}
      <label
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); onFile(e.dataTransfer.files?.[0]); }}
        data-over={dragOver || undefined}
        className="plate mt-5 flex cursor-pointer flex-col items-center gap-4 px-6 pb-8 pt-6 sm:gap-6 text-center focus-within:outline focus-within:outline-3 focus-within:outline-offset-3 focus-within:outline-[var(--slot-3)]"
      >
        <input ref={photoInput} type="file" accept="image/*" className="sr-only" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
        <PlateHeads />
        <span className="mt-2 text-xl font-semibold text-[#eeece6]" style={{ fontStretch: "112%" }}>{fileName || t("dropzone")}</span>
        <span className="-mt-4 text-sm text-[#d2cec5]">{t("dropzoneHint")}</span>
      </label>

      {/* Always there: a screen reader only speaks what changes inside a status region it already knows. */}
      <div role="status">
        {message && status !== "error" && (
          <p className={`notice mt-4 ${status === "done" ? "notice-ok" : "notice-info"}`}>
            <NoticeIcon level={status === "done" ? "ok" : "info"} />
            <span>{message}</span>
          </p>
        )}
      </div>
      {message && status === "error" && (
        <p role="alert" className="notice notice-warn mt-4">
          <NoticeIcon level="warn" />
          <span>{message}</span>
        </p>
      )}

      {/* The full description, under the plate until an image is picked. */}
      {!q && <p className="mt-6 max-w-2xl text-sm leading-relaxed text-fg-muted">{t("intro", { colors })}</p>}

      {/* The preview: beside the settings from 64rem, sticky (globals.css "The tool split"); on a
          phone it follows the plate. */}
      {/* min-w-0 + max-w-full: a grid item's min-width is its content's, and the canvas's intrinsic
          width is the image grid (360 px), so on a 390 px phone the card pushed the page 20 px
          past the screen (Dec 2026 review). Now the canvas scales down; h-auto keeps its shape. */}
      {q && (
        <div role="region" aria-label={t("previewRegion")} tabIndex={0} className="tool-aside mt-6 grid gap-5 sm:grid-cols-[1fr_auto] lg:grid-cols-1">
          <div className="min-w-0 rounded-lg border border-line bg-surface-2 p-3">
            <canvas ref={previewCanvas} role="img" aria-label={t("preview2dLabel", { colors })} className="mx-auto h-auto max-h-[360px] w-auto max-w-full rounded-lg [image-rendering:pixelated]" />
          </div>
          {/* This palette is the FLAT quantiser's, and it is computed the moment an image loads —
              relief mode never uses it. Turning relief on used to leave four unrelated swatches
              sitting under a bare "Colors used" heading, above a relief file containing four
              different ones. Not hidden, because the flat downloads stay available in relief mode:
              scoped instead, so each palette says which file it belongs to. */}
          {/* data-testid: the e2e suite compares these swatches against the bytes of the file the
              buttons actually produce — see e2e/image-downloads.spec.ts. */}
          <div className="flex min-w-0 flex-col gap-2" data-testid="flat-palette">
            <p className="text-xs font-medium text-fg-muted">{hueforge ? t("colorsUsedFlat") : t("colorsUsed")}</p>
            {q.palette.map((hex, i) => (
              <span key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted">
                <span className="h-5 w-5 rounded border border-line" style={{ background: hex }} />
                <span dir="ltr" className="tabular-nums">{hex}</span>
                {/* The nearest ordinary filament colour, so the swatch says what to load. */}
                {nearestFilament(hex) && <span className="text-fg-subtle">{t("nearestFilament", { name: t(`filamentNames.${nearestFilament(hex)}`) })}</span>}
                {i === 0 && <span>· {t("base")}</span>}
              </span>
            ))}
            {hueforge && <p className="mt-1 max-w-[16rem] text-xs text-fg-subtle">{t("hfFlatNote")}</p>}
          </div>
          {/* 3D preview — shows the actual plate, including relief height. */}
          {preview && (
            <div className="sm:col-span-2 lg:col-span-1">
              {/* Same scoping as the palette: this mesh is the flat plate. A HueForge relief has its
                  own geometry, which we do not render — so say what is on screen rather than let it
                  be read as a preview of the file the relief button produces. */}
              <p className="mb-1.5 text-xs font-medium text-fg-muted">
                {hueforge ? t("preview3dFlat") : relief ? t("preview3dRelief") : t("preview3d")}
              </p>
              <PaintPreview mesh={preview} colorForState={colorForState} colorKey={colorKey} label={t("preview3dLabel")} />
            </div>
          )}
        </div>
      )}

      {/* Print on (Figma 46:247): the printer the downloads are built for. */}
      <PrinterPicker
        value={target}
        onChange={setTarget}
        label={t("printOn")}
        goneText={t("printerGone")}
        hint={t("printOnHint")}
        note={prusaPickFirst(target) ? tConvert("warnPrusaPickFirst", { printer }) : target.id !== U1.id && tConvert("warnPickFilament")}
        className="mt-6 rounded-lg border border-line bg-surface-2 p-4"
      />

      {q && (
        <>
          {/* Controls */}
          <div className="mt-5 grid gap-4 rounded-lg border border-line bg-surface-2 p-4 sm:grid-cols-3">
            <label className="text-xs text-fg-muted">
              {t("labelColors")}
              <select value={colors} onChange={(e) => setColorsAndPreview(Number(e.target.value))} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg">
                {[2, 3, 4].map((k) => <option key={k} value={k} className="bg-surface">{t("nColors", { count: k })}</option>)}
              </select>
            </label>
            <NumberField label={t("labelSize")} min={20} max={maxSize} value={sizeMM} onChange={setSizeMM} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg" />
            <NumberField label={t("labelThickness")} min={1} max={10} step={0.2} value={thickness} onChange={setThickness} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg" />
            <label className="flex items-center gap-2 text-xs text-fg-muted sm:col-span-3">
              <input type="checkbox" checked={relief} onChange={(e) => setRelief(e.target.checked)} className="h-4 w-4 rounded border-line" />
              {t("labelRelief")}
            </label>
            {relief && (
              <label className="text-xs text-fg-muted sm:col-span-3">
                {t("labelReliefDepth", { value: shown.n(reliefDepth, 1) })}
                <input type="range" min={0.4} max={6} step={0.2} value={reliefDepth} onChange={(e) => setReliefDepth(Number(e.target.value))} className="mt-1 w-full accent-violet-500" />
              </label>
            )}
          </div>

          {/* Actions */}
          {/* Relief is its own output, so it gets its own control rather than changing what the
              existing buttons do. */}
          <label className="mt-5 flex items-start gap-2 rounded-lg border border-violet-400/25 bg-violet-400/[0.06] p-4 text-sm text-fg-muted">
            <input
              type="checkbox"
              checked={hueforge}
              onChange={(e) => { setHueforge(e.target.checked); setHfQuality(null); }}
              className="mt-0.5 h-4 w-4 rounded border-line accent-violet-500"
            />
            <span>
              <span className="font-medium text-fg">{t("hfLabel")}</span>
              <span className="ml-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-xs text-amber-200">{t("hfExperimental")}</span>
              <span className="mt-1 block text-xs text-fg-subtle">{t("hfDesc")}</span>
            </span>
          </label>
          {hueforge && (
            <div className="mt-2 px-4">
              <p className="text-sm font-medium text-fg-muted">{t("hfStyle")}</p>
              <div className="mt-1 inline-flex flex-wrap rounded-lg border border-line bg-surface-2 p-1 text-sm" role="group" aria-label={t("hfStyle")}>
                <button
                  type="button"
                  aria-pressed={!hfFull}
                  onClick={() => { setHfFull(false); setFullResult(null); }}
                  className={`rounded-lg px-3 py-1.5 ${!hfFull ? "bg-violet-600 text-on-accent" : "text-fg-muted hover:text-fg"}`}
                >
                  {t("hfStyleBands")}
                </button>
                <button
                  type="button"
                  aria-pressed={hfFull}
                  onClick={() => { setHfFull(true); setHfQuality(null); }}
                  className={`rounded-lg px-3 py-1.5 ${hfFull ? "bg-violet-600 text-on-accent" : "text-fg-muted hover:text-fg"}`}
                >
                  {t("hfStyleFull")}
                </button>
              </div>
              {!hfFull && (
                <>
                  <label className="mt-3 block text-sm font-medium text-fg-muted">
                    {t("hfFilamentsLabel")}
                    <select
                      value={hfColors}
                      onChange={(e) => { setHfColors(Number(e.target.value)); setHfQuality(null); }}
                      className="mt-1 block rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal text-fg"
                    >
                      {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((k) => <option key={k} value={k} className="bg-surface">{t("nFilaments", { count: k })}</option>)}
                    </select>
                  </label>
                  {hfColors > reliefHeads(target) && <p className="mt-2 max-w-prose text-xs text-fg-subtle">{t("hfManyNote", { heads: reliefHeads(target) })}</p>}
                </>
              )}
              {hfFull && (
                <>
                  <p className="mt-2 max-w-prose text-xs text-fg-subtle">{t("hfFullNote")}</p>
                  {!isToolchanger(target) && (
                    <p role="note" className="notice notice-warn mt-2 max-w-prose text-xs">
                      {t("purgeNote", { printer })}
                    </p>
                  )}
                  {/* The four spools this print needs, in slot order — fixed for this style. */}
                  <p className="mt-2 flex flex-wrap items-center gap-3 text-xs text-fg-muted">
                    <span>{t("hfFullSlots")}</span>
                    {/* The same constant the file is written from, so the page names the spools it ships. */}
                    {DEFAULT_CMYW.map(({ hex }, i) => (
                      <span key={hex} className="inline-flex items-center gap-1" data-testid="fullcolor-slot">
                        <span className="h-4 w-4 rounded border border-line" style={{ background: hex }} aria-hidden />
                        <span dir="ltr" className="tabular-nums">T{i + 1} {hex.toUpperCase()}</span>
                      </span>
                    ))}
                  </p>
                </>
              )}
            </div>
          )}
          {hueforge && !hfFull && (
            <label className="mt-2 flex items-start gap-2 px-4 text-sm text-fg-muted">
              <input
                type="checkbox"
                checked={hfGray}
                onChange={(e) => { setHfGray(e.target.checked); setHfQuality(null); }}
                className="mt-0.5 h-4 w-4 rounded border-line accent-violet-500"
              />
              <span>
                <span className="font-medium text-fg">{t("hfGray")}</span>
                <span className="mt-1 block text-xs text-fg-subtle">{t("hfGrayDesc")}</span>
              </span>
            </label>
          )}

          {/* Share the set-up, never the photo: the link carries only the settings above. */}
          <p className="mt-3 flex flex-wrap items-center gap-3 text-xs text-fg-subtle">
            <button type="button" onClick={copyRecipe} className="btn-secondary btn-sm">
              {recipeCopied ? t("recipeCopied") : t("copyRecipe")}
            </button>
            <span>{recipeApplied ? t("recipeApplied") : t("recipeNote")}</span>
          </p>

          {hfQuality && (
            <div className="mt-3 rounded-lg border border-line bg-surface-2 px-4 py-3 text-xs text-fg-muted">
              <p>
                {t("hfQuality", { deltaE: shown.n(hfQuality.deltaE, 1), colors: hfQuality.colors })}{" "}
                {hfQuality.automatic ? (onU1 ? t("hfAutomatic") : t("hfAutomaticOn", { printer })) : t("hfReload")}
              </p>
              {/* The filaments actually IN the file — bottom of the stack first, which is the order
                  they have to be loaded in for the transmission maths to hold. */}
              <p className="mt-2 flex flex-wrap items-center gap-2" data-testid="relief-filaments">
                <span>{t("hfFilaments")}</span>
                {/* The colour's name when the picker chose it (a colour you can ask a shop for), and
                    the hex either way, since that is what goes in the slicer. */}
                {hfQuality.filaments.map(({ hex, name }, i) => (
                  <span key={hex + i} className="inline-flex items-center gap-1">
                    <span className="h-4 w-4 rounded border border-line" style={{ background: hex }} aria-hidden />
                    {name && t.has(`filamentNames.${name}`) && <span className="text-fg">{t(`filamentNames.${name}`)}</span>}
                    <span dir="ltr" className="tabular-nums">{hex}</span>
                  </span>
                ))}
              </p>
              {/* The engine's own composite of the stack it just wrote — the only picture of the relief
                  on the page, since the 3D preview above shows the flat plate. */}
              {hfQuality.preview && (
                <figure className="mt-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={hfQuality.preview} alt={t("hfPreview")} className="max-h-[360px] w-auto rounded-lg border border-line [image-rendering:pixelated]" />
                  <figcaption className="mt-1.5 text-fg-subtle">{t("hfPreview")}</figcaption>
                </figure>
              )}
              {/* Above ~10 a colour difference is plainly visible, so say so rather than printing a
                  number whose scale nobody knows. */}
              {/* Not in black and white: that is scored against the colour photo, so it is always "loose",
                  and the visitor chose it knowing the colours go. */}
              {hfQuality.deltaE > 10 && !hfQuality.gray && <p className="mt-2 text-amber-300">{t("hfLooseMatch")}</p>}
            </div>
          )}
          {/* More filaments than heads: the swaps the file pauses for, bottom first. Labelled like the
              converter's swap plan: on another printer, pauses in the file, check on your printer. */}
          {hfQuality && hfQuality.swaps.length > 0 && (
            <div className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/[0.06] px-5 py-4 text-sm text-amber-100" data-testid="relief-swaps">
              <p className="font-semibold">{t("hfSwapTitle", { count: new Set(hfQuality.swaps.map((x) => x.z)).size })}</p>
              <p className="mt-1 text-xs text-amber-200">{onU1 ? t("hfSwapNote") : t("hfSwapNoteOther", { printer })}</p>
              <ol className="mt-2 list-decimal space-y-1 ps-5">
                {hfQuality.swaps.map((x, i) => (
                  <li key={i} className="text-amber-50">
                    <span className="inline-flex flex-wrap items-center gap-1.5" dir="ltr">
                      <span className="tabular-nums">{shown.n(x.z, 2)} mm · T{x.toolhead}</span>
                      <span className="h-3.5 w-3.5 rounded border border-line" style={{ background: x.fromColour }} aria-hidden />
                      <span className="tabular-nums">{x.fromColour}</span>
                      <span aria-hidden>→</span>
                      <span className="h-3.5 w-3.5 rounded border border-line" style={{ background: x.toColour }} aria-hidden />
                      <span className="tabular-nums">{x.toColour}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {hueforge && hfFull && fullResult && (
            <div className="mt-3 rounded-lg border border-line bg-surface-2 px-4 py-3 text-xs text-fg-muted">
              {fullResult.preview && (
                <figure>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={fullResult.preview} alt={t("hfFullPreview")} className="max-h-[360px] w-auto rounded-lg border border-line" />
                  <figcaption className="mt-1.5 text-fg-subtle">{t("hfFullPreview")}</figcaption>
                </figure>
              )}
              <p className="mt-2">{t("hfFullThickness", { mm: shown.n(fullResult.mm) })}</p>
            </div>
          )}

          <div className="mt-5 flex flex-wrap gap-3">
            {hueforge && (
              <button
                onClick={hfFull ? makeFullColour : makeHueForge}
                disabled={status === "working"}
                className="btn-primary btn-lg"
              >
                {status === "working" ? t("building") : hfFull ? t("hfFullDownload") : t("hfDownload")}
              </button>
            )}
            <button
              onClick={() => makeAndDownload(true)}
              disabled={status === "working"}
              className="btn-primary btn-lg"
            >
              {status === "working" ? t("building") : onU1 ? t("downloadU1") : t("downloadFor", { printer })}
            </button>
            <button
              onClick={() => makeAndDownload(false)}
              disabled={status === "working"}
              className="rounded-lg border border-line bg-surface-2 px-5 py-3 text-sm font-medium text-fg transition hover:bg-surface-3 disabled:opacity-60"
            >
              {t("downloadPainted")}
            </button>
          </div>
          <WorkerLate busy />
          {made && status !== "working" && <ShareOnMakerRun from="image" className="mt-4" />}

          <p className="mt-4 text-xs text-fg-subtle">
            {t("betaNote")}
          </p>
        </>
      )}
    </main>
  );
}
