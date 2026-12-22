import type { Queryable } from "../db/db.ts";
import { knownSourceOf } from "../known-sources/registry.ts";
import { brandSpellings, isSameFood, isSameWord, matchWords, nameWords, singular, subNameMatch } from "./food-names.ts";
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
  /** What kind of Official Source it is; a Nutrition Correction is never stored here. The date it was retrieved is `retrievedAt`. */
  kind: StoredKind;
  /** The full name, brand first, e.g. "McDonald's Big Mac". */
  foodName: string;
  /** The name without the brand, e.g. "Big Mac". */
  product: string;
  serving: string;
  /**
   * What the facts are stated per: one serving (a count of items scales them), or
   * 100 g/ml (only a weight scales them).
   */
  basis: "serving" | "per_100";
  /** How much one serving weighs, when the source says. */
  servingSize: { amount: number; unit: "g" | "ml" } | null;
  /** Null when the source gives no Calories. */
  calories: number | null;
  /** Null for a label photo, which has no link. */
  url: string | null;
  retrievedAt: Date;
  /** A government database's own name for the entry, e.g. "Egg, whole, cooked, hard-boiled"; null for other sources. */
  entryName: string | null;
  /** The entry matched only once the name's descriptive words were dropped ("soft boiled egg" for the hard-boiled entry). */
  nearMatch: boolean;
  /** A government database's common portion of the Food, e.g. 1 large = 50 g (the weight of one); null when it has none. */
  portion: { grams: number; label: string } | null;
  /** The User whose label photo or web search added it; null for a government database and for sources from before this was recorded. */
  contributedBy: number | null;
  /** Whether other Users may use it. A source that isn't shared is used only by its contributor (docs/security.md). */
  shared: boolean;
  /** The owner's review: 'reported' sources wait for it; 'removed' ones are used by no one. */
  review: "none" | "reported" | "kept" | "removed";
  /** The site an unofficial source came from, e.g. "fatsecret.com"; null for every other kind. */
  site: string | null;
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
  basis: "serving" | "per_100";
  serving_size: string | null;
  serving_unit: "g" | "ml";
  protein: string;
  carbohydrate: string;
  fat: string;
  calories: string | null;
  url: string | null;
  retrieved_at: Date | string;
  entry_name: string | null;
  near_match: boolean;
  portion_grams: string | null;
  portion_label: string | null;
  contributed_by: string | null;
  shared: boolean;
  review: OfficialSource["review"];
  site: string | null;
};

const COLUMNS = `id, kind, food_name, product, serving, basis, serving_size, serving_unit, protein, carbohydrate, fat, calories, url, retrieved_at, entry_name, near_match, portion_grams, portion_label, contributed_by, shared, review, site`;

/**
 * The stored Official Source for the Food called `name`,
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
  /**
   * The User looking. Sources that aren't shared are for their contributor alone, so
   * without a viewer only shared ones match. A removed source never matches.
   */
  viewer?: number,
  options: {
    /**
     * With no exact match, accept the one brand product whose name contains the words given ("GYG chicken
     * burrito" for "Guzman y Gomez Burrito Mild Grilled Chicken"). Only for a Known Source brand (its seeded
     * rows), and only when no other product qualifies too (variants not asked for aside).
     */
    subName?: boolean;
    /** Also match the viewer's own unofficial source that is waiting for confirmation (to avoid storing it twice); never for using one. */
    ownUnconfirmed?: boolean;
  } = {},
): Promise<OfficialSource | null> {
  // An unofficial source that failed the credibility check waits, unused by anyone, for a second User's source to
  // agree (ADR-0002); once reported, its contributor keeps using it like any other source.
  const visible = options.ownUnconfirmed
    ? `s.review <> 'removed' AND (s.shared OR s.contributed_by = $5::bigint)`
    : `s.review <> 'removed' AND (s.shared OR (s.contributed_by = $5::bigint AND (s.kind <> 'unofficial' OR s.review <> 'none')))`;
  const matches = await matchingSources(db, name, kinds, visible, viewer ?? null);
  // Among the names that are this Food, the preferred source wins: the newest, then by kind (ADR-0001).
  const exact = newestOf(matches);
  if (exact || !options.subName || !kinds.includes("brand")) return exact;
  return findBySubName(db, name);
}

function newestOf(sources: OfficialSource[]): OfficialSource | null {
  return preferredSource(sources.map((source) => ({ kind: source.kind, date: source.retrievedAt, source })))?.source ?? null;
}

/**
 * Words that mark a variant, which stands in for a product only when the name asks for it: "GYG chicken
 * burrito" means the plain burrito, not the mini or the Cali; "yakun kopi" the hot 8 oz one, not the iced,
 * the 6, 12 or 22 oz or the canister. The 8 oz size is the default, so it is not listed.
 */
const ON_REQUEST_ONLY = ["spicy", "iced", "peng", "canister", "6", "12", "22", "mini", "cali", "little", "breakfast", "brekkie", "big"];

/**
 * The one product of a Known Source brand (the brand `name` starts with) whose name has all of `name`'s
 * other words. Only that brand's own seeded rows count (no contributor, from the brand's registered page):
 * "unique" only means something against the brand's complete menu, so any other brand matches exactly or
 * not at all. Null when none or several qualify, unless all but one are variants the name didn't ask for.
 * A removed row neither matches nor makes a match ambiguous.
 */
async function findBySubName(db: Queryable, name: string): Promise<OfficialSource | null> {
  const source = knownSourceOf(name);
  const firsts = [...new Set(brandSpellings(name).map((words) => words[0]!))];
  if (!source || firsts.length === 0 || matchWords(name).length === 0) return null;
  const { rows } = await db.query<Row>(
    `SELECT DISTINCT ON (s.name_key) ${COLUMNS} FROM official_sources s
      WHERE s.kind = 'brand' AND s.contributed_by IS NULL AND s.shared AND s.url = $1 AND s.review <> 'removed'
        AND split_part(s.name_key, ' ', 1) = ANY($2::text[])
      ORDER BY s.name_key, s.id DESC`,
    [source.url, firsts],
  );
  const products = new Map<string, { words: string[]; sources: OfficialSource[] }>();
  for (const row of rows) {
    const match = subNameMatch(name, { fullName: row.food_name, product: row.product });
    if (!match) continue;
    const key = match.productWords.map(singular).join(" ");
    const group = products.get(key) ?? { words: match.productWords, sources: [] };
    group.sources.push(fromRow(row));
    products.set(key, group);
  }
  let groups = [...products.values()];
  if (groups.length > 1) {
    const asked = new Set(matchWords(name));
    groups = groups.filter((group) => !ON_REQUEST_ONLY.some((word) => group.words.includes(word) && ![...asked].some((said) => isSameWord(said, word))));
  }
  return groups.length === 1 ? newestOf(groups[0]!.sources) : null;
}

/**
 * Sources for the Food `name` that wait for a second User to agree: not shared, not reported or removed,
 * and contributed by someone other than `contributor`.
 */
export async function findUnconfirmedSources(
  db: Queryable,
  name: string,
  kinds: readonly StoredKind[],
  contributor: number,
): Promise<OfficialSource[]> {
  return matchingSources(db, name, kinds, `NOT s.shared AND s.review = 'none' AND s.contributed_by <> $5::bigint`, contributor);
}

/** Shared sources for the Food `name`, as contributed by Users. */
export async function findSharedSources(db: Queryable, name: string, kinds: readonly StoredKind[]): Promise<OfficialSource[]> {
  return matchingSources(db, name, kinds, `s.shared AND s.review = 'none' AND s.contributed_by IS NOT NULL AND ($5::bigint IS NULL OR true)`, null);
}

/** Sources for the Food `name` that the owner removed. */
export async function findRemovedSources(db: Queryable, name: string, kinds: readonly StoredKind[]): Promise<OfficialSource[]> {
  return matchingSources(db, name, kinds, `s.review = 'removed' AND ($5::bigint IS NULL OR true)`, null);
}

/** Makes sources shared, e.g. once a second User's contribution agrees with them. */
export async function shareSources(db: Queryable, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(`UPDATE official_sources SET shared = true WHERE id = ANY($1::bigint[]) AND review = 'none'`, [[...ids]]);
}

/**
 * The stored sources for the Food called `name`, newest first, matched against its full name or its name
 * without the brand ("Big Mac" for "McDonald's Big Mac"), tolerating typos but not a different word (see
 * food-names.ts). Postgres finds the most similar names with as many words by trigram similarity; each is
 * then checked word by word. `condition` filters the rows; its $5 is `who`.
 */
async function matchingSources(
  db: Queryable,
  name: string,
  kinds: readonly StoredKind[],
  condition: string,
  who: number | null,
): Promise<OfficialSource[]> {
  if (matchWords(name).length === 0) return [];
  const byId = new Map<string, Row>();
  const perSpelling = await Promise.all(brandSpellings(name).map((words) => rowsSimilarTo(db, words, kinds, condition, who)));
  for (const row of perSpelling.flat()) byId.set(String(row.id), row);
  // Newest id first, so of two sources equal in every way the later stored wins.
  return [...byId.values()]
    .filter((row) => isSameName(name, row))
    .map(fromRow)
    .sort((a, b) => Number(b.id) - Number(a.id));
}

/** The most similar stored names with as many words as `words`, for one spelling of the name. */
async function rowsSimilarTo(db: Queryable, words: string[], kinds: readonly StoredKind[], condition: string, who: number | null): Promise<Row[]> {
  const { rows } = await db.query<Row>(
    `WITH scored AS (
       SELECT s.*,
              greatest(
                CASE WHEN cardinality(string_to_array(s.name_key, ' ')) = $2 THEN similarity(s.name_key, $1) ELSE 0 END,
                CASE WHEN cardinality(string_to_array(s.product_key, ' ')) = $2 THEN similarity(s.product_key, $1) ELSE 0 END
              ) AS score
         FROM official_sources s
        WHERE s.kind = ANY($4::text[]) AND (s.name_key % $1 OR s.product_key % $1) AND ${condition}
     )
     SELECT ${COLUMNS} FROM scored
      WHERE score > 0
      ORDER BY score DESC, retrieved_at DESC, id DESC
      LIMIT $3`,
    [words.join(" "), words.length, CANDIDATES, [...kinds], who],
  );
  return rows;
}

/**
 * Brand names and label photos' names tolerate typos (see isSameFood). A government database's Food is
 * stored under the generic name it was looked up by, where one letter makes
 * another Food ("roast", "toast"), so only the same words match, in singular or plural.
 */
function isSameName(name: string, row: Row): boolean {
  if (row.kind === "brand" || row.kind === "label_photo") return isSameFood(name, { fullName: row.food_name, product: row.product });
  const key = (text: string) => nameWords(text).map(singular).join(" ");
  // An unofficial source is stored under the name looked up, or a brand's full name: its name or the one without the brand.
  // A brand Food's row (its full name has the brand in front) tolerates typos and aliases like a brand source's.
  if (row.kind === "unofficial" && row.food_name !== row.product) return isSameFood(name, { fullName: row.food_name, product: row.product });
  if (row.kind === "unofficial") return key(name) === key(row.food_name) || key(name) === key(row.product);
  return key(name) === key(row.food_name);
}

/**
 * Stores Nutrition Facts as a shared Official Source: a brand's or
 * restaurant's published facts (the default), or a label photo, which has no url. Older sources for the same Food are kept for the Food
 * Entries logged with them; lookups prefer the newest. Null when the name has
 * no words to match on.
 */
export async function saveOfficialSource(
  db: Queryable,
  /**
   * `kind` is "brand" unless given: a label photo is stored as "label_photo", a government database's
   * facts as "hpb" or "usda". `basis` is "serving" and `servingSize` null unless given.
   */
  source: Omit<OfficialSource, "id" | "kind" | "basis" | "servingSize" | "entryName" | "nearMatch" | "portion" | "contributedBy" | "shared" | "review" | "site"> &
    Partial<Pick<OfficialSource, "kind" | "basis" | "servingSize" | "entryName" | "nearMatch" | "portion" | "contributedBy" | "shared" | "site">>,
): Promise<OfficialSource | null> {
  const nameKey = nameWords(source.foodName).join(" ");
  if (nameKey === "") return null;
  const { rows } = await db.query<Row>(
    `INSERT INTO official_sources
       (kind, food_name, product, name_key, product_key, serving, protein, carbohydrate, fat, calories, url, retrieved_at,
        basis, serving_size, serving_unit, entry_name, near_match, portion_grams, portion_label, contributed_by, shared, site)
     VALUES ($12, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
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
      source.basis ?? "serving",
      source.servingSize?.amount ?? null,
      source.servingSize?.unit ?? "g",
      source.entryName ?? null,
      source.nearMatch ?? false,
      source.portion?.grams ?? null,
      source.portion?.label ?? null,
      source.contributedBy ?? null,
      source.shared ?? true,
      source.site ?? null,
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
    basis: row.basis,
    servingSize: row.serving_size === null ? null : { amount: Number(row.serving_size), unit: row.serving_unit },
    protein: Number(row.protein),
    carbohydrate: Number(row.carbohydrate),
    fat: Number(row.fat),
    calories: row.calories === null ? null : Number(row.calories),
    url: row.url,
    retrievedAt: new Date(row.retrieved_at),
    entryName: row.entry_name,
    nearMatch: row.near_match,
    portion: row.portion_grams === null ? null : { grams: Number(row.portion_grams), label: row.portion_label ?? "" },
    contributedBy: row.contributed_by === null ? null : Number(row.contributed_by),
    shared: row.shared,
    review: row.review,
    site: row.site,
  };
}
