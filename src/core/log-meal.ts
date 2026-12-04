import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { dayOf } from "./days.ts";
import { dayTotal, type FoodEntry, saveMeal } from "./meal-store.ts";
import type { FoodEntryEstimate, MealImage, ModelPort } from "./model-port.ts";
import { caloriesFromMacros } from "./nutrition.ts";
import {
  dayTotalLine,
  IMPLAUSIBLE_NUTRITION,
  loggedFoodEntries,
  NO_FOOD_FOUND,
  NO_FOOD_IN_PHOTO,
  TELEGRAM_MAX_MESSAGE_LENGTH,
  TOO_MANY_FOODS,
} from "./replies.ts";
import { ensureUser } from "./users.ts";

/** Room kept for the Day total line, which is only known after saving. */
const DAY_TOTAL_RESERVE = 100;

type MealToLog = { userId: number; text: string; image?: MealImage; now: Date };

/** Turns a Meal, described in text or shown in a photo, into logged Food Entries and a reply. */
export async function logMeal(deps: { db: Db; model: ModelPort }, meal: MealToLog): Promise<Reply[]> {
  return (await tryLogMeal(deps, meal)).replies;
}

/** As `logMeal`, also saying whether the Meal was logged (rather than refused). */
export async function tryLogMeal(
  deps: { db: Db; model: ModelPort },
  meal: MealToLog,
): Promise<{ replies: Reply[]; logged: boolean }> {
  const { db, model } = deps;
  const estimates = await model.splitMeal(meal.image ? { text: meal.text, image: meal.image } : { text: meal.text });
  if (estimates.length === 0) return { replies: [{ text: meal.image ? NO_FOOD_IN_PHOTO : NO_FOOD_FOUND }], logged: false };
  // Assumptions are only asked for on photos; a text Meal says what was eaten.
  const foodEntries = estimates.map((e) => toFoodEntry(meal.image ? e : { ...e, assumption: null }));
  if (!foodEntries.every(isPlausible)) return { replies: [{ text: IMPLAUSIBLE_NUTRITION }], logged: false };

  const logged = loggedFoodEntries(foodEntries);
  if (logged.length > TELEGRAM_MAX_MESSAGE_LENGTH - DAY_TOTAL_RESERVE) return { replies: [{ text: TOO_MANY_FOODS }], logged: false };

  const user = await ensureUser(db, meal.userId);
  const day = dayOf(meal.now, user.timeZone);
  await saveMeal(db, { userId: user.id, day, receivedAt: meal.now, foodEntries });
  const total = await dayTotal(db, user.id, day);

  return { replies: [{ text: `${logged}\n\n${dayTotalLine(total)}` }], logged: true };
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
