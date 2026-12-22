// What a project says about heights, for a file that keeps only some of its objects.
//
// Four files name an object or a plate by its PLACE, not by an id that survives a split: height ranges,
// brim ears and older layer-height profiles use the object's position in the build, colour changes by
// height use the plate's number. Copied whole into a one-plate file, plate 2 got plate 1's colour changes and lost
// its own, and object 1's layer heights landed on whatever object came first (2026-12-22).
// The numbering is Bambu Studio's and OrcaSlicer's: Format/bbs_3mf.cpp, `object.second + 1`.

export const PLATE_HEIGHT_FILE = /(^|\/)(custom_gcode_per_layer\.xml|[\w]*layer_config_ranges\.xml|[\w]*layer_heights_profile\.txt|brim_ear_points\.txt)$/i;

export type Kept = {
  /** Root object id that stays → its position among the ones that stay (1-based). */
  ids: Map<number, number>;
  /** Position in the build (1-based, each object once) → position among the ones that stay. */
  places: Map<number, number>;
  /** Plate number → its number among the plates that stay; null when the project names no plates. */
  plates: Map<number, number> | null;
};

/** Where the kept objects and their plates were in the whole project, and where they are without the rest. */
export function keptPlaces(rootXml: string, modelSettings: string | null, ids: Set<number>): Kept {
  const build = /<build\b[^>]*>([\s\S]*?)<\/build>/.exec(rootXml)?.[1] ?? "";
  const order = [...new Set([...build.matchAll(/<item\b[^>]*\bobjectid="(\d+)"/g)].map((m) => Number(m[1])))];
  const places = new Map<number, number>();
  const now = new Map<number, number>();
  order.forEach((id, i) => {
    if (!ids.has(id)) return;
    places.set(i + 1, places.size + 1);
    now.set(id, places.size);
  });
  const blocks = [...(modelSettings ?? "").matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map((m) => m[1]);
  const plates = new Map<number, number>();
  blocks.forEach((b, i) => {
    if ([...b.matchAll(/key="object_id"\s+value="(\d+)"/g)].some((m) => ids.has(Number(m[1]))))
      plates.set(Number(/key="plater_id"\s+value="(\d+)"/.exec(b)?.[1] ?? i + 1), plates.size + 1);
  });
  return { ids: now, places, plates: blocks.length ? plates : null };
}

/** One of the PLATE_HEIGHT_FILEs with only what the kept objects and plates own, renumbered. Null: nothing is left. */
export function heightsForKept(path: string, text: string, kept: Kept): string | null {
  const base = (path.split("/").pop() ?? "").toLowerCase();
  if (base === "custom_gcode_per_layer.xml") {
    if (!kept.plates) return text;
    // Without <plate> blocks it is all plate 1's, which is still the first plate if it stays.
    if (!/<plate>/.test(text)) return kept.plates.has(1) ? text : null;
    let left = 0;
    const out = text.replace(/[ \t]*<plate>[\s\S]*?<\/plate>[ \t]*\r?\n?/g, (block) => {
      const id = /<plate_info\b[^>]*\bid="(\d+)"/.exec(block)?.[1];
      const to = id === undefined ? undefined : kept.plates!.get(Number(id)); // the slicer skips one without a number
      if (to === undefined) return "";
      left++;
      return block.replace(/(<plate_info\b[^>]*\bid=")\d+/, `$1${to}`);
    });
    return left ? out : null;
  }
  if (base.endsWith("layer_config_ranges.xml")) {
    let left = 0;
    const out = text.replace(/([ \t]*<object\b[^>]*\bid=")(\d+)("[^>]*?(?:\/>|>[\s\S]*?<\/object>)[ \t]*\r?\n?)/g, (_m, open: string, id: string, rest: string) => {
      const to = kept.places.get(Number(id));
      if (to === undefined) return "";
      left++;
      return `${open}${to}${rest}`;
    });
    return left ? out : null;
  }
  // "object_id=3|0.0;0.2;…", one object a line. After a version line (2, Snapmaker Orca 2.4.1) the number is
  // the object's own id; written back as a position without that line, which every version reads.
  const byId = /^layer_heights_profile_format_version=(\d+)/m.exec(text);
  const own = !!byId && Number(byId[1]) >= 2;
  let left = 0;
  const lines = text.split("\n").flatMap((line) => {
    const m = /^object_id=(\d+)(\|[\s\S]*)$/.exec(line);
    if (!m) return own && line.startsWith("layer_heights_profile_format_version=") ? [] : [line];
    const to = (own ? kept.ids : kept.places).get(Number(m[1]));
    if (to === undefined) return [];
    left++;
    return [`object_id=${to}${m[2]}`];
  });
  return left ? lines.join("\n") : null;
}

/**
 * Snapmaker Orca's layer heights (format version 2 since 2.4.1, keyed by the object's id) as every slicer
 * reads them: keyed by the object's position in the build, without the version line. Read there
 * as it was, id 2 of a project with ids 2, 4 and 6 gave its layer heights to the second object. A line for
 * an object that isn't placed goes, as Snapmaker Orca skips it. Any other text comes back as it was;
 * null when the build uses one number for two objects, so nobody can say whose heights they are.
 */
export function layerHeightsByPlace(text: string, rootXml: string): string | null {
  if (!(Number(/^layer_heights_profile_format_version=(\d+)/.exec(text)?.[1] ?? 0) >= 2)) return text;
  const build = /<build\b[^>]*>([\s\S]*?)<\/build>/.exec(rootXml)?.[1] ?? "";
  const pathOf = new Map<string, string>();
  for (const [item] of build.matchAll(/<item\b[^>]*>/g)) {
    const id = /\bobjectid="(\d+)"/.exec(item)?.[1];
    if (id === undefined) continue;
    const path = /\bp:path="([^"]*)"/.exec(item)?.[1] ?? "";
    if ((pathOf.get(id) ?? path) !== path) return null;
    pathOf.set(id, path);
  }
  const order = [...pathOf.keys()];
  return text.split("\n").slice(1).flatMap((line) => {
    const m = /^object_id=(\d+)(\|[\s\S]*)$/.exec(line);
    if (!m) return [line];
    const place = order.indexOf(m[1]) + 1;
    return place ? [`object_id=${place}${m[2]}`] : [];
  }).join("\n");
}
