import type { Macros, Nutrition } from "./nutrition.ts";

/**
 * The only door to an AI model. Every model-backed operation the bot needs is
 * a method here, so any one of them can move to a different model later.
 */
export interface ModelPort {
  /**
   * Read a message: a Meal to split into Food Entries (each an Estimate), a
   * question about the nutrition of some Foods, or neither. One call tells
   * them apart, so a question costs no more than a Meal.
   * The message is a text description, or a photo of the food with its caption
   * as `text` ("" when there is no caption).
   */
  splitMeal(input: { text: string; image?: MealImage }): Promise<MealReading>;
  /**
   * Read a User's reply to an Edit: every change it asks for about the tapped
   * Food Entry or its Meal, in one call. Every Edit is read here first; the
   * bot's own readers only stand in when this can't be called.
   */
  readEdit(input: EditRequest): Promise<EditReading>;
  /**
   * Search the web for the brand's or restaurant's own published Nutrition
   * Facts for a Food, per serving as sold. Null when no Official Source turns
   * up. The URL is always one the search returned, never one the model wrote.
   * `signal` aborts the search, e.g. when it takes too long.
   *
   * `unofficial` lets one search also answer with a third-party nutrition site
   * (ADR-0002), marked `unofficial` on the result:
   * - "fallback": the brand's own facts when found, else a third-party site's
   *   (a search that may open pages, as without it);
   * - "only": a third-party site's facts from search snippets alone, with no page
   *   opened, for a Food that has no brand's own facts to find.
   * Without it a third-party site is never returned.
   */
  findOfficialFacts(input: { name: string; signal?: AbortSignal; unofficial?: "fallback" | "only" }): Promise<OfficialFacts | null>;
  /**
   * Read a photo of a packaging nutrition label into its Nutrition Facts per
   * serving, and the product's name when the packaging shows it. Null when the
   * photo doesn't show a readable nutrition label (e.g. it shows food).
   * `text` is the photo's caption ("" when there is none); it may name the product.
   */
  readLabel(input: { image: MealImage; text: string }): Promise<LabelReading | null>;
}

/** What a nutrition label photo says, per serving as the label states it. */
export type LabelReading = Macros & {
  /** The brand, e.g. "Quest", or null when the photo doesn't show one. */
  brand: string | null;
  /** The product's name without the brand, e.g. "Chocolate Chip Cookie Dough Protein Bar", or null when not shown. */
  product: string | null;
  /** The serving the facts are for as the label words it, e.g. "1 bar (60 g)", or "100 g" for per 100 g facts. */
  serving: string;
  /**
   * What the Nutrition Facts are given per: one serving, or 100 g (or 100 ml).
   * A label with both columns is read per serving.
   */
  basis: "serving" | "per_100";
  /** How much one serving weighs, when the label says; null when it doesn't. */
  servingSize: number | null;
  servingUnit: "g" | "ml";
  /** Grams of fibre, sugar alcohol and alcohol on that basis, when the label states them; they explain Calories that differ from 4/4/9. */
  fibre?: number | null;
  sugarAlcohol?: number | null;
  alcohol?: number | null;
  /** Calories on that basis, or null when the label doesn't give them; then 4/4/9 applies. */
  calories: number | null;
};

/**
 * What a message is, as the model reads it. A question carries the Foods it is
 * about, each as an Estimate of the quantity asked about (or a typical serving).
 */
export type MealReading =
  | { kind: "meal"; foodEntries: FoodEntryEstimate[] }
  | { kind: "question"; foodEntries: FoodEntryEstimate[] }
  | { kind: "other" };

/**
 * The nutrition a User stated in a reply to an Edit, for the Food Entry as logged.
 * Only what the User gave is present: "30g protein" is `{ protein: 30 }`.
 */
export type NutritionFix = Partial<Nutrition>;

/** What the model is given to read an Edit. */
export type EditRequest = {
  /** The Food Entry whose Edit button was tapped. */
  foodEntry: Nutrition & {
    name: string;
    quantity: string;
    /** Where its numbers come from. */
    source: "official" | "unofficial" | "label_photo" | "nutrition_correction" | "estimate" | "imported";
  };
  /** The names of the other Food Entries of its Meal. */
  otherFoodEntries: string[];
  /** The Day the Meal belongs to, as YYYY-MM-DD. */
  mealDay: string;
  /** The User's today, as YYYY-MM-DD, so "yesterday" can be worked out. */
  today: string;
  /** The User's reply. */
  text: string;
};

/** Which Food Entry an Edit's delete or move is about. */
export type EditTarget =
  /** The tapped Food Entry. */
  | { target: "foodEntry" }
  /** Its whole Meal. */
  | { target: "meal" }
  /** Another Food Entry of the same Meal, named in the reply, e.g. "remove the coke". */
  | { target: "named"; name: string };

/** One change an Edit asks for. */
export type EditChange =
  /** A new portion, with the factor its Macros and Calories scale by. */
  | { kind: "portion"; /** e.g. "300 g" */ quantity: string; scale: number }
  /** A change to the Food's Nutrition Facts, for the Food Entry as logged. */
  | { kind: "nutrition"; facts: NutritionFix }
  /** Either of the two being possible (e.g. "30g" for a bar), so the User must say which. */
  | { kind: "ambiguous"; portion: { quantity: string; scale: number }; facts: NutritionFix }
  /**
   * The Food Entry is other Foods, each estimated as for a new Meal. A single Food is
   * estimated for the tapped Food Entry's quantity; a new quantity is a portion change.
   */
  | { kind: "food"; foods: FoodEntryEstimate[] }
  /** The signed change to the Macros and Calories from a change to how the Food was made (e.g. +15 g fat, +135 kcal), with the correction's wording. Added to the numbers the Food Entry ends up with. */
  | ({ kind: "preparation"; wording: string } & Nutrition)
  | { kind: "note"; text: string }
  | ({ kind: "delete" } & EditTarget)
  /** Forgotten Foods, as a Meal's would be read. */
  | { kind: "add"; foodEntries: FoodEntryEstimate[] }
  /** The Meal (or one Food Entry of it) was on another Day, as YYYY-MM-DD. */
  | ({ kind: "move"; day: string } & EditTarget);

/** A reply to an Edit as the model reads it: its changes, in the order the reply gives them, or nothing usable. */
export type EditReading = { kind: "changes"; changes: EditChange[] } | { kind: "unclear" };

/**
 * A photo of food. The bot only passes it to the model and never stores it
 * (ADR-0001); what the model provider keeps is up to its own terms.
 */
export type MealImage = { data: Uint8Array; mimeType: "image/jpeg" | "image/png" | "image/gif" | "image/webp" };

/** One Food Entry as the model estimates it, before it is logged. */
export type FoodEntryEstimate = Macros & {
  name: string;
  /** Human-readable quantity, e.g. "1 plate" or "330 ml". */
  quantity: string;
  /** Calories, or null when the model can't say; then 4/4/9 applies. */
  calories: number | null;
  /** What the Estimate assumes that the Meal didn't say, e.g. "assumed 1 standard hawker plate". */
  assumption?: string | null;
  /** Only branded and restaurant Foods have a brand's own Nutrition Facts to look up. Generic when absent. */
  kind?: FoodKind;
  /** How many servings as sold (one bar, one can, one burger) were eaten, e.g. 2 or 0.5. One when absent. */
  servings?: number | null;
  /**
   * The weight in grams of the whole quantity eaten, for generic Foods, so a
   * government database's per-100 g facts can be scaled to it. Null or absent when unknown.
   */
  grams?: number | null;
  /**
   * The weight in grams of one typical serving (one egg, one apple, one bowl) of a generic Food, for when
   * `grams` is null and the government database has no common portion of its own. Null or absent when unknown.
   */
  typicalServingGrams?: number | null;
};

export type FoodKind = "generic" | "branded" | "restaurant";

/** A brand's or restaurant's published Nutrition Facts for one serving as sold. */
export type OfficialFacts = Macros & {
  /** The brand or restaurant, e.g. "McDonald's". */
  brand: string;
  /** The Food's name without the brand, as the source gives it, e.g. "Big Mac". */
  product: string;
  /** The serving the facts are for, e.g. "1 burger (219 g)". */
  serving: string;
  /** Calories per serving, or null when the source doesn't give them; then 4/4/9 applies. */
  calories: number | null;
  url: string;
  /** True for a third-party site's facts (an Unofficial Source, ADR-0002); absent for the brand's own. */
  unofficial?: boolean;
};
