import type { Queryable } from "../db/db.ts";
import { isSameFood, nameWords, singular } from "./food-names.ts";
import type { Macros } from "./nutrition.ts";
import { preferredSource, type SourceKind } from "./source-preference.ts";

/**
 * The nutrition knowledge store (ADR-0001). It holds only Official Sources,
 * shared by every User; Estimates never come here. Lookups are by name
 * matching in Postgres, behind this module, so a different matcher (e.g.
 * pgvector) can replace it later without touching the flows.
 */

/** Nutrition Facts for one stated serving of a Food, from an Official Source. */
export type OfficialSource = Macros & {
  id: string;
  /** What kind of Official Source it is; a Nutrition Correction is never stored here. */
  kind: StoredKind;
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

export type StoredKind = Exclude<SourceKind, "correction">;

/** How many of the most similar stored names are checked word by word. */
const CANDIDATES = 20;

type Row = {
  id: string;
  kind: StoredKind;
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

const COLUMNS = `id, kind, food_name, product, serving, protein, carbohydrate, fat, calories, url, retrieved_at`;

/**
 * The stored brand or restaurant Official Source for the Food called `name`,
 * matched against its full name or its name without the brand ("Big Mac" for
 * "McDonald's Big Mac"), tolerating typos but not a different word (see
 * food-names.ts). Postgres finds the most similar names with as many words by
 * trigram similarity; each is then checked word by word, most similar first.
 */
export async function findOfficialSource(
  db: Queryable,
  name: string,
  /**
   * Which kinds of source may match. Brand facts are per serving as sold and
   * government database facts per 100 g, so a caller wants one or the other.
   */
  kinds: readonly StoredKind[] = ["brand"],
): Promise<OfficialSource | null> {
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
        WHERE s.kind = ANY($4::text[]) AND (s.name_key % $1 OR s.product_key % $1)
     )
     SELECT ${COLUMNS} FROM scored
      WHERE score > 0
      ORDER BY score DESC, retrieved_at DESC, id DESC
      LIMIT $3`,
    [words.join(" "), words.length, CANDIDATES, [...kinds]],
  );
  // Among the names that are this Food, the preferred source wins: the newest, then by kind (ADR-0001).
  // Newest id first, so of two sources equal in every way the later stored wins.
  const matches = rows
    .filter((row) => isSameName(name, row))
    .map(fromRow)
    .sort((a, b) => Number(b.id) - Number(a.id));
  return preferredSource(matches.map((source) => ({ kind: source.kind, date: source.retrievedAt, source })))?.source ?? null;
}

/**
 * Brand names tolerate typos (see isSameFood). A government database's Food is
 * stored under the generic name it was looked up by, where one letter makes
 * another Food ("roast", "toast"), so only the same words match, in singular or plural.
 */
function isSameName(name: string, row: Row): boolean {
  if (row.kind === "brand") return isSameFood(name, { fullName: row.food_name, product: row.product });
  const key = (text: string) => nameWords(text).map(singular).join(" ");
  return key(name) === key(row.food_name);
}

/**
 * Stores a brand's or restaurant's published Nutrition Facts as a shared
 * Official Source. Older sources for the same Food are kept for the Food
 * Entries logged with them; lookups prefer the newest. Null when the name has
 * no words to match on.
 */
export async function saveOfficialSource(
  db: Queryable,
  /** `kind` is "brand" unless given: a government database's facts are stored as "hpb" or "usda". */
  source: Omit<OfficialSource, "id" | "kind"> & { kind?: StoredKind },
): Promise<OfficialSource | null> {
  const nameKey = nameWords(source.foodName).join(" ");
  if (nameKey === "") return null;
  const { rows } = await db.query<Row>(
    `INSERT INTO official_sources
       (kind, food_name, product, name_key, product_key, serving, protein, carbohydrate, fat, calories, url, retrieved_at)
     VALUES ($12, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING ${COLUMNS}`,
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
      source.kind ?? "brand",
    ],
  );
  return fromRow(rows[0]!);
}

function fromRow(row: Row): OfficialSource {
  return {
    id: String(row.id),
    kind: row.kind,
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
