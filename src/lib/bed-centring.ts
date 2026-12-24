/**
 * Where a project stands on another printer's bed.
 *
 * Each plate's objects and its prime tower move TOGETHER by the difference between the two beds' centres: the author's
 * layout stays, in the middle of the new bed. Only when all of it fits there; a plate that doesn't stays where it was on
 * its plate, or is laid out beside all plates when it would lie across the next one.
 */
import { plateColumns } from "./plate-grid";

type XY = [number, number];
/** [x0, y0, x1, y1] in mm. */
export type Box4 = [number, number, number, number];
type Bed = { x0: number; y0: number; x1: number; y1: number; pts: number[][] };
/** Where a bed can't be printed on: a box, or an outline's points. */
export type Excluded = Box4 | XY[];
type Cfg = Record<string, unknown>;
export type TowerSize = { width: number; depth: number; edge: number };
export type CentringInput = {
  /** The project's settings; printable_area is already the NEW bed. */
  cfg: Cfg;
  /** The old bed's printable_area. */
  from: unknown;
  /** On the new bed (excludedAreas). */
  excluded?: Excluded[];
  /** A Bambu target (towerSize). */
  bambu?: boolean;
  /** Per plate its objects' box on ITS OWN plate of the old bed; [] for an empty plate, null when it couldn't be measured. */
  boxes: (Box4 | [] | null)[];
  /** Parts on no plate and off every bed, where they lie in the file. */
  parked?: Box4[];
  /**
   * BedReady's own step: a plate that doesn't fit in the middle, and is off the new bed where it was, goes onto it as
   * one block, as near the middle as there is room. With its tower if the two fit, else alone.
   */
  block?: boolean;
  /** For `block`, per plate: each part's own box, or several that cover its shape, so a place the bed can't be printed on may lie between them. */
  pieces?: Box4[][];
};
export type CentringPlan = {
  /** The way to the middle. */
  shift: XY;
  /** What each plate moves by on its own plate: less than `shift` when its printed tower would leave the bed. */
  shifts: XY[];
  moved: boolean[];
  /** Why a plate stays; "beside": it doesn't fit, would lie in another plate's room, and is laid out beside all plates. */
  why: ("" | "object" | "tower" | "unread" | "beside")[];
  /** One place per plate, or null when no tower moves. */
  tower: { x: number[]; y: number[] } | null;
  /** What the parked parts move by, all alike. */
  parked: XY | null;
  /** Per plate, with `block`: it moved onto the bed as one block. */
  block?: boolean[];
  /** Per plate, with `block`: its tower moved with it by the same way. */
  carried?: boolean[];
};

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
const isOutline = (area: Excluded): area is XY[] => Array.isArray(area[0]);

/** A printable_area polygon's box and points, or null: a U1's bed runs from 0.5,1 to 270.5,271. */
function areaBox(area: unknown): Bed | null {
  const pts = (Array.isArray(area) ? area : []).map((s) => String(s).split('x').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
  if (pts.length < 3) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const b = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), pts };
  return b.x1 > b.x0 && b.y1 > b.y0 ? b : null;
}

/**
 * A preset's own bed_exclude_area for planCentring. Rectangles that don't meet are four points each, as
 * the slicers read them; anything else is one outline, whatever its number of points: a Kobra 3's is
 * the bed's edge and then a ring inside it, ten points, and read by fours it was the whole bed.
 */
export function excludedAreas(list: unknown): Excluded[] {
  const pts = listOf(list || []).map((v) => String(v).split('x').map(Number)).filter((q) => q.length === 2 && q.every(Number.isFinite));
  if (pts.length < 3) return [];
  const boxes: Box4[] = [];
  for (let i = 0; i < pts.length; i += 4) {
    const q = pts.slice(i, i + 4), xs = q.map((v) => v[0]), ys = q.map((v) => v[1]);
    const b: Box4 = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const square = q.length === 4 && b[2] > b[0] && b[3] > b[1] && q.every(([x, y], n) => (x === b[0] || x === b[2]) && (y === b[1] || y === b[3])
      && (x === q[(n + 1) % 4][0]) !== (y === q[(n + 1) % 4][1]));
    if (!square || boxes.some((o) => o[0] < b[2] && o[2] > b[0] && o[1] < b[3] && o[3] > b[1])) return [pts as XY[]];
    boxes.push(b);
  }
  return boxes;
}

/** Does the box reach into an excluded area: [x0, y0, x1, y1], or an outline's points (even-odd). */
export function reachesInto(area: Excluded, [x0, y0, x1, y1]: Box4): boolean {
  if (!isOutline(area)) return x0 < area[2] && x1 > area[0] && y0 < area[3] && y1 > area[1];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  let inside = false;
  for (let i = 0; i < area.length; i++) {
    const [ax, ay] = area[i], [bx, by] = area[(i + 1) % area.length];
    // The piece of this edge that is strictly inside the box (Liang-Barsky).
    let lo = 0, hi = 1, out = false;
    for (const [d, a, min, max] of [[bx - ax, ax, x0, x1], [by - ay, ay, y0, y1]]) {
      if (!d) { if (a <= min || a >= max) out = true; continue; }
      lo = Math.max(lo, Math.min((min - a) / d, (max - a) / d));
      hi = Math.min(hi, Math.max((min - a) / d, (max - a) / d));
    }
    if (!out && hi - lo > 1e-9) return true;
    if ((ay > cy) !== (by > cy) && cx < ax + ((cy - ay) * (bx - ax)) / (by - ay)) inside = !inside;
  }
  return inside;
}

/** A setting's number: some files hold one in a list, some as a string. */
function numberOf(v: unknown, d: number): number { const n = parseFloat(String(listOf(v)[0])); return isFinite(n) ? n : d; }

/**
 * How much room the prime tower takes: its width, its depth (estimated, the slicer works it out: as
 * deep as wide with ribs, from the purge volume without) and what stands out on every side.
 * `bambu`: a Bambu target, whose towers have ribs by the old key; the Orca family reads only
 * wipe_tower_wall_type, a rectangle when unset.
 */
export function towerSize(obj: Cfg, bambu?: boolean): TowerSize {
  const width = numberOf(obj.prime_tower_width, 35);
  const rib = obj.wipe_tower_wall_type != null ? String(obj.wipe_tower_wall_type) === 'rib' : !!bambu && String(obj.prime_tower_rib_wall) === '1';
  const edge = Math.max(0, numberOf(obj.prime_tower_brim_width, 3)) + (rib ? Math.max(0, numberOf(obj.wipe_tower_extra_rib_length, 8)) : 0) + 1;
  const colours = Array.isArray(obj.filament_colour) ? obj.filament_colour.length : 1;
  const layer = numberOf(obj.layer_height, 0.2) || 0.2;
  const purge = (1.5 * (colours - 1) * numberOf(obj.prime_volume, 45)) / (width * layer) + 5;
  return { width, depth: rib ? Math.max(width, purge) : purge, edge };
}

/** The bed a prime tower standing at x, y covers, turned as the file turns it. `t`: towerSize's. */
export function towerBoxAt(cfg: Cfg, t: TowerSize, x: number, y: number): Box4 {
  const turn = (numberOf(cfg.wipe_tower_rotation_angle, 0) * Math.PI) / 180;
  const c = [[-t.edge, -t.edge], [t.width + t.edge, -t.edge], [t.width + t.edge, t.depth + t.edge], [-t.edge, t.depth + t.edge]]
    .map(([a, b]) => [x + a * Math.cos(turn) - b * Math.sin(turn), y + a * Math.sin(turn) + b * Math.cos(turn)]);
  return [Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])), Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1]))];
}

/** Does the file print a prime tower: the switch on, and a second filament. */
export function printsTower(cfg: Cfg): boolean {
  return String(listOf(cfg.enable_prime_tower)[0]) === '1' && Array.isArray(cfg.filament_colour) && cfg.filament_colour.length > 1;
}

/**
 * Which plates move to the middle of the new bed, and where every tower goes. Null: the same bed, or one that can't be
 * read; nothing moves. The same function as Khayt's planCentring (lib/mf-convert.js); keep the two alike, the shared
 * vectors (bed-centring-vectors.json) hold them together. `block` is ours alone.
 */
export function planCentring(o: CentringInput): CentringPlan | null {
  const src = areaBox(o.from), dst = areaBox(o.cfg.printable_area);
  if (!src || !dst) return null;
  const size = (b: Bed) => [b.x1 - b.x0, b.y1 - b.y0];
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const dx = r3((dst.x0 + dst.x1 - src.x0 - src.x1) / 2), dy = r3((dst.y0 + dst.y1 - src.y0 - src.y1) / 2);
  // The same bed: its size, and its place within a few mm (a U1's starts at 0.5, 1). One of the same size
  // that counts from its middle is another bed: 0, 0 is an X1 Carbon's front left corner.
  if (size(src).every((v, i) => Math.abs(v - size(dst)[i]) <= 0.5) && Math.hypot(dx, dy) <= 3) return null;
  // Inside a bed that isn't a rectangle (a delta's), every corner is asked: they are all convex.
  const inBed = (x: number, y: number) => {
    if (dst.pts.length <= 4) return true;
    let sign = 0;
    return dst.pts.every((p, i) => {
      const q = dst.pts[(i + 1) % dst.pts.length], c = (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
      if (Math.abs(c) < 1e-3) return true;
      if (!sign) sign = Math.sign(c);
      return Math.sign(c) === sign;
    });
  };
  const E = 0.01;
  const fitsAt = ([x0, y0, x1, y1]: Box4, [dx, dy]: XY) => x0 + dx >= dst.x0 - E && y0 + dy >= dst.y0 - E && x1 + dx <= dst.x1 + E && y1 + dy <= dst.y1 + E
    && !(o.excluded || []).some((e) => reachesInto(e, [x0 + dx + E, y0 + dy + E, x1 + dx - E, y1 + dy - E]))
    && [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].every(([x, y]) => inBed(x + dx, y + dy));
  // The whole old bed lies in the new one: whatever stood on it does too, so nothing needs measuring.
  // So does a shorter shift the same way, down to none, when it fits there without any.
  const bedBox: Box4 = [src.x0, src.y0, src.x1, src.y1];
  const all = fitsAt(bedBox, [dx, dy]);

  // A place per plate, the first for a plate that has none, as the slicers read them; 15,220 when the
  // file names no place at all (their default). One that wasn't on the old bed is no place to keep.
  const cfg = o.cfg, n = o.boxes.length;
  const list = (v: unknown, d: number) => { const a = listOf(v == null || v === "" ? d : v).map(Number); return Array.from({ length: n }, (_, i) => (isFinite(a[i]) ? a[i] : a[0])); };
  const tx = list(cfg.wipe_tower_x, 15), ty = list(cfg.wipe_tower_y, 220);
  const named = cfg.wipe_tower_x != null && cfg.wipe_tower_y != null;
  const t = towerSize(cfg, o.bambu);
  const prints = printsTower(cfg);
  const towerBox = (x: number, y: number) => towerBoxAt(cfg, t, x, y);
  const wasOn = (x: number, y: number) => x >= src.x0 && y >= src.y0 && x <= src.x1 && y <= src.y1;
  // A brim the maker asked for stands out all round; the slicer's own choice ("auto") can't be known here.
  const brim = /^outer/.test(String(cfg.brim_type || '')) ? Math.max(0, numberOf(cfg.brim_width, 0)) : 0;

  // How far a plate goes: to the middle, or as far that way as its printed tower stays on the bed. A
  // P1S tower at y 221 just fits a U1 and at 229 prints past its edge; the plate stops with it, so
  // the layout stays whole. A tower that hangs over anyway is not helped by moving: that way none.
  const short = (k: number): XY => {
    if (!prints || !wasOn(tx[k], ty[k])) return [dx, dy];
    const b = towerBox(tx[k], ty[k]);
    return [[dx, dst.x0 - b[0], dst.x1 - b[2]], [dy, dst.y0 - b[1], dst.y1 - b[3]]].map(([d, lo, hi]) => {
      const to = Math.min(Math.max(d, lo), hi); // back from the middle, just enough
      return lo > hi || to * d < 0 ? 0 : r3(Math.abs(to) > Math.abs(d) ? d : to);
    }) as XY;
  };
  const shifts = o.boxes.map((b, k) => short(k));
  const why = o.boxes.map((b, k): CentringPlan["why"][number] => {
    if (all && fitsAt(bedBox, shifts[k])) return '';
    if (!b) return 'unread';
    if (b.length && !fitsAt([b[0] - brim, b[1] - brim, b[2] + brim, b[3] + brim], shifts[k])) return 'object';
    // On a bigger bed a tower that hangs over did so where it stood: no reason to leave the plate there.
    return b.length && !all && prints && wasOn(tx[k], ty[k]) && !fitsAt(towerBox(tx[k], ty[k]), shifts[k]) ? 'tower' : '';
  });
  // BedReady's step. `alone`: the parts moved, or stay, without their tower, which needs a place of its own.
  const block = o.boxes.map(() => false), alone = o.boxes.map(() => false);
  const edges = (o.excluded || []).flatMap((e): XY[] => (isOutline(e) ? e : [[e[0], e[1]], [e[2], e[3]]]));
  /** The shift nearest the middle that puts all of `group` on the bed, or null. */
  const onto = (group: Box4[]): XY | null => {
    const axis = (i: 0 | 1, d0: number, d1: number) => {
      const lo = Math.max(...group.map((b) => d0 - b[i])), hi = Math.min(...group.map((b) => d1 - b[i + 2]));
      if (lo > hi + E) return null;
      const mid = r3((d0 + d1 - Math.min(...group.map((b) => b[i])) - Math.max(...group.map((b) => b[i + 2]))) / 2);
      // Beside an excluded place: with each part, or with all of them when they are many.
      const u: Box4 = [Math.min(...group.map((b) => b[0])), Math.min(...group.map((b) => b[1])), Math.max(...group.map((b) => b[2])), Math.max(...group.map((b) => b[3]))];
      const all = [mid, lo, hi, ...edges.flatMap((e) => (group.length <= 12 ? group : [u]).flatMap((b) => [e[i] - b[i], e[i] - b[i + 2]]))];
      return { mid, all: [...new Set(all.map(r3))].filter((v) => v >= lo - E && v <= hi + E) };
    };
    const x = axis(0, dst.x0, dst.x1), y = axis(1, dst.y0, dst.y1);
    if (!x || !y) return null;
    let best: XY | null = null, far = Infinity;
    for (const a of x.all) for (const b of y.all) {
      const d = Math.hypot(a - x.mid, b - y.mid);
      if (d < far - 1e-6 && group.every((g) => fitsAt(g, [a, b]))) { best = [a, b]; far = d; }
    }
    return best;
  };
  if (o.block) why.forEach((w, k) => {
    const b = o.boxes[k];
    if ((w !== 'object' && w !== 'tower') || !b || !b.length) return;
    const own = o.pieces?.[k]?.length ? o.pieces[k] : [b as Box4], parts = own.map((p): Box4 => [p[0] - brim, p[1] - brim, p[2] + brim, p[3] + brim]);
    const tower = prints && wasOn(tx[k], ty[k]) ? [towerBox(tx[k], ty[k])] : [];
    const mid = shifts[k], settle = (to: XY, without: boolean) => { why[k] = ''; shifts[k] = to; block[k] = to !== mid && !!(to[0] || to[1]); alone[k] = without; };
    // The middle after all, measured part by part; where it was, with its tower; as one block with it; without it; and at the last without room for the brim.
    for (const [group, without] of [[[...parts, ...tower], false], [parts, true], [own, true]] as [Box4[], boolean][]) {
      const to = [mid, [0, 0] as XY].find((at) => group.every((g) => fitsAt(g, at))) ?? onto(group);
      if (to) return settle(to, without && tower.length > 0);
    }
  });
  // THE PLATES' ROOMS. On a smaller bed the plates stand closer together, so a plate that keeps its place
  // can reach into the next one's: 270 to 180, a part at 205..265 lay across a plate that begins at 216.
  // A plate's room is its bed and half the gap round it, and at the edge of the grid all there is
  // outside. Rooms never meet, so parts that keep to theirs don't either. One that doesn't is laid out
  // to the right of everything.
  const cols = plateColumns(Math.max(n, 1)), rows = Math.ceil(n / cols), [W, D] = size(dst).map((v) => Math.trunc(v));
  const origin = (k: number) => [(k % cols) * 1.2 * W, -Math.floor(k / cols) * 1.2 * D];
  const wide = o.boxes.map((b): Box4 | null => (b && b.length ? [b[0] - brim, b[1] - brim, b[2] + brim, b[3] + brim] : null));
  const keepsRoom = (b: Box4, k: number) => {
    const c = k % cols, r = Math.floor(k / cols);
    return (c === 0 || b[0] >= dst.x0 - 0.1 * W) && (c === cols - 1 || b[2] <= dst.x1 + 0.1 * W)
      && (r === rows - 1 || b[1] >= dst.y0 - 0.1 * D) && (r === 0 || b[3] <= dst.y1 + 0.1 * D);
  };
  // One that couldn't be measured may reach over too, and nobody can say: then no plate moves at all.
  if (n > 1 && why.some((w, k) => w === 'unread' && !keepsRoom(bedBox, k))) why.forEach((w, k) => { if (o.boxes[k] == null || o.boxes[k].length) why[k] = w || 'unread'; });
  else if (n > 1) why.forEach((w, k) => { if (w && wide[k] && !keepsRoom(wide[k], k)) why[k] = 'beside'; });
  const moved = why.map((w, k) => !w && !!(shifts[k][0] || shifts[k][1]));
  shifts.forEach((v, k) => { if (!moved[k]) shifts[k] = [0, 0]; });
  let right = dst.x1 + (cols - 1) * 1.2 * W;
  wide.forEach((b, k) => { if (b && why[k] !== 'beside') right = Math.max(right, origin(k)[0] + shifts[k][0] + b[2]); });
  wide.forEach((b, k) => {
    if (!b || why[k] !== 'beside') return;
    const [ox, oy] = origin(k);
    shifts[k] = [r3(right + 0.2 * W - ox - b[0]), r3(dst.y0 - oy - b[1])];
    right += 0.2 * W + b[2] - b[0];
  });
  const lying = o.parked || [];
  const parked: XY | null = lying.length ? [r3(right + 0.2 * W - Math.min(...lying.map((b) => b[0]))), r3(dst.y0 - Math.min(...lying.map((b) => b[1])))] : null;
  // A tower that isn't printed never holds a plate back, and isn't carried off the bed with it either.
  const goes = (k: number) => moved[k] && !alone[k] && wasOn(tx[k], ty[k]) && (named || prints) && (prints || fitsAt(towerBox(tx[k], ty[k]), shifts[k]));
  const tower = moved.some((_, k) => goes(k))
    ? { x: tx.map((v, k) => (goes(k) ? r3(v + shifts[k][0]) : v)), y: ty.map((v, k) => (goes(k) ? r3(v + shifts[k][1]) : v)) } : null;
  return { shift: [dx, dy], shifts, moved, why, tower, parked, ...(o.block ? { block, carried: moved.map((_, k) => goes(k)) } : {}) };
}
