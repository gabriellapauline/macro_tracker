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
      for (const food of rank(name, foods ?? [])) {
        const facts = toFacts(food);
        if (facts) return facts;
      }
      return null;
    },
  };
}

/** Words that make a food a different thing from the plain Food when the name doesn't say them. */
const PROCESSED = new Set(["dried", "dehydrated", "babyfood", "juice", "powder", "flour", "mix", "canned", "frozen", "puffed", "substitute"]);

/**
 * The foods that are the named Food, best first. A food is the named Food
 * when every word of the name is in its description and its first part (up
 * to the comma, USDA's head noun: "Apples" in "Apples, raw") has only words
 * from the name. Among those, fewer extra words, and no processed forms
 * ("dried") the name didn't ask for, come first; ties keep the search's order.
 */
function rank(name: string, foods: SearchedFood[]): SearchedFood[] {
  const wanted = new Set(words(name));
  if (wanted.size === 0) return [];
  return foods
    .map((food, order) => ({ food, order, ...describe(food.description, wanted) }))
    .filter((candidate) => candidate.matches)
    .sort((a, b) => a.processed - b.processed || a.extra - b.extra || a.order - b.order)
    .map((candidate) => candidate.food);
}

function describe(description: string, wanted: Set<string>) {
  const head = words(description.split(",")[0]!);
  const all = new Set(words(description));
  const matches = head.length > 0 && head.every((word) => wanted.has(word)) && [...wanted].every((word) => all.has(word));
  const extra = [...all].filter((word) => !wanted.has(word)).length;
  const processed = [...all].filter((word) => PROCESSED.has(word) && !wanted.has(word)).length;
  return { matches, extra, processed };
}

/** Lower-case words with plurals folded ("Apples" and "apple" are the same word). */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(singular);
}

function singular(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes|oes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function toFacts(food: SearchedFood): GovernmentFacts | null {
  const amount = (number: string) => food.foodNutrients?.find((n) => n.nutrientNumber === number)?.value;
  const protein = amount(PROTEIN);
  const fat = amount(FAT);
  const carbohydrate = amount(CARBOHYDRATE);
  if (typeof protein !== "number" || typeof fat !== "number" || typeof carbohydrate !== "number") return null;
  const calories = ENERGY.map(amount).find((value): value is number => typeof value === "number") ?? null;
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
