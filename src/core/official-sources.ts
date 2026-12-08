import type { Db } from "../db/db.ts";
import { isSameFood, nameWords } from "./food-names.ts";
import { findOfficialSource, type OfficialSource, saveOfficialSource } from "./knowledge-store.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { FoodEntryEstimate, ModelPort, OfficialFacts } from "./model-port.ts";
import { caloriesFromMacros } from "./nutrition.ts";

/** At most this many web searches per Meal; further unknown Foods stay Estimates. */
const MAX_SEARCHES_PER_MEAL = 3;
/** A search taking longer than this is abandoned, and its Food Entry stays an Estimate. */
const SEARCH_TIMEOUT_MS = 45_000;

/**
 * Backs each branded or restaurant Food Entry with an Official Source: a
 * stored one if its name matches, otherwise the brand's or restaurant's own
 * published Nutrition Facts found by web search, which are then stored for
 * every User. Anything left is an Estimate, which is never stored (ADR-0001).
 * Generic Foods stay Estimates here; government databases come separately.
 */
export async function resolveFoodEntries(
  deps: { db: Db; model: ModelPort },
  estimates: FoodEntryEstimate[],
): Promise<FoodEntry[]> {
  const { db, model } = deps;
  // Keyed by the name reduced for matching, so spellings of one Food share a lookup.
  const sources = new Map<string, OfficialSource | null>();
  const names = new Map<string, string>();
  for (const estimate of estimates) {
    const key = keyOf(estimate.name);
    if (canHaveOfficialSource(estimate) && key !== "" && !names.has(key)) names.set(key, estimate.name);
  }
  await Promise.all([...names].map(async ([key, name]) => sources.set(key, await lookUp(db, name))));
  const toSearch = [...names].filter(([key]) => !sources.get(key));

  // Searches are slow and paid, so a Meal's searches run together and are capped.
  await Promise.all(
    toSearch.slice(0, MAX_SEARCHES_PER_MEAL).map(async ([key, name]) => {
      const facts = await search(model, name);
      if (!facts) return;
      // Stored either way, since they are a brand's own facts; but a search can
      // turn up a related Food (the burger for "Big Mac Meal"), which mustn't
      // stand in for the one eaten.
      const source = await save(db, facts);
      if (source && isSameFood(name, { fullName: source.foodName, product: source.product })) sources.set(key, source);
    }),
  );

  return estimates.map((estimate) => {
    const source = canHaveOfficialSource(estimate) ? sources.get(keyOf(estimate.name)) : null;
    if (!source) return fromEstimate(estimate);
    return fromOfficialSource(source, estimate) ?? { ...fromEstimate(estimate), assumption: UNSCALABLE_LABEL };
  });
}

/** Branded and restaurant Foods eaten in a countable number of servings as sold. */
function canHaveOfficialSource(estimate: FoodEntryEstimate): boolean {
  return (estimate.kind === "branded" || estimate.kind === "restaurant") && servingsOf(estimate) !== null;
}

/** Servings eaten, one when the model doesn't say; null when the model gave a nonsensical number. */
function servingsOf(estimate: FoodEntryEstimate): number | null {
  const servings = estimate.servings ?? 1;
  return Number.isFinite(servings) && servings > 0 ? servings : null;
}

/**
 * A failed, slow or implausible search leaves the Food Entry as an Estimate rather than failing the Meal.
 * That includes reaching the daily model-call limit: the Meal's split was already counted, so the
 * User gets their Meal as Estimates instead of the limit reply (an exception to ModelLimit's rule).
 */
async function search(model: ModelPort, name: string): Promise<OfficialFacts | null> {
  let facts: OfficialFacts | null;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`timed out after ${SEARCH_TIMEOUT_MS} ms`);
        abort.abort(error); // stops further paid model calls in the provider
        reject(error);
      }, SEARCH_TIMEOUT_MS);
    });
    facts = await Promise.race([model.findOfficialFacts({ name, signal: abort.signal }), timeout]);
  } catch (error) {
    console.error(`Official Source search failed for ${name}`, error);
    return null;
  } finally {
    clearTimeout(timer);
  }
  return facts && isPlausible(facts) ? facts : null;
}

function keyOf(name: string): string {
  return nameWords(name).join(" ");
}

/** A failed lookup leaves the Food Entry to a search rather than failing the Meal. */
async function lookUp(db: Db, name: string): Promise<OfficialSource | null> {
  try {
    return await findOfficialSource(db, name);
  } catch (error) {
    console.error(`Looking up the Official Source for ${name} failed`, error);
    return null;
  }
}

/**
 * A failed save leaves the Food Entry as an Estimate rather than failing the
 * Meal. Dated when the facts were retrieved, which after a backlog can be well
 * after the Meal's message was sent.
 */
async function save(db: Db, facts: OfficialFacts): Promise<OfficialSource | null> {
  const { brand, product, ...rest } = facts;
  const names = foodNames(brand, product);
  try {
    // Facts already stored (e.g. a related Food found again) aren't stored twice.
    const stored = await findOfficialSource(db, names.foodName);
    if (stored && isSameFacts(stored, facts)) return stored;
    return await saveOfficialSource(db, { ...rest, ...names, retrievedAt: new Date() });
  } catch (error) {
    console.error(`Saving the Official Source for ${names.foodName} failed`, error);
    return null;
  }
}

/**
 * The full name, brand first (e.g. "McDonald's Big Mac"), and the name without
 * the brand (e.g. "Big Mac"), also when the source's product name already
 * starts with the brand, however it's spelled.
 */
export function foodNames(brand: string, product: string): { foodName: string; product: string } {
  const brandWords = nameWords(brand);
  const productWords = nameWords(product);
  const startsWithBrand =
    brandWords.length > 0 && brandWords.every((word, i) => productWords[i] === word);
  if (!startsWithBrand) return { foodName: brandWords.length > 0 ? `${brand} ${product}` : product, product };
  // Cut the brand off the product name as the source spells it.
  const tokens = product.trim().split(/\s+/);
  for (let k = 1; k < tokens.length; k++) {
    if (keyOf(tokens.slice(0, k).join(" ")) === brandWords.join(" ")) {
      return { foodName: product, product: tokens.slice(k).join(" ") };
    }
  }
  return { foodName: product, product: productWords.slice(brandWords.length).join(" ") || product };
}

function isSameFacts(source: OfficialSource, facts: OfficialFacts): boolean {
  return (
    source.url === facts.url &&
    source.serving === facts.serving &&
    source.protein === facts.protein &&
    source.carbohydrate === facts.carbohydrate &&
    source.fat === facts.fat &&
    source.calories === facts.calories
  );
}

function isPlausible(facts: OfficialFacts): boolean {
  const values = [facts.protein, facts.carbohydrate, facts.fat, facts.calories ?? 0];
  return values.every((v) => Number.isFinite(v) && v >= 0) && /^https?:\/\//i.test(facts.url);
}

/** Why a label's per 100 g facts weren't used for a count of items. */
const UNSCALABLE_LABEL = "🏷️ label has no serving size, so I couldn't scale it";

/**
 * The Official Source's Nutrition Facts scaled to what was eaten, named as the
 * source names it so the User sees which Food matched:
 * - a weight scales by the source's serving size, or by 100 g for per 100 g facts;
 * - a count of items means that many servings.
 * Null when the amount can't be worked out: per 100 g facts, no weight eaten.
 * Per 100 g facts are never multiplied by a count of items.
 */
function fromOfficialSource(source: OfficialSource, estimate: FoodEntryEstimate): FoodEntry | null {
  const grams = typeof estimate.grams === "number" && Number.isFinite(estimate.grams) && estimate.grams > 0 ? estimate.grams : null;
  let servings: number;
  if (source.basis === "per_100") {
    if (grams === null) return null;
    servings = grams / 100;
  } else {
    servings = grams !== null && source.servingSize?.unit === "g" ? grams / source.servingSize.amount : servingsOf(estimate)!;
  }
  return {
    name: source.foodName,
    quantity: estimate.quantity,
    protein: source.protein * servings,
    carbohydrate: source.carbohydrate * servings,
    fat: source.fat * servings,
    calories: (source.calories ?? caloriesFromMacros(source)) * servings,
    // A photo's assumption (e.g. how many were eaten) still applies to the servings.
    assumption: estimate.assumption ?? null,
    officialSource: { id: source.id, kind: source.kind, url: source.url, retrievedAt: source.retrievedAt },
    ...(source.basis === "serving" ? { servingSize: source.servingSize } : {}),
  };
}

function fromEstimate(estimate: FoodEntryEstimate): FoodEntry {
  return {
    name: estimate.name,
    quantity: estimate.quantity,
    protein: estimate.protein,
    carbohydrate: estimate.carbohydrate,
    fat: estimate.fat,
    calories: estimate.calories ?? caloriesFromMacros(estimate),
    assumption: estimate.assumption ?? null,
  };
}
