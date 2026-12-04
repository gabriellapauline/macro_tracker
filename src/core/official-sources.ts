import type { Db } from "../db/db.ts";
import { isSameFood } from "./food-names.ts";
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
  now: Date,
): Promise<FoodEntry[]> {
  const { db, model } = deps;
  const sources = new Map<string, OfficialSource | null>();
  const toSearch = new Set<string>();
  for (const estimate of estimates) {
    if (!canHaveOfficialSource(estimate) || sources.has(estimate.name)) continue;
    const stored = await findOfficialSource(db, estimate.name);
    sources.set(estimate.name, stored);
    if (!stored) toSearch.add(estimate.name);
  }

  // Searches are slow and paid, so a Meal's searches run together and are capped.
  await Promise.all(
    [...toSearch].slice(0, MAX_SEARCHES_PER_MEAL).map(async (name) => {
      const facts = await search(model, name);
      if (!facts) return;
      // Stored either way, since they are a brand's own facts; but a search can
      // turn up a related Food (the burger for "Big Mac Meal"), which mustn't
      // stand in for the one eaten.
      const source = await save(db, facts, now);
      if (source && isSameFood(name, { fullName: source.foodName, product: source.product })) sources.set(name, source);
    }),
  );

  return estimates.map((estimate) => {
    const source = canHaveOfficialSource(estimate) ? sources.get(estimate.name) : null;
    return source ? fromOfficialSource(source, estimate) : fromEstimate(estimate);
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

/** A failed, slow or implausible search leaves the Food Entry as an Estimate rather than failing the Meal. */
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

/** A failed save leaves the Food Entry as an Estimate rather than failing the Meal. */
async function save(db: Db, facts: OfficialFacts, now: Date): Promise<OfficialSource | null> {
  const { brand, product, ...rest } = facts;
  try {
    return await saveOfficialSource(db, { ...rest, foodName: fullName(brand, product), product, retrievedAt: now });
  } catch (error) {
    console.error(`Saving the Official Source for ${fullName(brand, product)} failed`, error);
    return null;
  }
}

/** Brand first, e.g. "McDonald's Big Mac", unless the product name already starts with the brand. */
function fullName(brand: string, product: string): string {
  return product.toLowerCase().startsWith(brand.toLowerCase()) ? product : `${brand} ${product}`.trim();
}

function isPlausible(facts: OfficialFacts): boolean {
  const values = [facts.protein, facts.carbohydrate, facts.fat, facts.calories ?? 0];
  return values.every((v) => Number.isFinite(v) && v >= 0) && /^https?:\/\//i.test(facts.url);
}

/**
 * The Official Source's Nutrition Facts per serving, scaled to the servings
 * eaten. Named as the source names it, so the User sees which Food matched.
 */
function fromOfficialSource(source: OfficialSource, estimate: FoodEntryEstimate): FoodEntry {
  const servings = servingsOf(estimate)!;
  return {
    name: source.foodName,
    quantity: estimate.quantity,
    protein: source.protein * servings,
    carbohydrate: source.carbohydrate * servings,
    fat: source.fat * servings,
    calories: (source.calories ?? caloriesFromMacros(source)) * servings,
    officialSource: { id: source.id, url: source.url },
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
  };
}
