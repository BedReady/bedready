/** Orca's column count for n plates (PartPlate.hpp compute_colum_count). */
export function plateColumns(n: number): number {
  const v = Math.sqrt(n), r = Math.round(v);
  return v > r ? r + 1 : r;
}
