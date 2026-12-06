import type { Macros } from "./nutrition.ts";

/**
 * The only door to an AI model. Every model-backed operation the bot needs is
 * a method here, so any one of them can move to a different model later.
 */
export interface ModelPort {
  /**
   * Split a Meal into Food Entries, each an Estimate. Empty if it isn't food.
   * The Meal is a text description, or a photo of the food with its caption
   * as `text` ("" when there is no caption).
   */
  splitMeal(input: { text: string; image?: MealImage }): Promise<FoodEntryEstimate[]>;
}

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
};
