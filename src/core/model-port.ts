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
  /**
   * Read a User's reply to an Edit as a new portion of the Food Entry, e.g.
   * "300g" after "1 plate". Only asked for replies the bot can't work out itself.
   */
  readPortion(input: { foodEntry: { name: string; quantity: string }; reply: string }): Promise<PortionReading>;
}

/**
 * A reply to an Edit, as the model reads it: a new portion, with the factor its
 * Macros and Calories scale by; a change to the nutrition instead; or neither.
 */
export type PortionReading =
  | { kind: "portion"; /** e.g. "300 g" */ quantity: string; scale: number }
  | { kind: "nutrition" }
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
};
