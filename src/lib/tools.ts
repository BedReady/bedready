// The tool suite (Dec 2026, Turki-approved Figma 97:727): the four tools a visitor switches between,
// and the smaller ones listed under them. One list, read by the header's Tools menu, the phone menu
// and the tool tabs, so the three can never disagree about what the tools are or where they live.

export type ToolId = "converter" | "image" | "hueforge" | "lithophane";

/** Name and one-line promise are `nav.<id>` and `nav.<id>Desc`. */
export const TOOLS: readonly { id: ToolId; href: string }[] = [
  { id: "converter", href: "/convert" },
  { id: "image", href: "/image" },
  // Its own entry, though it is a mode of the image page: the review found nobody could find it
  // behind a checkbox. The image page reads `mode` from the URL.
  { id: "hueforge", href: "/image?mode=hueforge" },
  { id: "lithophane", href: "/image/lithophane" },
];

/** Label is `nav.<key>`. */
export const MORE_TOOLS: readonly { key: "mixer" | "calibrate" | "filaments" | "stickers"; href: string }[] = [
  { key: "mixer", href: "/mixer" },
  { key: "calibrate", href: "/calibrate" },
  { key: "filaments", href: "/orca-filaments" },
  { key: "stickers", href: "/stickers" },
];

/** The front page's "Also on BedReady" list. The extension first: it was the hardest to find. */
export const ALSO_HERE = [
  { key: "extension", href: "/extension" },
  ...MORE_TOOLS,
  { key: "guides", href: "/guides" },
] as const;
