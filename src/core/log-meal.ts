import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import { editButton } from "./edit-food-entry.ts";
import { dayTotal, type FoodEntry, saveMeal } from "./meal-store.ts";
import type { FoodEntryEstimate, ModelPort } from "./model-port.ts";
import { caloriesFromMacros } from "./nutrition.ts";
import {
  dayTotalLine,
  IMPLAUSIBLE_NUTRITION,
  loggedFoodEntries,
  NO_FOOD_FOUND,
  TELEGRAM_MAX_MESSAGE_LENGTH,
  TOO_MANY_FOODS,
} from "./replies.ts";
import { ensureUser } from "./users.ts";

/** Room kept for the Day total line, which is only known after saving. */
const DAY_TOTAL_RESERVE = 100;

/**
 * Each Food Entry gets an Edit button, and Telegram rejects a reply with too
 * many (about 100). Refusing before saving means a rejected reply can't leave
 * a Meal logged that the User then sends again.
 */
const MAX_FOOD_ENTRIES = 50;

/** Turns a Meal described in text into logged Food Entries and a reply. */
export async function logTextMeal(
  deps: { db: Db; model: ModelPort },
  meal: { userId: number; text: string; now: Date },
): Promise<Reply[]> {
  const { db, model } = deps;
  const estimates = await model.splitMeal({ text: meal.text });
  if (estimates.length === 0) return [{ text: NO_FOOD_FOUND }];
  const foodEntries = estimates.map(toFoodEntry);
  if (!foodEntries.every(isPlausible)) return [{ text: IMPLAUSIBLE_NUTRITION }];

  const logged = loggedFoodEntries(foodEntries);
  if (logged.length > TELEGRAM_MAX_MESSAGE_LENGTH - DAY_TOTAL_RESERVE || foodEntries.length > MAX_FOOD_ENTRIES) {
    return [{ text: TOO_MANY_FOODS }];
  }

  const user = await ensureUser(db, meal.userId);
  const day = dayOf(meal.now, user.timeZone);
  const ids = await saveMeal(db, { userId: user.id, day, receivedAt: meal.now, foodEntries });
  const total = await dayTotal(db, user.id, day);

  return [
    {
      text: `${logged}\n\n${dayTotalLine(total)}`,
      buttons: foodEntries.map((entry, i) => [editButton({ id: ids[i]!, name: entry.name })]),
    },
  ];
}

/**
 * Rejects impossible model output: Macros and Calories must be real,
 * non-negative numbers. Checked after Calories are worked out, so 4/4/9 on
 * absurd Macros is caught too.
 */
function isPlausible(entry: FoodEntry): boolean {
  const values = [entry.protein, entry.carbohydrate, entry.fat, entry.calories];
  return values.every((v) => Number.isFinite(v) && v >= 0);
}

function toFoodEntry(estimate: FoodEntryEstimate): FoodEntry {
  return { ...estimate, calories: estimate.calories ?? caloriesFromMacros(estimate) };
}
