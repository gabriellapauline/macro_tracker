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

/** e.g. "30p 80c 20f · 620 kcal" */
export function formatNutrition(n: Nutrition): string {
  return `${formatMacros(n)} · ${Math.round(n.calories)} kcal`;
}

function formatMacros(m: Macros): string {
  return `${Math.round(m.protein)}p ${Math.round(m.carbohydrate)}c ${Math.round(m.fat)}f`;
}

// Editing a Food Entry

export function editButtonLabel(foodEntryName: string): string {
  return `Edit ${foodEntryName}`;
}

export function editPrompt(entry: { name: string; quantity: string }): string {
  return [
    `What should I change in ${entry.name} (${entry.quantity})?`,
    'Send a new portion, like "300g", "2 plates" or "half".',
    'Or send "delete" to remove it, or "delete the whole meal".',
  ].join("\n");
}

export const FOOD_ENTRY_NOT_FOUND = "I couldn't find that food. It may have been deleted already.";
export const EDIT_CANCELLED = "OK, nothing changed.";
export const EDIT_EXPIRED = "That edit has expired, so nothing changed. Tap Edit again to change the food.";
export const TAP_EDIT_FIRST = "To change or delete a logged food, tap Edit under it first.";

export function portionUpdated(entry: { name: string; quantity: string } & Nutrition): string {
  return `Updated the portion of ${entry.name} to ${entry.quantity}: ${formatNutrition(entry)}`;
}

export function portionNotUnderstood(foodEntryName: string): string {
  return `I couldn't work out a new portion from that, so I left ${foodEntryName} as it was. Tap Edit to try again, e.g. "300g" or "half". If you meant to log a new meal, send it again.`;
}

export function nutritionCorrectionNotYet(foodEntryName: string): string {
  return `That sounds like a change to the nutrition, which I can't make yet, so I left ${foodEntryName} as it was. I can change its portion (e.g. "300g") or delete it.`;
}

export function foodEntryDeleted(entry: { name: string; quantity: string }): string {
  return `Deleted ${entry.name} (${entry.quantity}).`;
}

export function mealDeleted(foodEntryNames: string[]): string {
  return `Deleted the whole meal: ${foodEntryNames.join(", ")}.`;
}

export function foodNotInMeal(named: string): string {
  return `I couldn't find "${shorten(named)}" in that meal, so nothing changed. Tap Edit on the food you want to change.`;
}

export function severalFoodsMatch(named: string): string {
  return `More than one food in that meal matches "${shorten(named)}", so nothing changed. Tap Edit on the one you want to change.`;
}

/** Keeps the User's own words short when echoing them back, so a reply stays within Telegram's limit. */
function shorten(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
