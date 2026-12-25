# Source code & reproducible build — for AMO reviewers

The add-on's `dist/*.js` files are produced by **esbuild** bundling the TypeScript sources below.
**No minification or obfuscation is applied** (esbuild `bundle: true`, no `minify`), so the shipped
JavaScript is readable and corresponds directly to the sources. `esbuild` combines multiple files into
one, and `fflate` is used only to write the store `.zip` — that's why source is submitted.

## Build environment
- **Node.js** — built/tested on v26.3.0 (any current LTS works)
- **Exact dependency versions** (see `package-lock.json`): `esbuild` 0.24.2, `fflate` 0.8.3, `intl-messageformat` 11.2.14
- **OS** — macOS or Linux; no OS-specific steps

## Build steps (from the archive root)
```bash
npm ci                    # installs esbuild, fflate and intl-messageformat at the locked versions
node extension/build.mjs  # bundles the sources and packages the store zips
```
This produces the three files shipped in the add-on:
- `extension/dist/background.js` ← `extension/src/background.ts`
- `extension/dist/content.js`    ← `extension/src/content.ts`
- `extension/dist/popup.js`      ← `extension/src/popup.ts`

Each inlines the shared conversion engine (`src/lib/convert.ts` + its imports). The script also writes
`public/bedready-firefox.zip` (and the Chrome zip); only `dist/*.js` + `manifest.json` + `popup.html` +
the icons form the add-on package.

A clean `npm ci && node extension/build.mjs` reproduces the shipped `dist/*.js` **byte-for-byte**
(esbuild output is deterministic; `tsconfig.json` is included because esbuild reads it).

## Source layout
- **Extension entry points:** `extension/src/{background,content,popup}.ts`, plus the modules they
  import: `extension/src/settings.ts` (the user's printer choice) and `extension/src/handoff.ts`
  (hands a file to bedready.io/convert on request)
- **Shared conversion engine** (browser-agnostic, no network access): `src/lib/` — `convert.ts` and
  every module it imports. The archive holds exactly the files esbuild reads (taken from its metafile
  by `extension/pack-source.mjs`), so nothing needed for the build is missing.
- **Only third-party code bundled into the add-on:** `fflate` (ZIP read/write) and `intl-messageformat`
  (formats the translated UI text, e.g. plurals). `esbuild` is build-only.
- **Translations:** the UI text lives in `messages/<locale>.json` under `ext` (the website's own
  translation files). `extension/messages-plugin.mjs` makes the bundle include only that section and
  the converter's warning sentences, and `build.mjs` writes `_locales/` from the same files.
- **Firefox manifest:** `extension/manifest.firefox.json` (packaged as `manifest.json`).
- Cross-browser API access is via `const api = browser ?? chrome` (see the entry-point files).

## What the code does
Everything runs locally in the browser: it reads a `.3mf` the user downloads from
MakerWorld/Printables/Thingiverse, rewrites the slicer profile and colour assignments so the file prints
on a Snapmaker U1, and saves the result. **It has no server of its own, sends no user file anywhere,
and has no telemetry or data collection** — matching the `data_collection_permissions: ["none"]` declaration.

On a MakerWorld model page the "Download for U1" button asks MakerWorld's own download endpoint
(`/api/v1/design-service/instance/<id>/f3mf`, the same one MakerWorld's Download button calls, with the
user's existing MakerWorld session) for the signed file link, then converts that file locally.

"Check fit" (0.6.6), next to that button, makes the same two requests only when the user clicks it
(never on page load): the f3mf endpoint for the signed link, then the file from MakerWorld's CDN in
`background.ts`. Instead of saving a converted copy it reads the file locally with
`src/lib/fit-check.ts` (the converter's own analysis) and shows one line of text; nothing is sent
anywhere. The file is kept for "Open in BedReady" by the same `handoff.ts` store (30 minutes at most; not in Firefox).
The bedready.io/convert link it opens (like the toast's "Edit colours") carries `#src=`, the model
page the file came from, so the site can suggest a profile for that model. A browser sends nothing after the
`#` to the server, so that address stays in the browser. `src/lib/source-page.ts` admits
only https MakerWorld / Printables / Thingiverse model pages, with the query and hash removed (except
MakerWorld's `#profileId-<id>`); any other address is left out.

`scripting` and the optional hosts `makerworld.com.cn` / `*.bblmw.cn` exist only for the popup switch
"Also work on makerworld.com.cn". The hosts are requested when the user turns it on; while they are
granted, `background.ts` registers the bundled `dist/content.js` on makerworld.com.cn
(`scripting.registerContentScripts`) and removes it when they are revoked. No remote code.

`alarms` (0.6.5) is one timer: when the extension keeps the original file for "Edit colours on
bedready.io" (`handoff.ts`, IndexedDB), it schedules a sweep 30 minutes later that deletes the file if
the editor never took it, so nothing is kept past the 30 minutes the privacy policy states (if the browser is
closed then, it is deleted when the browser starts again). From a private window nothing is kept, and in Firefox, which has no `externally_connectable`, nothing
either. The model page's address is never stored: the open page passes it along when the editor link is clicked.
In a private window the page saves the converted file (`page-download.ts`), so the browser lists it with that window's
downloads; the original is fetched with `cache: "no-store"` and no notification names the file.
