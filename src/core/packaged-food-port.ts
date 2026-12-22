import type { Macros } from "./nutrition.ts";

/**
 * The only door to a free, crowd-sourced database of packaged foods (Open Food
 * Facts). Like the government databases it costs nothing to call, so it is not
 * counted against a User's daily limit. What it returns is an Unofficial Source (ADR-0002).
 */
export interface PackagedFoodPort {
  /**
   * The database's best match for a packaged Food, or null when it has none.
   * A database that is down is an error the caller treats as "no match".
   * `signal` aborts the lookup, e.g. when it takes too long.
   */
  lookUp(input: { name: string; signal?: AbortSignal }): Promise<PackagedFoodFacts | null>;
}

/** A packaged Food's Nutrition Facts, per serving when the database states the serving's weight, else per 100 g. */
export type PackagedFoodFacts = Macros & {
  /** The brand as the database spells it, "" when it has none. */
  brand: string;
  /** The product's name as the database gives it. */
  product: string;
  /** The serving the facts are for, e.g. "1 serving (30 g)" or "100 g". */
  serving: string;
  basis: "serving" | "per_100";
  /** How much one serving weighs, when the database says. */
  servingSize: { amount: number; unit: "g" | "ml" } | null;
  /** Calories on that basis, or null when the database doesn't give them. */
  calories: number | null;
  /** A link to the product's page. */
  url: string;
};
