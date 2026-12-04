import type { FoodEntry } from "./meal-store.ts";
import type { Macros, Nutrition } from "./nutrition.ts";

/** Everything the bot says to a User lives here, so wording changes stay in one file. */

/** Telegram rejects messages longer than this. */
export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;

export const COMMAND_HINT = 'Tell me what you ate, e.g. "2 eggs and toast", and I\'ll log it.';
export const NO_FOOD_FOUND = 'I couldn\'t find any food in that. Tell me what you ate, e.g. "2 eggs and toast".';
export const IMPLAUSIBLE_NUTRITION =
  "I couldn't work out the nutrition for that, so I didn't log it. Please try describing it differently.";
export const TOO_MANY_FOODS =
  "That's too many foods for one message, so I didn't log it. Please send it as a few smaller messages.";

export const TARGET_HOW_TO =
  "To set your Target, give protein, carbohydrate and fat in grams, and Calories if you like, e.g. /target 160p 250c 70f or /target 160p 250c 70f 2200 kcal.";

/** The "Logged:" block listing each Food Entry of a Meal. */
export function loggedFoodEntries(foodEntries: FoodEntry[]): string {
  return [
    "Logged:",
    ...foodEntries.map((entry) => `• ${entry.name} (${entry.quantity}): ${formatNutrition(entry)} (estimate)`),
  ].join("\n");
}

export function dayTotalLine(total: Nutrition): string {
  return `Day total: ${formatNutrition(total)}`;
}

/**
 * What is left of the Day's Target; negative once the User has eaten more than it.
 * Worked out from the rounded figures, so the Day total and Budget shown add up to the Target.
 */
export function budgetLine(target: Nutrition, total: Nutrition): string {
  const left = (key: keyof Nutrition) => Math.round(target[key]) - Math.round(total[key]);
  return `Budget: ${formatNutrition({
    protein: left("protein"),
    carbohydrate: left("carbohydrate"),
    fat: left("fat"),
    calories: left("calories"),
  })}`;
}

export function targetSet(day: string, target: Nutrition): string {
  return `Target set from today (${day}): ${formatNutrition(target)}. Earlier Days are unchanged.`;
}

/** e.g. "30p 80c 20f · 620 kcal" */
export function formatNutrition(n: Nutrition): string {
  return `${formatMacros(n)} · ${Math.round(n.calories)} kcal`;
}

function formatMacros(m: Macros): string {
  return `${Math.round(m.protein)}p ${Math.round(m.carbohydrate)}c ${Math.round(m.fat)}f`;
}
