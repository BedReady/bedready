# BedReady — the converter

A free, in-browser converter for multicolour 3D-print files. It re-targets a `.3mf` from one
slicer's printer to another's, keeps the painted colours, and hands you a file the target slicer
opens without complaint.

Live at **[bedready.io](https://bedready.io)**. No account, no sign-up, no paywall.

---

## "Nothing is uploaded" — precisely

This is the claim the project leads with, so it is worth stating exactly rather than warmly.

**By default, your model never leaves the browser.** Conversion runs in a Web Worker on your own
machine: the file is read, parsed, re-targeted and re-packaged locally, and the result is handed
straight to a download. There is no upload step, and this repository is public so that claim is
checkable rather than merely asserted — the conversion path is `src/lib/convert.ts`, driven by
`src/lib/convert-client.ts` and its worker.

**There is one exception, and it is opt-in.** Some files defeat the in-browser parser. For those,
`/convert` offers a *server-side fallback* behind an explicit button. Choosing it uploads that file,
converts it in memory, returns the result and stores nothing. It is never the default and it never
runs unless you press it. See `serverConvert()` in the `/convert` page.

So the honest form of the claim is **"nothing is uploaded unless you ask for it"**, not "the code
cannot upload". If you would rather it could not, the fallback is one button and one call site.

### What this build talks to

Five small anonymous endpoints, all listed in `src/lib/convert-api.ts` — the only file in the
repository that reaches a server:

| Endpoint | What it is |
|---|---|
| `/api/convert-count` | the "N files converted" number. Decorative. |
| `/api/report-conversion` | opt-in: *"this came out wrong, take my file"* |
| `/api/convert` | the opt-in server fallback described above; switched off since 24 Dec 2026 until its engine is current (`src/lib/server-fallback.ts`) |
| `/api/waitlist` | the notify-me box on the capture panel |
| `/api/v1/sponsor` | who is sponsoring the site right now, if anyone. Read-only; fetched by the bedready.io server (cached five minutes) and rendered into the page, so your browser never calls it |
| `/api/v1/designs` | after a conversion: MakerRun files already verified for the printer you converted for. Read-only |

None require an account. There is **no database client, no authentication and no Supabase
dependency anywhere in this repository** — `src/lib/convert-backend-free.test.mts` fails the build
if one is reintroduced.

---

## What it does

- **Re-target between printers** — Bambu, Prusa, Creality, Orca and Snapmaker profiles in, a
  print-ready file for your machine out
- **Keep painted multicolour** — per-face colour survives the trip, which is the part plain
  geometry export loses and the reason this exists
- **More than four colours** — Full Spectrum mixing, `M600` swap pauses and band swaps; or merge
  the extras, where the colour that merges is the one printing the least material (volume per part,
  surface area for painted models) and the page says which colour prints as which, so a merge is
  never silent. Pin a colour to keep it on its own head.
- **STL ⇄ 3MF**, batch conversion, and a live coloured 3D preview
- **Image → relief** at `/image`, and a filament mixer at `/mixer`
- **Orca filament profiles** at `/orca-filaments`, installable into your slicer
- Seven languages

## Quick start

```bash
npm install
npm run dev
```

Then open <http://localhost:3000> — it redirects to `/convert`, which is the front page.

```bash
npm test          # unit tests
npm run test:e2e  # Playwright, against a production build
npm run build     # production build — needs no credentials at all
```

## Configuration

Everything is optional. With no environment set, the app runs standalone and the four endpoints
above resolve same-origin.

| Variable | Default | Purpose |
|---|---|---|
| `NEXT_PUBLIC_CONVERT_API_ORIGIN` | *same-origin* | where the four endpoints live |
| `NEXT_PUBLIC_CONVERTER_ORIGIN` | `https://bedready.io` | canonical URLs for this site |
| `NEXT_PUBLIC_LIBRARY_ORIGIN` | `https://makerrun.com` | where library links point |

If you set `NEXT_PUBLIC_CONVERT_API_ORIGIN`, the Content-Security-Policy names it automatically
(`next.config.mjs`). That is deliberate: a policy that does not name the API origin refuses those
calls **in the browser**, with nothing server-side to show for it.

## Layout

```
src/app/[locale]/(converter)/   the pages — /convert, /image, /mixer, /guides, …
src/lib/convert.ts              the engine: parse, re-target, repackage
src/lib/convert-client.ts       worker plumbing
src/lib/convert-api.ts          the only seam to a server
src/lib/origin.ts               which host owns which path
messages/                       seven locales
e2e/                            Playwright, asserting on real generated files
```

The route group `(converter)` is not decoration — it is what lets the layout mount a shell with no
account controls and no database client.

## Tests

Many of the tests here assert on **files this app produces**, not on the code that produces them —
that a generated `.3mf` is a package a slicer will actually open, that a download's colours match
what the page displayed, that an extracted plate lands on the bed. The E2E suite runs against a
production build for the same reason: development-mode hydration differs enough that a page can
render with no handlers attached.

There is also a `lib3mf` validation step in the upstream project's CI, using the 3MF Consortium's
own reference implementation as an independent opinion — because every other structural check in
this repository is one we wrote ourselves.

### Slicer golden check (nightly)

`scripts/slicer-golden.mjs` goes one step further and hands converter output to **real slicers**.
It builds U1 (stamp and preserve), HueForge relief and flat, and a Prusa MMU3 retarget from small
fixtures through the real code, slices each with the Snapmaker Orca CLI (PrusaSlicer for the Prusa
case), and checks the G-code: the slicer exits 0 with no "Invalid values" / "not compatible" error;
every tool that prints is set to a PLA nozzle temperature (200–249 °C, never 260+); the bed is
50–70 °C; the number of tools used matches the fixture; the MMU3 retarget keeps five extruders. It
exists because the HueForge template once sliced every PLA export at 270 °C on a 90 °C bed (#100),
which no unit test could see.

```bash
npx tsx scripts/slicer-golden.mjs                      # all cases
npx tsx scripts/slicer-golden.mjs hueforge-relief      # one case
```

It finds the slicers through `ORCA_BIN` / `PRUSA_BIN`, then `.slicers/{orca,prusa}/AppRun`, then
`/Applications/Snapmaker Orca.app` and `/Applications/PrusaSlicer*.app` (or `/Applications/Original Prusa Drivers/PrusaSlicer.app`, where Prusa's installer puts it) on a Mac. Use a stable
PrusaSlicer: the 3.0 alphas abort on CLI export (the
[2.8.1 macOS build](https://github.com/prusa3d/PrusaSlicer/releases/tag/version_2.8.1) is the one
CI pins; point `PRUSA_BIN` at `PrusaSlicer.app/Contents/MacOS/PrusaSlicer`). Output, including the
input 3MF, G-code and slicer log of any failing case, goes to `slicer-golden-out/`.

`.github/workflows/slicer-golden.yml` runs it nightly on Ubuntu with the pinned Linux AppImages and
uploads the failing cases as an artifact. It is not triggered by pull requests and does not gate
merges; run it on a branch with `gh workflow run slicer-golden.yml --ref <branch>`.

### What Snapmaker Orca refuses, and what guards it

Each of these reached users before a test did. The golden case named after each one fails without
its fix.

- **Paint states past 17 (#148).** A painted triangle's filament is `11` plus `(state − 3)` in 4-bit
  chunks, where `1111` means "15 more, another chunk follows" (Orca's `TriangleSelector`). Writing
  one chunk turned state 18 into a "continue" marker that swallowed the next triangle's bits. Full
  Spectrum files with 18+ states (4 heads + 14 mixes, or a source painted in 18+ colours) crashed
  Snapmaker Orca on import on some systems and showed wrong or missing colours on others. It
  tolerated the corrupt file on our Mac (2.4.1 and 2.4.2), so a GUI check here is not enough.
  `paint.ts` `pushState`/`readState`; golden `u1-fullspectrum-22-states` re-saves through Orca and
  compares the states it reads.
- **A process that names other printers (#137).** `print_compatible_printers` must name the target,
  or the CLI stops with "process not compatible with printer". Golden `u1-preserve-objects-2`.
- **Bambu text (#145).** Orca discards Bambu's `<text_info>`; a text part stays editable only with
  `<slic3rpe:shape>` and `<slic3rpe:text>` beside it. Golden `u1-preserve-editable-text`.
- **Plates on a bigger bed (#146).** Plate *k* is drawn at column/row × bed × 1.2, so a part keeps its
  place on its plate only if it moves with that origin (unit tests; the plate-4 wipe-tower conflict
  was on a real 7-plate file).
- **No purge matrix.** Snapmaker Orca 2.4.1 segfaults on a multi-filament project without
  `flush_volumes_matrix`; every U1 output carries one (#147, unit tests).
- **CLI-only crashes are not GUI crashes.** The 2.4.x CLI segfaults on any object sunk deeper than
  0.001 mm below the bed (a missing `m_plater`, fixed upstream). The app does not. Open a real GUI
  instance before calling something a user's crash: launch the binary with the file, check after
  45 s whether it is still running, then end only that process.

### Known behaviours

- **Bambu text stays editable in PrusaSlicer projects too.** An object holding a text part is written
  in PrusaSlicer's own form: one mesh, a `<volume>` per part in `Slic3r_PE_model.config`, and the text
  volume's `matrix` plus `<slic3rpe:shape>` / `<slic3rpe:text>` (the shape's `transform` is PrusaSlicer's
  create_fix(): matrix⁻¹ · translate(centre)). The root model then says `slic3rpe:Version3mf`: without
  it PrusaSlicer ignored the volume config and loaded every flattened object "outside of the print
  volume". Proven by PrusaSlicer 2.9.7's own re-save keeping all 18 texts of Business Card BC001
  (golden case `prusa-editable-text`).

- **In upstream OrcaSlicer, the U1 start G-code comes from Orca's own U1 profile.** A converted U1
  file carries Snapmaker Orca 2.4.2's start and tool-change G-code, which Snapmaker Orca uses as
  written. Upstream OrcaSlicer (2.5.1) slices the same file with its own bundled U1 profile's start,
  an older sequence, and that is the profile it officially ships. This is deliberate: upstream cannot
  parse 2.4.2's start (`chamber_cooling_mode` exists only in Snapmaker Orca: "Not a variable name"),
  so a file that made it use ours would not slice. The switch is `different_settings_to_system`
  (found by the Khayt Electron lane, 2026-11-30): when it is absent or every entry is empty, upstream
  treats the file as fully custom, keeps our start and fails; when it declares at least one key,
  upstream rebuilds the undeclared ones from its own U1 profile and slices. So a U1 file always
  declares something, and never `machine_start_gcode`, `change_filament_gcode`, `machine_end_gcode`
  or `nozzle_type` (unit-tested). Preserve and Full Spectrum declare the real differences. Stamp mode,
  which declared nothing, declares every other key. Snapmaker Orca then keeps every value as written:
  the settings it prints with are identical to before (stamped Business Card, T-rex and AutoFeeder on
  2.4.2). Upstream also rebuilds only for a file that names a slicer it knows as its `Application`:
  the image tools wrote `BedReady-HueForge`, so no HueForge, lithophane or full-colour file sliced
  there until they wrote `OrcaSlicer-2.1.1`, as the converter does for foreign files. When upstream
  OrcaSlicer is installed (`/Applications/OrcaSlicer.app`, or `UPSTREAM_ORCA_BIN`), the golden script
  slices every Orca case there too.

## The library is elsewhere

BedReady used to be a converter *and* a design library. The library — published designs, verified
print profiles, creator accounts — is now **[MakerRun](https://makerrun.com)**, and it is a separate,
closed-source project. That split is why this repository has no database.

Links from here to the library are ordinary cross-site links. Nothing here reads or writes
MakerRun's data.

## Contributing

Issues and pull requests are welcome. Three things worth knowing before you open one:

- **The no-upload property is load-bearing.** A change that moves conversion work to a server, or
  adds a fifth endpoint to `convert-api.ts`, is a change to what this project *is* — worth
  discussing in an issue first. The guard test will tell you before CI does.
- **Prefer a test that inspects the output file.** The bug that motivated most of this suite was a
  package our own parser read happily and Snapmaker Orca refused.
- **A change users will notice gets a What's new line, in the same PR.** Add it at the top of
  `src/lib/whats-new.ts`, which is the [/changes](https://bedready.io/changes) page. Write one plain
  sentence about what changed for the person using it, in English, dated the day it lands. The
  rules are at the top of that file. If users won't notice the change, put a line `What's new: none`
  in the PR description. The *What's new* check (`.github/workflows/whats-new.yml`) fails a PR that
  touches pages, components, the engine, the extension or translations and does neither.

## Licence

MIT — see [LICENSE](LICENSE).
