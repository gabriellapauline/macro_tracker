import type { FoodEntry } from "./meal-store.ts";
import type { Macros, Nutrition } from "./nutrition.ts";

/** Everything the bot says to a User lives here, so wording changes stay in one file. */

/** Telegram rejects messages longer than this. */
export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;

export const COMMAND_HINT = 'Tell me what you ate, e.g. "2 eggs and toast", and I\'ll log it.';
export const NO_FOOD_FOUND = 'I couldn\'t find any food in that. Tell me what you ate, e.g. "2 eggs and toast".';
export const NO_FOOD_IN_PHOTO =
  'I couldn\'t see any food in that photo. Send a photo of your food, or tell me what you ate, e.g. "2 eggs and toast".';
export const ALBUM_FIRST_PHOTO_ONLY =
  "I only looked at the first photo of that album. To log more food, send it in its own message.";
export const IMPLAUSIBLE_NUTRITION =
  "I couldn't work out the nutrition for that, so I didn't log it. Please try describing it differently.";
export const TOO_MANY_FOODS =
  "That's too many foods for one message, so I didn't log it. Please send it as a few smaller messages.";

/** The User has made all of today's model calls; they come back at their midnight. */
export function modelLimitReached(limit: number, timeZone: string): string {
  if (limit === 0) return "AI requests are turned off, so I couldn't handle that message.";
  return (
    `You've used all ${limit} of today's AI requests, so I couldn't handle that message. ` +
    `They reset at midnight (00:00 ${timeZone} time).`
  );
}

/** The "Logged:" block listing each Food Entry of a Meal. */
export function loggedFoodEntries(foodEntries: FoodEntry[]): string {
  return [
    "Logged:",
    ...foodEntries.map(
      (entry) =>
        `• ${entry.name} (${entry.quantity}): ${formatNutrition(entry)} (estimate${entry.assumption ? `, ${entry.assumption}` : ""})`,
    ),
  ].join("\n");
}

export function dayTotalLine(total: Nutrition): string {
  return `Day total: ${formatNutrition(total)}`;
}

/** e.g. "30p 80c 20f · 620 kcal" */
export function formatNutrition(n: Nutrition): string {
  return `${formatMacros(n)} · ${Math.round(n.calories)} kcal`;
}

function formatMacros(m: Macros): string {
  return `${Math.round(m.protein)}p ${Math.round(m.carbohydrate)}c ${Math.round(m.fat)}f`;
}
