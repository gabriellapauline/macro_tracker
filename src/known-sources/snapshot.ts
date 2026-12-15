import { readFileSync } from "node:fs";
import { z } from "zod";
import { sanitizeName } from "../core/sanitize.ts";

const number = z.number().finite().nonnegative();

/** Names go through the project's one sanitizer (docs/security.md); text it would change (control or bidi characters, too long) is refused, not stored. */
const name = z.string().min(1).refine((text) => sanitizeName(text) === text, "not a clean name");

const row = z.object({
  brand: name,
  foodName: name,
  product: name,
  serving: name,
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

/** Throws unless `value` is a well-formed snapshot: names clean and unique, numbers sane. */
export function parseSnapshot(value: unknown): Snapshot {
  return snapshot.parse(value);
}

export type SnapshotRow = z.infer<typeof row>;
export type Snapshot = z.infer<typeof snapshot>;

export const SNAPSHOT_URL = new URL("./snapshot.json", import.meta.url);

/** The checked-in snapshot of what the refresh script read from the brands' pages. */
export function loadSnapshot(url: URL = SNAPSHOT_URL): Snapshot {
  return parseSnapshot(JSON.parse(readFileSync(url, "utf8")));
}
