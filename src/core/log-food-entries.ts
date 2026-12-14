import type { Db, Queryable } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { budgetLines } from "./budget.ts";
import { addDays, dayOf } from "./days.ts";
import { editButton } from "./edit-food-entry.ts";
import { reportButtons } from "./shared-sources.ts";
import { withinCaps } from "./nutrition.ts";
import { tellOnce } from "./nutrition-corrections.ts";
import { dayTotal, type FoodEntry, saveMeal, saveMealOnce } from "./meal-store.ts";
import {
  dayTotalLine,
  IMPLAUSIBLE_NUTRITION,
  loggedFoodEntries,
  TELEGRAM_MAX_MESSAGE_LENGTH,
  TOO_MANY_FOODS,
} from "./replies.ts";
import { ensureUser } from "./users.ts";

/**
 * Room kept for the Day total and Budget lines, which are only known after
 * saving. With 7-digit amounts both lines and their line breaks take about 110 characters.
 */
export const DAY_TOTAL_RESERVE = 150;

/**
 * Logs Food Entries as a Meal on the User's Day (or one `daysAgo`) and replies with them, the Day total and Budget.
 * Null when `claim` was refused.
 */
export async function logFoodEntries(
  deps: { db: Db },
  meal: {
    userId: number;
    foodEntries: FoodEntry[];
    now: Date;
    daysAgo?: number;
    /** Count `daysAgo` from this moment instead of `now`. */
    dayFrom?: Date;
    /**
     * Runs in the same transaction as the save; when it returns false, nothing
     * is logged and the result is null.
     */
    claim?: (tx: Queryable) => Promise<boolean>;
  },
): Promise<Reply[] | null> {
  const { db } = deps;
  const { foodEntries } = meal;
  const daysAgo = meal.daysAgo ?? 0;
  if (!foodEntries.every(isPlausible)) return [{ text: IMPLAUSIBLE_NUTRITION }];

  const user = await ensureUser(db, meal.userId);
  const day = addDays(dayOf(meal.dayFrom ?? meal.now, user.timeZone), -daysAgo);
  const pastDay = daysAgo > 0 ? { day, daysAgo } : undefined;

  const logged = loggedFoodEntries(foodEntries, pastDay, user.timeZone);
  if (logged.length > TELEGRAM_MAX_MESSAGE_LENGTH - DAY_TOTAL_RESERVE) {
    return [{ text: TOO_MANY_FOODS }];
  }

  const newMeal = { userId: user.id, day, receivedAt: meal.now, foodEntries };
  const ids = meal.claim ? await saveMealOnce(db, newMeal, meal.claim) : await saveMeal(db, newMeal);
  if (!ids) return null;
  try {
    await tellOnce(db, user.id, foodEntries.flatMap((e) => (e.supersededCorrectionId ? [e.supersededCorrectionId] : [])));
  } catch (error) {
    // The Meal is saved and claimed; failing now would leave the User without a reply. The notice is just shown again.
    console.error("Marking a Nutrition Correction as told failed", error);
  }
  const total = await dayTotal(db, user.id, day);
  const budget = await budgetLines(db, user.id, day, total);

  return [
    {
      text: [`${logged}\n\n${dayTotalLine(total, pastDay)}`, ...budget].join("\n"),
      buttons: foodEntries.map((entry, i) => [editButton({ id: ids[i]!, name: entry.name }), ...reportButtons(entry.officialSource)]),
    },
  ];
}

/**
 * Rejects impossible model output: Macros and Calories must be real,
 * non-negative numbers within the plausibility caps. Checked after Calories are worked out, so 4/4/9 on
 * absurd Macros is caught too.
 */
export function isPlausible(entry: FoodEntry): boolean {
  return withinCaps(entry);
}
