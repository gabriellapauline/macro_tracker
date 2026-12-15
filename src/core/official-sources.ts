import type { Db } from "../db/db.ts";
import { isSameFood, nameWords, singular } from "./food-names.ts";
import type { GovernmentDatabasePort, GovernmentFacts } from "./government-database-port.ts";
import { governmentSource, MAX_LOOKUPS_PER_MEAL } from "./government-sources.ts";
import { findOfficialSource, type OfficialSource, saveOfficialSource } from "./knowledge-store.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { FoodEntryEstimate, ModelPort, OfficialFacts } from "./model-port.ts";
import { contributeSource } from "./shared-sources.ts";
import { safeUrl } from "./sanitize.ts";
import { caloriesFromMacros, type Macros, withinCaps } from "./nutrition.ts";
import { applyNutritionCorrections } from "./nutrition-corrections.ts";

/** No single Food Entry weighs more than this; a model saying otherwise has misread the quantity (e.g. kg as g). */
const MAX_GRAMS = 3000;

/** At most this many web searches per Meal; further unknown Foods stay Estimates. */
const MAX_SEARCHES_PER_MEAL = 3;
/** A search taking longer than this is abandoned, and its Food Entry stays an Estimate. */
const SEARCH_TIMEOUT_MS = 45_000;

/**
 * Backs each branded or restaurant Food Entry with an Official Source: a
 * stored one if its name matches, otherwise the brand's or restaurant's own
 * published Nutrition Facts found by web search, which are then stored for
 * every User. Generic Foods, whose weight is known, are looked up in the
 * government databases instead (free, so no web search is spent on them).
 * Anything left is an Estimate, which is never stored (ADR-0001).
 */
export async function resolveFoodEntries(
  /** With `userId`, that User's Nutrition Corrections apply to the Food Entries. */
  deps: { db: Db; model: ModelPort; governmentDatabase?: GovernmentDatabasePort; userId?: number },
  estimates: FoodEntryEstimate[],
): Promise<FoodEntry[]> {
  const { db, model } = deps;
  // Started first and awaited last, so a slow government database doesn't add to the web searches' time.
  const governmentLookups = lookUpGenericFoods(deps, estimates);
  // Keyed by the name reduced for matching, so spellings of one Food share a lookup.
  const sources = new Map<string, OfficialSource | null>();
  const searchable = new Map<string, FoodEntryEstimate>();
  for (const estimate of estimates) {
    const key = keyOf(estimate.name);
    if (canHaveOfficialSource(estimate) && key !== "" && !searchable.has(key)) searchable.set(key, estimate);
  }
  const names = new Map([...searchable].map(([key, estimate]) => [key, estimate.name]));
  await Promise.all([...names].map(async ([key, name]) => sources.set(key, await lookUp(db, name, deps.userId))));
  // A per 100 g label can't answer a count of items, so it mustn't stop the search for the brand's per-serving facts.
  const toSearch = [...names].filter(([key]) => {
    const source = sources.get(key);
    return !source || (source.basis === "per_100" && !estimates.some((e) => keyOf(e.name) === key && gramsOf(e) !== null));
  });

  // Searches are slow and paid, so a Meal's searches run together and are capped.
  await Promise.all(
    toSearch.slice(0, MAX_SEARCHES_PER_MEAL).map(async ([key, name]) => {
      const facts = await search(model, name);
      if (!facts) return;
      // A search result is untrusted: facts far from the model's own Estimate are used for this User only,
      // until a second User's search agrees (shared-sources.ts). Without a User there is no one to give them to.
      const credible = isCredibleSearch(facts, searchable.get(key)!);
      if (!credible && deps.userId === undefined) return;
      // Stored either way, since they are a brand's own facts; but a search can
      // turn up a related Food (the burger for "Big Mac Meal"), which mustn't
      // stand in for the one eaten.
      const source = await save(db, facts, { userId: deps.userId, credible });
      if (!source) return;
      if (isSameFood(name, { fullName: source.foodName, product: source.product })) sources.set(key, source);
      else {
        // A longer menu name ("Guzman y Gomez Burrito Mild Grilled Chicken" for "GYG chicken burrito") counts
        // when it is the one product the name fits among the sources this User may use.
        const unique = await lookUp(db, name, deps.userId);
        if (unique?.id === source.id) sources.set(key, source);
      }
    }),
  );

  const governmentSources = await governmentLookups;
  const resolved = estimates.map((estimate) => {
    const governmentFacts = governmentSources.get(governmentKeyOf(estimate.name));
    const fromDatabase = canHaveGovernmentSource(estimate) && governmentFacts ? fromGovernmentSource(governmentFacts, estimate) : null;
    if (fromDatabase) return fromDatabase;
    const source = canHaveOfficialSource(estimate) ? sources.get(keyOf(estimate.name)) : null;
    if (!source) return fromEstimate(estimate);
    return (
      fromOfficialSource(source, estimate) ?? {
        ...fromEstimate(estimate),
        assumption: estimate.assumption ? `${estimate.assumption}; ${UNSCALABLE_LABEL}` : UNSCALABLE_LABEL,
      }
    );
  });
  return deps.userId === undefined ? resolved : applyNutritionCorrections({ db, userId: deps.userId }, estimates, resolved);
}

/**
 * Generic Foods, since the databases give facts per 100 g: with a known weight, or without one when
 * a weight can be worked out from the entry's common portion or the model's typical serving (see amountEaten).
 */
function canHaveGovernmentSource(estimate: FoodEntryEstimate): boolean {
  const { kind, grams } = estimate;
  const hasWeight = typeof grams === "number" && Number.isFinite(grams) && grams > 0 && grams <= MAX_GRAMS;
  const noWeight = grams === undefined || grams === null;
  return (kind === undefined || kind === "generic") && (hasWeight || (noWeight && servingsOf(estimate) !== null));
}

/** Looked up once per name as spelled for matching, so spellings of one Food share a lookup. */
async function lookUpGenericFoods(
  deps: { db: Db; governmentDatabase?: GovernmentDatabasePort },
  estimates: FoodEntryEstimate[],
): Promise<Map<string, OfficialSource>> {
  const names = new Map<string, FoodEntryEstimate>();
  for (const estimate of estimates) {
    const key = governmentKeyOf(estimate.name);
    if (canHaveGovernmentSource(estimate) && key !== "" && !names.has(key)) names.set(key, estimate);
  }
  const sources = new Map<string, OfficialSource>();
  const liveLookups = { left: MAX_LOOKUPS_PER_MEAL };
  await Promise.all(
    [...names].map(async ([key, estimate]) => {
      const accept = (facts: GovernmentFacts) => {
        const amount = amountEaten(estimate, facts.portion ?? null);
        return amount !== null && isCredible(scaledCalories(facts, amount.grams), estimateCalories(estimate));
      };
      const source = await governmentSource(deps, estimate.name, { accept, liveLookups });
      if (source) sources.set(key, source);
    }),
  );
  return sources;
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

/** Like keyOf, with plurals folded: "apple" and "apples" are one Food in the databases. */
function governmentKeyOf(name: string): string {
  return nameWords(name).map(singular).join(" ");
}

function keyOf(name: string): string {
  return nameWords(name).join(" ");
}

/** A failed lookup leaves the Food Entry to a search rather than failing the Meal. */
async function lookUp(db: Db, name: string, userId?: number): Promise<OfficialSource | null> {
  try {
    // Label photos are per serving like a brand's own facts; the newest wins, then the order of ADR-0001.
    // The User's own sources that aren't shared yet count for them.
    // A chain's menu name can be longer than the name said ("GYG chicken burrito"), when only one item fits it.
    return await findOfficialSource(db, name, ["brand", "label_photo"], userId, { subName: true });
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
async function save(db: Db, facts: OfficialFacts, contributor: { userId?: number; credible: boolean }): Promise<OfficialSource | null> {
  const { brand, product, ...rest } = facts;
  const names = foodNames(brand, product);
  try {
    // Facts already stored (e.g. a related Food found again) aren't stored twice.
    const stored = await findOfficialSource(db, names.foodName, ["brand"], contributor.userId);
    if (stored && isSameFacts(stored, facts)) return stored;
    const source = { ...rest, ...names, retrievedAt: new Date() };
    // A search made with no User behind it (no one to credit) is shared only if credible, as before.
    if (contributor.userId === undefined) return await saveOfficialSource(db, source);
    return await contributeSource(db, source, { userId: contributor.userId, credible: contributor.credible });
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

/** Real numbers within the plausibility caps, and a plain https link. */
function isPlausible(facts: OfficialFacts): boolean {
  return withinCaps(facts) && safeUrl(facts.url) !== null;
}

/** A brand's per serving Calories must be credible against the model's Estimate for one serving. */
function isCredibleSearch(facts: OfficialFacts, estimate: FoodEntryEstimate): boolean {
  const servings = servingsOf(estimate) ?? 1;
  return isCredible(facts.calories ?? caloriesFromMacros(facts), estimateCalories(estimate) / servings);
}

/** The weight the User stated, when there is a usable one. */
function gramsOf(estimate: FoodEntryEstimate): number | null {
  const { grams } = estimate;
  return typeof grams === "number" && Number.isFinite(grams) && grams > 0 ? grams : null;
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
  const grams = gramsOf(estimate);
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
    officialSource: { id: source.id, kind: source.kind, url: source.url, retrievedAt: source.retrievedAt, ...onlyYou(source) },
    ...(source.basis === "serving" ? { servingSize: source.servingSize } : {}),
  };
}

/** Marks a source that only its contributor uses, so the reply can say so. */
export function onlyYou(source: Pick<OfficialSource, "shared" | "review">): { onlyYou?: "unconfirmed" | "reported" } {
  if (source.shared) return {};
  return { onlyYou: source.review === "reported" ? "reported" : "unconfirmed" };
}

/**
 * How much was eaten, in grams: the weight the model gave, else the database entry's common portion times
 * the number eaten, else one typical serving's weight (as the model gave it) times the number. Null when
 * none is known. `note` says where a worked-out weight came from, for the User to see.
 */
function amountEaten(
  estimate: FoodEntryEstimate,
  portion: { grams: number; label: string } | null,
): { grams: number; note: string | null } | null {
  const given = gramsOf(estimate);
  if (given !== null) return given <= MAX_GRAMS ? { grams: given, note: null } : null;
  const count = servingsOf(estimate);
  if (count === null) return null;
  const times = count === 1 ? "" : `${formatNumber(count)} × `;
  let amount: { grams: number; note: string } | null = null;
  if (portion) {
    amount = { grams: portion.grams * count, note: `⚖️ ${times}1 ${portion.label} = ${formatNumber(portion.grams)} g` };
  } else {
    const typical = estimate.typicalServingGrams;
    if (typeof typical === "number" && Number.isFinite(typical) && typical > 0) {
      amount = { grams: typical * count, note: `⚖️ assumed 1 serving = ${formatNumber(typical)} g${count === 1 ? "" : ` × ${formatNumber(count)}`}` };
    }
  }
  return amount && amount.grams <= MAX_GRAMS ? amount : null;
}

/** A number for the User to read, without a long tail of decimals. */
function formatNumber(value: number): string {
  return String(Number(value.toFixed(1)));
}

/** A government database's facts per 100 g, scaled to the weight eaten. Named as the User said it. */
function fromGovernmentSource(source: OfficialSource, estimate: FoodEntryEstimate): FoodEntry | null {
  const amount = amountEaten(estimate, source.portion);
  if (!amount) return null;
  const per100g = amount.grams / 100;
  const calories = scaledCalories(source, amount.grams);
  // A wrong weight or a loosely matching entry would pass as source-backed; the Estimate is the better answer.
  if (!isCredible(calories, estimateCalories(estimate))) return null;
  // What the User should see to judge the match: the entry a near match used, and how the weight was worked out.
  const flag = source.kind === "usda" ? "🇺🇸 USDA" : "🇸🇬 HPB";
  const notes = [estimate.assumption, source.nearMatch && source.entryName ? `${flag}: ${source.entryName}` : null, amount.note];
  return {
    name: estimate.name,
    quantity: estimate.quantity,
    protein: source.protein * per100g,
    carbohydrate: source.carbohydrate * per100g,
    fat: source.fat * per100g,
    calories,
    assumption: notes.filter(Boolean).join("; ") || null,
    officialSource: { id: source.id, kind: source.kind, url: source.url, retrievedAt: source.retrievedAt },
  };
}

/** The Calories of the weight eaten, from a source's facts per 100 g. */
function scaledCalories(source: { calories: number | null } & Macros, grams: number): number {
  return (source.calories ?? caloriesFromMacros(source)) * (grams / 100);
}

function estimateCalories(estimate: FoodEntryEstimate): number {
  return estimate.calories ?? caloriesFromMacros(estimate);
}

/** Within a factor of 3 of the model's own Estimate, give or take 50 kcal for foods with next to no Calories. */
export function isCredible(calories: number, estimated: number): boolean {
  return Number.isFinite(estimated) && calories <= estimated * 3 + 50 && calories >= estimated / 3 - 50;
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
