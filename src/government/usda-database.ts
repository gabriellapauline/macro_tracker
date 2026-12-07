import { singular } from "../core/food-names.ts";
import type { GovernmentFacts } from "../core/government-database-port.ts";

/**
 * USDA FoodData Central's food search
 * (https://app.swaggerhub.com/apis/fdcnal/food-data_central_api). Only the
 * generic data types are searched (Foundation and SR Legacy): branded
 * products are the brand's own Official Sources, not a government's. Their
 * nutrients are per 100 g.
 */

const SEARCH_URL = "https://api.nal.usda.gov/fdc/v1/foods/search";
/** Results looked at: the search ranks by text relevance, which is poor for plain names ("apple" finds croissants first). */
const PAGE_SIZE = 50;

/** FoodData Central nutrient numbers. Foundation foods give energy as Atwater factors (957, 958) rather than 208. */
const PROTEIN = "203";
const FAT = "204";
const CARBOHYDRATE = "205";
const ENERGY = ["208", "958", "957"];

type SearchedFood = {
  fdcId: number;
  description: string;
  foodNutrients?: { nutrientNumber?: string; unitName?: string; value?: number }[];
};

/** A lookup in one government database, for the Food called `name`; null when it has no matching entry. */
export interface DatabaseLookup {
  find(input: { name: string; signal?: AbortSignal }): Promise<GovernmentFacts | null>;
}

export function createUsdaDatabase(options: { apiKey: string; fetch?: typeof globalThis.fetch }): DatabaseLookup {
  const fetchJson = options.fetch ?? globalThis.fetch;
  return {
    async find({ name, signal }) {
      const url = new URL(SEARCH_URL);
      url.searchParams.set("query", name);
      url.searchParams.set("dataType", "Foundation,SR Legacy");
      url.searchParams.set("pageSize", String(PAGE_SIZE));
      // In a header, so the key doesn't end up in logs of the URL.
      const response = await fetchJson(url, { headers: { "X-Api-Key": options.apiKey }, signal });
      if (!response.ok) throw new Error(`USDA FoodData Central answered ${response.status}`);
      const { foods } = (await response.json()) as { foods?: SearchedFood[] };
      // Only the best match: if it lacks Macros, a worse match must not stand in for it.
      const best = rank(name, foods ?? [])[0];
      return best ? toFacts(best) : null;
    },
  };
}

/** Words that make a food a different thing from the plain Food when the name doesn't say them. */
const PROCESSED = new Set([
  "dried", "dehydrated", "babyfood", "juice", "powder", "flour", "mix", "canned", "frozen", "puffed", "substitute",
  // Variants and parts of a Food that the plain name doesn't mean ("milk" isn't human milk).
  "human", "yolk", "goat", "sheep", "imitation", "infant", "formula",
]);
/** "white" is a part of an egg but only a colour of rice, bread and potatoes. */
const EGG_PARTS = new Set(["white"]);

const COOKED = new Set(["cooked", "boiled", "steamed"]);
/** Foods eaten cooked, whose raw facts differ a lot: with other Foods (tomato, spinach) raw is the plain form. */
const EATEN_COOKED = new Set([
  "rice", "pasta", "spaghetti", "macaroni", "noodle", "quinoa", "potato", "egg", "bean", "lentil", "chickpea",
  "chicken", "beef", "pork", "lamb", "turkey", "duck", "fish", "salmon", "tuna", "shrimp", "prawn",
]);
const RAW = new Set(["raw", "uncooked"]);

/**
 * The foods that are the named Food, best first. A food is the named Food
 * when every word of the name is in its description and its first part (up
 * to the comma, USDA's head noun: "Apples" in "Apples, raw") has only words
 * from the name (or is a category like "Fish" and the next part has only
 * words from the name: "Fish, salmon, ..."). Among those, no processed forms ("dried") the name didn't
 * ask for come first; then, for Foods eaten cooked (rice, chicken, egg) when the
 * name doesn't say raw or cooked, cooked before raw (raw rice has about three
 * times the Calories per gram); then fewer extra
 * words; ties keep the search's order.
 */
function rank(name: string, foods: SearchedFood[]): SearchedFood[] {
  const wanted = new Set(words(name));
  if (wanted.size === 0) return [];
  const matching = foods
    .map((food, order) => ({ food, order, ...describe(food.description, wanted) }))
    .filter((candidate) => candidate.matches);
  const nameSaysState = [...wanted].some((word) => RAW.has(word) || COOKED.has(word));
  const eatenCooked = [...wanted].some((word) => EATEN_COOKED.has(word));
  // The state the name didn't ask for is the less likely one: cooked for most Foods, raw for those eaten cooked.
  const statePenalty = (candidate: { raw: boolean; cooked: boolean }) =>
    nameSaysState ? 0 : Number(eatenCooked ? candidate.raw : candidate.cooked);
  return matching
    .sort((a, b) => a.processed - b.processed || statePenalty(a) - statePenalty(b) || a.extra - b.extra || a.order - b.order)
    .map((candidate) => candidate.food);
}

/** USDA files some Foods under a category: "Fish, salmon, Atlantic, raw", "Nuts, almonds". */
const CATEGORY_HEADS = new Set(["fish", "crustacean", "mollusk", "nut", "seed", "cereal", "legume"]);

function describe(description: string, wanted: Set<string>) {
  const [first, second] = description.split(",");
  const head = words(first!);
  const named = (parts: string[]) => parts.length > 0 && parts.every((word) => wanted.has(word));
  const all = new Set(words(description));
  // The head names the Food, or is its category and the next part names it.
  const isTheFood = named(head) || (CATEGORY_HEADS.has(head.join(" ")) && named(words(second ?? "")));
  const matches = isTheFood && [...wanted].every((word) => all.has(word));
  const extra = [...all].filter((word) => !wanted.has(word)).length;
  const isEgg = head.includes("egg");
  const processed = [...all].filter(
    (word) => (PROCESSED.has(word) || (isEgg && EGG_PARTS.has(word))) && !wanted.has(word),
  ).length;
  const cooked = [...all].some((word) => COOKED.has(word));
  const raw = [...all].some((word) => RAW.has(word));
  return { matches, extra, processed, cooked, raw };
}

/** Lower-case words with plurals folded ("Apples" and "apple" are the same word). */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(singular);
}

function toFacts(food: SearchedFood): GovernmentFacts | null {
  const nutrient = (number: string) => food.foodNutrients?.find((n) => n.nutrientNumber === number);
  const amount = (number: string) => nutrient(number)?.value;
  // Energy is only taken as kcal; a value in kJ would be about four times too high.
  const kcal = (number: string) => (nutrient(number)?.unitName?.toUpperCase() === "KCAL" ? amount(number) : undefined);
  const protein = amount(PROTEIN);
  const fat = amount(FAT);
  const carbohydrate = amount(CARBOHYDRATE);
  if (typeof protein !== "number" || typeof fat !== "number" || typeof carbohydrate !== "number") return null;
  const calories = ENERGY.map(kcal).find((value): value is number => typeof value === "number") ?? null;
  return {
    database: "usda",
    description: food.description,
    protein,
    carbohydrate,
    fat,
    calories,
    url: `https://fdc.nal.usda.gov/food-details/${food.fdcId}/nutrients`,
  };
}
