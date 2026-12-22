import type { PackagedFoodPort } from "./packaged-food-port.ts";
import type { Db } from "../db/db.ts";
import type { Reply } from "./bot.ts";
import type { GovernmentDatabasePort } from "./government-database-port.ts";
import { logFoodEntries } from "./log-food-entries.ts";
import type { MealImage, ModelPort } from "./model-port.ts";
import { answerQuestion } from "./nutrition-question.ts";
import { resolveFoodEntries } from "./official-sources.ts";
import { readPastDay } from "./past-days.ts";
import { NO_FOOD_FOUND, NO_FOOD_IN_PHOTO, OTHER_HINT, SEVERAL_DAYS, TOO_MANY_FOODS } from "./replies.ts";

/**
 * Each Food Entry gets an Edit button, and Telegram rejects a reply with too
 * many (about 100). Refusing before saving means a rejected reply can't leave
 * a Meal logged that the User then sends again.
 */
export const MAX_FOOD_ENTRIES = 50;

/** Turns a Meal, described in text or shown in a photo, into logged Food Entries and a reply. */
export async function logMeal(
  deps: { db: Db; model: ModelPort; governmentDatabase?: GovernmentDatabasePort; packagedFoods?: PackagedFoodPort },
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
    { ...deps, userId: meal.userId },
    meal.image ? estimates : estimates.map((e) => ({ ...e, assumption: null })),
  );
  return (await logFoodEntries(deps, { userId: meal.userId, foodEntries, now: meal.now, daysAgo }))!;
}
