/**
 * A place for the prime tower of a project that gives none. The slicers then put it at their own default, 15,220, whatever
 * stands there: on a 256 mm bed four filaments' tower reaches past the back edge ("A G-code path goes beyond plate
 * boundaries", Bambu Studio 2.9.2.65 with a P1S, 2026-12-25), and an A1 mini's bed ends at 180.
 */
import { bedOrigin, bedSize } from "./convert";
import { reachesInto, type Excluded } from "./bed-centring";

type Box = [number, number, number, number];
/**
 * What a tower takes: its sides, and what to keep free around it. `least`: its brim and 3 mm, for the first layer and the skirt
 * (sliced: 7 mm in front of a tower with a 5 mm brim, 5.2 with a 3 mm one); `margin`: with some to spare, when there is room.
 */
export type TowerRoom = { w: number; d: number; margin: number; least: number };

/** The least depth the slicer gives a tower of this height, so that it stands (WipeTower::min_depth_per_height). */
function depthForHeight(h: number): number {
  const at = [[5, 5], [100, 20], [250, 40], [350, 60]];
  const i = at.findIndex(([height]) => h <= height);
  if (i < 0) return 60;
  if (!i) return 5;
  const [[h0, d0], [h1, d1]] = [at[i - 1], at[i]];
  return d0 + ((h - h0) / (h1 - h0)) * (d1 - d0);
}

/**
 * The room a tower needs, as Bambu Studio works it out (PartPlate::estimate_wipe_tower_size). Ribbed, it is a square as large as
 * the purge asks for, whatever width is set; plain, it keeps its width and gets deeper. Never less than the set width: the towers
 * measured in earlier slices reached that far. `layer`: the thinnest layer height set; `height`: the tallest model's.
 */
export function towerRoom(cfg: Record<string, unknown>, filaments: number, layer: number, height: number, bambu: boolean): TowerRoom {
  const most = (v: unknown, or: number) => { const n = (Array.isArray(v) ? v : [v]).map((x) => parseFloat(String(x))).filter(Number.isFinite); return n.length ? Math.max(...n) : or; };
  const width = most(cfg.prime_tower_width, 35), gap = most(cfg.prime_tower_infill_gap, 150) / 100;
  const prime = Math.max(most(cfg.prime_volume, 0), most(cfg.filament_prime_volume, 0)) || 45;
  const area = ((prime * Math.max(1, filaments - 1)) / (layer > 0 ? layer : 0.2)) * gap, low = depthForHeight(height);
  // Each family by its own names for it: Bambu Studio doesn't know OrcaSlicer's, which a file from there still carries.
  const ribbed = bambu ? !["0", "false"].includes(String(cfg.prime_tower_rib_wall ?? "1")) : String(cfg.wipe_tower_wall_type) === "rib";
  // Below zero: Bambu Studio goes by the height, 8 mm at most; every other make's file gets 3 mm (retargetThreeMF).
  const wide = most(cfg.prime_tower_brim_width, 3), brim = wide < 0 ? (bambu ? 8 : 3) : wide;
  let w = width, d = Math.max(low, area / Math.max(width, 1)) + (bambu ? 0 : 5);
  if (ribbed) {
    const side = Math.sqrt(area), extra = Math.max(0, bambu ? most(cfg.prime_tower_extra_rib_length, 0) : most(cfg.wipe_tower_extra_rib_length, 8));
    const square = Math.max(side, low), rib = Math.min(most(bambu ? cfg.prime_tower_rib_width : cfg.wipe_tower_rib_width, 8), square / 2);
    w = d = Math.max(width, rib / Math.SQRT2 + square + extra);
  }
  const turn = most(cfg.wipe_tower_rotation_angle, 0);
  if (turn % 360) w = d = Math.hypot(w, d);
  return { w, d, margin: Math.max(8, brim + 5), least: brim + 3 };
}

/**
 * Whether a tower standing at `at` is whole on the bed and off every place that can't be printed on, and, where `models` are given,
 * clear of them. By what was measured in slices, not by `least`: a place the maker chose stays as long as it does.
 */
export function towerFits([x, y]: [number, number], area: unknown, excluded: Excluded[], { w, d, least }: TowerRoom, models: Box[] = []): boolean {
  const size = bedSize(area), [ox, oy] = bedOrigin(area), brim = least - 3, tower: Box = [x - brim - 2, y - brim - 2, x + w + brim + 0.5, y + d + brim + 0.5];
  return !size || (tower[0] >= ox && tower[1] >= oy && tower[2] <= ox + size[0] && tower[3] <= oy + size[1]
    && !excluded.some((e) => reachesInto(e, tower)) && !models.some((b) => tower[0] < b[2] && tower[2] > b[0] && tower[1] < b[3] && tower[3] > b[1]));
}

/**
 * The tower's front left corner on a plate with these models (plate-local boxes), its whole room on the bed, off every place
 * that can't be printed on and clear of the models. A corner of the bed when one is free, the back left first, as the
 * slicers' own default; else the free place nearest to it. Null when there is none.
 */
export function freeTowerPlace(models: Box[], area: unknown, excluded: Excluded[], room: TowerRoom): [number, number] | null {
  return placeWith(room.margin, models, area, excluded, room) ?? placeWith(room.least, models, area, excluded, room);
}
function placeWith(margin: number, models: Box[], area: unknown, excluded: Excluded[], { w, d }: TowerRoom): [number, number] | null {
  const size = bedSize(area);
  if (!size) return null;
  const [ox, oy] = bedOrigin(area), left = ox + margin, front = oy + margin, right = ox + size[0] - margin - w, back = oy + size[1] - margin - d;
  if (right < left || back < front) return null;
  const free = ([x, y]: [number, number]) => {
    const room: Box = [x - margin, y - margin, x + w + margin, y + d + margin];
    return !models.some((b) => room[0] < b[2] && room[2] > b[0] && room[1] < b[3] && room[3] > b[1]) && !excluded.some((e) => reachesInto(e, room));
  };
  const corners: [number, number][] = [[left, back], [right, back], [left, front], [right, front]];
  let best = corners.find(free) ?? null;
  if (!best) {
    // Beside a model or beside a place that can't be printed on; on a plate full of small ones, every 5 mm.
    const edges = (i: 0 | 1): number[] => [
      ...(models.length > 60 ? [] : models.flatMap((b) => [b[i], b[i + 2]])),
      ...excluded.flatMap((e) => (typeof e[0] === "number" ? [e[i] as number, e[i + 2] as number] : (e as [number, number][]).map((p) => p[i]))),
    ];
    const places = (i: 0 | 1, from: number, to: number, side: number) => [...new Set([
      from, to, ...edges(i).flatMap((v) => [v + margin, v - margin - side]), ...(models.length > 60 ? Array.from({ length: Math.floor((to - from) / 5) }, (_, n) => from + 5 * n) : []),
    ])].filter((v) => v >= from && v <= to);
    const all = places(0, left, right, w).flatMap((x) => places(1, front, back, d).map((y): [number, number] => [x, y]));
    const far = ([x, y]: [number, number]) => Math.hypot(x - left, back - y);
    best = all.sort((a, b) => far(a) - far(b)).find(free) ?? null;
  }
  // Rounded away from the back and right edges, by less than the margin has to spare.
  return best && [Math.floor(best[0] * 1000) / 1000, Math.floor(best[1] * 1000) / 1000];
}
