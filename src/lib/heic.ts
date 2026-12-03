// iPhone photos are HEIC by default, and Chrome, Edge and Firefox cannot decode HEIC (Safari can).
// They failed on /image and /image/lithophane with a generic "Couldn't read that image" (Dev Hub
// review, 2026-12-03), and on Windows Chrome often gives the file no type at all, so it was refused
// as "not an image". Decoding is still tried first (it works in Safari); only when it fails is a HEIC
// file told what to do instead.

const HEIC_TYPES = /^image\/(heic|heif)(-sequence)?$/i;
const HEIC_EXT = /\.(heic|heif|hif)$/i;
/** ISO-BMFF major/compatible brands that mean HEIC/HEIF (ISO/IEC 23008-12). */
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);

/** Do the first bytes say HEIC/HEIF? ("....ftyp" + a HEIF brand at bytes 8..12.) */
export function heicBrand(head: Uint8Array): boolean {
  if (head.length < 12) return false;
  const s = (a: number, b: number) => String.fromCharCode(...head.subarray(a, b));
  return s(4, 8) === "ftyp" && HEIC_BRANDS.has(s(8, 12).toLowerCase());
}

/** By its type or name: worth trying to decode even when the browser gave no image/* type. */
export function looksHeic(file: { type: string; name: string }): boolean {
  return HEIC_TYPES.test(file.type) || HEIC_EXT.test(file.name);
}

/** By its content (the first 12 bytes), for a file whose decode failed. */
export async function isHeic(file: Blob & { type: string; name: string }): Promise<boolean> {
  if (looksHeic(file)) return true;
  try {
    return heicBrand(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  } catch {
    return false;
  }
}
