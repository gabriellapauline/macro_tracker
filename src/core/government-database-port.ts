import type { Macros } from "./nutrition.ts";

/**
 * The only door to the government food databases: Singapore's HPB and USDA
 * FoodData Central. Unlike the model port it is free to call, so it is not
 * counted against a User's daily limit.
 */
export interface GovernmentDatabasePort {
  /**
   * What each database has for a generic Food, e.g. "apple": at most one entry
   * per database, the entry that best matches the name. Empty when none has it.
   * A database that is down or not configured is left out rather than failing
   * the lookup. `signal` aborts the lookup, e.g. when it takes too long.
   */
  lookUp(input: { name: string; signal?: AbortSignal }): Promise<GovernmentFacts[]>;
}

export type GovernmentDatabase = "hpb" | "usda";

/** A government database's Nutrition Facts for 100 g of a Food. */
export type GovernmentFacts = Macros & {
  database: GovernmentDatabase;
  /** The database's name for the Food, e.g. "Apples, raw, with skin". */
  description: string;
  /** Calories per 100 g, or null when the database doesn't give them; then 4/4/9 applies. */
  calories: number | null;
  /** A link to the Food's entry in the database. */
  url: string;
  /** True when the entry matched only once the name's descriptive words were dropped ("soft boiled egg" -> "Egg, whole, cooked, hard-boiled"). */
  nearMatch?: boolean;
  /** The database's common portion of the Food, e.g. "1 large = 50 g": the weight of one, and what it is called. */
  portion?: { grams: number; label: string };
};
