# Chrome Web Store — listing kit

**The extension is already published.** This is the copy of record for the listing, and the steps for
shipping an update.

- Live: https://chromewebstore.google.com/detail/empadffogehgmbleajehbplobfajddnh
- **0.6.71** (in this repo, not submitted): the site's new headline; nothing changes in the extension itself.
- **0.6.70** (in this repo, not submitted): French texts say "vous" throughout.
- **0.6.69** (in this repo, not submitted): a model that becomes too large while its colors are written gets the message for that, not a general error.
- **0.6.68** (in this repo, not submitted): files for a Prusa printer keep every part's filament: parts whose mesh is in the
  main model file, objects with a height range that changes only other settings, and objects that share a mesh.
- **0.6.67** (in this repo, not submitted): a file that names no print profile says so when it is converted for a Bambu Lab
  printer, and gets empty names, which Bambu Studio reads like missing ones.
- **0.6.66** (in this repo, not submitted): a file for a Bambu Lab printer holds that printer's own limits for speed and
  acceleration, for Bambu Studio's command line.
- **0.6.65** (in this repo, not submitted): a prime tower that fits on its plate stays where the maker put it, also when another
  plate has a taller model.
- **0.6.64** (in this repo, not submitted): a prime tower without a place, or with one that reaches over the new bed's
  edge, gets a free one on every plate; without room, the result says so.
- **0.6.63** (in this repo, not submitted): for a file from another make's printer, the prime volume its slicer went by.
- **0.6.62** (in this repo, not submitted): a file for a Bambu Lab printer holds the purge tower's settings once per
  filament, so Bambu Studio's command line works the tower out the same way each time.
- **0.6.61** (in this repo, not submitted): a sliced file without a model in it is refused with a reason in the reader's
  language. **No permission changes.**
- **0.6.60** (in this repo, not submitted): files that move between Bambu Lab printers name the new printer's own filament presets, so Bambu Studio adds their start code with the fan commands. **No permission changes.**
- **0.6.59** (in this repo, not submitted): the model page's address is no longer stored, and Firefox stores nothing; in a private window the page there saves the converted file and no notification names it; links that open the editor without the file say so. **No permission changes.**
- **0.6.58** (in this repo, not submitted): projects with thousands of objects convert faster. **No permission changes.**
- **0.6.57** (in this repo, not submitted): the check for damaged files covers the file as a whole. **No permission changes.**
- **0.6.56** (in this repo, not submitted): a file made for 2.85 mm filament gets 1.75 mm for printers that take it, without the flow and
  speed values tuned for the thick one, and the person is told. **No permission changes.**
- **0.6.55** (in this repo, not submitted): Bambu Studio's words for infill patterns, vertical shells, organic supports and painted brim
  ears are translated for the U1 and the other OrcaSlicer-based slicers. **No permission changes.**
- **0.6.54** (in this repo, not submitted): settings that OrcaSlicer and Snapmaker Orca call by another name are written in Bambu
  Studio's words, so a file for a Bambu Lab printer keeps them. Where Studio has nothing alike, the closest is set and said. **No permission changes.**
- **0.6.53** (in this repo, not submitted): when colors had to be merged, the message after a one-click conversion says so
  ("Converted with 4 of 6 colors") instead of "ready to slice", and it names the prime tower, capped speeds and untested
  nozzle sizes as the popup does. **No permission changes.**
- **0.6.52** (in this repo, not submitted): "Edit colors" and "Open in BedReady" pass the model page's address after a `#`, so the
  browser never sends it to bedready.io. The kept original is deleted at 30 minutes (it was 31), and Firefox, where the page
  can't receive it, no longer keeps it. If the browser was closed at that moment, it is deleted when the browser starts. Nothing from
  a private window is kept. **No permission changes.**
- **0.6.51** (in this repo, not submitted): a project whose filament values can't be told apart is refused, whichever value it is, instead of
  only for temperature, flow and speed limit. **No permission changes.**
- **0.6.50** (in this repo, not submitted): a damaged 3MF is refused right away. **No permission changes.**
- **0.6.49** (in this repo, not submitted): each filament of a Bambu Studio project with several filaments keeps its own temperature, flow
  and speed limit when converted for a Bambu Lab printer. Some could get another filament's. **No permission changes.**
- **0.6.48** (in this repo, not submitted): "Check fit" says so when a model is taller than the 250 mm that Bambu Studio allows on
  the X1 Carbon and P1S. It counted 256. **No permission changes.**
- **0.6.47** (in this repo, not submitted): a project made with somebody's own printer preset always gets the new printer's
  own preset, also when its preset lists are longer than usual. **No permission changes.**
- **0.6.46** (in this repo, not submitted): projects saved by Bambu Studio before 2.4 or by OrcaSlicer, converted for a Bambu Lab
  printer, keep each part's filament instead of printing in one. **No permission changes.**
- **0.6.45** (in this repo, not submitted): projects with several filaments converted for a Bambu Lab printer open in Bambu Studio 2.9.2 for
  the right printer and with their settings, and a Bambu project converted for the U1 and back keeps each part's filament. **No permission changes.**
- **0.6.44** (in this repo, not submitted): no change in the extension. The website's new server texts are in the message files it carries.
- **0.6.43** (in this repo, not submitted): no change in what the extension converts. The website now says before converting whether printer commands (G-code) typed in at a height stay or are removed.
- **0.6.42** (in this repo, not submitted): no change in what the extension converts. The website now names the heights where a filament-swap pause can come one layer early, because a color starts in the middle of a layer.
- **0.6.41** (in this repo, not submitted): filament-swap pauses no longer a layer early on a model whose uneven layer heights don't fit its size.
- **0.6.40** (in this repo, not submitted): a note when a model's uneven layer heights don't fit its size, so slicers leave them out.
  **No permission changes.**
- **0.6.39** (in this repo, not submitted): a note when a plate still hangs over the edge of the new bed in a file that names no bed, or in a U1
  project. The converter behind the site also keeps variable layer heights in OrcaSlicer with the U1's own settings. **No permission changes.**
- **0.6.38** (in this repo, not submitted): converted projects stand in the middle of the new bed, each plate with its prime tower; a note when
  a plate had to move as a whole, or does not fit. **No permission changes.**
- **0.6.37** (in this repo, not submitted): the converter behind the site makes no filament-swap pauses for files that print object by object
  or on a raft. The extension itself does nothing new. **No permission changes.**
- **0.6.36** (in this repo, not submitted): "Check fit" no longer says "with spool swaps" when one object turns on supports in a filament
  that rules them out; a note when OrcaSlicer may drop a file's uneven layer heights. **No permission changes.**
- **0.6.35** (in this repo, not submitted): shared converter code for filament-swap pauses, an option the extension does not offer. "Check fit"
  no longer says "with spool swaps" for a file whose own wall, infill or support filament rules them out. **No permission changes.**
- **0.6.34** (in this repo, not submitted): shared converter code for filament-swap pauses, an option the extension does not offer. "Check fit" counts
  the colors a file changes by height, and says "with spool swaps" only when /convert offers them. **No permission changes.**
- **0.6.33** (in this repo, not submitted): shared converter code for an output the extension does not offer ("Import to current printer"); nothing
  changes in the extension itself. **No permission changes.**
- **0.6.32** (in this repo, not submitted): the prime tower keeps the position the project gives it, for every plate; a note when it may
  stand on the model or off the plate. **No permission changes.**
- **0.6.31** (in this repo, not submitted): the shared converter code for filament swaps on uneven layers; nothing changes in the
  extension itself. **No permission changes.**
- **0.6.30** (in this repo, not submitted): raw G-code at a height is removed for another printer model, and the heights are named; a reminder to choose the
  filament again on printers other than the U1 and Prusa. Variable layer heights saved by Snapmaker Orca stay with
  their own object in every slicer; if a file does not say whose they are, the extension stops and says so. **No permission changes.**
- **0.6.29** (submitted to Chrome and Firefox Dec 22; package from 0d379e1): Bambu Lab H2D is no longer offered as a target (Bambu Studio opens our file as bare geometry); someone
  who had chosen it is told, and the download is left alone. Files made FOR an H2D still convert to other printers. **No permission changes.**
- **0.6.28** (in this repo, not submitted): filament and process G-code written for another printer model is left out, and the person is told
  if it was their own. The automatic tower brim (-1) becomes 3 mm outside Bambu Studio. **No permission changes.**
- **0.6.27** (in this repo, not submitted): two new notes after saving for another Bambu- or Orca-family printer: the purge table could not
  be read, or a High Flow nozzle setting became a standard one. **No permission changes.**
- **0.6.26** (in this repo, not submitted): a file saved for a printer with another number of nozzles (H2D to P1S, or
  back) gets a purge table of the right size. **No permission changes.**
- **0.6.25** (in this repo, not submitted): a valid .3mf that stopped with "unexpected EOF" now converts; the zip is read by its own
  directory. Same limits on what is unpacked. **No permission changes.**
- **0.6.24** (in this repo, not submitted): the popup says when settings on a modifier, part or object of a PrusaSlicer project
  were not carried into the U1 file, as the notification and the button already did.
- **0.6.23** (in this repo, not submitted): PrusaSlicer negative volumes, modifiers, support blockers and enforcers stay
  what they are in a U1 file; before, they printed as solid plastic. A generic 3MF can't hold them, so there they are left out and the popup says so.
- **0.6.22** (in this repo, not submitted): a file converted for a Prusa no longer carries a partial settings file,
  which made PrusaSlicer slice with bare defaults (bed at 0 °C, no Prusa start G-code). The popup, the toast and
  the in-page button say to choose the printer and filament in PrusaSlicer first. **No permission changes.**
- **0.6.21** (in this repo, not submitted): when a file does not say which temperature belongs to which filament,
  the one-click paths now say so and what to do, as the popup already did. **No permission changes.**
- **0.6.20** (in this repo, not submitted): color changes by height, and height ranges that name a filament, move
  with their colors when slots are merged or reordered; a retarget to another Bambu/Creality printer no longer
  cuts the bed outline or speeds when a list happens to be as long as the palette, and writes the target's own
  number of hotends. Purge volumes move with their filaments too. **No permission changes.**
- **0.6.19** (in this repo, served by the site, not submitted): the in-page toast and the popup no longer build
  anything from an HTML string, which Mozilla's validator warned about in 0.6.18 (#211). Looks the same.
  Also: a Bambu Studio 2.x project keeps each filament's own temperature and flow limit. Before, a project
  mixing materials could put one filament's temperature on another; a layout that cannot be read now stops
  the conversion with a message.
  From here on every merge that changes the zips takes the next number (scripts/check-extension-version.mjs);
  a store may skip some. **No permission changes.**
- **0.6.18** (prepared Dec 19 for Chrome + Firefox; Chrome zip for Turki to upload): everything since
  0.6.16, the last store version. New: the extension speaks Portuguese (Brazil) and Turkish, like the
  site (bedready #196); a PrusaSlicer project with a mirrored part keeps that part's faces pointing
  outward instead of inside out (#204). Carries 0.6.17's zip-bomb guard. **No permission changes.**
- **0.6.17** (in this repo, not submitted; folded into 0.6.18): a .3mf that expands like a zip bomb (an entry past 50 MB
  and over 100× its compressed size) is refused early instead of filling the worker's memory; real
  models measured at most 12.1×. Also no behaviour change from #189: The extension bundles the converter's
  swap-pause planner, which gained an optional head count for HueForge reliefs (bedready #189), so its
  build changed; it gets its own version so no two different builds are called 0.6.16. Ship with the
  next real change. **No permission changes.**
- **0.6.16** (Firefox AMO 6817014 submitted Dec 6; Chrome zip handed to Turki, sha256 84645f1d…5650): privacy hardening from the Dec 6 review. The kept original
  for "Edit colours on bedready.io" goes only to the editor tab the extension itself opened, within two
  minutes of opening it (a bedready.io page opened any other way gets nothing); the toast's open-editor
  message is accepted only from the extension's own content script. **No permission changes**, and
  still no data collected (Firefox `data_collection_permissions: none` holds: nothing new is sent).
- **0.6.15** (prepared Dec 3 for Chrome + Firefox; **not submitted — needs Turki's OK**; replaces
  0.6.14 if that is still in review):
  - New printers: Bambu Lab H2D, P2S, and A1 without an AMS; Prusa MK4S without an MMU; Anycubic
    Kobra S1 and Kobra 3; Creality Hi and Ender-3 V3; Elegoo Centauri Carbon.
  - One-nozzle printers (A1 without AMS, Ender-3 V3, MK4S): a file that changes color by height gets a
    pause or color change (M600 on the MK4S) at each height, listed in the editor. Labelled as pauses
    in the file; the printer's own stop is not claimed.
  - Prusa projects keep height-based color changes (MMU3, CORE One INDX, XL) instead of dropping them.
  - A project from a bigger bed with several plates has every plate's parts and prime tower moved
    onto the U1's plates, not only single-plate files.
  - No permission changes.
- **0.6.14** (Chrome + AMO 6795642 submitted Dec 2, in review): new target, Bambu Lab A1 mini. A layout made for a bigger Bambu bed is
  moved onto its 180 mm bed, with the prime tower, and the fit warning names the printer you chose.
- **0.6.13** (never uploaded; folded into 0.6.14): new targets, Prusa XL 5T and 2T: a Bambu Studio or Orca file becomes a
  PrusaSlicer project for the XL, each colour on its own tool.
- **0.6.12** (Firefox submitted Dec 1, AMO 6790255; Chrome zip handed to Turki, sha256 bcebc25a…6af2): text added in Bambu Studio stays editable after converting, in Snapmaker
  Orca and in PrusaSlicer. Projects with several plates keep each part in place on the U1's bigger
  bed, and a single-plate layout made for a bigger bed (a Prusa XL, a Bambu H2D) is centred on the U1
  bed. Full Spectrum files with many mixed colours no longer crash Snapmaker Orca when opened. U1
  files follow Snapmaker Orca 2.4.2's own G-code and open in upstream OrcaSlicer too. When colours
  have to merge, the one that prints the least material merges, so a big body is no longer merged
  into a detail colour. Hot filaments such as PA-CF and PC keep Snapmaker's recommended temperature
  instead of being cut to 280 °C.
- **0.6.11** (live on Chrome Nov 28; Firefox submitted Nov 27, AMO 6770402): converted U1 files use the U1's own retraction and wipe for the chosen
  nozzle, instead of the source printer's.
- **0.6.10** (Chrome Nov 27; Firefox 6768830 superseded by 0.6.11): U1 files for a 0.2, 0.6 or 0.8 mm nozzle carry that nozzle's own
  retraction, wipe and nozzle type from Snapmaker's presets (the 0.6 is stainless). Filaments set
  up for another printer arrive as the U1 library's Generic preset, keeping the creator's values,
  and a clear filament shows as white rather than black.
- **0.6.9** (never on Chrome; Firefox 6768775 superseded by 0.6.11): converted Bambu Lab files open and slice in Snapmaker Orca again. The
  converted file still listed the source's Bambu printers as the only ones its settings fit, so
  Snapmaker Orca refused to slice it ("process not compatible with printer"). Converted U1 files
  also carry Snapmaker Orca 2.4.1's own start, end and tool-change G-code (chamber purifier,
  pre-extrusion, chamber-temperature wait), and parked heads cool down while another prints.
  PrusaSlicer files keep the creator's layer height, walls, shells, infill, supports and
  temperatures.
- **0.6.8**: converted files from a MakerWorld download are named after the model
  (the name Chrome gave the original, or the server's Content-Disposition) instead of the CDN's
  random file key.
- **0.6.7** (live on Chrome): fixes models being converted again every time Chrome restarts. Chrome
  replays its whole download history to extensions at startup; the extension now only acts on a
  download that is in progress and started in the last two minutes.
- **0.6.6**: a "Check fit" control under "Download for U1" on MakerWorld model pages.
  On click (never on its own) it fetches the picked print profile's file the same way the Download
  button does, reads it with the converter's own analysis, and answers in one line for the printer
  chosen in the popup ("4 colors · fits the U1", "6 colors → fits the U1 with Full Spectrum",
  "3 colors · 2 plates · split per plate", "Too big for the U1's bed"), with "Open in BedReady" to
  hand that file to the editor. Translated into all seven languages. The editor link (this one and
  the toast's "Edit colors") now also names the model page the file came from (`src=`, a
  MakerWorld / Printables / Thingiverse model page only, query and hash stripped), so the done screen
  can look up a verified MakerRun profile for that model. **No permission changes.**
- **0.6.5** (in AMO review; Chrome to follow): the original kept for "Edit colours on bedready.io" is now deleted 30
  minutes after it is kept, as the privacy policy says, instead of staying until the next download;
  plus the converter fixes merged since 0.6.4 (see the site's changelog / git log).
  **Permission change:** adds `alarms` (no install warning in Chrome; existing users are not
  disabled). Justification text below.
- **0.6.4** (live on Chrome and Firefox since 2026-11-04): the new BedReady look — the popup,
  icons, the in-page "→ U1" / "Download for U1" buttons and the progress toast follow the site's Nov 2026
  "build plate" redesign (dark plate with a brass edge, filament as the only colour). No permission or
  behaviour changes.
- **0.6.3** (Firefox live 2026-11-03; Chrome submitted 2026-11-03, in review): a "Download for U1" button on MakerWorld model pages,
  under "Open in Bambu Studio", for the print profile picked on the page; Snapmaker Orca 2.4 files
  with High Flow values no longer shift one slot's values onto the next; the High Flow hot end
  option; a file with a very large colour palette is refused instead of freezing the converter
  (picking 4 heads from 30 colours took 32 s); an opt-in "Also work on makerworld.com.cn" switch.
  **Permission changes:** adds `scripting` (no install warning in Chrome) and two OPTIONAL hosts,
  makerworld.com.cn and *.bblmw.cn, asked for only when the user turns that switch on. Nothing is
  added to the required hosts, so existing users are not disabled pending approval. Chrome's
  Privacy tab will ask for a justification for `scripting` (text below).
- **0.6.2** (live on Chrome and Firefox since 2026-11-02): a PLA file saved with Bambu's
  compact settings (no filament_type, material only in the preset name) converted to ABS at 270 °C;
  it now keeps its material and that material's U1 temperatures.
- **0.6.1** (rename to "BedReady — 3MF Converter"): live on Firefox 2026-11-01, in review on Chrome.
- Published version: **0.6.0** (live on Chrome and Firefox 2026-10-31): the extension in the site's 7
  languages. Before that, **0.5.0** (live 2026-10-29) · 0.5.0 was the first upload since 0.2.0 (0.3.0 and 0.4.0
  were never uploaded, so 0.5.0 carries all three). 0.4.0 added the `storage` permission and 0.5.0
  `externally_connectable` for https://bedready.io (not a permission); Chrome shows no install
  warning for it, so existing users are not asked to re-approve.

Firefox is a separate submission with its own artifact; see "Package". Safari is its own store
entirely — `STORE-LISTING-SAFARI.md`.

---

## Package (what you upload)
One command builds and packages both stores' artifacts — it writes the zips itself, so there is no
manual `zip` step:
```
node extension/build.mjs
```
- `public/bedready-extension.zip` → **Chrome & Edge** (uses `manifest.json`, background = service worker)
- `public/bedready-firefox.zip` → **Firefox / AMO** (uses `manifest.firefox.json`, background = event page)

Both are served from the site as the load-unpacked fallback (`/bedready-extension.zip`,
`/bedready-firefox.zip`), so shipping a build also updates what `/extension` hands out.

To publish an update: Chrome Web Store Developer Dashboard → the existing item → **Package → Upload
new package**. Bump `version` in `extension/manifest.json` *and* `manifest.firefox.json` first — the
stores reject a re-used version number.

## Store listing fields

**Name:** BedReady — 3MF Converter

The Chrome dashboard has no name field: the name is the manifest's `name`, so renaming means
shipping a version (0.6.1 did). AMO's listing name is edited on AMO and can be set to match.

**Summary (≤132 chars):**
Make any multicolor 3MF print on your printer: Snapmaker U1, Bambu, Prusa, Creality, Anycubic or Elegoo. Free and private.

**Category:** Productivity *(alt: Functionality & UI)*

**Language:** English. Since 0.6.0 the package carries `_locales` for ar, de, en, es, fr, ja and zh_CN
(the manifest description comes from `ext.storeDescription` in `messages/<locale>.json`), so the
dashboard offers a per-language listing; the English description is used wherever none is entered.

**Privacy policy URL (required):** https://makerrun.com/privacy

> Not `bedready.io/privacy` — that 301s cross-domain to this same page, and a required policy URL
> that redirects to another origin is worth neither the review risk nor the argument. The converter
> deliberately doesn't render its own copy; makerrun.com is where the policy actually lives.

**Detailed description** (Chrome and Edge; Firefox has the same text, except that people add the file to the editor themselves)**:**
```
Make multicolor 3D-print files work on YOUR printer: Snapmaker U1, Bambu Lab, Prusa or Creality.

When you download a .3mf from MakerWorld, Printables or Thingiverse, it's set up for the printer its
creator used. Open it on a different printer and you get the wrong profile,
scrambled color slots, parts off the bed and broken filament-change pauses. BedReady fixes that in
one click, right on the download page:

• Converts for the Snapmaker U1 and for Bambu Lab, Prusa, Creality, Anycubic and Elegoo printers
  (pick yours in the toolbar button), or as a plain 3MF for any slicer
• Bambu and Orca files for Prusa printers become real PrusaSlicer projects, each color on its tool
• Maps painted multicolor onto your printer's slots, including painted text and logos, and says so
  when colors had to be merged
• Carries over the creator's print settings (layer height, walls, infill, speeds), within your
  printer's limits
• Fits layouts made for a bigger bed onto yours, plate by plate, prime tower included
• MORE COLORS THAN SLOTS: on the U1, Full Spectrum reproduces extra colors by mixing 2-3 filaments,
  from your own filaments (CMYK or any 4), with color matching tuned to what the U1 really prints
• Fixes the spool-swap pauses and the prime tower
• Detects height-banded models and tells you the exact filament-swap heights; on a one-nozzle
  printer without an automatic filament changer, the file pauses at each one so you can change the
  filament
• On MakerWorld, a "Download for <your printer>" button right under "Open in Bambu Studio"

Choose your printer (and, on a U1, your nozzle size) in the toolbar button. Files already set up for
your printer are left exactly as downloaded, and you can switch automatic conversion off or keep the
original too.

Want to choose which color goes in which slot? "Edit colors on bedready.io" opens the full editor —
3D preview, slot mapping, Full Spectrum — with your file already loaded. In Chrome and Edge the file is
handed over inside your browser, not through a server.

The extension converts in your browser and never uploads your file. Free, no account.

Works on MakerWorld, Printables, and Thingiverse. For a .3mf from anywhere else, click the toolbar
button and drop the file there.

Prefer not to install? The same converter is free at bedready.io, and a library of print files
is at makerrun.com.

Not affiliated with, endorsed by, or sponsored by Snapmaker, Bambu Lab, Prusa Research, Creality or
MakerWorld. Product names are trademarks of their respective owners.
```

> **Rejected 2026-10-29 (Keyword Spam, "Yellow Argon")** for listing printer models in the
> description ("Bambu Lab X1 Carbon, P1S and A1, Prusa MK4/MK4S with MMU3 and CORE One INDX, Creality
> K2 Plus"). Don't list models here — the popup shows them. Brands in a sentence are fine.

## Privacy tab (required to pass review)

**Single purpose:**
Convert .3mf 3D-print files downloaded from model sites so they print correctly on the user's printer
(the Snapmaker U1 by default).

**Permission justifications:**
- **downloads** — to read the .3mf the user is downloading and save the converted file back.
- **notifications** — to tell the user when a conversion finishes.
- **alarms** — to delete the file kept for "Edit colours on bedready.io" 30 minutes after it was kept,
  if the user never opened the editor. One timer, set when a file is kept; it only deletes.
- **storage** — to remember the user's choices in the toolbar popup (which printer and nozzle to convert for, whether to convert downloads automatically, whether to keep the original). Stored only in this browser. Apart from these choices, the extension keeps only the original of the last file it converted, checked, or was asked to open in the editor, in IndexedDB, for up to 30 minutes, so that "Edit colors" and "Open in BedReady" can open it. If the browser is closed then, it is deleted when the browser starts again. Nothing from a private window is kept, and the model page's address is not stored.
- *(not a permission, but reviewers ask)* **externally_connectable: https://bedready.io** — lets the
  BedReady converter page, and only it, ask for the one file the user just chose to "Edit colours on
  bedready.io". The file goes from the extension to that tab inside the browser; the
  extension uploads nothing.
- **scripting** — registers the in-page converter on makerworld.com.cn, and only after the user turns
  on "Also work on makerworld.com.cn" in the popup and grants that site. It runs the extension's own
  bundled content script; no remote code, and nothing on any other site.
- **optional host permissions (makerworld.com.cn, bblmw.cn)** — requested only from that popup switch;
  the Chinese MakerWorld site and its file CDN, used exactly as makerworld.com/bblmw.com are below.
- **host permissions (makerworld.com, bblmw.com, printables.com, thingiverse.com)** — the content
  script only runs on these model sites to detect .3mf downloads and offer in-page conversion. The
  extension does nothing on any other site.

**Data usage — declare ALL of these as "No":** the extension collects/transmits **no** user data.
The extension converts in the browser and sends the user's file and settings to no server. To get a file the user asks for, it requests it from the model site itself. Check the certification
boxes: not sold to third parties, not used/transferred for purposes unrelated to the single purpose,
not used to determine creditworthiness/lending.

## Graphics checklist
- [x] Icon 128×128 — `extension/icon128.png` (already in the package)
- [x] Screenshots (1280×800) — **`extension/store-screenshots/screenshot-1..3.png`**, ready to upload:
      1. The real popup (printer picker, nozzle, on-download switches) · 2. The in-page "→ U1" button · 3. Before/after colors
      Regenerate anytime: `node extension/build.mjs && node extension/capture-popup.mjs && node extension/make-screenshots.mjs`
      (scene 1 embeds the real installed popup; the capture also refreshes the images on /extension)
- [ ] Small promo tile 440×280 (optional) — BedReady logo + "3MF → U1". Nice-to-have, not required.

Note: the screenshots are designed promo scenes that accurately depict the extension (the real
popup UI + what the content script adds). If you'd rather use literal captures, install the
extension and screenshot the popup + a live MakerWorld page at 1280×800 — but these pass review fine.

## After an update goes live
- Nothing to change on the site for a version bump: `/extension` links to the store listing, not to a
  version, and the load-unpacked zips are rebuilt by `build.mjs`.
- The store URLs are constants at the top of `src/app/[locale]/(converter)/extension/page.tsx`. Each
  is gated — an empty string renders the "pending" note instead of the install button. Only
  `SAFARI_APPSTORE_URL` is still empty; set it when the Mac App Store approves.
