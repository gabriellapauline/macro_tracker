import type { Db, Queryable } from "../db/db.ts";
import { saveOfficialSource } from "../core/knowledge-store.ts";
import { loadSnapshot, type Snapshot, type SnapshotRow } from "./snapshot.ts";

/** Serialises seeding across processes, e.g. two instances starting during a deploy. */
const SEED_LOCK_KEY = 4_620_410_002;

/**
 * Puts the Known Sources snapshot into the knowledge store as brand Official Sources: shared at once, no
 * contributor (the owner curates them, ADR-0001, docs/security.md), linked to the brand's page. It runs at
 * startup and needs no network. Rows are never updated: a row is added only when the store has no row
 * with the same name and facts, so running it again changes nothing, a changed fact adds a newer row (the
 * newest wins), and a row the owner removed does not come back. Returns how many rows it added.
 */
export async function seedKnownSources(db: Db, snapshot: Snapshot = loadSnapshot()): Promise<number> {
  if (snapshot.rows.length === 0) return 0;
  return db.transaction(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock($1)`, [SEED_LOCK_KEY]);
    const stored = await storedKeys(tx, [...new Set(snapshot.rows.map((row) => row.url))]);
    let added = 0;
    for (const row of snapshot.rows) {
      if (stored.has(keyOf(row))) continue;
      const saved = await saveOfficialSource(tx, {
        kind: "brand",
        foodName: row.foodName,
        product: row.product,
        serving: row.serving,
        basis: row.basis,
        servingSize: row.servingSize,
        protein: row.protein,
        carbohydrate: row.carbohydrate,
        fat: row.fat,
        calories: row.calories,
        url: row.url,
        retrievedAt: new Date(row.retrievedAt),
        contributedBy: null,
        shared: true,
      });
      if (saved) {
        stored.add(keyOf(row));
        added++;
      }
    }
    return added;
  });
}

type Facts = Pick<SnapshotRow, "foodName" | "serving" | "basis" | "servingSize" | "calories" | "protein" | "carbohydrate" | "fat" | "url">;

/** A name and its facts, so a row is recognised whatever its date or id. */
function keyOf(row: Facts): string {
  return JSON.stringify([row.foodName, row.url, row.serving, row.basis, row.servingSize?.amount ?? null, row.servingSize?.unit ?? null, row.calories, row.protein, row.carbohydrate, row.fat]);
}

/** Every row the store already has from these pages, whatever its review: a removed row stays removed. */
async function storedKeys(db: Queryable, urls: string[]): Promise<Set<string>> {
  const { rows } = await db.query<{
    food_name: string;
    url: string;
    serving: string;
    basis: SnapshotRow["basis"];
    serving_size: string | null;
    serving_unit: "g" | "ml";
    calories: string | null;
    protein: string;
    carbohydrate: string;
    fat: string;
  }>(
    `SELECT food_name, url, serving, basis, serving_size, serving_unit, calories, protein, carbohydrate, fat
       FROM official_sources
      WHERE kind = 'brand' AND contributed_by IS NULL AND url = ANY($1::text[])`,
    [urls],
  );
  return new Set(
    rows.map((row) =>
      keyOf({
        foodName: row.food_name,
        url: row.url,
        serving: row.serving,
        basis: row.basis,
        servingSize: row.serving_size === null ? null : { amount: Number(row.serving_size), unit: row.serving_unit },
        calories: row.calories === null ? NaN : Number(row.calories),
        protein: Number(row.protein),
        carbohydrate: Number(row.carbohydrate),
        fat: Number(row.fat),
      }),
    ),
  );
}
