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
   * Read a User's reply to an Edit as a new portion of the Food Entry, e.g.
   * "300g" after "1 plate". Only asked for replies the bot can't work out itself.
   */
  readPortion(input: { foodEntry: { name: string; quantity: string }; reply: string }): Promise<PortionReading>;
  /**
   * Search the web for the brand's or restaurant's own published Nutrition
   * Facts for a Food, per serving as sold. Null when no Official Source turns
   * up. The URL is always one the search returned, never one the model wrote.
   * `signal` aborts the search, e.g. when it takes too long.
   */
  findOfficialFacts(input: { name: string; signal?: AbortSignal }): Promise<OfficialFacts | null>;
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

/**
 * A reply to an Edit, as the model reads it: a new portion, with the factor its
 * Macros and Calories scale by; a change to the nutrition instead; both readings
 * being possible (e.g. "30g" for a bar), so the User must say which; or neither.
 */
export type PortionReading =
  | { kind: "portion"; /** e.g. "300 g" */ quantity: string; scale: number }
  | { kind: "nutrition"; facts: NutritionFix }
  | { kind: "ambiguous"; portion: { quantity: string; scale: number }; facts: NutritionFix }
  | { kind: "unclear" };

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
};
