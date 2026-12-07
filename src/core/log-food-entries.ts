import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { budgetLines } from "./budget.ts";
import { addDays, dayOf } from "./days.ts";
import { editButton } from "./edit-food-entry.ts";
import { dayTotal, type FoodEntry, saveMeal } from "./meal-store.ts";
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
const DAY_TOTAL_RESERVE = 150;

/**
 * Logs Food Entries as a Meal on the User's Day (or one `daysAgo`) and replies with them, the Day total and Budget.
 * `saved` is false when the Meal was refused and nothing was logged.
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
    /** Called once the Meal is saved, before anything that can still fail. */
    onSaved?: () => void;
  },
): Promise<{ replies: Reply[]; saved: boolean }> {
  const { db } = deps;
  const { foodEntries } = meal;
  const daysAgo = meal.daysAgo ?? 0;
  if (!foodEntries.every(isPlausible)) return { replies: [{ text: IMPLAUSIBLE_NUTRITION }], saved: false };

  const user = await ensureUser(db, meal.userId);
  const day = addDays(dayOf(meal.dayFrom ?? meal.now, user.timeZone), -daysAgo);
  const pastDay = daysAgo > 0 ? { day, daysAgo } : undefined;

  const logged = loggedFoodEntries(foodEntries, pastDay);
  if (logged.length > TELEGRAM_MAX_MESSAGE_LENGTH - DAY_TOTAL_RESERVE) {
    return { replies: [{ text: TOO_MANY_FOODS }], saved: false };
  }

  const ids = await saveMeal(db, { userId: user.id, day, receivedAt: meal.now, foodEntries });
  meal.onSaved?.();
  const total = await dayTotal(db, user.id, day);
  const budget = await budgetLines(db, user.id, day, total);

  return {
    replies: [
      {
        text: [`${logged}\n\n${dayTotalLine(total, pastDay)}`, ...budget].join("\n"),
        buttons: foodEntries.map((entry, i) => [editButton({ id: ids[i]!, name: entry.name })]),
      },
    ],
    saved: true,
  };
}

/**
 * Rejects impossible model output: Macros and Calories must be real,
 * non-negative numbers. Checked after Calories are worked out, so 4/4/9 on
 * absurd Macros is caught too.
 */
export function isPlausible(entry: FoodEntry): boolean {
  const values = [entry.protein, entry.carbohydrate, entry.fat, entry.calories];
  return values.every((v) => Number.isFinite(v) && v >= 0);
}
