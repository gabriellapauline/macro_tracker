import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import { budgetLines } from "./budget.ts";
import { addDays, dayOf } from "./days.ts";
import { editButton } from "./edit-food-entry.ts";
import { dayTotal, type FoodEntry, saveMeal } from "./meal-store.ts";
import type { MealImage, ModelPort } from "./model-port.ts";
import { answerQuestion } from "./nutrition-question.ts";
import { resolveFoodEntries } from "./official-sources.ts";
import { readPastDay } from "./past-days.ts";
import {
  dayTotalLine,
  IMPLAUSIBLE_NUTRITION,
  loggedFoodEntries,
  NO_FOOD_FOUND,
  NO_FOOD_IN_PHOTO,
  OTHER_HINT,
  SEVERAL_DAYS,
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
 * Each Food Entry gets an Edit button, and Telegram rejects a reply with too
 * many (about 100). Refusing before saving means a rejected reply can't leave
 * a Meal logged that the User then sends again.
 */
const MAX_FOOD_ENTRIES = 50;

/** Turns a Meal, described in text or shown in a photo, into logged Food Entries and a reply. */
export async function logMeal(
  deps: { db: Db; model: ModelPort },
  meal: { userId: number; text: string; image?: MealImage; now: Date },
): Promise<Reply[]> {
  const { model } = deps;
  const mention = readPastDay(meal.text);
  if ("severalDays" in mention) return [{ text: SEVERAL_DAYS }];
  const { text, daysAgo } = mention;
  // A photo needs no caption; a text Meal needs some text besides the Day.
  if (!text && !meal.image) return [{ text: NO_FOOD_FOUND }];
  const reading = await model.splitMeal(meal.image ? { text, image: meal.image } : { text });
  // Neither food nor a question: tell the User what the bot does. A photo with a question as its caption is answered, not logged.
  if (reading.kind === "other") return [{ text: meal.image ? NO_FOOD_IN_PHOTO : OTHER_HINT }];
  if (reading.kind === "question") {
    return answerQuestion(deps, { userId: meal.userId, estimates: reading.foodEntries, now: meal.now, daysAgo });
  }
  const estimates = reading.foodEntries;
  // Before any paid Official Source search, which a refused Meal would waste.
  if (estimates.length > MAX_FOOD_ENTRIES) return [{ text: TOO_MANY_FOODS }];
  // Assumptions are only asked for on photos; a text Meal says what was eaten.
  const foodEntries = await resolveFoodEntries(
    deps,
    meal.image ? estimates : estimates.map((e) => ({ ...e, assumption: null })),
  );
  return (await logFoodEntries(deps, { userId: meal.userId, foodEntries, now: meal.now, daysAgo })).replies;
}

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
