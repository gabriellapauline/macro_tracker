import type { KnownRow } from "./types.ts";

/** An item listed twice with the same facts is kept once; two different sets of facts under one name are an error, as no one can tell which is right. */
export function withoutRepeats(brand: string, rows: KnownRow[]): KnownRow[] {
  const byName = new Map<string, KnownRow>();
  for (const row of rows) {
    const earlier = byName.get(row.foodName);
    if (!earlier) byName.set(row.foodName, row);
    else if (JSON.stringify(earlier) !== JSON.stringify(row)) throw new Error(`${brand}: "${row.foodName}" is listed twice with different facts`);
  }
  return [...byName.values()];
}
