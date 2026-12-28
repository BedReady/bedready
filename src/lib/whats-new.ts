/**
 * What changed for people who use bedready.io, newest first. The page at /changes renders it.
 *
 * ── THE RULE ────────────────────────────────────────────────────────────────────────────────────
 *
 * A pull request that changes something a user can see or feel adds its entry HERE, in the same pull
 * request. That means a new feature, a fix to a converted file, an extension release, or a page that
 * behaves differently. CI enforces it (scripts/check-whats-new.mjs). A change with nothing a user
 * would notice (tests, CI, refactors, docs) says so with "What's new: none" in the PR description.
 *
 * ── HOW TO WRITE AN ENTRY ───────────────────────────────────────────────────────────────────────
 *
 * - One sentence or two, plain language, about what the USER gets: "Converted Bambu Lab files slice
 *   in Snapmaker Orca again", not "print_compatible_printers is an identity key".
 * - English. The page's own words are translated (messages/<locale>.json, `changes`); entries are
 *   not, because nine languages of every line would trail the code by days. The page marks them
 *   lang="en" so screen readers and translation tools know.
 * - The exception is `action`: something the reader must DO, such as converting a file again. That line
 *   is a key in messages/<locale>.json (`changes.actions`), so everyone reads it in their language.
 * - `date` is the day it went live (merged to main), as YYYY-MM-DD: a calendar date, not an instant.
 * - Extension entries name the version in brackets, e.g. "(0.6.9)", since that is what the store
 *   shows.
 * - Add to the TOP. whats-new.test.mts checks the order, the dates and the areas.
 */

export const WHATS_NEW_AREAS = ["converter", "image", "extension"] as const;
export type WhatsNewArea = (typeof WHATS_NEW_AREAS)[number];

export type WhatsNewEntry = {
  /** Calendar date it went live, YYYY-MM-DD. */
  date: string;
  area: WhatsNewArea;
  /** What changed, for the person using it. English. */
  text: string;
  /** What the reader should do about it, translated: a key of `changes.actions`. */
  action?: "reconvertMixed" | "reconvertPrusa" | "reconvertPrusaColors" | "reconvertServer" | "reconvertServerPauses" | "reconvertBambu" | "reconvertRows" | "reconvertFan";
  /** The pull request on BedReady/bedready, when there is one. */
  pr?: number;
};

export const WHATS_NEW: WhatsNewEntry[] = [
  { date: "2026-12-28", area: "converter", text: "The converter now says on its first line that it works for other printers too, not only the Snapmaker U1. The features page links to the full comparison with other tools instead of a short table that wasn't fair to them." },
  { date: "2026-12-28", area: "converter", text: "The converter now says up front that it's free and needs no account. And a correction: the extension page said Apple was reviewing a Safari version. It isn't; that version is planned." },
  {
    date: "2026-12-28",
    area: "converter",
    text: "Some multicolor files came out in one color, or with the wrong ones, when saved for a Prusa printer. Each part now keeps its own.",
    action: "reconvertPrusaColors",
    pr: 292,
  },
  { date: "2026-12-27", area: "converter", pr: 288, text: "When you send us a file that failed, the report now also says what kind of error it was and which version of the site you had open." },
  { date: "2026-12-27", area: "converter", text: "The 3D preview now shows the whole model in the middle. Tall models sat too high, so their top was cut off until you turned or zoomed them.", pr: 291 },
  { date: "2026-12-27", area: "converter", text: "On a computer without graphics acceleration, the page no longer freezes while the 3D preview of a big model is drawn. The preview is a little simpler there: no soft shadow and no smoothed edges. Your files are the same as before.", pr: 290 },
  { date: "2026-12-27", area: "converter", text: "If something goes wrong in a tab you opened before we updated the site, the converter now tells you to reload the page instead of blaming your file.", pr: 286 },
  {
    date: "2026-12-27",
    area: "converter",
    text: "The front page now shows what else is here: the browser extension, color mixer, filament calibration, filaments, stickers and guides, each with a line on what it does. The browser extension is in the Tools menu too.",
  },
  {
    date: "2026-12-27",
    area: "converter",
    text: "The converter page now says plainly what happens to colors: up to four stay as they are on the Snapmaker U1, and with more, the least-used ones are merged into their nearest match. Once a file is converted, the box at the top says so and names the new file.",
  },
  {
    date: "2026-12-27",
    area: "converter",
    text: "On a phone or tablet, swiping up or down over the 3D preview scrolls the page. Swipe sideways to turn the model, and use two fingers to zoom.",
  },
  {
    date: "2026-12-27",
    area: "converter",
    text: "The page no longer stalls while the 3D preview is prepared, and says so if that takes longer than a moment.",
  },
  {
    date: "2026-12-26",
    area: "image",
    text: "The lithophane page shows at once that it is reading your photo, and if the work hasn't started after ten seconds it says so and offers \"Try again\".",
  },
  {
    date: "2026-12-26",
    area: "converter",
    text: "On a slow connection, a file you choose while the page is still loading is no longer ignored, and if converting hasn't started after ten seconds the page says so and offers \"Try again\".",
  },
  {
    date: "2026-12-26",
    area: "converter",
    text: "After converting, the list of filament swaps is in your language too, and the page fits small phones again when a file is loaded.",
  },
  {
    date: "2026-12-26",
    area: "image",
    text: "Size and thickness boxes read a comma and a point the same way: 1,5 is one and a half. In some browsers it used to become 15. A value over the limit now says what the limit is.",
  },
  {
    date: "2026-12-26",
    area: "converter",
    text: "The box that offers filament swaps to keep every color of a model now speaks your language, and numbers on the page use a decimal comma where your language does.",
  },
  {
    date: "2026-12-26",
    area: "converter",
    text: "When you convert a file that names no print profile for a Bambu Lab printer, we now tell you to choose one in Bambu Studio before you slice. (0.6.67)",
  },
  {
    date: "2026-12-26",
    area: "converter",
    text: "A prime tower that fits on the new printer's bed now stays where the project puts it more often. It was sometimes moved to another free place because of a taller model on a different plate. (0.6.65)",
  },
  {
    date: "2026-12-26",
    area: "converter",
    text: "A project's prime tower now gets a free place on every plate when the project gives none, or when its own place would reach over the edge of the new printer's bed. If a plate has no room, we tell you. (0.6.64)",
  },
  {
    date: "2026-12-25",
    area: "converter",
    text: "Projects with several filaments, converted for a Bambu Lab printer, now carry the prime tower's settings for every filament. (0.6.62)",
  },
  {
    date: "2026-12-25",
    area: "converter",
    text: "Easier on a phone: the strip at the top gives each name its own line, number fields and sliders are bigger to touch, and \"Send us the file\" after a conversion is now a button.",
  },
  {
    date: "2026-12-25",
    area: "converter",
    text: "On small phones, the lithophane fields and the slot buttons in the converter's preview fit the screen. Buttons that were still in English now follow your language. The same goes for error messages, and a sliced file without a model now says what to use instead. Screen readers are told what is chosen, and when an image tool is working or done.",
  },
  {
    date: "2026-12-25",
    area: "converter",
    text: "Files that move from one Bambu Lab printer to another use the new printer's own filament settings, with its fan commands, and its own speeds. The fan commands used to be missing. What the creator changed is kept. (0.6.60)",
    action: "reconvertFan",
  },
  {
    date: "2026-12-25",
    area: "extension",
    text: "The extension says a file is saved only once it has really arrived, and tells you when it hasn't. Your original download is cancelled only after that. (0.6.59)",
  },
  {
    date: "2026-12-25",
    area: "extension",
    text: "In a private window, the page itself now saves the converted file, so it's listed with that window's downloads. A link that opens BedReady without your file now says so. (0.6.59)",
  },
  {
    date: "2026-12-25",
    area: "converter",
    text: "Projects with thousands of separate objects convert much faster: 10,000 objects take less than a second instead of about seven. (0.6.58)",
  },
  {
    date: "2026-12-25",
    area: "converter",
    text: "Files made for 2.85 mm filament are now set to 1.75 mm when your printer takes that, without the flow and speed values tuned for the thick filament. The page asks you to choose your own filament before you slice. (0.6.56)",
  },
  {
    date: "2026-12-25",
    area: "converter",
    text: "Bambu Studio projects keep more of their settings on the U1 and on Creality, Anycubic and Elegoo printers: 2D lattice infill, organic tree supports, painted brim ears and the vertical shell setting. The slicer used to put its own default there. On the U1, \"partial\" vertical shells are now moderate, as chosen, and no longer \"all\". (0.6.55)",
  },
  {
    date: "2026-12-25",
    area: "converter",
    text: "Files from OrcaSlicer or a Snapmaker U1, converted for a Bambu Lab printer, keep settings the two slicers name differently: infill patterns, organic tree supports, painted brims, the shell thickness. Bambu Studio used to put its own defaults there. If it has nothing alike, the closest is set and we say so. (0.6.54)",
  },
  {
    date: "2026-12-25",
    area: "extension",
    text: "After a one-click conversion the extension says when colors had to be merged (\"Converted with 4 of 6 colors\"), and what to check about the prime tower and untested nozzle sizes. Before, it only said the file was ready to slice. (0.6.53)",
  },
  {
    date: "2026-12-25",
    area: "extension",
    text: "When the extension opens the editor, the model page's address stays in your browser. It used to be part of the address our server was asked for. And the extension no longer keeps a file from a private window: there, drop it into the editor yourself. (0.6.52)",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "Files converted from Bambu Studio projects with several filaments, for a Bambu Lab printer, could get another filament's temperature, flow or speed limit in Bambu Studio's window. This happened with filaments of your own, or values the project's maker changed. Now every filament keeps its own. (0.6.49)",
    action: "reconvertRows",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "For the Bambu Lab X1 Carbon and P1S, models taller than 250 mm now get the \"too big\" note. Bambu Studio stops there, and we counted 256. (0.6.48)",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "Some pages still said that nothing is ever uploaded. Since \"Convert on our server\" is back, that was too strong, so they now say it as it is: converting runs in your browser, and your file is uploaded only if you choose to.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "After converting for a Bambu Lab printer, the page says to slice in Bambu Studio's window: sliced from the command line, the file would miss the printer's own start code.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "Older Bambu projects converted for another Bambu Lab printer keep each part's filament. Bambu Studio before 2.4, and OrcaSlicer, save \"filament 1\" for walls and infill when they mean the part's own; Bambu Studio since 2.4 takes it literally and prints everything in one filament. Such files are now translated, and a filament you chose for a single object stays. In the extension with 0.6.46.",
    action: "reconvertBambu",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "Projects with several filaments, converted for a Bambu Lab printer, open in Bambu Studio 2.9.2 for the right printer and with their settings again. That version drops a file's settings when a file doesn't list every filament the way it expects, and ours didn't when the original came from Snapmaker Orca or an older Bambu Studio. A Bambu project converted for the U1, and that file then for a Bambu Lab printer, printed everything in one filament; now each part keeps its own. Files converted twice this way need converting again from the original. The image tools' files for Bambu Lab printers are fixed too, and the extension (0.6.45).",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "\"Convert on our server\" is back for U1 files up to 4.4 MB that your browser runs out of memory on. The server now runs our present converter, also moves the project to the middle of the bed, and the page tells you what to check in your language. It isn't offered with filament-swap pauses.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "The page you see when part of the site doesn't load now speaks all nine languages. It was in English for everyone.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "A project with printer commands (G-code) typed in at a height, such as a calibration test, now tells you before you convert. The page names the heights and says whether the commands stay or are removed for the printer you chose. Until now it said so only afterwards.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "When a color starts exactly in the middle of a layer, its filament-swap pause can come one layer early. The page now names those heights, so you can check them in the layer slider. The pauses themselves stay where they were.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "Filament-swap pauses in a project whose variable layer heights don't fit the model's size, as after scaling it: slicers print such a model with even layers, and the pause could come one layer early. It now comes at the first layer in the new color. If you converted such a file with pauses, convert the original again. Also in the extension (0.6.41).",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "A page left open while we update the site no longer says your file couldn't be read when it's one of our own scripts that is missing. It now asks you to reload and choose the file again, on the converter and the photo tools. If only the 3D preview fails to load, your file and settings stay.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "\"Convert on our server\" is switched off for now. The server ran an older converter, which could put filament-swap pauses a layer too early and didn't move a project to the middle of the new bed. If a file is too much for your browser, the page now says what can help. Converting in your browser is unchanged.",
    action: "reconvertServerPauses",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "The page now says when a model's variable layer heights don't fit its size, as after scaling it. Bambu Studio, OrcaSlicer and Snapmaker Orca then all print that model with even layers. Set the heights again in your slicer if you want them. Also in the extension (0.6.40).",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "A project with variable layer heights, converted with the tested U1 profile, now keeps them in OrcaSlicer too. Our file named another first layer than the project had, and OrcaSlicer then printed every layer the same height. The page now also says when a plate still hangs over the edge of the U1's bed. And with filament-swap pauses on several plates whose colors change at slightly different heights, a pause no longer comes one layer late on one of them.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "A project converted for a printer with another bed size now stands in the middle of the new bed. Every plate keeps its layout, and its prime tower moves with it. If a layout does not fit in the middle, it moves as a whole to where it fits, clear of the corner some printers can’t print on, and the page says so. It also says when we could not place a plate. Models parked beside the plates stay there.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "Files with more than four colors, converted with filament-swap pauses: we no longer offer the pauses when a file prints one object after another, because the slicers leave them out and the fifth color printed from the old spool. We no longer offer them on a raft either, where they came too early. The page says why, and what to change in your slicer. In some models a pause also came one layer late; it now stands on the right layer.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "When only one object in a file has supports turned on, and their filament would print from the wrong spool after a filament swap, the swap is no longer offered. The page also says when OrcaSlicer may drop a file’s uneven layer heights; Snapmaker Orca keeps them.",
  },
  {
    date: "2026-12-24",
    area: "converter",
    text: "Filament-swap pauses now come exactly where the new color starts. Before, the printer could stop one or two layers early, and those layers then printed in the new color. This goes for files that change color by height, painted models printed with swaps, and color reliefs with more filaments than heads. With uneven layer heights a swap may still come one layer early, and the page says so. If you still plan to print such a file, convert it again. The page also names the height when a painted detail needs a filament that is not loaded then. When a file’s own wall, infill or support filament would print from the wrong spool after a swap, the option is not offered, and the page says so.",
  },
  {
    date: "2026-12-23",
    area: "converter",
    text: "Files that change color by height, converted with filament-swap pauses: the page now offers this for every such file with more than four colors. Before, most were shown with too few colors and the option was missing, and exactly five colors were merged to four even with it on. A project with several plates now gets the right pauses on every plate. Before, only the first plate got them, so the others printed the fifth color and up with the wrong filament. A pause of the file’s own on the same layer as a swap no longer goes missing without a word: its message moves to the swap, and you are told at which height. The same goes for a file whose first layer is one and a half layers high, such as 0.3 mm under 0.2 mm layers: there a swap itself could go missing, so the next color printed with the wrong filament. If you converted such a project with several plates, convert the original again.",
  },
  {
    date: "2026-12-23",
    area: "converter",
    text: "“Import to current printer” no longer passes on printer commands (G-code) that a project runs at a certain height, such as in a pressure advance test: they only work on the printer they were written for. You are told at which heights they were. Pauses and color changes stay in the file, but some slicers drop them when they open it: check the layer slider, the page reminds you. The maker’s own saved presets no longer come along. Variable layer heights saved by Snapmaker Orca now stay with the right object in this output too.",
  },
  {
    date: "2026-12-23",
    area: "converter",
    text: "Splitting a project into one file per plate, or taking one plate out of a big project, now keeps each plate as its maker laid it out, prime tower included. Before, every plate got the tower position of plate 1, which could put the tower on the model. “Use tested U1 profile” now keeps the maker’s tower position too, in whole projects as well; before, it used one fixed corner, even with a part standing there. When the tower may be in the way, or its position is unknown, you are told to check it. If you split a project with more than one filament before today, split it again.",
  },
  {
    date: "2026-12-23",
    area: "converter",
    text: "Keeping more than four colors with filament swaps: in a file with uneven layer heights, or one converted with the U1’s own settings or for another nozzle size, a pause, color change or G-code of its own close to a swap could make the slicer skip that swap, so the next color printed with the wrong filament. The swap now always stays, and the page names what had to give way before you convert.",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Keeping every color with filament swaps no longer removes the pauses and color changes a file already had. When one falls on the same layer as a swap, you are told at which height. If a pause went missing, for a magnet for example, convert the original again.",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Variable layer heights saved by Snapmaker Orca now stay with the right object after converting. Before, Bambu Studio, OrcaSlicer and Snapmaker Orca 2.4.0 or older could leave them out or give them to another object. In the browser extension too (0.6.30).",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "One plate taken out of a project, or a project split into files, now keeps that plate's own color changes, pauses, height settings and layer heights. Before, they could be missing or come from another plate. If you took a plate out of such a project, do it again from the original.",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Printer commands (G-code) that a project runs at a certain height, such as in a pressure advance test, are now removed when the file moves to another printer, and you are told at which heights. Pauses and color changes stay. For printers other than the U1 and Prusa, you are also reminded to choose your filament again in the slicer. In the browser extension too (0.6.30).",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Bambu Lab H2D is no longer a target for now. Bambu Studio opens our H2D files as a bare model with default settings, so your print settings were lost. Open the original file in Bambu Studio and choose your H2D there. Files made for an H2D still convert to the other printers. In the browser extension too (0.6.29).",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Filament G-code written for another printer no longer comes along when you convert for a different model. Before, a Bambu Lab or Creality filament's fan, chamber or temperature commands could end up in a Snapmaker U1 print. If you wrote filament G-code of your own, the converter now tells you it was removed. If you converted such a file, convert the original again. In the browser extension too (0.6.28).",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Converting for another Bambu Lab or Orca-family printer now tells you when a file's purge table couldn't be read and standard amounts were used, and when a High Flow nozzle setting was changed to a standard one. In the browser extension too (0.6.27).",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Converting between a Bambu Lab printer with two nozzles (H2D, X2D) and one with a single nozzle now gives the file the right purge table for the new printer. Before, some colour changes could purge the wrong amount. In the browser extension too (0.6.26).",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "A few valid 3MF files, mostly large ones, stopped with an error although nothing was wrong with them. They now open and convert, in the browser extension too (0.6.25). If a file of yours failed, try it again.",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Picking another file or photo while a conversion is still running no longer downloads the old one over it. This covers splitting, STL export and server conversion, and the image and lithophane tools. The note that painted colors may need re-applying, shown when a printer gets a generic file, is now complete in every language. Splitting a file, and the browser extension's popup (0.6.24), now also say when settings made on a part or modifier were not carried over.",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "PrusaSlicer projects with holes made by a negative volume, modifiers, or support blockers and enforcers now convert to the U1 with those parts intact. Before, each one printed as solid plastic: holes were filled, and modifiers and blockers became part of the model. File types that can't hold them leave them out and say so, and so does a U1 file when a modifier's setting doesn't carry over. A conversion that would lose an object now stops instead. If you converted such a file, convert the original again. The browser extension too (0.6.23).",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Files converted for a Prusa printer now print with your own PrusaSlicer profiles. Before, they named the right printer but PrusaSlicer filled in bare default settings: a cold bed and none of Prusa's start routine. Choose your printer and filament in PrusaSlicer first, then use Open Project in its File menu rather than dragging the file in. Converting a PrusaSlicer project to another Prusa no longer keeps the old printer's G-code, keeps its modifiers and support blockers, and merges or reorders colors when you ask. The image tools and the browser extension too (0.6.22).",
    action: "reconvertPrusa",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "\"Convert on our server\" is now offered only for the Snapmaker U1, the one printer the server converts for. Before, it also showed with another printer chosen, and the file you got back was still for the U1.",
    action: "reconvertServer",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Dropping a second file while the first is still loading no longer mixes the two: the preview, colors and converted file are always the last file's. A set of STLs now says which parts were left out, \"Send us this file\" says so when a file could not be sent, and converting several files at once says why a file was skipped when it does not say which temperature belongs to which filament. The browser extension says that too (0.6.21).",
  },
  {
    date: "2026-12-22",
    area: "image",
    text: "A new photo clears the last photo's relief, filament list and swap plan, and a photo that cannot be opened no longer renames or breaks the one already loaded.",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Color changes set by height now follow their colors when you reorder slots or when more colors than your printer holds are merged. Before, they could switch to the wrong filament. Height ranges with their own filament follow too. Converting to another Bambu or Creality printer also keeps the bed shape and print speeds intact when colors are merged. It also keeps each color's purge amounts, so colors mix less at a change. In the browser extension too (0.6.20).",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Files saved by newer versions of Bambu Studio keep the right temperature and flow limit for each filament. A project mixing materials, such as PLA and PETG, could come out with one filament's temperature on another. If a file does not say which temperature belongs to which filament, the converter now stops and tells you. In the browser extension too (0.6.19).",
    action: "reconvertMixed",
  },
  {
    date: "2026-12-22",
    area: "converter",
    text: "Sharing a link to an Orca filament page shows its own preview picture again, with the brand or material, the number of profiles and their temperatures. Those pictures had been failing to load.",
  },
  {
    date: "2026-12-21",
    area: "converter",
    text: "After you convert a file or make one with the image tools, a small \"Share on MakerRun\" link sits under it. It opens MakerRun's upload form in a new tab with your file already attached. If you don't want it, the × hides it for good.",
  },
  {
    date: "2026-12-20",
    area: "converter",
    text: "The color mixer, filament calibration, Orca filaments and stickers pages now use the same layout as the converter, with a row at the top to hop between them. The mixer's blends and a sketch of the calibration card (its pad thicknesses and which head loads which filament, taken from the file you download) stay in view beside the settings on wide screens. On Orca filaments, search, filters and the download-all button now sit together right under the title.",
  },
  {
    date: "2026-12-19",
    area: "image",
    text: "The converter and the image tool now share one layout: a short title and one line saying what the tool does, the drop zone right under it (the whole of it on a phone's first screen), then the printer, the settings and the download. Once a file is in, its preview stays in view beside the settings on any screen from 1024 pixels wide.",
  },
  {
    date: "2026-12-19",
    area: "extension",
    text: "The browser extension now speaks Portuguese (Brazil) and Turkish, like the site, and a PrusaSlicer project with a mirrored part converts with that part the right way out (0.6.18)",
  },
  {
    date: "2026-12-17",
    area: "converter",
    text: "A mirrored part of a multi-part model now arrives right side out in PrusaSlicer projects. Before, its surfaces faced inward until PrusaSlicer repaired it on opening, and slicers that don't repair it could print it wrong.",
  },
  {
    date: "2026-12-17",
    area: "converter",
    text: "The Eryone filament profiles on the Orca filaments page no longer stop a Snapmaker U1 print with a fan error. They switched a filter fan that Eryone's own printers have and the U1 doesn't; that line is gone. If you installed an Eryone profile before, download it again.",
  },
  {
    date: "2026-12-16",
    area: "converter",
    text: "Every tool is now one click away: a Tools menu leads the header (with the smaller tools under it), and the converter, image, HueForge and lithophane pages share a row of tabs at the top. The sponsor and referral boxes above the converter became one thin line, so the drop zone sits higher.",
  },
  {
    date: "2026-12-16",
    area: "image",
    text: "The image tool picks colors better: a logo with a small blue or yellow area now keeps those colors instead of turning them near-white, and no color is ever listed twice. On phones, the page no longer scrolls sideways once a picture is loaded.",
  },
  {
    date: "2026-12-16",
    area: "converter",
    text: "If the converter can't open a file, it now says so on the plate and hides the output options, with two next steps: choose another file, or send it to us. A mistyped address now shows a proper \"page not found\" in your language, with links to the converter and the image tools.",
  },
  {
    date: "2026-12-12",
    area: "converter",
    text: "On Arabic pages, Orca folder paths and other file names now read left to right in one piece, so a path like %APPDATA%\\Snapmaker_Orca no longer gets split or reordered by the surrounding Arabic text.",
  },
  {
    date: "2026-12-12",
    area: "converter",
    text: "The header no longer wraps onto two lines on tablets and small laptops in longer languages such as Turkish: below 864 px it shows the menu button. On phones, the long Orca folder paths on the filaments page now wrap instead of making the page scroll sideways.",
  },
  {
    date: "2026-12-12",
    area: "converter",
    text: "A few converter sentences read more naturally in other languages: after converting, \"set to U1\" and \"send us the file\" now follow each language's own word order, the split option is labelled \"What each file holds\", and in Portuguese, Spanish and French the batch summary now uses the singular for one file.",
  },
  {
    date: "2026-12-12",
    area: "converter",
    text: "bedready.io now speaks Portuguese (Brazil) and Turkish too: the converter, the image tools and every translated page, picked from the language menu. That makes nine languages, the same as the Khayt app. The browser extension gets them in its next release.",
  },
  {
    date: "2026-12-11",
    area: "converter",
    text: "Each slide of the referral banner on the converter page now says what the product is, in one line from the maker's own page, with a link to see it on Kickstarter. Every slide is still marked as a referral link.",
  },
  {
    date: "2026-12-11",
    area: "converter",
    text: "For a while, a banner at the top of the converter page rotates through referral links, such as Snowpod and Revopoint MIRACO 2, each marked as a referral link. It pauses on hover, on focus or with its pause button, and stays still if your system asks for reduced motion.",
  },
  {
    date: "2026-12-06",
    area: "image",
    text: "HueForge on a bigger toolchanger: for the Prusa CORE One INDX 8T up to 8 filaments print on their own heads with no spool swap (5 on the XL 5T). Swap pauses start only past the printer's own heads.",
  },
  {
    date: "2026-12-06",
    area: "converter",
    text: "Safer file reading: a .3mf that expands far more than any real model (a damaged file or a \"zip bomb\") is now refused early with a clear message, instead of filling your browser's memory first. Every real model that converted before still converts.",
  },
  {
    date: "2026-12-06",
    area: "converter",
    text: "Privacy: the model page a file came from no longer leaves your browser unless you ask. The verified-profile lookup waits for your click, the link is removed from the address bar, and analytics and error reports carry only the page's path. The extension now hands its kept file only to the editor tab it opened itself.",
  },
  {
    date: "2026-12-03",
    area: "image",
    text: "HueForge height bands now go up to 10 filaments. Up to 4 print on their own; each one beyond 4 shares a head, and the file pauses at that height for a spool swap. The swaps are listed after you download.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "After converting, the page now says how to open the file in your printer's slicer (Snapmaker Orca, Bambu Studio, PrusaSlicer or OrcaSlicer): open it as a project so the colors and settings come with it.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "New target: Bambu Lab H2D. A Bambu Studio or Orca file converts for the dual-nozzle H2D with four colors; Bambu Studio assigns each filament to a nozzle itself.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "New target: Prusa MK4S without an MMU. A file that changes color by height becomes a PrusaSlicer project with a color change (M600) at each height, listed on the page. Height-based color changes now also carry over to the MMU3, CORE One INDX and XL instead of being dropped.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "Pages that exist only in English, such as the guides and printer comparisons, now say so beside the language menu, instead of quietly staying in English when you pick another language.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "Converting several files at once now converts them for the printer you chose, and the ZIP is named for it (bedready-batch.bambu-x1c.zip), not always for the U1. The 3D and color previews are now announced to screen readers, and the image tools no longer describe themselves as U1-only.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "The converter page and the Orca filament pages load faster: they are served ready-made again instead of being rebuilt on every visit.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "Drop several STL files, or a Printables ZIP of them, and the converter builds one multicolor 3MF: each STL becomes a part on the slot you pick, either kept where it was designed to sit or laid out side by side. It then converts for your printer like any other file.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "New single-nozzle targets: Creality Ender-3 V3 and Bambu Lab A1 without an AMS. A file that changes color by height keeps its colors as pauses written into the file, listed on the page so you can swap the filament at each one; check the first pause on your printer, as these haven't been confirmed on real hardware yet. Colors painted side by side merge into one.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "New targets: Bambu Lab P2S, Anycubic Kobra S1 and Kobra 3, Creality Hi, and Elegoo Centauri Carbon with CANVAS. A Bambu Studio or Orca file converts for each with four colors, under that printer's own preset in OrcaSlicer or Bambu Studio.",
  },
  {
    date: "2026-12-03",
    area: "image",
    text: "The image tools now print on more than the U1: pick a Bambu Lab, Prusa or Creality printer under “Print on”, and the flat plate, HueForge, full-color and lithophane downloads come out ready for it. Sizes follow that printer's bed, and the page says when a printer that purges at every color change will make full color slow.",
  },
  {
    date: "2026-12-03",
    area: "converter",
    text: "U1 and Orca files converted for a Bambu printer now open in Bambu Studio with their settings (it used to ignore them and refuse the file), and multi-part objects converted for a Prusa printer stay one object instead of being stacked onto the bed. Height-based colour changes, such as a HueForge relief, now carry over to Prusa printers too.",
  },
  {
    date: "2026-12-03",
    area: "image",
    text: "iPhone photos in HEIC format now get a clear message on the image and lithophane tools: Chrome, Edge and Firefox can't open HEIC, so the page says how to save the photo as a JPEG instead of “Couldn't read that image”. Safari still opens them directly.",
  },
  {
    date: "2026-12-03",
    area: "image",
    text: "The size and thickness fields on the image tools let you type again: typing 150 mm no longer snaps to 20 on the first digit. A value outside the range is corrected when you leave the field or press Enter.",
  },
  {
    date: "2026-12-02",
    area: "converter",
    text: "Projects made for a bigger bed (a Bambu H2D, a Prusa XL) with several plates now fit the U1 plate by plate: parts that would hang off a 270 mm plate move onto it, and a prime tower placed beyond the U1's bed moves onto it too. Before, only single-plate files were fitted.",
  },
  {
    date: "2026-12-01",
    area: "converter",
    text: "New target: Bambu Lab A1 mini. A layout made for a bigger Bambu bed (A1, X1C, P1S, H2D) is moved onto its 180 mm bed, prime tower included, plate by plate. A plate too big for it is left for you to rearrange, and the size warning now names the printer you are converting for instead of always the U1.",
  },
  {
    date: "2026-12-01",
    area: "converter",
    text: "New targets: Prusa XL 5T and 2T. A Bambu Studio or Orca file becomes a PrusaSlicer project for the XL, with each colour on its own tool and ColorMix blends available, as for the CORE One INDX.",
    pr: 165,
  },
  {
    date: "2026-12-01",
    area: "converter",
    text: "Text you added in Bambu Studio stays editable when you convert for a Prusa printer: PrusaSlicer opens it as text you can retype, restyle or resize. Projects with modifiers or text parts also no longer load in PrusaSlicer as “outside of the print volume”.",
    pr: 162,
  },
  {
    date: "2026-12-01",
    area: "converter",
    text: "U1 files no longer cut hot filaments to 280 °C: the limit is now the U1's own 300 °C, as Snapmaker's presets set it, so a PA-CF or PC file keeps Snapmaker's recommended temperature. A PrusaSlicer PLA printed at 250 °C is no longer cut to 240 either.",
    pr: 161,
  },
  {
    date: "2026-12-01",
    area: "converter",
    text: "Painted PrusaSlicer models with more colours than the printer has heads now merge the right colour: every object's painted area is measured correctly, and unpainted surfaces count for the filament they print in. The converter and the colour list on the page now agree.",
    pr: 160,
  },
  {
    date: "2026-12-01",
    area: "image",
    text: "HueForge, lithophane and full-colour files for the U1 now also open and slice in upstream OrcaSlicer, which stopped with “Not a variable name”. Snapmaker Orca prints them exactly as before.",
    pr: 159,
  },
  {
    date: "2026-12-01",
    area: "converter",
    text: "When colours have to merge to fit the printer's heads, the converter now says so: each merged colour shows what it prints as, and a note under the colour list sums it up, with how to keep a colour on its own head.",
    pr: 158,
  },
  {
    date: "2026-12-01",
    area: "converter",
    text: "Painted models with more colours than the printer has heads now merge the colour that covers the least surface, not the one painted on the fewest triangles. A large flat area (made of a few big triangles) is no longer merged away in favour of fine detail, and the colour shares the page shows are shares of surface area. The convert page now picks the same colour to merge as the converter, which completes the lightbox fix above on the page itself.",
    pr: 157,
  },
  {
    date: "2026-12-01",
    area: "converter",
    text: "When a file has more colours than the printer has heads, the colour that merges away is now the one that prints the least material, not the one used by the fewest parts. A lightbox's big black body, which blocks the light, is no longer merged into a colour from its picture; a small detail colour merges instead. Thanks to the user who sent us their lightbox.",
    pr: 156,
  },
  {
    date: "2026-11-30",
    area: "converter",
    text: "U1 files converted with “Use tested U1 profile” now also slice in upstream OrcaSlicer, which stopped with “Not a variable name”. Nothing changes in Snapmaker Orca: it prints with exactly the same settings.",
    pr: 155,
  },
  {
    date: "2026-11-30",
    area: "converter",
    text: "A single-plate file laid out on a bigger bed (a Prusa XL or a Bambu H2D) is moved onto the U1 bed as one block, centred, instead of hanging off its edge. Parts keep their places relative to each other; a layout too big for the U1 is left for you to arrange.",
    pr: 154,
  },
  {
    date: "2026-11-30",
    area: "converter",
    text: "Converted U1 files also open in upstream OrcaSlicer, which refused them with “Flush volumes matrix do not match to the correct size”. The purge volumes now match the number of filaments, keeping the creator’s own values where they apply.",
    pr: 152,
  },
  {
    date: "2026-11-30",
    area: "converter",
    text: "U1 files follow Snapmaker Orca 2.4.2: its new start sequence (an extra nozzle wipe, gentler preheat), a tool change that waits for the next head to reach temperature, and its nozzle types (the 0.4 is stainless, the 0.6 hardened).",
    pr: 151,
  },
  {
    date: "2026-11-30",
    area: "converter",
    text: "Full Spectrum conversions with many colours open in Snapmaker Orca again. Past 17 colours in one file (four filaments plus 14 or more mixes, or a source painted in 18+ colours), the converter wrote the painting in a form Snapmaker Orca misread: on some computers it crashed while opening the file, and elsewhere colours came out wrong or missing. Thanks to the user who sent us their file.",
    pr: 148,
  },
  {
    date: "2026-11-30",
    area: "converter",
    text: "Projects with several plates keep every part where the creator put it on its plate. On the U1’s bigger bed, parts on plates 2 and up used to slide out of place, sometimes onto the wipe tower so the plate would not slice.",
    pr: 146,
  },
  {
    date: "2026-11-30",
    area: "converter",
    text: "Text added in Bambu Studio stays editable when you open the converted file in Snapmaker Orca: double-click it to change the words, size or depth. It used to arrive as a plain shape, because Orca ignores Bambu’s way of storing text.",
    pr: 145,
  },
  {
    date: "2026-11-28",
    area: "extension",
    text: "The browser extension’s one-click conversions get every converter fix above: Bambu Lab files that slice in Snapmaker Orca again, Snapmaker’s own G-code and per-nozzle settings, PrusaSlicer settings kept, and U1 library filament presets. (0.6.11)",
  },
  {
    date: "2026-11-26",
    area: "converter",
    text: "Converted files retract and wipe the way the U1 does for your nozzle, not the way the source printer did: a Bambu A1 file on a 0.6 mm U1 retracts 1.4 mm instead of 0.8. A creator’s own filament retraction settings are still kept.",
    pr: 143,
  },
  {
    date: "2026-11-26",
    area: "converter",
    text: "Filaments set up for another printer (“Bambu PLA Matte @BBL X1C”) arrive as the U1 library’s Generic preset of that material, with the creator’s temperatures and flow kept. A clear filament shows as white instead of black.",
    pr: 142,
  },
  {
    date: "2026-11-26",
    area: "converter",
    text: "Converting for a U1 with a 0.2, 0.6 or 0.8 mm nozzle uses Snapmaker’s own retraction, wipe and nozzle type for that nozzle. The 0.6 is stainless steel and retracts 1.4 mm; the 0.2 retracts 0.4 mm.",
    pr: 141,
  },
  {
    date: "2026-11-26",
    area: "converter",
    text: "PrusaSlicer files keep the creator’s layer height, walls, top and bottom layers, infill, supports and temperatures. They used to take the U1’s defaults.",
    pr: 140,
  },
  {
    date: "2026-11-26",
    area: "converter",
    text: "This page: what changed on bedready.io, newest first. Every change you’ll notice gets a line here when it goes live.",
  },
  {
    date: "2026-11-26",
    area: "converter",
    text: "Converted Bambu Lab files open and slice in Snapmaker Orca again. Some stopped with “process not compatible with printer”, because the file still listed the Bambu printers as the only ones its settings fit.",
    pr: 137,
  },
  {
    date: "2026-11-26",
    area: "converter",
    text: "U1 files carry Snapmaker Orca 2.4.1’s own start, end and tool-change G-code: the chamber purifier, pre-extrusion and the chamber-temperature wait. Heads that are not printing now cool down while they wait, as on the U1’s own profiles.",
    pr: 138,
  },
  {
    date: "2026-11-26",
    area: "extension",
    text: "Converted MakerWorld downloads are named after the model instead of a random file key. (0.6.8)",
    pr: 136,
  },
  {
    date: "2026-11-20",
    area: "extension",
    text: "Restarting Chrome no longer converts every model you downloaded before, or fills the screen with pop-ups. (0.6.7)",
    pr: 134,
  },
  {
    date: "2026-11-19",
    area: "converter",
    text: "The filament catalogue follows OrcaSlicer 2.5.1. Every old filament link still works.",
    pr: 132,
  },
  {
    date: "2026-11-19",
    area: "converter",
    text: "The language menu shows each language’s name in that language.",
    pr: 133,
  },
  {
    date: "2026-11-12",
    area: "image",
    text: "Full color: see how the print looks in room light before you download it.",
    pr: 130,
  },
  {
    date: "2026-11-11",
    area: "image",
    text: "Color lithophanes for the U1, with a hanging frame or a stand, plus test-print options to dial in your filaments first.",
    pr: 129,
  },
  {
    date: "2026-11-11",
    area: "image",
    text: "HueForge “Full color (CMY + white)”: a front-lit print with color in every pixel.",
    pr: 128,
  },
  {
    date: "2026-11-08",
    area: "converter",
    text: "After converting, “Send to Khayt” opens the file as a new job in Khayt for Mac.",
    pr: 121,
  },
  {
    date: "2026-11-07",
    area: "converter",
    text: "After converting, print a load sheet that says which filament goes in which head.",
    pr: 116,
  },
  {
    date: "2026-11-07",
    area: "converter",
    text: "The converter lists every request that left the page, and its size, so you can see your file was not uploaded.",
    pr: 115,
  },
  {
    date: "2026-11-07",
    area: "image",
    text: "Photo tools: share a link to your settings. The link never includes the photo.",
    pr: 117,
  },
  {
    date: "2026-11-07",
    area: "image",
    text: "HueForge exports for the U1 print PLA at PLA temperatures. They were set to ABS temperatures (270 °C nozzle, 90 °C bed).",
    pr: 100,
  },
  {
    date: "2026-11-07",
    area: "converter",
    text: "Converting to another Bambu Lab or Creality printer names that printer’s real preset and drops the original printer’s start G-code.",
    pr: 106,
  },
  {
    date: "2026-11-07",
    area: "extension",
    text: "“Check fit” on MakerWorld model pages says how many colors a profile uses and whether it fits your printer, before you download. (0.6.6)",
    pr: 118,
  },
  {
    date: "2026-11-07",
    area: "extension",
    text: "The original file kept for “Edit colors” is deleted after 30 minutes, as the privacy policy says. (0.6.5)",
    pr: 109,
  },
  {
    date: "2026-11-06",
    area: "converter",
    text: "A file with several plates can be split into one file per plate when every plate fits your printer’s filament slots.",
    pr: 93,
  },
  {
    date: "2026-11-03",
    area: "converter",
    text: "bedready.io has a new look, built around the build plate.",
    pr: 74,
  },
  {
    date: "2026-11-02",
    area: "converter",
    text: "High Flow hot end option for the U1 with a 0.4 mm nozzle.",
    pr: 65,
  },
  {
    date: "2026-11-02",
    area: "extension",
    text: "A “Download for U1” button on MakerWorld model pages. (0.6.3)",
    pr: 66,
  },
];

/** The entries grouped by day, newest day first, in the order they are listed. */
export function whatsNewByDay(entries: WhatsNewEntry[] = WHATS_NEW): { date: string; entries: WhatsNewEntry[] }[] {
  const days: { date: string; entries: WhatsNewEntry[] }[] = [];
  for (const e of entries) {
    const last = days[days.length - 1];
    if (last && last.date === e.date) last.entries.push(e);
    else days.push({ date: e.date, entries: [e] });
  }
  return days;
}
