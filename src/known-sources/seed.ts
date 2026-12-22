import type { Db, Queryable } from "../db/db.ts";
import { saveOfficialSource } from "../core/knowledge-store.ts";
import { loadSnapshot, type Snapshot, type SnapshotRow } from "./snapshot.ts";

/** Serialises seeding across processes, e.g. two instances starting during a deploy. */
const SEED_LOCK_KEY = 4_620_410_002;

/**
 * Puts the Known Sources snapshot into the knowledge store as brand Official Sources: shared at once, no
 * contributor (the owner curates them, ADR-0001, docs/security.md), linked to the brand's page. It runs at
 * startup and needs no network. Rows are never updated: a row is added only when it differs from the newest
 * row the store has for that name (so running it again changes nothing, a changed fact adds a newer row, and
 * a page that changes and changes back adds the original facts as the newest again), and a row the owner
 * removed does not come back. Returns how many rows it added.
 */
export async function seedKnownSources(db: Db, snapshot: Snapshot = loadSnapshot(), warn: (message: string) => void = console.warn): Promise<number> {
  if (snapshot.rows.length === 0) return 0;
  return db.transaction(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock($1)`, [SEED_LOCK_KEY]);
    const { newest, removed } = await storedKeys(tx, [...new Set(snapshot.rows.map((row) => row.url))]);
    let added = 0;
    for (const row of snapshot.rows) {
      if (removed.has(keyOf(row)) || newest.get(nameOf(row)) === keyOf(row)) continue;
      const saved = await saveOfficialSource(tx, {
        kind: "brand",
        foodName: row.foodName,
        // The full name, so a bare "Milo" or "Pesto" never matches a brand's row without the brand being named.
        product: row.foodName,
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
        newest.set(nameOf(row), keyOf(row));
        added++;
      } else {
        warn(`Known Sources: could not save "${row.foodName}"`);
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

function nameOf(row: Pick<Facts, "foodName" | "url">): string {
  return `${row.url} ${row.foodName}`;
}

/** The newest row the store has for each name from these pages, and the rows the owner removed (which stay removed, even if the page later returns to those facts: that is the owner's decision). */
async function storedKeys(db: Queryable, urls: string[]): Promise<{ newest: Map<string, string>; removed: Set<string> }> {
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
    review: string;
  }>(
    `SELECT food_name, url, serving, basis, serving_size, serving_unit, calories, protein, carbohydrate, fat, review
       FROM official_sources
      WHERE kind = 'brand' AND contributed_by IS NULL AND url = ANY($1::text[])
      ORDER BY id`,
    [urls],
  );
  const newest = new Map<string, string>();
  const removed = new Set<string>();
  for (const row of rows) {
    const facts: Facts = {
      foodName: row.food_name,
      url: row.url,
      serving: row.serving,
      basis: row.basis,
      servingSize: row.serving_size === null ? null : { amount: Number(row.serving_size), unit: row.serving_unit },
      calories: row.calories === null ? NaN : Number(row.calories),
      protein: Number(row.protein),
      carbohydrate: Number(row.carbohydrate),
      fat: Number(row.fat),
    };
    if (row.review === "removed") removed.add(keyOf(facts));
    newest.set(nameOf(facts), keyOf(facts));
  }
  return { newest, removed };
}
