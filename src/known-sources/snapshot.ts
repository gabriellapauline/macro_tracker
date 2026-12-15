import { readFileSync } from "node:fs";
import { z } from "zod";

const number = z.number().finite().nonnegative();

const row = z.object({
  brand: z.string().min(1),
  foodName: z.string().min(1),
  product: z.string().min(1),
  serving: z.string().min(1),
  basis: z.enum(["serving", "per_100"]),
  servingSize: z.object({ amount: number.positive(), unit: z.enum(["g", "ml"]) }).nullable(),
  calories: number,
  protein: number,
  carbohydrate: number,
  fat: number,
  url: z.string().url(),
  /** When these facts were first read from the page: unchanged facts keep their date across refreshes. */
  retrievedAt: z.iso.datetime(),
});

const snapshot = z.object({
  version: z.literal(1),
  // One row per name and set of facts: a repeated one would make seeding add rows on every start.
  rows: z.array(row).refine((rows) => new Set(rows.map((r) => r.foodName)).size === rows.length, "a name is listed twice"),
});

export type SnapshotRow = z.infer<typeof row>;
export type Snapshot = z.infer<typeof snapshot>;

export const SNAPSHOT_URL = new URL("./snapshot.json", import.meta.url);

/** The checked-in snapshot of what the refresh script read from the brands' pages. */
export function loadSnapshot(url: URL = SNAPSHOT_URL): Snapshot {
  return snapshot.parse(JSON.parse(readFileSync(url, "utf8")));
}
