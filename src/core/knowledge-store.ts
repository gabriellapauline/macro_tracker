import type { Queryable } from "../db/db.ts";
import type { Macros } from "./nutrition.ts";

/**
 * The nutrition knowledge store (ADR-0001). It holds only Official Sources,
 * shared by every User; Estimates never come here. Lookups are by name
 * matching in Postgres, behind this module, so a different matcher (e.g.
 * pgvector) can replace it later without touching the flows.
 */

/** Nutrition Facts for one stated serving of a Food, from an Official Source. */
export type OfficialSource = Macros & {
  id: string;
  foodName: string;
  serving: string;
  /** Null when the source gives no Calories. */
  calories: number | null;
  url: string;
  retrievedAt: Date;
};

/**
 * Below this trigram similarity, a stored name only matches when it contains
 * every word of the name looked up. 0.6 lets typos through ("Mcdonald's Big
 * Mak" is 0.8) but keeps siblings apart ("McDonald's Big Breakfast" vs "Big
 * Mac" is 0.56, a footlong vs a 6-inch sub is 0.56).
 */
const TYPO_SIMILARITY = 0.6;

type Row = {
  id: string;
  food_name: string;
  serving: string;
  protein: string;
  carbohydrate: string;
  fat: string;
  calories: string | null;
  url: string;
  retrieved_at: Date | string;
};

const COLUMNS = `id, food_name, serving, protein, carbohydrate, fat, calories, url, retrieved_at`;

/**
 * The stored brand or restaurant Official Source whose Food name best matches
 * `name`: a close spelling (tolerating typos), or a name containing every word
 * of `name` (a partial name such as "Big Mac" for "McDonald's Big Mac"). The
 * closest match wins, then the newest.
 */
export async function findOfficialSource(db: Queryable, name: string): Promise<OfficialSource | null> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLUMNS}
       FROM official_sources
      WHERE kind = 'brand'
        AND ((food_name % $1 AND similarity(food_name, $1) >= $2)
             OR to_tsvector('simple', food_name) @@ plainto_tsquery('simple', $1))
      ORDER BY similarity(food_name, $1) DESC, retrieved_at DESC, id DESC
      LIMIT 1`,
    [name, TYPO_SIMILARITY],
  );
  return rows[0] ? fromRow(rows[0]) : null;
}

/** Stores a brand's or restaurant's published Nutrition Facts as a shared Official Source. */
export async function saveOfficialSource(
  db: Queryable,
  source: Omit<OfficialSource, "id">,
): Promise<OfficialSource> {
  const { rows } = await db.query<Row>(
    `INSERT INTO official_sources
       (food_name, kind, serving, protein, carbohydrate, fat, calories, url, retrieved_at)
     VALUES ($1, 'brand', $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${COLUMNS}`,
    [
      source.foodName,
      source.serving,
      source.protein,
      source.carbohydrate,
      source.fat,
      source.calories,
      source.url,
      source.retrievedAt.toISOString(),
    ],
  );
  return fromRow(rows[0]!);
}

function fromRow(row: Row): OfficialSource {
  return {
    id: String(row.id),
    foodName: row.food_name,
    serving: row.serving,
    protein: Number(row.protein),
    carbohydrate: Number(row.carbohydrate),
    fat: Number(row.fat),
    calories: row.calories === null ? null : Number(row.calories),
    url: row.url,
    retrievedAt: new Date(row.retrieved_at),
  };
}
