import { parseSnapshot, type Snapshot, type SnapshotRow } from "./snapshot.ts";
import type { KnownRow } from "./types.ts";

/** A refresh that keeps less than this share of a brand's rows is a broken page or parser, not a menu change. */
const MIN_KEPT_SHARE = 0.5;

function keyOf(row: KnownRow): string {
  return JSON.stringify([row.foodName, row.url, row.serving, row.basis, row.servingSize?.amount ?? null, row.servingSize?.unit ?? null, row.calories, row.protein, row.carbohydrate, row.fat]);
}

/**
 * The next snapshot: the freshly parsed rows, each keeping the date it was first read when its facts are
 * unchanged (so seeding adds nothing for it) and dated `now` when it is new or its facts changed (so seeding
 * adds a newer row). `brands` are the registry's. Items a page no longer lists leave the snapshot; stored rows are never deleted.
 */
export function mergeSnapshot(previous: Snapshot, fresh: KnownRow[], now: Date, brands: readonly string[] = [...new Set(fresh.map((row) => row.brand))]): Snapshot {
  const dates = new Map(previous.rows.map((row) => [keyOf(row), row.retrievedAt]));
  // Only brands still in the registry are checked (so the owner can retire one), even if every one of their rows was dropped.
  for (const brand of brands) {
    const before = previous.rows.filter((row) => row.brand === brand).length;
    const after = fresh.filter((row) => row.brand === brand).length;
    if (after < before * MIN_KEPT_SHARE) throw new Error(`${brand}: the page now has ${after} rows, down from ${before}; not writing the snapshot`);
  }
  const rows: SnapshotRow[] = fresh.map((row) => ({ ...row, retrievedAt: dates.get(keyOf(row)) ?? now.toISOString() }));
  // The same checks as when the bot loads it, so a bad snapshot is never written.
  return parseSnapshot({ version: 1, rows });
}

/** The same tolerance as a label photo's Calories check (label-photo.ts): within 20% of 4/4/9, plus 10 kcal. */
const ATWATER_TOLERANCE = 0.2;
const ATWATER_SLACK_KCAL = 10;

/**
 * A page's own typos (a Calories figure copied from another row) would otherwise be stored as fact, so rows whose
 * Calories are far from 4·protein + 4·carbohydrate + 9·fat are left out, and reported by the refresh script.
 */
export function withPlausibleCalories(rows: KnownRow[]): { kept: KnownRow[]; rejected: KnownRow[] } {
  const kept: KnownRow[] = [];
  const rejected: KnownRow[] = [];
  for (const row of rows) {
    const atwater = 4 * row.protein + 4 * row.carbohydrate + 9 * row.fat;
    const slack = ATWATER_TOLERANCE * Math.max(row.calories, atwater) + ATWATER_SLACK_KCAL;
    (Math.abs(row.calories - atwater) <= slack ? kept : rejected).push(row);
  }
  return { kept, rejected };
}
