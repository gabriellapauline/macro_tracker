import type { Db } from "../db/db.ts";
import { knownSourceOf } from "../known-sources/registry.ts";
import { isSameFood, nameWords, singular } from "./food-names.ts";
import type { GovernmentDatabasePort, GovernmentFacts } from "./government-database-port.ts";
import { governmentSource, MAX_LOOKUPS_PER_MEAL } from "./government-sources.ts";
import { findOfficialSource, type OfficialSource, saveOfficialSource, shareSources } from "./knowledge-store.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { FoodEntryEstimate, ModelPort, OfficialFacts } from "./model-port.ts";
import type { PackagedFoodFacts, PackagedFoodPort } from "./packaged-food-port.ts";
import { siteName } from "./unofficial-sources.ts";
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
/** Open Food Facts taking longer than this is left out. */
const PACKAGED_LOOKUP_TIMEOUT_MS = 15_000;

/**
 * Backs each Food Entry with a source, in this order (ADR-0001, ADR-0002):
 * 1. a stored source of any kind, the best-ranked one;
 * 2. for branded and restaurant Foods, one web search that answers with the brand's own facts when it finds
 *    them, else a third-party site's; for generic Foods, the government databases (free);
 * 3. for packaged (branded) Foods, Open Food Facts (free; asked while the search runs);
 * 4. for the generic Foods left, an unofficial web search (snippets only);
 * 5. an Estimate, flagged, which is never stored.
 * A Known Source brand is never searched. Unofficial facts must be credible against the Estimate to be used.
 */
export async function resolveFoodEntries(
  /** With `userId`, that User's Nutrition Corrections apply to the Food Entries. */
  deps: { db: Db; model: ModelPort; governmentDatabase?: GovernmentDatabasePort; packagedFoods?: PackagedFoodPort; userId?: number },
  estimates: FoodEntryEstimate[],
): Promise<FoodEntry[]> {
  const { db } = deps;
  // Started first and awaited last, so a slow government database doesn't add to the web searches' time.
  const governmentLookups = lookUpGenericFoods(deps, estimates);
  // Keyed by the name reduced for matching, so spellings of one Food share a lookup.
  const sources = new Map<string, OfficialSource | null>();
  const searchable = new Map<string, FoodEntryEstimate>();
  for (const estimate of estimates) {
    const key = keyOf(estimate.name);
    if (canHaveSource(estimate) && key !== "" && !searchable.has(key)) searchable.set(key, estimate);
  }
  /** Web searches this Meal may still start; the rest stay Estimates. Branded Foods claim theirs first. */
  const searchesLeft = { count: MAX_SEARCHES_PER_MEAL };
  const claim = () => searchesLeft.count-- > 0;

  /** Looks up what is stored for one Food, and returns the search that should follow, if any. */
  const plan = async (key: string, estimate: FoodEntryEstimate): Promise<(() => Promise<void>) | null> => {
    const name = estimate.name;
    const found = await lookUp(db, name, deps.userId, isBrandFood(estimate));
    // A generic Food is never backed by a brand's product that merely shares its name ("Maggi Laksa" for "laksa").
    const stored = found && !isBrandFood(estimate) && found.foodName !== found.product ? null : found;
    sources.set(key, stored);
    // A per 100 g label can't answer a count of items, so it mustn't stop the search for the brand's per-serving facts.
    // A Known Source brand is never searched: its page is already in the store (the registry holds all of it), a
    // newer web result would beat the seeded row, and a search costs the User's credit. No match stays an Estimate.
    if (knownSourceOf(name)) return null;
    // An unofficial per 100 g source (Open Food Facts) doesn't start a paid search either: its answer would not scale any better.
    if (stored && !(stored.basis === "per_100" && stored.kind !== "unofficial" && !estimates.some((e) => keyOf(e.name) === key && gramsOf(e) !== null))) return null;
    return async () => {
      const result = await findSource(deps, estimate);
      if (result) sources.set(key, result);
    };
  };

  const brandPlans = [...searchable].filter(([, e]) => isBrandFood(e)).map(([key, e]) => plan(key, e));
  const genericPlans = [...searchable].filter(([, e]) => !isBrandFood(e));
  // Claimed in the order Foods came, brand Foods first; each search then runs on its own.
  const brandClaims = Promise.all(brandPlans).then((runs) => runs.map((run) => (run && claim() ? run : null)));
  const brandSearches = brandClaims.then((runs) => Promise.all(runs.map((run) => run?.())));
  const governmentSources = await Promise.all([
    brandSearches,
    // A generic Food is searched only when the databases had nothing credible for it.
    (async () => {
      const fromDatabases = await governmentLookups;
      await brandClaims;
      const runs = await Promise.all(
        genericPlans.map(async ([key, estimate]) => {
          const found = fromDatabases.get(governmentKeyOf(estimate.name));
          if (canHaveGovernmentSource(estimate) && found && fromGovernmentSource(found, estimate)) return null;
          const run = await plan(key, estimate);
          return run && claim() ? run : null;
        }),
      );
      await Promise.all(runs.map((run) => run?.()));
      return fromDatabases;
    })(),
  ]).then(([, fromDatabases]) => fromDatabases);

  const resolved = estimates.map((estimate) => {
    const governmentFacts = governmentSources.get(governmentKeyOf(estimate.name));
    const fromDatabase = canHaveGovernmentSource(estimate) && governmentFacts ? fromGovernmentSource(governmentFacts, estimate) : null;
    if (fromDatabase) return fromDatabase;
    const source = canHaveSource(estimate) ? sources.get(keyOf(estimate.name)) : null;
    if (!source) return fromEstimate(estimate);
    const entry = fromOfficialSource(source, estimate);
    // A stored unofficial source was judged against the Estimate of whoever found it: for this Food Entry's amount it is judged again.
    if (entry && source.kind === "unofficial" && (!isCredible(entry.calories, estimateCalories(estimate)) || !scalesToWeight(source, estimate))) return fromEstimate(estimate);
    const unscalable = source.kind === "label_photo" ? UNSCALABLE_LABEL : UNSCALABLE_FACTS;
    return (
      entry ?? {
        ...fromEstimate(estimate),
        assumption: estimate.assumption ? `${estimate.assumption}; ${unscalable}` : unscalable,
      }
    );
  });
  return deps.userId === undefined ? resolved : applyNutritionCorrections({ db, userId: deps.userId }, estimates, resolved);
}

/**
 * Searches for one Food that no stored source covers, and stores what it finds:
 * - a branded or restaurant Food: one web search for the brand's own facts, else a third-party site's, and
 *   Open Food Facts for a packaged (branded) one, asked at the same time since it is free;
 * - a generic Food (the databases had nothing): an unofficial search, snippets only.
 * The brand's own facts win; then Open Food Facts; then a third-party site. Unofficial facts are used only when
 * credible against the Estimate (otherwise stored unshared, waiting for a second User's source to agree).
 */
async function findSource(
  deps: { db: Db; model: ModelPort; packagedFoods?: PackagedFoodPort; userId?: number },
  estimate: FoodEntryEstimate,
): Promise<OfficialSource | null> {
  const { db, model, userId } = deps;
  const name = estimate.name;
  const brandFood = isBrandFood(estimate);
  const [facts, packaged] = await Promise.all([
    search(model, name, brandFood ? "fallback" : "only"),
    estimate.kind === "branded" && deps.packagedFoods ? lookUpPackaged(deps.packagedFoods, name) : null,
  ]);
  if (facts && !facts.unofficial && brandFood) {
    // A search result is untrusted: facts far from the model's own Estimate are used for this User only,
    // until a second User's search agrees (shared-sources.ts). Without a User there is no one to give them to.
    const credible = isCredibleSearch(facts, estimate);
    if (!credible && userId === undefined && !packaged) return null;
    // Stored either way, since they are a brand's own facts; but a search can
    // turn up a related Food (the burger for "Big Mac Meal"), which mustn't
    // stand in for the one eaten.
    const { brand, product, unofficial: _, ...rest } = facts;
    const source = !credible && userId === undefined ? null : await save(db, { ...rest, ...foodNames(brand, product), retrievedAt: new Date() }, { userId, credible });
    if (source && isSameFood(name, { fullName: source.foodName, product: source.product })) return source;
    // A related Food's page is no answer, but a packaged match may still be.
    if (!packaged) return null;
  }
  const candidates: UnofficialRecord[] = [];
  if (packaged) candidates.push(fromPackagedFood(packaged));
  if (facts && (facts.unofficial || !brandFood) && (brandFood || isAskedFood(name, facts.product))) candidates.push(fromUnofficialFacts(facts, brandFood ? null : name));
  for (const record of candidates) {
    if (!record.site) continue; // No https site to name, so nothing the User could check.
    // Judged as eaten: the facts scaled to the Food Entry, against the Estimate.
    const eaten = fromOfficialSource({ ...record, ...defaults(record), id: "", kind: "unofficial" }, estimate);
    // A stated weight can only be scaled by a serving whose weight is known.
    if (eaten === null || !scalesToWeight(record, estimate)) continue;
    const credible = isCredible(eaten.calories, estimateCalories(estimate));
    if (!credible && userId === undefined) continue;
    const source = await save(db, record, { userId, credible });
    // Unshared facts wait for a second User's source to agree and are used by no one meanwhile.
    if (source && (credible || source.shared) && isSameFood(name, { fullName: source.foodName, product: source.product })) return source;
  }
  return null;
}

/** A stated weight can only be scaled by a per 100 g source or a serving whose weight is known, in grams. */
function scalesToWeight(source: { basis?: "serving" | "per_100"; servingSize?: { unit: "g" | "ml" } | null }, estimate: FoodEntryEstimate): boolean {
  return gramsOf(estimate) === null || source.basis === "per_100" || source.servingSize?.unit === "g";
}

/** Whether a site's product name is the Food asked for: it has all the asked words, and not many more ("laksa instant noodle cup" is not "laksa"). */
function isAskedFood(name: string, product: string): boolean {
  const asked = nameWords(name).map(singular);
  const found = nameWords(product).map(singular);
  return asked.length > 0 && asked.every((word) => found.includes(word)) && found.length <= asked.length + 2;
}

type UnofficialRecord = Parameters<typeof saveOfficialSource>[1];

/** The parts of a stored source a record lacks until it is saved, so a candidate can be scaled and judged before it is stored. */
function defaults(record: UnofficialRecord): Pick<OfficialSource, "basis" | "servingSize" | "shared" | "review" | "contributedBy" | "entryName" | "nearMatch" | "portion" | "site"> {
  return { basis: record.basis ?? "serving", servingSize: record.servingSize ?? null, shared: true, review: "none", contributedBy: null, entryName: null, nearMatch: false, portion: null, site: record.site ?? null };
}

/** A third-party site's facts, as a source to store. A generic Food is stored under the name it was looked up by. */
function fromUnofficialFacts(facts: OfficialFacts, genericName: string | null): UnofficialRecord {
  const { brand, product, unofficial: _, ...rest } = facts;
  const names = genericName === null ? foodNames(brand, product) : { foodName: genericName, product: genericName };
  return { ...rest, ...names, kind: "unofficial", site: siteName(facts.url) ?? "", servingSize: servingWeight(facts.serving), retrievedAt: new Date() };
}

/** The weight a site's serving wording states ("1 plate (350 g)"), so a stated weight can scale it; null when it states none. */
function servingWeight(serving: string): { amount: number; unit: "g" | "ml" } | null {
  // One weight, for the whole serving: "2 pieces (30 g each)" or "3 x 25 g" says a weight per piece instead.
  const weights = [...serving.matchAll(/(\d+(?:\.\d+)?)\s*(g|ml)\b/gi)];
  if (weights.length !== 1 || /\b(each|per)\b|\dx\b|\bx\s*\d|×/i.test(serving)) return null;
  const match = weights[0]!;
  const amount = Number(match[1]);
  return match && amount > 0 ? { amount, unit: match[2]!.toLowerCase() as "g" | "ml" } : null;
}

function fromPackagedFood(facts: PackagedFoodFacts): UnofficialRecord {
  const { brand, product, ...rest } = facts;
  return { ...rest, ...foodNames(brand, product), kind: "unofficial", site: siteName(facts.url) ?? "", retrievedAt: new Date() };
}

/** Branded and restaurant Foods have a brand's own facts to search for; generic ones don't. */
function isBrandFood(estimate: FoodEntryEstimate): boolean {
  return estimate.kind === "branded" || estimate.kind === "restaurant";
}

/** A failed or slow lookup is no match, so the Food goes on to the next step. */
async function lookUpPackaged(port: PackagedFoodPort, name: string): Promise<PackagedFoodFacts | null> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`timed out after ${PACKAGED_LOOKUP_TIMEOUT_MS} ms`);
        abort.abort(error);
        reject(error);
      }, PACKAGED_LOOKUP_TIMEOUT_MS);
    });
    const found = await Promise.race([port.lookUp({ name, signal: abort.signal }), timeout]);
    return found && withinCaps(found) && safeUrl(found.url) !== null && siteName(found.url) !== null ? found : null;
  } catch (error) {
    console.warn(`Open Food Facts lookup failed for ${name}: ${error instanceof Error ? error.message : error}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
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

/** Foods eaten in a countable number of servings as sold; anything else can't be scaled from a source's serving. */
function canHaveSource(estimate: FoodEntryEstimate): boolean {
  return servingsOf(estimate) !== null;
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
async function search(model: ModelPort, name: string, unofficial: "fallback" | "only"): Promise<OfficialFacts | null> {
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
    facts = await Promise.race([model.findOfficialFacts({ name, signal: abort.signal, unofficial }), timeout]);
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
async function lookUp(db: Db, name: string, userId: number | undefined, brandFood: boolean): Promise<OfficialSource | null> {
  try {
    // Label photos are per serving like a brand's own facts; the newest wins, then the order of ADR-0001.
    // The User's own sources that aren't shared yet count for them.
    // A Known Source brand's menu name can be longer than the name said ("GYG chicken burrito"), when only one item fits it.
    // An unofficial source ranks below them all, whatever its date (ADR-0002); a generic Food's databases were asked before.
    return await findOfficialSource(db, name, brandFood ? ["brand", "label_photo", "unofficial"] : ["unofficial"], userId, { subName: true });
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
async function save(db: Db, source: UnofficialRecord, contributor: { userId?: number; credible: boolean }): Promise<OfficialSource | null> {
  const kind = source.kind ?? "brand";
  try {
    // Facts already stored (e.g. a related Food found again) aren't stored twice.
    const stored = await findOfficialSource(db, source.foodName, [kind], contributor.userId, { ownUnconfirmed: true });
    if (stored && isSameFacts(stored, source)) {
      // The viewer's own source that waited for confirmation, found credible now: shared like a credible first contribution.
      if (!stored.shared && stored.review === "none" && contributor.credible && stored.contributedBy === contributor.userId) {
        await shareSources(db, [stored.id]);
        return { ...stored, shared: true };
      }
      return stored;
    }
    // A search made with no User behind it (no one to credit) is shared only if credible, as before.
    if (contributor.userId === undefined) return await saveOfficialSource(db, source);
    return await contributeSource(db, source, { userId: contributor.userId, credible: contributor.credible });
  } catch (error) {
    console.error(`Saving the source for ${source.foodName} failed`, error);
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

function isSameFacts(source: OfficialSource, facts: { url: string | null; serving: string; calories: number | null } & Macros): boolean {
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
const UNSCALABLE_FACTS = "📏 the source has no serving size, so I couldn't scale it";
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
