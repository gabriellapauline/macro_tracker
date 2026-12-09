import type { Db } from "../db/db.ts";
import type { InlineButton, Reply } from "./bot.ts";
import { addDays, dayOf } from "./days.ts";
import { isPlausible, logFoodEntries } from "./log-food-entries.ts";
import type { FoodEntry } from "./meal-store.ts";
import type { FoodEntryEstimate, ModelPort } from "./model-port.ts";
import { resolveFoodEntries } from "./official-sources.ts";
import {
  ANSWER_EXPIRED,
  ALREADY_LOGGED,
  answerToQuestion,
  ASK_ABOUT_FEWER_FOODS,
  IMPLAUSIBLE_NUTRITION,
  LOG_THIS_LABEL,
  TELEGRAM_MAX_MESSAGE_LENGTH,
} from "./replies.ts";
import { ensureUser } from "./users.ts";

/** A question is answered from one message, so it can only be about a few Foods. */
const MAX_FOODS_PER_ANSWER = 10;

type Deps = { db: Db; model: ModelPort };

/**
 * Answers a nutrition question about some Foods, citing an Official Source
 * where one backs a Food (the same lookups and searches a Meal uses), and logs
 * nothing. The answer's "Log this" button logs the Foods as a Meal if the User
 * did eat them.
 */
export async function answerQuestion(
  deps: Deps,
  question: { userId: number; estimates: FoodEntryEstimate[]; now: Date; daysAgo: number },
): Promise<Reply[]> {
  if (question.estimates.length > MAX_FOODS_PER_ANSWER) return [{ text: ASK_ABOUT_FEWER_FOODS }];
  // A question states no assumptions; the Foods are whatever the User asked about.
  const foodEntries = await resolveFoodEntries(
    { ...deps, userId: question.userId },
    question.estimates.map((e) => ({ ...e, assumption: null })),
  );
  if (!foodEntries.every(isPlausible)) return [{ text: IMPLAUSIBLE_NUTRITION }];
  const user = await ensureUser(deps.db, question.userId);
  const { daysAgo } = question;
  const pastDay = daysAgo > 0 ? { day: addDays(dayOf(question.now, user.timeZone), -daysAgo), daysAgo } : undefined;
  const text = answerToQuestion(foodEntries, pastDay, user.timeZone);
  if (text.length > TELEGRAM_MAX_MESSAGE_LENGTH) return [{ text: ASK_ABOUT_FEWER_FOODS }];

  const id = await saveAnswer(deps.db, user.id, foodEntries, question);
  return [{ text, buttons: [[logThisButton(id)]] }];
}

/** Handles a tap on "Log this": logs the answered Foods as a Meal, once. Null when the tap isn't one. */
export async function logAnswer(deps: Deps, tap: { userId: number; data: string; now: Date }): Promise<Reply[] | null> {
  // Ids are bigint; more than 18 digits can't be one of ours and would overflow the query.
  const match = /^log:(\d{1,18})$/.exec(tap.data);
  if (!match) return null;
  const answerId = match[1]!;
  const answer = await findAnswer(deps.db, tap.userId, answerId);
  if (!answer) return [{ text: ANSWER_EXPIRED }];
  if (answer.loggedAt) return [{ text: ALREADY_LOGGED }];
  // The answer is marked logged in the same transaction as the Meal, so a failure
  // leaves the button working and a success never lets it log twice.
  const replies = await logFoodEntries(deps, {
    userId: tap.userId,
    foodEntries: answer.foodEntries,
    daysAgo: answer.daysAgo,
    now: tap.now,
    // A past Day is the one the answer promised, counted from when it was asked.
    dayFrom: answer.daysAgo > 0 ? answer.answeredAt : undefined,
    claim: async (tx) =>
      (
        await tx.query(
          `UPDATE answered_questions SET logged_at = $2 WHERE id = $1 AND logged_at IS NULL RETURNING id`,
          [answerId, tap.now.toISOString()],
        )
      ).rows.length > 0,
  });
  return replies ?? [{ text: ALREADY_LOGGED }];
}

function logThisButton(answerId: string): InlineButton {
  return { text: LOG_THIS_LABEL, data: `log:${answerId}` };
}

async function saveAnswer(
  db: Db,
  userId: number,
  foodEntries: FoodEntry[],
  question: { now: Date; daysAgo: number },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO answered_questions (user_id, food_entries, answered_at, days_ago) VALUES ($1, $2, $3, $4) RETURNING id::text`,
    [userId, JSON.stringify(foodEntries), question.now.toISOString(), question.daysAgo],
  );
  return rows[0]!.id;
}

async function findAnswer(db: Db, userId: number, answerId: string) {
  const { rows } = await db.query<{
    food_entries: FoodEntry[];
    days_ago: number;
    answered_at: Date;
    logged_at: Date | null;
  }>(`SELECT food_entries, days_ago, answered_at, logged_at FROM answered_questions WHERE id = $1 AND user_id = $2`, [
    answerId,
    userId,
  ]);
  const row = rows[0];
  return (
    row && {
      foodEntries: row.food_entries.map(reviveDates),
      daysAgo: row.days_ago,
      answeredAt: new Date(row.answered_at),
      loggedAt: row.logged_at,
    }
  );
}

/** Food Entries come back from JSON with their dates as text. */
function reviveDates(entry: FoodEntry): FoodEntry {
  return {
    ...entry,
    ...(entry.officialSource ? { officialSource: { ...entry.officialSource, retrievedAt: new Date(entry.officialSource.retrievedAt) } } : {}),
    ...(entry.labelPhotoAt ? { labelPhotoAt: new Date(entry.labelPhotoAt) } : {}),
  };
}
