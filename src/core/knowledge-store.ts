import type { Queryable } from "../db/db.ts";
import { isSameFood, nameWords } from "./food-names.ts";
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
  /** The full name, brand first, e.g. "McDonald's Big Mac". */
  foodName: string;
  /** The name without the brand, e.g. "Big Mac". */
  product: string;
  serving: string;
  /** Null when the source gives no Calories. */
  calories: number | null;
  url: string;
  retrievedAt: Date;
};

/** How many of the most similar stored names are checked word by word. */
const CANDIDATES = 20;

type Row = {
  id: string;
  food_name: string;
  product: string;
  serving: string;
  protein: string;
  carbohydrate: string;
  fat: string;
  calories: string | null;
  url: string;
  retrieved_at: Date | string;
};

const COLUMNS = `id, food_name, product, serving, protein, carbohydrate, fat, calories, url, retrieved_at`;

/**
 * The stored brand or restaurant Official Source for the Food called `name`,
 * matched against its full name or its name without the brand ("Big Mac" for
 * "McDonald's Big Mac"), tolerating typos but not a different word (see
 * food-names.ts). Postgres finds the most similar names with as many words by
 * trigram similarity; each is then checked word by word, most similar first.
 */
export async function findOfficialSource(db: Queryable, name: string): Promise<OfficialSource | null> {
  const words = nameWords(name);
  if (words.length === 0) return null;
  const { rows } = await db.query<Row>(
    `WITH scored AS (
       SELECT s.*,
              greatest(
                CASE WHEN cardinality(string_to_array(s.name_key, ' ')) = $2 THEN similarity(s.name_key, $1) ELSE 0 END,
                CASE WHEN cardinality(string_to_array(s.product_key, ' ')) = $2 THEN similarity(s.product_key, $1) ELSE 0 END
              ) AS score
         FROM official_sources s
        WHERE s.kind = 'brand' AND (s.name_key % $1 OR s.product_key % $1)
     )
     SELECT ${COLUMNS} FROM scored
      WHERE score > 0
      ORDER BY score DESC, retrieved_at DESC, id DESC
      LIMIT $3`,
    [words.join(" "), words.length, CANDIDATES],
  );
  const match = rows.find((row) => isSameFood(name, { fullName: row.food_name, product: row.product }));
  return match ? fromRow(match) : null;
}

/**
 * Stores a brand's or restaurant's published Nutrition Facts as a shared
 * Official Source. A newer source for the same Food replaces the older one;
 * an older one is ignored, and the stored source is returned. Null when the
 * name has no words to match on.
 */
export async function saveOfficialSource(
  db: Queryable,
  source: Omit<OfficialSource, "id">,
): Promise<OfficialSource | null> {
  const nameKey = nameWords(source.foodName).join(" ");
  if (nameKey === "") return null;
  const { rows } = await db.query<Row>(
    `WITH saved AS (
       INSERT INTO official_sources
         (kind, food_name, product, name_key, product_key, serving, protein, carbohydrate, fat, calories, url, retrieved_at)
       VALUES ('brand', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (kind, name_key) DO UPDATE
         SET food_name = EXCLUDED.food_name, product = EXCLUDED.product, product_key = EXCLUDED.product_key,
             serving = EXCLUDED.serving, protein = EXCLUDED.protein, carbohydrate = EXCLUDED.carbohydrate,
             fat = EXCLUDED.fat, calories = EXCLUDED.calories, url = EXCLUDED.url, retrieved_at = EXCLUDED.retrieved_at
         WHERE official_sources.retrieved_at <= EXCLUDED.retrieved_at
       RETURNING ${COLUMNS}
     )
     SELECT ${COLUMNS} FROM saved
     UNION ALL
     SELECT ${COLUMNS} FROM official_sources WHERE kind = 'brand' AND name_key = $3 AND NOT EXISTS (SELECT 1 FROM saved)`,
    [
      source.foodName,
      source.product,
      nameKey,
      nameWords(source.product).join(" "),
      source.serving,
      source.protein,
      source.carbohydrate,
      source.fat,
      source.calories,
      source.url,
      source.retrievedAt.toISOString(),
    ],
  );
  return rows[0] ? fromRow(rows[0]) : null;
}

function fromRow(row: Row): OfficialSource {
  return {
    id: String(row.id),
    foodName: row.food_name,
    product: row.product,
    serving: row.serving,
    protein: Number(row.protein),
    carbohydrate: Number(row.carbohydrate),
    fat: Number(row.fat),
    calories: row.calories === null ? null : Number(row.calories),
    url: row.url,
    retrievedAt: new Date(row.retrieved_at),
  };
}
