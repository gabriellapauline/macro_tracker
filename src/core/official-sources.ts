import type { Db } from "../db/db.ts";
import { findOfficialSource, type OfficialSource, saveOfficialSource } from "./knowledge-store.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { FoodEntryEstimate, ModelPort, OfficialFacts } from "./model-port.ts";
import { caloriesFromMacros } from "./nutrition.ts";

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

  // Searches are slow, so a Meal's searches run together.
  await Promise.all(
    [...toSearch].map(async (name) => {
      const facts = await search(model, name);
      if (facts) sources.set(name, await saveOfficialSource(db, { ...facts, retrievedAt: now }));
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

/** A failed or implausible search leaves the Food Entry as an Estimate rather than failing the Meal. */
async function search(model: ModelPort, name: string): Promise<OfficialFacts | null> {
  let facts: OfficialFacts | null;
  try {
    facts = await model.findOfficialFacts({ name });
  } catch (error) {
    console.error(`Official Source search failed for ${name}`, error);
    return null;
  }
  return facts && isPlausible(facts) ? facts : null;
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
