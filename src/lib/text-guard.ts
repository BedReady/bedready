// The readers here take blocks such as <object …>…</object> out of a file's text with patterns. They count
// on what XML guarantees: every tag is closed, and none of these elements holds another of its kind. The
// text is checked for that once, when the file is opened, in one pass over its bytes. A file that isn't so
// is damaged, and is refused as "not a 3MF" instead of being read in part.

/** Elements the readers take as whole blocks. */
const BLOCKS = ["object", "plate", "part", "assemble", "model_instance", "volume", "mesh", "build"].map((n) => [...n].map((c) => c.charCodeAt(0)));
/** PrusaSlicer writes `<mesh …/>`, one for each volume; the readers look for `<mesh>`. */
const MESH = 6;
/** Tags in a row without an end. Real files (535 read) have one at most, and slice_info.config's `<object …/>` lists. */
export const MAX_UNCLOSED = 32;
/** Blanks in a row. Real files have 458 at most. */
export const MAX_BLANKS = 20_000;

const LT = 0x3c, GT = 0x3e, SLASH = 0x2f;
const isBlank = (b: number) => b === 0x20 || (b >= 0x09 && b <= 0x0d);
const isWord = (b: number) => (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x5f;

/** The longest stretch of blanks between two places. */
function blanksIn(text: Uint8Array, from: number, to: number): number {
  let worst = 0, run = 0;
  for (let i = from; i < to; i++) {
    if (isBlank(text[i])) run++;
    else {
      if (run > worst) worst = run;
      run = 0;
    }
  }
  return Math.max(worst, run);
}

/** The longest runs of block tags (or of any `<`) without an end, and of blanks. `lists`: empty elements in a row are fine. */
export function measureText(text: Uint8Array, lists = false): { unclosed: number; blanks: number } {
  let start = 0;
  while (start < text.length && (isBlank(text[start]) || text[start] >= 0x80)) start++; // a byte order mark
  if (text[start] !== LT) return { unclosed: 0, blanks: blanksIn(text, 0, text.length) }; // JSON or an .ini
  const run = new Int32Array(BLOCKS.length);
  let unclosed = 0, open = 0, blanks = start;
  for (let i = start; i >= 0; ) {
    const closing = text[i + 1] === SLASH, at = i + (closing ? 2 : 1);
    let e = at; // the tag's end, or the next "<" when it has none
    while (e < text.length && text[e] !== GT && text[e] !== LT) e++;
    if (text[e] === GT) open = 0;
    else unclosed = Math.max(unclosed, ++open);
    for (let n = 0; n < BLOCKS.length; n++) {
      const name = BLOCKS[n];
      let k = 0;
      while (k < name.length && text[at + k] === name[k]) k++;
      if (k < name.length || isWord(text[at + k])) continue;
      if (closing) run[n] = 0;
      else if (!(text[e - 1] === SLASH && (lists || n === MESH))) unclosed = Math.max(unclosed, ++run[n]);
      break;
    }
    const next = text[e] === LT ? e : text.indexOf(LT, e);
    const end = next < 0 ? text.length : next;
    if (end - i > MAX_BLANKS) blanks = Math.max(blanks, blanksIn(text, i, end));
    i = next;
  }
  return { unclosed, blanks };
}

/** Entries the readers decode as text. */
const TEXT = /\.(model|config|xml|rels)$/i;

/** Is the text of these entries whole? */
export function readableEntries(entries: Record<string, Uint8Array>): boolean {
  return Object.entries(entries).every(([path, data]) => !TEXT.test(path) || readableText(path, data));
}

/** The same for one of them. */
export function readableText(path: string, text: Uint8Array): boolean {
  const { unclosed, blanks } = measureText(text, /(^|\/)slice_info\.config$/i.test(path));
  return unclosed <= MAX_UNCLOSED && blanks <= MAX_BLANKS;
}
