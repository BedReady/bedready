// The readers here take blocks such as <object …>…</object> out of a file's text with patterns. They count
// on what XML guarantees: every tag is closed, and none of these elements holds another of its kind. The
// text is checked for that once, when the file is opened, in one pass over its bytes. A file that isn't so
// is damaged, and is refused as "not a 3MF" instead of being read in part.
//
// What the readers match exactly is matched exactly here: a block ends at `</object>` and nothing else
// (`</object >` ends none for them), and a blank is whatever `\s` takes, the ones outside ASCII included.

/** Elements the readers take as whole blocks. */
const BLOCKS = ["object", "plate", "part", "assemble", "model_instance", "volume", "mesh", "build"].map((n) => [...n].map((c) => c.charCodeAt(0)));
/** PrusaSlicer writes `<mesh …/>`, one for each volume; the readers look for `<mesh>`. */
const MESH = 6;
/** Tags in a row without an end. Real files (535 read) have one at most, and slice_info.config's `<object …/>` lists. */
export const MAX_UNCLOSED = 32;
/** A pattern that begins with blanks tries each place in a run, so a run costs its length squared. All runs of a file together. */
export const MAX_BLANK_COST = 20_000 ** 2;
/** Runs shorter than this cost nothing worth counting. */
const SHORT_RUN = 32;
/** One tag, from `<` to `>`. Painted triangles are left out: their code has no limit (28 KB seen), and they are read in one go. */
export const MAX_TAG = 64 * 1024;
/** `id="` in one tag of BLOCKS: the readers try the rest of the text from each. XML allows one, and others end in "id" too. */
export const MAX_IDS = 4;

const LT = 0x3c, GT = 0x3e, SLASH = 0x2f;
const isWord = (b: number) => (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x5f;

/** Bytes of the blank at `i`, 0 when it is none: ASCII's, U+00A0, U+1680, U+2000–200A, 2028, 2029, 202F, 205F, 3000 and FEFF. */
function blankAt(t: Uint8Array, i: number): number {
  const b = t[i];
  if (b === 0x20 || (b >= 0x09 && b <= 0x0d)) return 1;
  if (b < 0xc2) return 0;
  if (b === 0xc2) return t[i + 1] === 0xa0 ? 2 : 0;
  const c = t[i + 1], d = t[i + 2];
  const three = (b === 0xe2 && ((c === 0x80 && ((d >= 0x80 && d <= 0x8a) || d === 0xa8 || d === 0xa9 || d === 0xaf)) || (c === 0x81 && d === 0x9f)))
    || (b === 0xe3 && c === 0x80 && d === 0x80) || (b === 0xe1 && c === 0x9a && d === 0x80) || (b === 0xef && c === 0xbb && d === 0xbf);
  return three ? 3 : 0;
}

/** What the runs of blanks between two places cost together. */
function blankCost(t: Uint8Array, from: number, to: number): number {
  let cost = 0, run = 0;
  for (let i = from; i < to; ) {
    const n = blankAt(t, i);
    if (n) run++;
    else {
      if (run >= SHORT_RUN) cost += run * run;
      run = 0;
    }
    i += n || 1;
  }
  return run >= SHORT_RUN ? cost + run * run : cost;
}

/** How often `id="` stands between two places. */
function idsIn(t: Uint8Array, from: number, to: number): number {
  let n = 0;
  for (let i = from; i + 3 < to; i++) if (t[i] === 0x69 && t[i + 1] === 0x64 && t[i + 2] === 0x3d && t[i + 3] === 0x22) n++;
  return n;
}

const TRIANGLE = [..."triangle"].map((c) => c.charCodeAt(0));

export type TextMeasure = { unclosed: number; blanks: number; tag: number; ids: number };

/**
 * The longest run of block tags (or of any `<`) without an end, what the blanks cost, the longest tag, and the most ids in one.
 * `lists`: empty elements in a row are fine. `xml` false: settings in JSON or as an .ini, where `<` is a character.
 */
export function measureText(text: Uint8Array, lists = false, xml = true): TextMeasure {
  const blanks = blankCost(text, 0, text.length);
  const run = new Int32Array(BLOCKS.length);
  let unclosed = 0, open = 0, tag = 0, ids = 0;
  for (let i = xml ? text.indexOf(LT) : -1; i >= 0; ) {
    const closing = text[i + 1] === SLASH, at = i + (closing ? 2 : 1);
    let e = at; // the tag's end, or the next "<" when it has none
    while (e < text.length && text[e] !== GT && text[e] !== LT) e++;
    if (text[e] === GT) open = 0;
    else unclosed = Math.max(unclosed, ++open);
    // A comment is no tag: no pattern starts in one, unless at a "<" inside it, which is looked at by itself.
    if (e - i > tag && text[i + 1] !== 0x21 && !TRIANGLE.every((c, k) => text[at + k] === c)) tag = e - i;
    for (let n = 0; n < BLOCKS.length; n++) {
      const name = BLOCKS[n];
      let k = 0;
      while (k < name.length && text[at + k] === name[k]) k++;
      if (k < name.length || isWord(text[at + k])) continue;
      if (closing) {
        if (text[at + k] === GT) run[n] = 0;
      } else {
        ids = Math.max(ids, idsIn(text, at + k, e));
        if (!(text[e - 1] === SLASH && (lists || n === MESH))) unclosed = Math.max(unclosed, ++run[n]);
      }
      break;
    }
    i = text[e] === LT ? e : text.indexOf(LT, e);
  }
  return { unclosed, blanks, tag, ids };
}

/** Entries the readers decode as text. */
const TEXT = /\.(model|config|xml|rels)$/i;
/** Of these, the ones that are JSON or an .ini, by name: the readers go by the name too, whatever the text begins with. */
const NOT_XML = /(^|\/)(project_settings|(filament|process|machine|printer|print)_settings?(_\d+)?|print_profile|Slic3r_PE|Slic3r|PrusaSlicer|SuperSlicer|plate_\d+)\.config$/i;

const measure = (path: string, text: Uint8Array) => measureText(text, /(^|\/)slice_info\.config$/i.test(path), !NOT_XML.test(path));
const whole = (m: TextMeasure) => m.unclosed <= MAX_UNCLOSED && m.blanks <= MAX_BLANK_COST && m.tag <= MAX_TAG && m.ids <= MAX_IDS;

/** Is the text of these entries whole? The blanks of all of them count together: the readers take every entry with the right name, in any folder. */
export function readableEntries(entries: Record<string, Uint8Array>): boolean {
  let blanks = 0;
  return Object.entries(entries).every(([path, data]) => {
    if (!TEXT.test(path)) return true;
    const m = measure(path, data);
    return whole(m) && (blanks += m.blanks) <= MAX_BLANK_COST;
  });
}

/** The same for one of them. */
export const readableText = (path: string, text: Uint8Array): boolean => whole(measure(path, text));
