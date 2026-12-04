import type { Macros } from "./nutrition.ts";

/**
 * The only door to an AI model. Every model-backed operation the bot needs is
 * a method here, so any one of them can move to a different model later.
 */
export interface ModelPort {
  /** Split a Meal description into Food Entries, each an Estimate. Empty if it isn't food. */
  splitMeal(input: { text: string }): Promise<FoodEntryEstimate[]>;
  /**
   * Search the web for the brand's or restaurant's own published Nutrition
   * Facts for a Food, per serving as sold. Null when no Official Source turns
   * up. The URL is always one the search returned, never one the model wrote.
   * `signal` aborts the search, e.g. when it takes too long.
   */
  findOfficialFacts(input: { name: string; signal?: AbortSignal }): Promise<OfficialFacts | null>;
}

/** One Food Entry as the model estimates it, before it is logged. */
export type FoodEntryEstimate = Macros & {
  name: string;
  /** Human-readable quantity, e.g. "1 plate" or "330 ml". */
  quantity: string;
  /** Calories, or null when the model can't say; then 4/4/9 applies. */
  calories: number | null;
  /** Only branded and restaurant Foods have a brand's own Nutrition Facts to look up. Generic when absent. */
  kind?: FoodKind;
  /** How many servings as sold (one bar, one can, one burger) were eaten, e.g. 2 or 0.5. One when absent. */
  servings?: number | null;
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
